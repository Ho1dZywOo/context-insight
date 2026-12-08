// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 评分执行循环（角色⑥的核心）：维度定义 × 评分器 × 装配好的料 → 逐子项评分 → 按维度聚合。
// 1. 逐项 try/catch：异常转 error 态（失败也是一条记录），流程不断
// 2. 纯 LLM 子项在没有 LLM 客户端时不评（not-applicable，不报 error）；
//    规则 + LLM 子项没有 LLM 时照常跑，由评分器自己按规则结论出分
// 3. 子项互不依赖 → 并行执行；结果按维度/子项原序回填，与串行版完全一致
// 评分对象是 run：子项按定义里的算法声明（fold）拿到自己的输入——合并后的全部会话、
// 只取发起会话的要求、或发起会话自己的数据；只有一个会话时三者是同一份数据。
// 评审模型的每一次调用都记在 ReviewCallLedger 里；评完由它给这次评审下结论（reviewStatusOf），
// 出错的子项同时标上原因（error.kind）。

import type { DimensionDefinition, ScoreItemSchema } from './schema';
import type { Scorer } from './scorer';
import type { DimensionResult, Evidence, ScoreSubject, SubItemResult } from './types';
import type { AssembledInput, LlmClient } from './assembler/types';
import type { JudgeJournal } from './judge-log';
import type { RunInput } from './run-assembler';
import { aggregateDimension } from './aggregator';
import { errorResult, round2 } from './scorer';
import { ReviewCallLedger, reviewStatusOf, usesLlm, type ReviewStatus } from './review-status';

export interface ExecuteOptions {
  subject: ScoreSubject;
  defs: DimensionDefinition[];
  scorerOf: Map<string, Scorer>;
  run: RunInput;
  /** 不给 = LLM 子项全部 not-applicable（规则层单独出卡） */
  llm?: LlmClient;
  journal?: JudgeJournal;
  /** 并行路数，默认 3 */
  concurrency?: number;
  /** 进度回调（语义层逐子项推送；总数只含 LLM 子项） */
  onProgress?: (info: { done: number; total: number; current: string }) => void;
}

export interface ExecuteResult {
  dimensions: DimensionResult[];
  judgeCalls: number;
  judgeTokens: number;
  durationMs: number;
  /** 这次评审评成了没有：需要评审模型的子项有多少拿到了结论、没拿到的原因 */
  review: ReviewStatus;
}

/** 子项算法 → 评分器这次拿到的输入 */
export function inputForItem(fold: ScoreItemSchema['fold'], run: RunInput): AssembledInput {
  if (fold === 'root') return run.sessions[0].input;
  if (fold === 'merged-root-ask') {
    return { ...run.merged, userMessages: run.merged.userMessages.filter(m => m.sessionId === run.rootTaskId) };
  }
  return run.merged;
}

/** 合并输入里的轮次序号 → 会话内序号 + 来源会话 */
export function turnOwnersOf(run: RunInput): Map<number, { member: string; turnIndex: number }> {
  const owners = new Map<number, { member: string; turnIndex: number }>();
  for (const t of run.merged.turns) {
    if (t.sessionId != null) owners.set(t.turnIndex, { member: t.sessionId, turnIndex: t.ownTurnIndex ?? t.turnIndex });
  }
  return owners;
}

/** 证据从 run 内序号换回「会话 + 会话内序号」：卡上点击证据要跳到那个会话的那一轮 */
export function tagRunEvidence(result: SubItemResult, owners: Map<number, { member: string; turnIndex: number }>): SubItemResult {
  let changed = false;
  const evidence = result.evidence.map(e => {
    const owner = e.turnIndex == null ? undefined : owners.get(e.turnIndex);
    if (!owner) return e;
    changed = true;
    return { ...e, turnIndex: owner.turnIndex, member: owner.member };
  });
  return changed ? { ...result, evidence } : result;
}

/** 合并计算的规则子项：再逐会话各算一次，各会话结果不同时附上逐会话结果（看是哪几个会话拉低的） */
async function perSessionBreakdown(scorer: Scorer, def: ScoreItemSchema, run: RunInput): Promise<SubItemResult['sessions']> {
  if (run.sessions.length < 2) return undefined;
  const entries: NonNullable<SubItemResult['sessions']> = [];
  for (const s of run.sessions) {
    try {
      const r = await scorer.run({ input: s.input, def, samples: 1, subjectId: run.runId });
      if (r.status !== 'ok') continue;
      entries.push({ taskId: s.taskId, value: r.value, score: r.score ?? null, verdict: r.verdict, status: 'ok' });
    } catch {
      // 逐会话结果只是补充说明，单个会话算失败不影响整项
    }
  }
  const first = entries[0];
  const same = first != null && entries.every(e => e.value === first.value && e.verdict === first.verdict);
  if (same) return undefined;
  return entries.sort((a, b) => (a.score ?? 1) - (b.score ?? 1)).slice(0, 12);
}

/** 逐会话各算、取均值：分数 = 各会话分数的均值；数值 = 各会话数值之和（非数值取发起会话的）；
 *  判定取分数最低的会话的；证据全部保留并标上来源会话 */
async function perSessionMean(scorer: Scorer, def: ScoreItemSchema, run: RunInput, llm: LlmClient | undefined, subjectId: string): Promise<SubItemResult> {
  const runs = await Promise.all(run.sessions.map(async s => {
    try {
      const r = await scorer.run({ input: s.input, def, llm, samples: 1, subjectId });
      return r.status === 'ok' ? { session: s, r } : null;
    } catch {
      return null;
    }
  }));
  const ok = runs.filter((x): x is NonNullable<typeof x> => x != null);
  if (ok.length === 0) return errorResult(def, '每个会话都算不出');
  if (ok.length === 1) return { ...ok[0].r, evidence: ok[0].r.evidence.map(e => ({ ...e, member: ok[0].session.taskId })) };
  const scored = ok.filter(x => x.r.score != null);
  const mean = scored.length > 0 ? round2(scored.reduce((sum, x) => sum + x.r.score!, 0) / scored.length) : null;
  const worst = scored.sort((a, b) => a.r.score! - b.r.score!)[0]?.r ?? ok[0].r;
  const numeric = ok.every(x => typeof x.r.value === 'number');
  const value = numeric ? (ok as Array<{ r: { value: number } }>).reduce((sum, x) => sum + x.r.value, 0) : ok[0].r.value;
  const detail = `共 ${ok.length} 个会话，各会话的结果见下方`;
  return {
    ...worst,
    value,
    score: mean,
    formula: `各个会话分别计算后取平均 → 得分 ${mean == null ? '—' : Math.round(mean * 100) + ' 分'}（${detail}）`,
    evidence: ok.flatMap(x => x.r.evidence.map(e => ({ ...e, member: x.session.taskId }))),
  };
}

/** 证据落成「来源会话 + 会话内轮次序号」：合并算的子项按轮次找到所属会话；只看发起会话的子项证据都归发起会话 */
function localize(r: SubItemResult, fold: ScoreItemSchema['fold'], owners: ReturnType<typeof turnOwnersOf>, root: string): SubItemResult {
  if (fold !== 'root') return tagRunEvidence(r, owners);
  return r.evidence.some(e => e.member == null) ? { ...r, evidence: r.evidence.map(e => (e.member ? e : { ...e, member: root })) } : r;
}
export async function executeScorecard(opts: ExecuteOptions): Promise<ExecuteResult> {
  const { subject, defs, scorerOf, run, llm, journal } = opts;
  const owners = turnOwnersOf(run);
  const llmTotal = defs.reduce((s, d) => s + d.items.filter(usesLlm).length, 0);
  let llmDone = 0;
  let judgeCalls = 0;
  let judgeTokens = 0;
  // 评审模型的调用先过调用记录（按子项记成功 / 失败，连不上时停止后续调用），再记用量
  const ledger = llm ? new ReviewCallLedger(llm) : null;
  const countedLlm: LlmClient | undefined = ledger
    ? {
      model: ledger.client.model,
      complete: async (system: string, user: string, meta?: import('./assembler/types').JudgeCallMeta) => {
        judgeCalls++;
        const r = await ledger.client.complete(system, user, meta);
        judgeTokens += r.promptTokens + r.completionTokens;
        return r;
      },
    }
    : undefined;

  const results = new Map<string, SubItemResult>();
  const tasks = defs.flatMap(def =>
    def.items
      .filter(itemDef => scorerOf.has(itemDef.id))
      .map(itemDef => ({ itemDef, scorer: scorerOf.get(itemDef.id)! })),
  );
  const naResult = (itemId: string, label: string): SubItemResult => ({
    itemId, label, status: 'not-applicable',
    note: defs.some(d => d.items.some(i => i.id === itemId && i.optionalLlm))
      ? '只按规则评分时不评这一项，运行评审后出结论'
      : '需要运行评审才能评分',
    evidence: [],
  });
  const errResult = (itemId: string, label: string, err: unknown): SubItemResult => ({
    itemId, label, status: 'error', evidence: [],
    error: { message: err instanceof Error ? err.message : '评分器异常' },
  });

  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= tasks.length) return;
      const { itemDef, scorer } = tasks[idx];
      const needsLlm = itemDef.scorerKind === 'llm';
      if (needsLlm && !countedLlm) {
        // 规则自己能定下的结果照常出（没有候选的评审子项不是评审缺口），定不下的留待评审
        const settled = await scorer.settleWithoutModel?.({ input: inputForItem(itemDef.fold, run), def: itemDef });
        results.set(itemDef.id, settled ? localize(settled, itemDef.fold, owners, run.rootTaskId) : naResult(itemDef.id, itemDef.name));
        continue;
      }
      const itemMeta = { dimensionId: itemDef.dimension, itemId: itemDef.id, itemName: itemDef.name };
      const tracked = countedLlm && usesLlm(itemDef);
      const label = `${itemDef.id} ${itemDef.name}`;
      if (tracked) opts.onProgress?.({ done: llmDone, total: llmTotal, current: label });
      try {
        if (itemDef.fold === 'per-session-mean') {
          const r = await perSessionMean(scorer, itemDef, run, countedLlm, subject.id);
          results.set(itemDef.id, r);
          if (tracked) journal?.result(itemMeta, r);
        } else {
          const merged = itemDef.fold !== 'root';
          let r = await scorer.run({
            input: inputForItem(itemDef.fold, run), def: itemDef, llm: countedLlm, samples: 1, subjectId: subject.id,
            progress: tracked ? current => opts.onProgress?.({ done: llmDone, total: llmTotal, current: `${label} · ${current}` }) : undefined,
          });
          r = localize(r, itemDef.fold, owners, run.rootTaskId);
          // 规则子项逐会话各算一遍，给出「哪几个会话拉低了这一项」
          if (merged && itemDef.scorerKind === 'rule') {
            const sessions = await perSessionBreakdown(scorer, itemDef, run);
            if (sessions) r = { ...r, sessions };
          }
          results.set(itemDef.id, r);
          if (tracked) journal?.result(itemMeta, r);
        }
      } catch (err) {
        const r = errResult(itemDef.id, itemDef.name, err);
        results.set(itemDef.id, r);
        if (tracked) journal?.result(itemMeta, r);
      }
      if (tracked) {
        llmDone++;
        opts.onProgress?.({ done: llmDone, total: llmTotal, current: `${itemDef.id} ${itemDef.name}` });
      }
    }
  };
  const t0 = Date.now();
  const concurrency = Math.max(1, opts.concurrency ?? 3);
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
  } finally {
    if (journal) {
      const statusCounts: Record<string, number> = {};
      for (const r of results.values()) statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
      journal.footer({ durationMs: Date.now() - t0, judgeCalls, judgeTokens, items: statusCounts, channel: ledger?.summary() ?? null });
    }
  }

  const dimensions: DimensionResult[] = [];
  for (const def of defs) {
    const items = def.items
      .filter(itemDef => scorerOf.has(itemDef.id))
      .map(itemDef => withErrorKind(results.get(itemDef.id), ledger))
      .filter((r): r is SubItemResult => r != null);
    const agg = aggregateDimension(def, items);
    dimensions.push({
      dimensionId: def.id,
      name: def.name,
      english: def.english,
      custom: def.id.startsWith('D7'),
      role: def.role,
      status: agg.status,
      score: agg.score,
      verdict: agg.verdict,
      disclose: agg.disclose,
      items,
    });
  }
  const review = reviewStatusOf(defs, dimensions, ledger);
  return { dimensions, judgeCalls, judgeTokens, durationMs: Date.now() - t0, review };
}

/** 出错的子项标上原因：评审模型没答上（哪一种）、回答的格式不合要求、评分程序自己出错 */
function withErrorKind(result: SubItemResult | undefined, ledger: ReviewCallLedger | null): SubItemResult | undefined {
  if (!result || result.status !== 'error' || !result.error || result.error.kind) return result;
  return { ...result, error: { ...result.error, kind: ledger ? ledger.errorKindOf(result.itemId) : 'internal' } };
}

export type { Evidence };
