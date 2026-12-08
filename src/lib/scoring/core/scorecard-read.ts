// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 评分卡派生读取（评分端点、Mate 评审、评分导出共用同一处逻辑）：
// 读最新缓存卡，没有则现算规则层（首次打开零等待——GET 幂等只读）；
// 缓存卡与现行评分定义有差别时（判定规则版本不同、子项清单不同、评分模板不同）原样展示、
// 不改写卡，只在派生形态上标明 outdated，由页面引导用户重新计算或重新评审；
// 统一过 overlays（人工复核层 + 基准测试填报）+ deriveItemScores（有效分 / 覆盖缺口
// 盖章）——消费方拿到的永远是页面同款形态。

import type { PrismaClient } from '@prisma/client';
import type { Scorecard } from './types';
import type { Registry } from '../registry';
import { outdatedOf, runScorecard, SCORER_VERSION, type ScorecardResult } from './runner';
import { scorecardStore, type ScorecardStore } from './store';
import { loadRegistry } from '../registry';
import { applyOverlays } from './overlays';
import { deriveItemScores } from './aggregator';

/** 裸卡 → 页面派生形态（覆盖层 + 有效分 / 覆盖缺口盖章 + 是否按旧定义算的）单一出口 */
export async function deriveForUi(card: Scorecard, registry: Registry): Promise<Scorecard> {
  const derived = deriveItemScores(await applyOverlays(card, registry.defs, registry.profile), registry.defs);
  return { ...derived, outdated: outdatedOf(card, registry) };
}

/** solo 双行消歧谓词：请求的 framework 与卡上记的装配 framework 是否相容。
 *  未消歧（framework 缺省）或存量卡没记 framework（字段上线前现算的）无从判别，
 *  一律放行维持旧行为。getDerivedScorecard 的缓存命中与 adjudicate 读槽共用——两处
 *  必须同一判定，否则 solo 双行下会命中别行现算的卡。 */
export function cardMatchesFramework(meta: Scorecard['meta'] | undefined, framework: string | undefined): boolean {
  return framework == null || meta?.framework == null || meta.framework === framework;
}

/** runId → 派生评分卡；run 不存在时 card 为 null */
export async function getDerivedScorecard(
  runId: string,
  opts: { prisma: PrismaClient; registry?: Registry; store?: ScorecardStore; framework?: string },
): Promise<ScorecardResult> {
  const registry = opts.registry ?? (await loadRegistry());
  const store = opts.store ?? scorecardStore();
  const cached = await store.get({ kind: 'run', id: runId });
  // 旧版本的卡算法不同，不拿来展示，按现行口径重算；现行版本的缓存卡原样返回（是不是按旧定义算的由 deriveForUi 标明）
  // solo run 同一个任务有两行记录（原生 / 捕获），共用同一个缓存键：卡上记的会话类型与本行不符，
  // 说明读到的是另一行的卡，按本行重算。卡上没有记会话类型的旧卡照常使用。
  const got = cached && cached.meta?.scorerVersion === SCORER_VERSION && cached.status !== 'aborted'
    && cardMatchesFramework(cached.meta, opts.framework)
    ? { card: cached, reason: null }
    : await runScorecard(runId, opts.prisma, { store, registry, framework: opts.framework });
  return got.card ? { card: await deriveForUi(got.card, registry), reason: got.reason } : got;
}
