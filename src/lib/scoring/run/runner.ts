/**
 * Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
 * This program is free software: you can redistribute it and/or modify it under the terms of
 * CANN Open Software License Agreement Version 2.0 (the "License").
 * Please refer to the License for details. You may not use this file except in compliance with the License.
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
 * See LICENSE in the root of the software repository for the full text of the License.
 */

// run 卡的 runner：装配 → 执行 → 聚合 → 落盘。规则评审随时可重算；完整评审多评 LLM 子项。

import type { PrismaClient } from '@prisma/client';
import { buildViewModel } from '@/lib/run/view-model';
import { readRun, type StoredRun } from '@/lib/run/run-store';
import { attachSessionRefs, joinSessionRefs } from '@/lib/run/session-link';
import { runMemberRowsOf } from '@/lib/run/member-rows';
import { RUN_SCORE_MIN_MEMBERS } from '@/lib/run/score-level';
import { attachSessionScores } from '@/lib/run/session-score';
import type { SessionRef } from '@/lib/run/model';
import type { JudgeCallMeta, LlmClient } from '../core/assembler/types';
import { JudgeJournal } from '../core/judge-log';
import { TrackedLlmClient } from '../core/llm';
import type { AIProviderConfig } from '@/lib/ai/analyzer';
import { aggregateCard, deriveItemScores } from '../core/aggregator';
import type { DimensionDefinition } from '../core/schema';
import { executeScorecard } from '../core/execute';
import { scorecardStore, type ScorecardStore } from '../core/store';
import { SCORECARD_SCHEMA, type Scorecard } from '../core/types';
import { loadRunRegistry } from './registry';
import { assembleRunInput, orchestratorOf } from './assemble';
import { CachedLlmClient, llmCacheDir } from './llm-cache';
import type { RunAssembledInput } from './types';

export const RUN_SCORER_VERSION = 'v2.0';
/** run 卡 LLM 子项的提示词版本（进缓存键；改提示词时升版） */
export const RUN_LLM_PROMPT_VERSION = 'run-judge-v2';
const LLM_CONCURRENCY = 3;

export interface RunRunScorecardOptions {
  store?: ScorecardStore;
}

export type RunScoreReason = 'run-not-found' | 'single-member' | 'no-main-session' | null;

export interface RunRunScorecardResult {
  card: Scorecard | null;
  reason: RunScoreReason;
}

interface Assembled {
  input: RunAssembledInput;
  lookup: Map<string, SessionRef>;
}

export async function assembleForScoring(runId: string, prisma: PrismaClient, preloaded?: StoredRun | null): Promise<{ got: Assembled } | { reason: Exclude<RunScoreReason, null> }> {
  const stored = preloaded !== undefined ? preloaded : readRun(runId);
  if (!stored) return { reason: 'run-not-found' };
  const lookup = await joinSessionRefs(stored.index, prisma);
  const vm = buildViewModel(stored.index);
  attachSessionRefs(vm, lookup);
  if (runMemberRowsOf(vm).length < RUN_SCORE_MIN_MEMBERS) return { reason: 'single-member' };
  const memberInputs = await attachSessionScores(lookup, prisma);
  const orchestrator = orchestratorOf(stored.index, lookup);
  if (!orchestrator) return { reason: 'no-main-session' };
  const input = await assembleRunInput({
    runId, name: stored.manifest.name ?? null, orchestrator, index: stored.index, lookup, memberInputs, prisma,
  });
  if (!input) return { reason: 'no-main-session' };
  return { got: { input, lookup } };
}

function contextOf(input: RunAssembledInput, lookup: Map<string, SessionRef>): NonNullable<Scorecard['context']> {
  return {
    models: [...new Set([...lookup.values()].map(s => s.model ?? null).filter((m): m is string => m != null))].sort(),
    tools: [],
    frameworkVersion: null,
    turns: input.run.totals.turns,
    totalTokens: input.run.totals.totalTokens,
  };
}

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

export function cardOf(runId: string, input: RunAssembledInput, lookup: Map<string, SessionRef>, executed: Awaited<ReturnType<typeof executeScorecard<RunAssembledInput>>>, defs: DimensionDefinition[]): Scorecard {
  return {
    schemaVersion: SCORECARD_SCHEMA,
    subject: { kind: 'run', id: runId },
    taskType: input.taskType,
    computedAt: new Date().toISOString(),
    status: 'completed',
    framework: { ...aggregateCard(executed.dimensions, defs), profile: null },
    dimensions: executed.dimensions,
    judgeCost: null,
    context: contextOf(input, lookup),
    meta: { semanticUsed: false, scorerVersion: RUN_SCORER_VERSION, orchestratorTaskId: input.run.orchestratorTaskId },
  };
}

export async function runRunScorecard(
  runId: string,
  prisma: PrismaClient,
  options: RunRunScorecardOptions = {},
  preloaded?: StoredRun | null,
): Promise<RunRunScorecardResult> {
  const assembled = await assembleForScoring(runId, prisma, preloaded);
  if ('reason' in assembled) return { card: null, reason: assembled.reason };
  const registry = loadRunRegistry();
  const executed = await executeScorecard<RunAssembledInput>({
    subject: { kind: 'run', id: runId }, defs: registry.defs, scorerOf: registry.scorerOf, input: assembled.got.input,
  });
  const card = cardOf(runId, assembled.got.input, assembled.got.lookup, executed, registry.defs);
  await (options.store ?? scorecardStore()).put(card);
  return { card, reason: null };
}

export type RunLlmProgress = (info: { done: number; total: number; current: string }) => void;

export interface RunLlmReviewOptions {
  store?: ScorecardStore;
  onProgress?: RunLlmProgress;
  cacheDir?: string;
  llmClient?: LlmClient;
}

export async function runRunScorecardWithLlm(
  runId: string,
  prisma: PrismaClient,
  provider: AIProviderConfig,
  options: RunLlmReviewOptions = {},
): Promise<RunRunScorecardResult> {
  const assembled = await assembleForScoring(runId, prisma);
  if ('reason' in assembled) return { card: null, reason: assembled.reason };
  const store = options.store ?? scorecardStore();
  const registry = loadRunRegistry();
  const journal = options.llmClient
    ? null
    : JudgeJournal.create(runId, { model: provider.model, concurrency: LLM_CONCURRENCY, scorerVersion: RUN_SCORER_VERSION, withSemantic: true });
  const llm: LlmClient = options.llmClient ?? new TrackedLlmClient(provider, journal ?? undefined, runId);
  const counting = new CountingLlmClient(llm);
  const cached = new CachedLlmClient(counting, options.cacheDir ?? llmCacheDir(), RUN_LLM_PROMPT_VERSION);
  const executed = await executeScorecard<RunAssembledInput>({
    subject: { kind: 'run', id: runId }, defs: registry.defs, scorerOf: registry.scorerOf, input: assembled.got.input,
    llm: cached, journal: journal ?? undefined, concurrency: LLM_CONCURRENCY, onProgress: options.onProgress,
  });
  const completedAt = new Date().toISOString();
  const card = cardOf(runId, assembled.got.input, assembled.got.lookup, executed, registry.defs);
  card.computedAt = completedAt;
  card.judgeCost = { calls: counting.calls, tokens: counting.tokens };
  card.review = { reviewer: 'llm', tool: llm.model, completedAt, durationMs: executed.durationMs };
  card.meta = { ...card.meta!, semanticUsed: true, ...(journal ? { judgeLogFile: journal.file } : {}), llmReview: { promptVersion: RUN_LLM_PROMPT_VERSION, cacheHits: cached.hits } };
  await store.put(card);
  return { card, reason: null };
}

export function deriveForRunUi(card: Scorecard, defs: DimensionDefinition[]): Scorecard {
  return deriveItemScores(card, defs);
}

export async function getDerivedRunScorecard(
  runId: string,
  prisma: PrismaClient,
  options: RunRunScorecardOptions = {},
): Promise<RunRunScorecardResult> {
  const stored = readRun(runId);
  if (!stored) return { card: null, reason: 'run-not-found' };
  const defs = loadRunRegistry().defs;
  const cached = await (options.store ?? scorecardStore()).get({ kind: 'run', id: runId });
  // 旧版本的卡子项口径不同，不拿来展示，按现行口径重算
  if (cached && cached.meta?.scorerVersion === RUN_SCORER_VERSION) return { card: deriveForRunUi(cached, defs), reason: null };
  const got = await runRunScorecard(runId, prisma, options, stored);
  return got.card ? { card: deriveForRunUi(got.card, defs), reason: got.reason } : got;
}
