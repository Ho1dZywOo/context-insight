// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 评分执行器（角色⑥）：装配 run → 执行循环 → 聚合 → 写入存储。
// 评分对象只有一个种类：run。只有一个会话的 run（solo）与有上百个会话的 run 走同一条路。
// 执行循环本体在 execute.ts；本文件只负责 IO：会话装配（assembleRunInput）、LLM 客户端 /
// 过程日志的搭建、卡的上下文摘要。
// 1. 发起会话被截断 → status:'aborted' 的卡直接返回，不写盘（也不进基线语料）
// 2. withSemantic=false 时 LLM 评分器整体 skip（不报 error，标 not-applicable）

import type { PrismaClient } from '@prisma/client';
import type { AIProviderConfig } from '@/lib/ai/analyzer';
import type { StoredRun } from '@/lib/run/run-store';
import { assembleRunInput, type RunInput } from './run-assembler';
import type { LlmClient } from './assembler/types';
import { aggregateCard, reaggregateWith } from './aggregator';
import { executeScorecard } from './execute';
import { JudgeJournal } from './judge-log';
import { TrackedLlmClient } from './llm';
import { CachedLlmClient, llmCacheDir } from './llm-cache';
import { scorecardStore, fileIdOfSubject, type ScorecardStore } from './store';
import { SCORECARD_SCHEMA, type Scorecard } from './types';
import { loadRegistry, type Registry } from '../registry';
import type { ScoreItemSchema } from './schema';

export const SCORER_VERSION = 'v3.0';
/** LLM 评审的提示词版本（进缓存键；改提示词时升版） */
export const LLM_PROMPT_VERSION = 'run-judge-v3';
/**
 * 规则类子项的口径版本。只改了规则评分器（证据怎么列、怎么判）而没有改评审提示词和卡结构时
 * 升这一位：缓存的卡读出来时，规则类子项按现行评分器重算一遍再重新聚合各维度分和总分，
 * 评审出来的子项和评审盖章都原样保留——不必为此重算整张卡（重算会把花钱做的评审清掉）。
 */
export const RULE_ITEM_VERSION = 6;
const LLM_CONCURRENCY = 3;

export interface RunScorecardOptions {
  withSemantic?: boolean;
  provider?: AIProviderConfig;
  /** 测试注入：直接给 LLM 客户端（优先于 provider） */
  llmClient?: LlmClient;
  store?: ScorecardStore;
  registry?: Registry;
  /** 并行评审路数（子项互不依赖），默认 3 */
  llmConcurrency?: number;
  /** 进度回调（语义层逐子项推送；总数只含 LLM 子项，不必精确到秒） */
  onProgress?: (info: { done: number; total: number; current: string }) => void;
  /** 调用方已读好的 run 清单（省一次读盘）；null = 已确认不存在 */
  preloaded?: StoredRun | null;
  /** 测试注入：LLM 缓存目录 */
  cacheDir?: string;
  /** 单会话 run：同一个 taskId 有两行（捕获 / 原生）时限定评哪一行 */
  framework?: string;
  /** 调用方已经装配好的评分输入（Mate 评审与规则层共用一次装配） */
  assembled?: RunInput;
}

export type ScoreReason = 'run-not-found' | 'no-sessions' | null;

export interface ScorecardResult {
  card: Scorecard | null;
  reason: ScoreReason;
}

function contextOf(run: RunInput): NonNullable<Scorecard['context']> {
  return {
    models: [...new Set(run.sessions.flatMap(s => s.input.turns.map(t => t.model)).filter((m): m is string => m != null))].sort(),
    tools: [...new Set(run.merged.toolCalls.map(tc => tc.toolName))].sort(),
    frameworkVersion: run.sessions[0].version,
    turns: run.merged.turns.filter(t => !t.isSubagent).length,
    totalTokens: run.merged.measures.totalTokens,
  };
}

function baseCard(runId: string, run: RunInput, registry: Registry, dimensions: Scorecard['dimensions']): Scorecard {
  return {
    schemaVersion: SCORECARD_SCHEMA,
    subject: { kind: 'run', id: runId },
    taskType: run.merged.taskType,
    computedAt: new Date().toISOString(),
    status: 'completed',
    framework: { ...aggregateCard(dimensions, registry.defs), profile: registry.profile ?? null },
    dimensions,
    judgeCost: null,
    context: contextOf(run),
    meta: {
      semanticUsed: false,
      scorerVersion: SCORER_VERSION,
      rootTaskId: run.rootTaskId,
      sessionCount: run.sessions.length,
      ruleItemVersion: RULE_ITEM_VERSION,
    },
  };
}

/**
 * 把缓存卡里的规则类子项整体换成现行评分器刚算出来的结果，再重新聚合各维度分和总分。
 * 评审出来的子项、评审盖章、评分时间都不动；调用方负责保证卡的评分模板与现行一致。
 */
export async function refreshRuleItems(card: Scorecard, run: RunInput, registry: Registry): Promise<Scorecard> {
  const { dimensions } = await executeScorecard({ subject: card.subject, defs: registry.defs, scorerOf: registry.scorerOf, run });
  // 由代码直接算出的子项（规则、与基准比较、用户填报）都换成现行结果；评审出来的子项保留
  // 还没有评审过的卡，评审子项里规则自己能定下的结果（没有候选、事实已经足够）也一并换新；
  // 评审过的卡不动评审子项
  const direct = (i: ScoreItemSchema) => i.scorerKind === 'rule' || i.scorerKind === 'baseline-compare' || i.scorerKind === 'user-input';
  const ruleIds = new Set(
    registry.defs.flatMap(d => d.items).filter(i => direct(i) || (card.review == null && i.scorerKind === 'llm')).map(i => i.id),
  );
  const fresh = new Map(dimensions.flatMap(d => d.items).filter(i => ruleIds.has(i.itemId)).map(i => [i.itemId, i]));
  const reaggregateWithLog = (c: Scorecard): Scorecard => {
    const next = reaggregateWith(c, registry.defs);
    const before = c.framework.totalScore;
    const after = next.framework.totalScore;
    // 规则更新后分数变了才记一笔：此前多少分、现在多少分
    const changed = before !== after;
    return {
      ...next,
      meta: {
        ...c.meta!,
        ruleItemVersion: RULE_ITEM_VERSION,
        ...(changed ? { refreshLog: [...(c.meta?.refreshLog ?? []), { at: new Date().toISOString(), ruleItemVersion: RULE_ITEM_VERSION, totalBefore: before, totalAfter: after }].slice(-10) } : {}),
      },
    };
  };
  const replaced: Scorecard = {
    ...card,
    dimensions: card.dimensions.map(dim => ({
      ...dim,
      items: dim.items.map(item => fresh.get(item.itemId) ?? item),
    })),
  };
  return reaggregateWithLog(replaced);
}

/** 规则层评分：随时可重算，不调 LLM */
export async function runScorecard(
  runId: string,
  prisma: PrismaClient,
  options: RunScorecardOptions = {},
): Promise<ScorecardResult> {
  const registry = options.registry ?? (await loadRegistry());
  const assembled = options.assembled
    ? { input: options.assembled }
    : await assembleRunInput(runId, prisma, options.preloaded, options.framework);
  if ('reason' in assembled) return { card: null, reason: assembled.reason };
  const { input: run } = assembled;

  // 前置门：发起会话被截断 → 整卡出局（中止的卡不写盘、不进基线语料）
  if (run.sessions[0].input.finishReason === 'truncated') {
    const card = baseCard(runId, run, registry, []);
    return {
      card: { ...card, status: 'aborted', abortReason: 'truncated', framework: { totalScore: null, veto: null, coverage: 0, weightsUsed: {} } },
      reason: null,
    };
  }

  const executed = await executeScorecard({
    subject: { kind: 'run', id: runId }, defs: registry.defs, scorerOf: registry.scorerOf, run,
  });
  const card = baseCard(runId, run, registry, executed.dimensions);
  await (options.store ?? scorecardStore()).put(card);
  return { card, reason: null };
}

/** 完整评审：规则层之外把 LLM 子项也评了（整个 run 评审一次） */
export async function runScorecardWithLlm(
  runId: string,
  prisma: PrismaClient,
  provider: AIProviderConfig,
  options: RunScorecardOptions = {},
): Promise<ScorecardResult> {
  const registry = options.registry ?? (await loadRegistry());
  const assembled = await assembleRunInput(runId, prisma, options.preloaded);
  if ('reason' in assembled) return { card: null, reason: assembled.reason };
  const { input: run } = assembled;
  if (run.sessions[0].input.finishReason === 'truncated') return runScorecard(runId, prisma, { ...options, registry });

  // 过程日志（可维护性）：真实 provider 路径逐 attempt 落盘请求/响应（claude-jsonl
  // 格式，可导入分析）；注入 client 的测试路径不落盘。创建失败返回 null，绝不阻断评分
  const journal = options.llmClient
    ? null
    // 日志目录名用落盘文件名同款的转义（run id 里的冒号不能进目录名）
    : JudgeJournal.create(fileIdOfSubject({ kind: 'run', id: runId }), { model: provider.model, concurrency: options.llmConcurrency ?? LLM_CONCURRENCY, scorerVersion: SCORER_VERSION, withSemantic: true });
  const llm: LlmClient = options.llmClient ?? new TrackedLlmClient(provider, journal ?? undefined, runId);
  const cached = new CachedLlmClient(llm, options.cacheDir ?? llmCacheDir(), LLM_PROMPT_VERSION);

  const executed = await executeScorecard({
    subject: { kind: 'run', id: runId }, defs: registry.defs, scorerOf: registry.scorerOf, run,
    llm: cached, journal: journal ?? undefined, concurrency: options.llmConcurrency ?? LLM_CONCURRENCY, onProgress: options.onProgress,
  });
  const completedAt = new Date().toISOString();
  const card = baseCard(runId, run, registry, executed.dimensions);
  card.computedAt = completedAt;
  card.judgeCost = { calls: executed.judgeCalls, tokens: executed.judgeTokens };
  card.review = { reviewer: 'llm', tool: llm.model, completedAt, durationMs: executed.durationMs };
  card.meta = {
    ...card.meta!, semanticUsed: true,
    ...(journal ? { judgeLogFile: journal.file } : {}),
    llmReview: { promptVersion: LLM_PROMPT_VERSION, cacheHits: cached.hits },
  };
  await (options.store ?? scorecardStore()).put(card);
  return { card, reason: null };
}
