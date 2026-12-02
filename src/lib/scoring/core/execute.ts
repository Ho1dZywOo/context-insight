// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 评分执行循环（角色⑥的核心，与评分对象无关）：维度定义 × 评分器 × 装配好的料
// → 逐子项评分 → 按维度聚合。会话卡与 run 卡共用本循环，差别只在调用方给的
// defs / scorerOf / input。
// 1. 逐项 try/catch：异常转 error 态（失败也是一条记录），流程不断
// 2. 纯 LLM 子项在没有 LLM 客户端时不评（not-applicable，不报 error）；
//    规则 + LLM 子项没有 LLM 时照常跑，由评分器自己按规则结论出分
// 3. 子项互不依赖 → 并行执行；结果按维度/子项原序回填，与串行版完全一致

import type { DimensionDefinition, ScoreItemSchema } from './schema';
import type { Scorer } from './scorer';
import type { DimensionResult, ScoreSubject, SubItemResult } from './types';
import type { LlmClient } from './assembler/types';
import type { JudgeJournal } from './judge-log';
import { aggregateDimension } from './aggregator';

/** 会调 LLM 的子项类型（进度与过程日志只记这些） */
const LLM_KINDS = new Set<string>(['llm', 'rule-with-llm']);

export interface ExecuteOptions<I> {
  subject: ScoreSubject;
  defs: DimensionDefinition[];
  scorerOf: Map<string, Scorer<I>>;
  input: I;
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
}

export async function executeScorecard<I>(opts: ExecuteOptions<I>): Promise<ExecuteResult> {
  const { subject, defs, scorerOf, input, llm, journal } = opts;
  const usesLlm = (itemDef: ScoreItemSchema) => LLM_KINDS.has(itemDef.scorerKind);
  const llmTotal = defs.reduce((s, d) => s + d.items.filter(usesLlm).length, 0);
  let llmDone = 0;
  let judgeCalls = 0;
  let judgeTokens = 0;
  const countedLlm: LlmClient | undefined = llm
    ? {
      model: llm.model,
      complete: async (system: string, user: string, meta?: import('./assembler/types').JudgeCallMeta) => {
        judgeCalls++;
        const r = await llm.complete(system, user, meta);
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
      ? '规则评审不评这一项，运行完整评审后出结论'
      : '未开启 LLM 评审，无法评判',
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
        results.set(itemDef.id, naResult(itemDef.id, itemDef.name));
        continue;
      }
      const itemMeta = { dimensionId: itemDef.dimension, itemId: itemDef.id, itemName: itemDef.name };
      const tracked = countedLlm && usesLlm(itemDef);
      const label = `${itemDef.id} ${itemDef.name}`;
      if (tracked) opts.onProgress?.({ done: llmDone, total: llmTotal, current: label });
      try {
        const r = await scorer.run({
          input, def: itemDef, llm: countedLlm, samples: 1, subjectId: subject.id,
          progress: tracked ? current => opts.onProgress?.({ done: llmDone, total: llmTotal, current: `${label} · ${current}` }) : undefined,
        });
        results.set(itemDef.id, r);
        if (tracked) journal?.result(itemMeta, r);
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
      journal.footer({ durationMs: Date.now() - t0, judgeCalls, judgeTokens, items: statusCounts });
    }
  }

  const dimensions: DimensionResult[] = [];
  for (const def of defs) {
    const items = def.items
      .filter(itemDef => scorerOf.has(itemDef.id))
      .map(itemDef => results.get(itemDef.id))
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
  return { dimensions, judgeCalls, judgeTokens, durationMs: Date.now() - t0 };
}
