// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 评分卡派生读取（评分端点、Mate 评审、评分导出共用同一处逻辑）：
// 读最新缓存卡，没有则现算规则层（首次打开零等待——GET 幂等只读）；
// 缓存卡的规则子项是旧口径时，只把规则类子项按现行评分器重算并重新聚合（评审结果不动）；
// 统一过 overlays（人工复核层 + 基准测试填报）+ deriveItemScores（有效分 / 覆盖缺口
// 盖章）——消费方拿到的永远是页面同款形态。

import type { PrismaClient } from '@prisma/client';
import type { Scorecard } from './types';
import type { Registry } from '../registry';
import { refreshRuleItems, runScorecard, RULE_ITEM_VERSION, SCORER_VERSION, type ScorecardResult } from './runner';
import { assembleRunInput } from './run-assembler';
import { scorecardStore, type ScorecardStore } from './store';
import { loadRegistry } from '../registry';
import { applyOverlays } from './overlays';
import { deriveItemScores, profileMatches } from './aggregator';

/** 裸卡 → 页面派生形态（覆盖层 + 有效分 / 覆盖缺口盖章）单一出口 */
export async function deriveForUi(card: Scorecard, registry: Registry): Promise<Scorecard> {
  return deriveItemScores(await applyOverlays(card, registry.defs, registry.profile), registry.defs);
}

/**
 * 缓存卡的规则子项比现行口径旧：规则类子项重算、各维度分和总分重新聚合，写回盘上。
 * 卡算完之后用户换过评分模板的不动（旧子项 × 新权重是两头不对的混合），装配不出评分输入的也原卡返回。
 */
async function withFreshRuleItems(
  card: Scorecard,
  runId: string,
  opts: { prisma: PrismaClient; framework?: string },
  registry: Registry,
  store: ScorecardStore,
): Promise<Scorecard> {
  if (card.meta?.ruleItemVersion === RULE_ITEM_VERSION || !profileMatches(card, registry.profile)) return card;
  const assembled = await assembleRunInput(runId, opts.prisma, undefined, opts.framework);
  if ('reason' in assembled) return card;
  const fresh = await refreshRuleItems(card, assembled.input, registry);
  await store.put(fresh);
  return fresh;
}

/** runId → 派生评分卡；run 不存在时 card 为 null */
export async function getDerivedScorecard(
  runId: string,
  opts: { prisma: PrismaClient; registry?: Registry; store?: ScorecardStore; framework?: string },
): Promise<ScorecardResult> {
  const registry = opts.registry ?? (await loadRegistry());
  const store = opts.store ?? scorecardStore();
  const cached = await store.get({ kind: 'run', id: runId });
  // 旧版本的卡算法不同，不拿来展示，按现行口径重算
  const got = cached && cached.meta?.scorerVersion === SCORER_VERSION && cached.status !== 'aborted'
    ? { card: await withFreshRuleItems(cached, runId, opts, registry, store), reason: null }
    : await runScorecard(runId, opts.prisma, { store, registry, framework: opts.framework });
  return got.card ? { card: await deriveForUi(got.card, registry), reason: got.reason } : got;
}
