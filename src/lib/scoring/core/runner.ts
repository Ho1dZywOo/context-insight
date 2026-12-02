// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 会话评分执行器（角色⑥）：装配会话料 → 执行循环 → 聚合 → 写入存储。
// 执行循环本体在 execute.ts（与 run 卡共用）；本文件只负责会话特有的三件事：
// 会话装配（assembleInput）、LLM 客户端 / 过程日志的搭建、卡的会话上下文摘要。
// 1. finishReason=truncated → status:'aborted' 的卡直接返回，不写盘（也不进基线语料）
// 2. withSemantic=false 时 LLM 评分器整体 skip（不报 error，标 not-applicable）

import type { PrismaClient } from '@prisma/client';
import type { AIProviderConfig } from '@/lib/ai/analyzer';
import { assembleInput } from './assembler';
import { aggregateCard } from './aggregator';
import { executeScorecard } from './execute';
import { TrackedLlmClient } from './llm';
import { JudgeJournal } from './judge-log';
import { scorecardStore, type ScorecardStore } from './store';
import { SCORECARD_SCHEMA, type Scorecard } from './types';
import type { Registry } from '../registry';

export const SCORER_VERSION = 'v2.0';

export interface RunScorecardOptions {
  withSemantic?: boolean;
  provider?: AIProviderConfig;
  /** 测试注入：直接给 LLM 客户端（优先于 provider） */
  llmClient?: import('./assembler/types').LlmClient;
  store?: ScorecardStore;
  registry?: Registry;
  /** 同 sid 双会话（方案一）消歧：限定记录类（framework 值），缺省取最新一行 */
  framework?: string;
  /** 并行评审路数（子项互不依赖），默认 3 */
  llmConcurrency?: number;
  /** 进度回调（语义层逐子项推送；总数只含 LLM 子项，不必精确到秒） */
  onProgress?: (info: { done: number; total: number; current: string }) => void;
}

export async function runScorecard(
  taskId: string,
  prisma: PrismaClient,
  options: RunScorecardOptions = {},
): Promise<Scorecard | null> {
  const { loadRegistry } = await import('../registry');
  const registry = options.registry ?? await loadRegistry();
  const store = options.store ?? scorecardStore();

  const assembled = await assembleInput(taskId, prisma, options.framework);
  if (!assembled) return null;
  const { input } = assembled;
  const subject = { kind: 'session', id: assembled.raw.session.sessionId } as const;

  // 前置门：截断 → 整卡出局（中止的卡不写盘、不进基线语料）
  if (input.finishReason === 'truncated') {
    return {
      schemaVersion: SCORECARD_SCHEMA,
      subject,
      taskType: input.taskType,
      computedAt: new Date().toISOString(),
      status: 'aborted',
      abortReason: 'truncated',
      framework: { totalScore: null, veto: null, coverage: 0, weightsUsed: {} },
      dimensions: [],
      judgeCost: null,
    };
  }

  const withSemantic = options.withSemantic === true;
  // 过程日志（可维护性）：真实 provider 路径逐 attempt 落盘请求/响应（claude-jsonl
  // 格式，可导入分析）；注入 client 的测试路径不落盘。创建失败返回 null，绝不阻断评分
  const journal = withSemantic && options.provider && !options.llmClient
    ? JudgeJournal.create(subject.id, {
        model: options.provider.model,
        concurrency: Math.max(1, options.llmConcurrency ?? 3),
        scorerVersion: SCORER_VERSION,
        withSemantic,
      })
    : null;
  // 成本记账统一在执行循环侧：注入 client 与 provider 同口径（评别人的账自己也要记账）
  const rawLlm = withSemantic
    ? (options.llmClient ?? (options.provider ? new TrackedLlmClient(options.provider, journal ?? undefined, subject.id) : undefined))
    : undefined;

  const executed = await executeScorecard({
    subject,
    defs: registry.defs,
    scorerOf: registry.scorerOf,
    input,
    llm: rawLlm ?? undefined,
    journal: journal ?? undefined,
    concurrency: options.llmConcurrency,
    onProgress: options.onProgress,
  });

  const framework = aggregateCard(executed.dimensions, registry.defs);
  const completedAt = new Date().toISOString();
  const card: Scorecard = {
    schemaVersion: SCORECARD_SCHEMA,
    subject,
    taskType: input.taskType,
    computedAt: completedAt,
    status: 'completed',
    framework: { ...framework, profile: registry.profile ?? null },
    dimensions: executed.dimensions,
    judgeCost: rawLlm ? { calls: executed.judgeCalls, tokens: executed.judgeTokens } : null,
    review: rawLlm ? { reviewer: 'llm', tool: rawLlm.model, completedAt, durationMs: executed.durationMs } : undefined,
    context: {
      models: [...new Set(assembled.raw.turns.map(t => t.model).filter((m): m is string => m != null))],
      tools: [...new Set(input.toolCalls.map(tc => tc.toolName))].sort(),
      frameworkVersion: assembled.raw.session.version ?? null,
      turns: input.turns.filter(t => !t.isSubagent).length,
      totalTokens: input.measures.totalTokens,
    },
    meta: { semanticUsed: withSemantic, scorerVersion: SCORER_VERSION, ...(journal ? { judgeLogFile: journal.file } : {}) },
  };
  await store.put(card);
  return card;
}
