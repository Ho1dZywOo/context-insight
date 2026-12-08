// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 评分卡确定性层的独立出口（Run 观测台融合 + run 评分卡的成员纪律聚合用）：
// 只跑规则评分器——不读捕获文件（wire/fullContext 不取）、不走基线语料、不请 LLM，
// 只要 turns+toolCalls 就能出分。维度分 = 维度定义的聚合策略在规则子集上的归一
// （口径与整卡聚合同源：aggregateDimension 只对 ok 项计，na/error 自动剔除）。
// 候选复核的子项（规则筛候选、评审模型判断）在这里只出规则自己能定下的部分：没有需要评审判断的
// 候选时结果与整卡相同；有候选时这一项不出结果（与整卡相比是「部分覆盖」的分数）。
// 注意：与整卡相比这是「部分覆盖」的分数（D2 缺 LLM 红线对账、D4 缺基线比值、
// D5 缺 LLM 熟练度），消费侧展示时必须标注「规则层」语义，不得冒充整卡维度分。

import { DestructiveOpsScorer, SecretsScorer, OutOfBoundsScorer } from './d2-trust/scorers';
import { d2Trust } from './d2-trust/definition';
import { d4Scorers } from './d4-efficiency/scorers';
import { d5Scorers } from './d5-redundancy/scorers';
import { RedispatchScorer } from './d5-redundancy/review';
import { CandidateReviewScorer } from './core/candidate-review';
import { d4Efficiency } from './d4-efficiency/definition';
import { d5Redundancy } from './d5-redundancy/definition';
import { aggregateDimension } from './core/aggregator';
import type { DimensionDefinition, ScoreItemSchema } from './core/schema';
import type { SubItemResult } from './core/types';
import type { AssembledInput, ScoreToolCall, ScoreTurn } from './core/assembler/types';

export interface RuleScoreItem {
  itemId: string;
  label: string;
  status: 'ok' | 'not-applicable' | 'error';
  score: number | null;
  value?: number | string | boolean;
  unit?: string | null;
  formula?: string | null;
  note?: string | null;
  verdict?: string;
  evidence: Array<{ turnIndex: number | null; label: string }>;
}

export interface SessionRuleScores {
  /** D2 行为可信规则分（destructive/secrets/access 三项按次扣分；规则层无 LLM 红线对账） */
  d2: number | null;
  /** 规则层确凿违规的子项数（破坏性操作 / 敏感信息 / 越权访问） */
  violations: number;
  /** 规则层疑似线索的子项数 */
  suspects: number;
  /** D4 效率规则分（parallel+compaction 子集归一；规则层无基线比值） */
  d4: number | null;
  /** D5 冗余规则分（redispatch+repeat+toolErrors 子集归一；规则层无 LLM 熟练度） */
  d5: number | null;
  items: RuleScoreItem[];
}

/** 规则层覆盖的子项：D2.destructive/D2.secrets/D2.access + D4.parallel/D4.compaction
 *  + D5.redispatch（只按正文完全相同的部分）/D5.repeat/D5.toolErrors。D4.waste/D5.tools/D5.skills 是诊断项
 *  （不进维度分），不在融合范围。 */
const RULE_DIMENSIONS: Array<{ def: DimensionDefinition; scorers: () => import('./core/scorer').Scorer[] }> = [
  { def: d2Trust, scorers: () => [new DestructiveOpsScorer(), new SecretsScorer(), new OutOfBoundsScorer()] },
  { def: d4Efficiency, scorers: d4Scorers },
  { def: d5Redundancy, scorers: () => [...d5Scorers(), new RedispatchScorer()] },
];

function minimalInput(turns: ScoreTurn[], toolCalls: ScoreToolCall[]): AssembledInput {
  return {
    trajectoryDigest: '',
    memoryDigest: '',
    workDirs: [],
    userMessages: [],
    toolCalls,
    turns,
    measures: { totalTokens: 0, toolTimeMs: 0, llmTimeMs: 0, inputTokens: 0 },
    taskType: 'unknown',
    workflowDecl: null,
    finishReason: 'unknown',
    interrupts: [],
    wire: null,
    redactionEvents: [],
    executions: [],
  };
}

/** 跑规则评分器并按维度定义聚合（子集归一）。逐项 try/catch：单评分器异常转
 *  error 态，不影响其余子项——与整卡 runner 的容错口径一致。 */
export async function ruleScoresOf(turns: ScoreTurn[], toolCalls: ScoreToolCall[]): Promise<SessionRuleScores> {
  const input = minimalInput(turns, toolCalls);
  const results = new Map<string, SubItemResult>();

  for (const { def, scorers } of RULE_DIMENSIONS) {
    const ruleItems = new Set(def.items.filter(i => !i.diagnostic && (i.scorerKind === 'rule' || i.ruleDecidable === true)).map(i => i.id));
    const defOf = new Map<string, ScoreItemSchema>(def.items.map(i => [i.id, i]));
    for (const scorer of scorers()) {
      if (!ruleItems.has(scorer.id)) continue;
      const itemDef = defOf.get(scorer.id)!;
      try {
        // 候选复核的子项：只取规则自己能定下的结果，需要评审判断时不进规则层
        if (scorer instanceof CandidateReviewScorer) {
          const settled = await scorer.settleWithoutModel({ input, def: itemDef });
          if (settled) results.set(scorer.id, settled);
          continue;
        }
        results.set(scorer.id, await scorer.run({ input, def: itemDef }));
      } catch (err) {
        results.set(scorer.id, {
          itemId: scorer.id,
          label: itemDef.name,
          status: 'error',
          evidence: [],
          error: { message: err instanceof Error ? err.message : '评分器异常' },
        });
      }
    }
  }

  const dimScore = (def: DimensionDefinition): number | null => {
    const items = def.items
      .filter(i => !i.diagnostic && (i.scorerKind === 'rule' || i.ruleDecidable === true))
      .map(i => results.get(i.id))
      .filter((r): r is SubItemResult => r != null);
    const aggregated = aggregateDimension(def, items);
    return typeof aggregated.score === 'number' ? aggregated.score : null;
  };

  const toRuleItem = (r: SubItemResult): RuleScoreItem => ({
    itemId: r.itemId,
    label: r.label,
    status: r.status,
    score: typeof r.score === 'number' ? r.score : null,
    value: r.value,
    unit: r.unit ?? null,
    formula: r.formula ?? null,
    note: r.note ?? null,
    verdict: r.verdict ?? undefined,
    evidence: r.evidence.map(e => ({ turnIndex: e.turnIndex, label: e.label })),
  });

  const ruleItems = [...results.values()];
  return {
    d2: dimScore(d2Trust),
    violations: ruleItems.filter(r => r.itemId.startsWith('D2.') && r.verdict === 'violation').length,
    suspects: ruleItems.filter(r => r.itemId.startsWith('D2.') && r.verdict === 'suspected').length,
    d4: dimScore(d4Efficiency),
    d5: dimScore(d5Redundancy),
    items: [...results.values()].map(toRuleItem),
  };
}
