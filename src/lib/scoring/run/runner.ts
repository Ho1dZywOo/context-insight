// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分执行器（角色⑥的 run 版）：读 run 清单 → 建 view-model → join 成员会话
// → 跑成员规则层 → 装配 → 执行循环（与会话卡共用）→ 聚合 → 写入存储。
// 两条路：规则评审（runRunScorecard，GET / POST）不用 LLM，卡可由清单 + 成员会话重算；
// 完整评审（runRunScorecardWithLlm，semantic 端点）再加两个 LLM 子项。
// 读取走 getDerivedRunScorecard：有缓存卡读缓存，没有现算（GET 幂等只读）。

import type { PrismaClient } from '@prisma/client';
import { buildViewModel } from '@/lib/run/view-model';
import { readRun, type StoredRun } from '@/lib/run/run-store';
import { attachSessionRefs, joinSessionRefs } from '@/lib/run/session-link';
import type { SessionRef } from '@/lib/run/model';
import type { JudgeCallMeta, LlmClient } from '../core/assembler/types';
import { JudgeJournal } from '../core/judge-log';
import { TrackedLlmClient } from '../core/llm';
import type { AIProviderConfig } from '@/lib/ai/analyzer';
import { CachedLlmClient, llmCacheDir } from './llm-cache';
import { RUN_LLM_PROMPT_VERSION } from './llm-judge';
import { isModelValidated } from './llm-golden';
import type { RunAssembledInput } from './types';

/** LLM 子项的并行路数（每个子项内部另有限流，见 scorers-llm.ts） */
const LLM_CONCURRENCY = 3;
import { runMemberRowsOf } from '@/lib/run/member-rows';
import { RUN_SCORE_MIN_MEMBERS } from '@/lib/run/score-level';
import { attachSessionScores } from '@/lib/run/session-score';
import { aggregateCard, deriveItemScores } from '../core/aggregator';
import type { DimensionDefinition } from '../core/schema';
import { executeScorecard } from '../core/execute';
import { scorecardStore, type ScorecardStore } from '../core/store';
import { SCORECARD_SCHEMA, type Scorecard } from '../core/types';
import { loadRunRegistry } from './registry';
import { assembleRunInput } from './assemble';

export const RUN_SCORER_VERSION = 'v1.0';

export interface RunRunScorecardOptions {
  /** 测试注入：替换默认文件存储 */
  store?: ScorecardStore;
}

export interface RunRunScorecardResult {
  /** null = run 级评分不适用，reason 说明原因：清单不存在 / 图里没有节点 /
   *  成员会话不足两个（Graph N=1，没有编排可审——与面板的层级规则同一条） */
  card: Scorecard | null;
  reason: 'run-not-found' | 'no-graph' | 'single-member' | null;
}

/** 规则评审 + LLM 评审共用的装配：读清单 → 建 view-model → join 成员会话 →
 *  规则层 → 装配。评分不适用时返回原因。 */
async function assembleForScoring(runId: string, prisma: PrismaClient, preloaded?: StoredRun | null) {
  const stored = preloaded !== undefined ? preloaded : readRun(runId);
  if (!stored) return { reason: 'run-not-found' as const };
  const vm = buildViewModel(stored.index);
  if (vm.nodes.length === 0) return { reason: 'no-graph' as const };

  const lookup = await joinSessionRefs(stored.index, prisma);
  const texts = await attachSessionScores(lookup, prisma);
  attachSessionRefs(vm, lookup);
  if (runMemberRowsOf(vm).length < RUN_SCORE_MIN_MEMBERS) return { reason: 'single-member' as const };

  const input = assembleRunInput(vm, stored.index, lookup, texts)!;
  return { input, lookup, reason: null };
}

function contextOf(input: RunAssembledInput, lookup: Map<string, SessionRef>): NonNullable<Scorecard['context']> {
  return {
    models: [...new Set([...lookup.values()].map(s => s.model).filter((m): m is string => m != null))].sort(),
    tools: [],
    frameworkVersion: null,
    turns: input.sessions.reduce((s, x) => s + x.turns, 0),
    totalTokens: input.sessions.reduce((s, x) => s + x.totalTokens, 0),
  };
}

/** 只数真实发生的调用（包在缓存里层） */
class CountingLlmClient implements LlmClient {
  readonly model: string;
  calls = 0;
  tokens = 0;

  constructor(private readonly inner: LlmClient) {
    this.model = inner.model;
  }

  async complete(system: string, user: string, meta?: JudgeCallMeta) {
    const r = await this.inner.complete(system, user, meta);
    this.calls++;
    this.tokens += r.promptTokens + r.completionTokens;
    return r;
  }
}

/** 与上一张完整评审比对：同一子项同一条材料的结论有没有翻转（模型稳定性的度量） */
function consistencyWith(previous: Scorecard | null, dimensions: Scorecard['dimensions']): Array<{ itemId: string; compared: number; flipped: number }> {
  const out: Array<{ itemId: string; compared: number; flipped: number }> = [];
  for (const dim of dimensions) {
    for (const item of dim.items) {
      if (!item.cases) continue;
      const before = previous?.dimensions.find(d => d.dimensionId === dim.dimensionId)?.items.find(i => i.itemId === item.itemId)?.cases ?? [];
      const beforeOf = new Map(before.map(c => [c.key, c]));
      const compared = item.cases.filter(c => beforeOf.get(c.key)?.material === c.material);
      if (compared.length === 0) continue;
      out.push({ itemId: item.itemId, compared: compared.length, flipped: compared.filter(c => beforeOf.get(c.key)?.outcome !== c.outcome).length });
    }
  }
  return out;
}

/** 强制重算 run 评分卡的规则部分并落盘（旧卡自动归档）。卡上的 LLM 子项不评。 */
export async function runRunScorecard(
  runId: string,
  prisma: PrismaClient,
  options: RunRunScorecardOptions = {},
  /** 调用方已读过清单时直接复用（读缓存前必须先验清单：非法 runId 不能落到存储层） */
  preloaded?: StoredRun | null,
): Promise<RunRunScorecardResult> {
  const got = await assembleForScoring(runId, prisma, preloaded);
  if (got.reason) return { card: null, reason: got.reason };
  const registry = loadRunRegistry();
  const executed = await executeScorecard({
    subject: { kind: 'run', id: runId }, defs: registry.defs, scorerOf: registry.scorerOf, input: got.input,
  });
  const card: Scorecard = {
    schemaVersion: SCORECARD_SCHEMA,
    subject: { kind: 'run', id: runId },
    taskType: 'unknown',
    computedAt: new Date().toISOString(),
    status: 'completed',
    framework: { ...aggregateCard(executed.dimensions, registry.defs), profile: null },
    dimensions: executed.dimensions,
    judgeCost: null,
    context: contextOf(got.input, got.lookup),
    meta: { semanticUsed: false, scorerVersion: RUN_SCORER_VERSION },
  };
  await (options.store ?? scorecardStore()).put(card);
  return { card, reason: null };
}

export type RunLlmProgress = (info: { done: number; total: number; current: string }) => void;

export interface RunLlmReviewOptions {
  /** 测试注入：替换默认文件存储 */
  store?: ScorecardStore;
  onProgress?: RunLlmProgress;
  /** 评审目录（LLM 结果缓存与模型验证记录所在）；缺省按数据目录 */
  cacheDir?: string;
  /** 测试注入：直接给 LLM 客户端（优先于 provider） */
  llmClient?: LlmClient;
}

/** 完整评审：规则部分重算 + 两个 LLM 子项，整体落盘（旧卡归档）。LLM 调用按
 *  「模型 + 提示词版本 + 材料」缓存，重复评审不重复花钱；真实调用逐次写过程日志。 */
export async function runRunScorecardWithLlm(
  runId: string,
  prisma: PrismaClient,
  provider: AIProviderConfig,
  options: RunLlmReviewOptions = {},
): Promise<RunRunScorecardResult> {
  const got = await assembleForScoring(runId, prisma);
  if (got.reason) return { card: null, reason: got.reason };
  const store = options.store ?? scorecardStore();
  const registry = loadRunRegistry();
  const journal = options.llmClient
    ? null
    : JudgeJournal.create(runId, { model: provider.model, concurrency: LLM_CONCURRENCY, scorerVersion: RUN_SCORER_VERSION, withSemantic: true });
  const llm: LlmClient = options.llmClient ?? new TrackedLlmClient(provider, journal ?? undefined, runId);
  // 成本只记真实调用：缓存命中没有花钱，不计入卡上的评审成本
  const counting = new CountingLlmClient(llm);
  const cached = new CachedLlmClient(counting, options.cacheDir ?? llmCacheDir(), RUN_LLM_PROMPT_VERSION);
  const executed = await executeScorecard({
    subject: { kind: 'run', id: runId }, defs: registry.defs, scorerOf: registry.scorerOf, input: got.input,
    llm: cached, journal: journal ?? undefined, concurrency: LLM_CONCURRENCY, onProgress: options.onProgress,
  });
  const previous = await store.get({ kind: 'run', id: runId });
  const completedAt = new Date().toISOString();
  const card: Scorecard = {
    schemaVersion: SCORECARD_SCHEMA,
    subject: { kind: 'run', id: runId },
    taskType: 'unknown',
    computedAt: completedAt,
    status: 'completed',
    framework: { ...aggregateCard(executed.dimensions, registry.defs), profile: null },
    dimensions: executed.dimensions,
    judgeCost: { calls: counting.calls, tokens: counting.tokens },
    review: { reviewer: 'llm', tool: llm.model, completedAt, durationMs: executed.durationMs },
    context: contextOf(got.input, got.lookup),
    meta: {
      semanticUsed: true, scorerVersion: RUN_SCORER_VERSION,
      ...(journal ? { judgeLogFile: journal.file } : {}),
      llmReview: {
        promptVersion: RUN_LLM_PROMPT_VERSION,
        modelValidated: isModelValidated(llm.model),
        cacheHits: cached.hits,
        consistency: consistencyWith(previous, executed.dimensions),
      },
    },
  };
  await store.put(card);
  return { card, reason: null };
}

/** 裸卡 → UI 派生形态（有效分盖章）。run 卡没有会话级覆盖层（人工复核 / 基准填报） */
export function deriveForRunUi(card: Scorecard, defs: DimensionDefinition[]): Scorecard {
  return deriveItemScores(card, defs);
}

/** 读最新缓存卡，没有则现算（GET 幂等只读——首次打开零等待） */
export async function getDerivedRunScorecard(
  runId: string,
  prisma: PrismaClient,
  options: RunRunScorecardOptions = {},
): Promise<RunRunScorecardResult> {
  const stored = readRun(runId);
  if (!stored) return { card: null, reason: 'run-not-found' };
  const defs = loadRunRegistry().defs;
  const cached = await (options.store ?? scorecardStore()).get({ kind: 'run', id: runId });
  if (cached) return { card: deriveForRunUi(cached, defs), reason: null };
  const got = await runRunScorecard(runId, prisma, options, stored);
  return got.card ? { card: deriveForRunUi(got.card, defs), reason: got.reason } : got;
}
