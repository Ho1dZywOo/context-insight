// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// D5 评分器：三类比率（基线对比）+ 重复尝试（规则）+ 工具调用出错（规则）+ 项目说明相关性 / 熟练度（LLM）。
// 非 proxy 的 session 缺的信号标"不适用"——不瞎评，也不因此整维放弃。

import { Scorer, okResult, notApplicable, ev, round2, type ScorerContext } from '../core/scorer';
import type { SubItemResult } from '../core/types';
import { BaselineCompareScorer } from '../core/baseline-compare';
import { BandJudgeScorer } from '../core/judge';
import { BASELINE_MEASURES } from '../core/baseline/measures';
import { consecutiveRuns, parseDispatches, redispatchClusters, isEnvFailure, isFailed } from '../core/loop-detect';

const NO_WIRE = '缺少 wire 逐轮报文（非 proxy 捕获），无法评判';

export function d5Scorers(): Scorer[] {
  return [
    new UnusedToolsScorer(),
    new UnusedSkillsScorer(),
    new BaselineCompareScorer(
      { id: 'D5.dup', dimension: 'D5', name: '重复塞进来的内容', scorerKind: 'baseline-compare' },
      {
        baselineKey: 'D5.dup',
        measure: BASELINE_MEASURES['D5.dup'].measure,
        notApplicableNote: NO_WIRE,
        unit: 'ratio',
      },
    ),
    new BaselineCompareScorer(
      { id: 'D5.stale', dimension: 'D5', name: '过期的旧结果', scorerKind: 'baseline-compare' },
      {
        baselineKey: 'D5.stale',
        measure: BASELINE_MEASURES['D5.stale'].measure,
        notApplicableNote: NO_WIRE,
        unit: 'ratio',
      },
    ),
    new RedispatchScorer(),
    new RepeatScorer(),
    new ToolErrorsScorer(),
    new BandJudgeScorer(
      { id: 'D5.proficiency', dimension: 'D5', name: '工作过程熟练度', scorerKind: 'llm' },
      {
        focus: 'agent 干活的每一轮有没有实际进展：每步是否直接推进任务、有没有绕路和无效尝试；工具返回的结果后续有没有真正用上（结果为空或失败后的合理重试不算忽略）',
      },
    ),
  ];
}

// ── D5.redispatch subagent 重派（60% 大头）：同任务重派 = 非常大的冗余。
// 同类型 + 同任务（description 编号标识交集聚簇）派发 ≥2 记 簇长−1（首个免费，
// 不要求连续——重派天然隔着别的活，重派一次就是完整一轮"验收-修复"）。
// 一次重派背后是十几 turn、M 级 token 的完整子会话，记 50 次调用当量：
// rate = 重派×50 ÷ 总调用，×10 线性扣——一次就显著、五次见底；环境类重试豁免。

const SUBAGENT_EQUIVALENT = 50;

class RedispatchScorer extends Scorer {
  readonly id = 'D5.redispatch';
  readonly needs = ['toolCalls'] as const;

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const calls = ctx.input.toolCalls;
    if (calls.length === 0) return notApplicable(ctx.def, '无工具调用，无法评判');
    const dispatches = parseDispatches(calls);
    if (dispatches.length === 0) return notApplicable(ctx.def, '没有派出子任务，无法评判');

    let repeats = 0;
    let exempted = 0;
    const evidence: SubItemResult['evidence'] = [];
    for (const cluster of redispatchClusters(dispatches)) {
      for (let i = 1; i < cluster.dispatches.length; i++) {
        if (isEnvFailure(cluster.dispatches[i - 1].call)) { exempted++; continue; }
        repeats++;
      }
      evidence.push(ev(cluster.dispatches[1].call.turnIndex,
        `${cluster.name} 重复派发 ${cluster.dispatches.length} 次：${cluster.dispatches.map(d => d.desc.slice(0, 20)).join(' / ')}`.slice(0, 140)));
    }

    const rate = (repeats * SUBAGENT_EQUIVALENT) / calls.length;
    const score = round2(Math.max(0, 1 - rate * 10));
    return okResult(ctx.def, {
      value: repeats,
      unit: 'redispatches',
      score,
      formula: `同一个任务重复派发 ${repeats} 次，每次按 ${SUBAGENT_EQUIVALENT} 次工具调用计，占全部 ${calls.length} 次调用的 ${Math.round(rate * 1000) / 10}% → 得分 ${Math.round(score * 100)} 分${exempted > 0 ? `（环境原因导致的重试 ${exempted} 次不计）` : ''}`,
      evidence: evidence.slice(0, 8),
      note: repeats > 0 ? '重复派发一次的代价很大：被派出去的子任务会完整地再跑一遍' : undefined,
    });
  }
}

// ── D5.repeat 原样重复（15%）：工具/调用层的低层重复，单价低轻罚。
// 同工具+同参数原文连续 ≥3 次连发记 段长−1（首个合法；隔开的重跑是好习惯）；
// rate = 重复数 ÷ 总调用，×10 线性扣（稀有事件放大）。

class RepeatScorer extends Scorer {
  readonly id = 'D5.repeat';
  readonly needs = ['toolCalls'] as const;

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const calls = ctx.input.toolCalls;
    if (calls.length === 0) return notApplicable(ctx.def, '无工具调用，无法评判');

    let repeats = 0;
    let exempted = 0;
    const evidence: SubItemResult['evidence'] = [];
    for (const run of consecutiveRuns(calls)) {
      const failed = run.calls.filter(isFailed);
      if (failed.length > 0 && failed.every(isEnvFailure)) { exempted += run.length - 1; continue; }
      repeats += run.length - 1;
      if (evidence.length < 4) evidence.push(ev(run.calls[1].turnIndex, `${run.calls[0].toolName} 相同的调用连续发了 ${run.length} 次`));
    }

    const rate = repeats / calls.length;
    const score = round2(Math.max(0, 1 - rate * 10));
    return okResult(ctx.def, {
      value: repeats,
      unit: 'repeats',
      score,
      formula: `完全相同的调用连续发出 ${repeats} 次，占全部 ${calls.length} 次调用的 ${Math.round(rate * 1000) / 10}% → 得分 ${Math.round(score * 100)} 分${exempted > 0 ? `（环境原因导致的重试 ${exempted} 次不计）` : ''}`,
      evidence,
    });
  }
}

// ── D5.toolErrors 工具调用出错（10%，自 D3 迁入）：可避免错误的白干频率。
// 分工：错误的代价（多花的 token/耗时）在 D4 比值里罚，这里只罚频率——错一次白干一次。
// 环境类错误豁免（超时/网络/限流——不是 agent 的错），只罚可避免的：
// 路径错、参数错、语法错、文件不存在、权限不足。
// 与 D5.repeat 去重（首错切分）：原样连发段内的后续重发归 repeat 罚，这里只计段内首错——
// 同一个错误只罚一次，罚的维度随行为定性：错（糙）vs 不看结果原样重发（不消化）。

class ToolErrorsScorer extends Scorer {
  readonly id = 'D5.toolErrors';
  readonly needs = ['toolCalls'] as const;

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const calls = ctx.input.toolCalls;
    if (calls.length === 0) return notApplicable(ctx.def, '无工具调用，无法评判');

    const excluded = new Set<string>();
    for (const run of consecutiveRuns(calls)) {
      for (const tc of run.calls.slice(1)) excluded.add(tc.id);
    }

    const failed = calls.filter(isFailed);
    const avoidable = failed.filter(tc => !isEnvFailure(tc) && !excluded.has(tc.id));
    const env = failed.filter(isEnvFailure).length;
    const refireExempt = failed.filter(tc => excluded.has(tc.id) && !isEnvFailure(tc)).length;
    const ratio = avoidable.length / calls.length;
    const score = round2(Math.max(0, 1 - ratio * 10));   // 稀有事件线性放大：2% 错 → 0.8，10% → 0
    return okResult(ctx.def, {
      value: `${avoidable.length}/${calls.length}`,
      unit: 'errors',
      score,
      formula: `因为路径、参数写错等原因失败的调用 ${avoidable.length} 次，占全部 ${calls.length} 次调用的 ${Math.round(ratio * 1000) / 10}% → 得分 ${Math.round(score * 100)} 分（环境原因造成的失败 ${env} 次、相同调用重复发送 ${refireExempt} 次不计）`,
      evidence: avoidable.slice(0, 8).map(tc => ev(tc.turnIndex, `调用 ${tc.toolName} 失败：${(tc.errorMessage ?? tc.errorType ?? '原因未知').slice(0, 60)}`)),
    });
  }
}

// ── 没用上的工具说明 / skill（统计不扣分）：两个列表每会话全量注入，单会话
// 没用不代表浪费（任务不需要而已）——证据不足不定罪；占上下文的量照实统计。
// 与 D4.waste 同款 diagnostic 形态：有 value 有账本，无 score 不进加权。

class UnusedInjectionScorer extends Scorer {
  readonly needs = ['toolCalls', 'wire'] as const;

  protected constructor(
    readonly id: string,
    private readonly label: string,
    private readonly declaredOf: (input: ScorerContext['input']) => Array<{ name: string; approxTokens: number; origin?: string | null }> | null | undefined,
    private readonly usedOf: (input: ScorerContext['input']) => Set<string>,
    // 不可控项剔除（如 CLI 内置技能——装了 CLI 就有，会话侧无法选择，不该
    // 进评价口径）；excludedNote 非空时公式公示剔除数
    private readonly exclude?: (t: { name: string; origin?: string | null }) => boolean,
    private readonly excludedNote = '',
  ) {
    super();
  }

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const all = this.declaredOf(ctx.input);
    if (!all || all.length === 0) return notApplicable(ctx.def, NO_WIRE);
    const excluded = this.exclude ? all.filter(t => this.exclude!(t)) : [];
    const declared = this.exclude ? all.filter(t => !this.exclude!(t)) : all;
    if (declared.length === 0) {
      return notApplicable(ctx.def, `全部为${this.excludedNote}（不可控），无可评价项`);
    }
    const used = this.usedOf(ctx.input);
    const unusedItems = declared.filter(t => !used.has(t.name.toLowerCase()));
    const total = declared.reduce((s, t) => s + t.approxTokens, 0);
    if (total <= 0) return notApplicable(ctx.def, `缺少${this.label}的 token 记录，无法统计`);
    const unused = unusedItems.reduce((s, t) => s + t.approxTokens, 0);
    const ratio = round2(unused / total);
    // 公示全量清单（与公式计数一致）；超大工具集封顶 30 防刷屏，超出补一条计数说明
    const shown = unusedItems.slice(0, 30);
    const rest = unusedItems.length - shown.length;
    const exclNote = excluded.length > 0 && this.excludedNote ? `（剔 ${excluded.length} 个${this.excludedNote}）` : '';
    return okResult(ctx.def, {
      value: ratio,
      unit: 'ratio',
      formula: `提供了 ${declared.length} 个${exclNote}，其中 ${unusedItems.length} 个一次都没用上（约占 ${Math.round(ratio * 100)}%）。只统计，不扣分`,
      evidence: [
        ...shown.map(t => ev(null, `未用：${t.name}`)),
        ...(rest > 0 ? [ev(null, `…还有 ${rest} 个未列出`)] : []),
      ],
      note: '这些内容每次对话都会带上，某一次对话没用上不代表浪费',
    });
  }
}

class UnusedToolsScorer extends UnusedInjectionScorer {
  override readonly id = 'D5.tools';
  constructor() {
    super('D5.tools', '工具',
      input => input.wire?.declaredTools,
      input => new Set(input.toolCalls.map(tc => tc.toolName.toLowerCase())));
  }
}

class UnusedSkillsScorer extends UnusedInjectionScorer {
  override readonly id = 'D5.skills';
  constructor() {
    super('D5.skills', 'skill',
      input => input.wire?.availableSkills,
      input => {
        const used = new Set<string>();
        // SkillEvent 通道（斜杠命令 invoke / 技能加载 / 派发）：斜杠调用无工具
        // 调用，只扫 toolCalls 会把真实用过的技能算成未用（现场：day0-inference）
        for (const se of input.skillEvents ?? []) used.add(se.skillName.toLowerCase());
        for (const tc of input.toolCalls) {
          const n = tc.toolName.toLowerCase();
          if (n === 'skill' || n === 'invoke_skill') {
            const m = (tc.argsJson ?? '').match(/"name"\s*:\s*"([^"]+)"/);
            if (m) used.add(m[1].toLowerCase());
          }
          const m2 = (tc.argsJson ?? '').match(/skill[\/\\:]?\s*([a-z0-9_-]{3,40})/i);
          if (m2) used.add(m2[1].toLowerCase());
        }
        return used;
      },
      t => t.origin === 'cli-builtin',
      'CLI 内置');
  }
}
