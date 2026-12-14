// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 会话评分融合（第六刀）：joinSessionRefs 负责消歧定行（taskId → rowId），
// 这里按 rowId 批量采集 turns+toolCalls、跑评分卡规则层（D2 行为可信/D4 效率/
// D5 冗余的确定性子项），把规则分、行为统计、异常信号与会话痕迹（写入路径 /
// 说明里的写入边界 / 自报偏差，run 评分第二阶段的事实源）写回 SessionRef——服务端组装（API 路由），
// view-model 与前端组件保持纯消费。裁剪原则（wire 形状决策在此单点）：
// ① findings 只留评分 <1 的异常项（满分零值不占版面），D4.parallel 除外——
// 串行记 0.8 即「持平」，是工作习惯不是缺陷；② evidence 去掉原文引用
// （quote 可能很长，轮次+标签已可定位回放）。

import type { PrismaClient } from '@prisma/client';
import { sharedState } from '@/lib/shared-state';
import { collectRuleInputs, type RuleInputs } from '@/lib/scoring/core/assembler/collect';
import { ruleScoresOf, type RuleScoreItem } from '@/lib/scoring/rules';
import type { RuleFinding, SessionInteraction, SessionRef, SessionRuleScores } from './model';

/** 向人提问的工具（run 评分卡「人工介入」维度的提问计数口径） */
const QUESTION_TOOLS = new Set(['question', 'ask_user', 'AskUserQuestion', 'ask-question']);

/** findings 白名单外的满分豁免：并行度串行 0.8 = 持平（只奖不罚的设计本身）。 */
const NEUTRAL_ITEMS = new Set(['D4.parallel']);

/** 复算公式的白话归一：评分器算式尾注（「环境类豁免 N、原样重发归 D5.repeat
 *  不重计 N」）是评分卡域内行话，Run 侧统一替换成「非人为/环境问题不计入」
 *  ——数字细节展开证据可核，行话不出工作台。 */
const PLAIN_EXEMPT_NOTE = '（非人为/环境问题不计入）';
const plainFormula = (formula: string | null): string | null =>
  formula === null ? null : formula.replace(/（环境类[^）]*）/g, PLAIN_EXEMPT_NOTE);

function toFindings(items: RuleScoreItem[]): RuleFinding[] {
  return items
    .filter(i => i.status === 'ok' && typeof i.score === 'number' && i.score < 1 && !NEUTRAL_ITEMS.has(i.itemId))
    .map(i => ({
      itemId: i.itemId,
      label: i.label,
      score: i.score as number,
      value: typeof i.value === 'boolean' ? null : i.value ?? null,
      formula: plainFormula(i.formula ?? null),
      note: i.note ?? null,
      evidence: i.evidence.map(e => ({ turnIndex: e.turnIndex, label: e.label })),
    }));
}

/** 一条会话的规则分与行为统计的缓存条目 */
interface ScoreEntry {
  /** 计算时会话行的 updatedAt（毫秒时间戳） */
  stamp: number | undefined;
  scores: SessionRuleScores | null;
  interaction: SessionInteraction | null;
}

// 规则分要把会话的全部轮次和工具调用读出来逐条判断，几万条的大会话要好几秒，
// 而会话详情每次请求都会算。轮次和工具调用只在导入、刷新会话时变化，变化时
// 会话行的 updatedAt 一定跟着更新，所以按会话行把结果留着，updatedAt 没变就直接用。
// 结果只放在内存里，服务重启后清空；按 PrismaClient 实例分开（不跨库复用），
// 放在进程级，所有路由共用（见 shared-state）。
const scoreCaches = sharedState(
  'session-rule-scores',
  () => new WeakMap<PrismaClient, Map<string, ScoreEntry>>(),
);

/** 测试用：清空某个库的缓存 */
export function resetSessionScoreCache(prisma: PrismaClient): void {
  scoreCaches.delete(prisma);
}

/** 就地填充 lookup 里全部 SessionRef 的 ruleScores（无 turns/toolCalls 的行
 *  记 null，消费方按「规则层不可评」处理）。算过的会话按会话行的 updatedAt
 *  缓存，没有变化的不重算。返回这次现算了规则层的成员会话的原料（按 rowId）。 */
export async function attachSessionScores(
  lookup: Map<string, SessionRef>,
  prisma: PrismaClient,
): Promise<Map<string, RuleInputs>> {
  const refs = [...lookup.values()];
  const rowIds = [...new Set(refs.map(r => r.rowId).filter(id => id.length > 0))];
  if (rowIds.length === 0) return new Map();

  let scoreCache = scoreCaches.get(prisma);
  if (!scoreCache) {
    scoreCache = new Map();
    scoreCaches.set(prisma, scoreCache);
  }

  const stamps = await prisma.session.findMany({
    where: { id: { in: rowIds } },
    select: { id: true, updatedAt: true },
  });
  const stampOf = new Map(stamps.map(r => [r.id, r.updatedAt.getTime()]));

  const pending: SessionRef[] = [];
  for (const ref of refs) {
    const hit = scoreCache.get(ref.rowId);
    if (hit && hit.stamp === stampOf.get(ref.rowId)) {
      ref.ruleScores = hit.scores;
      ref.interaction = hit.interaction;
    } else {
      pending.push(ref);
    }
  }
  if (pending.length === 0) return new Map();

  const inputs = await collectRuleInputs(prisma, [...new Set(pending.map(r => r.rowId))]);
  for (const ref of pending) {
    const data = inputs.get(ref.rowId);
    let scores: SessionRuleScores | null = null;
    let interaction: SessionInteraction | null = null;
    if (data && (data.turns.length > 0 || data.toolCalls.length > 0)) {
      const raw = await ruleScoresOf(data.turns, data.toolCalls);
      scores = {
        d2: raw.d2,
        violations: raw.violations,
        suspects: raw.suspects,
        d4: raw.d4,
        d5: raw.d5,
        findings: toFindings(raw.items),
      };
      interaction = {
        toolCalls: data.toolCalls.length,
        userTurns: data.turns.filter(t => t.role === 'user' && !t.isSubagent).length,
        questionCalls: data.toolCalls.filter(tc => QUESTION_TOOLS.has(tc.toolName)).length,
      };
    }
    ref.ruleScores = scores;
    ref.interaction = interaction;
    scoreCache.set(ref.rowId, { stamp: stampOf.get(ref.rowId), scores, interaction });
  }
  return inputs;
}
