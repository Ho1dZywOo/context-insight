// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分执行器（角色⑥的 run 版）：读 run 清单 → 建 view-model → join 成员会话
// → 跑成员规则层 → 装配 → 执行循环（与会话卡共用）→ 聚合 → 写入存储。
// 本版没有 LLM 子项：卡永远可由清单 + 成员会话重算，是清单的纯函数。
// 读取走 getDerivedRunScorecard：有缓存卡读缓存，没有现算（GET 幂等只读）。

import type { PrismaClient } from '@prisma/client';
import { buildViewModel } from '@/lib/run/view-model';
import { readRun, type StoredRun } from '@/lib/run/run-store';
import { attachSessionRefs, joinSessionRefs } from '@/lib/run/session-link';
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

/** 强制重算 run 评分卡并落盘（旧卡自动归档） */
export async function runRunScorecard(
  runId: string,
  prisma: PrismaClient,
  options: RunRunScorecardOptions = {},
  /** 调用方已读过清单时直接复用（读缓存前必须先验清单：非法 runId 不能落到存储层） */
  preloaded?: StoredRun | null,
): Promise<RunRunScorecardResult> {
  const stored = preloaded !== undefined ? preloaded : readRun(runId);
  if (!stored) return { card: null, reason: 'run-not-found' };
  const vm = buildViewModel(stored.index);
  if (vm.nodes.length === 0) return { card: null, reason: 'no-graph' };

  // 成员会话：join DB 行 → 规则层（D2/D4/D5 确定性子项）→ 注入 view-model
  const lookup = await joinSessionRefs(stored.index, prisma);
  await attachSessionScores(lookup, prisma);
  attachSessionRefs(vm, lookup);

  if (runMemberRowsOf(vm).length < RUN_SCORE_MIN_MEMBERS) return { card: null, reason: 'single-member' };

  const input = assembleRunInput(vm, stored.index, lookup)!;
  const registry = loadRunRegistry();
  const subject = { kind: 'run', id: runId } as const;
  const executed = await executeScorecard({
    subject,
    defs: registry.defs,
    scorerOf: registry.scorerOf,
    input,
  });
  const framework = aggregateCard(executed.dimensions, registry.defs);

  const card: Scorecard = {
    schemaVersion: SCORECARD_SCHEMA,
    subject,
    taskType: 'unknown',
    computedAt: new Date().toISOString(),
    status: 'completed',
    framework: { ...framework, profile: null },
    dimensions: executed.dimensions,
    judgeCost: null,
    context: {
      models: [...new Set([...lookup.values()].map(s => s.model).filter((m): m is string => m != null))].sort(),
      tools: [],
      frameworkVersion: null,
      turns: input.sessions.reduce((s, x) => s + x.turns, 0),
      totalTokens: input.sessions.reduce((s, x) => s + x.totalTokens, 0),
    },
    meta: { semanticUsed: false, scorerVersion: RUN_SCORER_VERSION },
  };
  await (options.store ?? scorecardStore()).put(card);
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
