// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Score 评测数据导出（issue #116：数据用于自循环演进 RSI）：一个 run 一个 JSON 文件，两层可回溯——
// ① 分数层：这个 run 的评分卡（workflow-scorecard@3 原样内嵌不重造——总分 / 维度分 /
//   判定 / 原始值 / 逐会话结果 / 证据都在卡里）；
// ② 匹配关系层：维度定义快照（维度 ↔ 子项 ↔ 权重 ↔ 聚合策略，含评分配置与自定义维度——
//   导出即当时生效口径，RSI 侧无需读码即可解释分数）。
// 溯源信息在 source 里：insight / scorer 版本、评分配置、时刻。
// 消费入口同款载荷：页面按钮与 API GET（RSI 管线 curl 直拉），以及命令行 `ctxi score`
// 刚评完直接输出的报告。
// GET 语义 = 读最新缓存卡（没有则现算规则层）——幂等只读；要新卡先 POST scorecard 重算。

import type { PrismaClient } from '@prisma/client';
import { VERSION as INSIGHT_VERSION } from '@/lib/version';
import type { DimensionDefinition } from './schema';
import type { Scorecard } from './types';
import { SCORECARD_SCHEMA } from './types';
import { SCORER_VERSION } from './runner';
import { getDerivedScorecard } from './scorecard-read';
import { loadRegistry, type Registry } from '../registry';

export const SCORE_EXPORT_SCHEMA = 'insight-score-export@2' as const;

export interface ScoreExportRunMeta {
  runId: string;
  name: string | null;
  /** 'solo' 或 manifest kind（如 'workflow'） */
  kind: string;
}

export interface ScoreExportFile {
  schema: typeof SCORE_EXPORT_SCHEMA;
  version: 2;
  generatedAt: string;
  source: {
    insightVersion: string;
    scorerVersion: string;
    scorecardSchema: string;
    /** 生效评分配置快照（null = 默认口径） */
    profile: { id: string; name: string } | null;
  };
  run: ScoreExportRunMeta & { sessionCount: number | null };
  /** 这个 run 的评分卡（页面同款派生形态）；算不出来时为 null 并在 scorecardError 说明 */
  scorecard: Scorecard | null;
  scorecardError?: string;
  /** 生效口径的维度定义快照（定义是数据，可整体序列化） */
  dimensions: DimensionDefinition[];
}

/** 评分导出组装（域服务）：取这个 run 的派生卡；算不出来时带 error，不炸整包 */
export async function buildScoreExport(
  run: ScoreExportRunMeta,
  prisma: PrismaClient,
  opts: { registry?: Registry; framework?: string } = {},
): Promise<ScoreExportFile> {
  const registry = opts.registry ?? (await loadRegistry());
  let scorecard: Scorecard | null = null;
  let scorecardError: string | undefined;
  try {
    const got = await getDerivedScorecard(run.runId, { prisma, registry, framework: opts.framework });
    scorecard = got.card;
    if (!scorecard) scorecardError = got.reason ?? 'scorecard-failed';
  } catch (e) {
    scorecardError = e instanceof Error ? e.message : 'scorecard-failed';
  }
  return scoreExportOf(scorecard, run, registry, scorecardError);
}

/** 一张卡 → 导出文件（报告的组装只在这一处：分数层 + 匹配关系层 + 溯源信息）。
 *  card 传派生形态（页面同款）；算不出卡时传 null 并说明原因 */
export function scoreExportOf(
  card: Scorecard | null,
  run: ScoreExportRunMeta,
  registry: Registry,
  scorecardError?: string,
): ScoreExportFile {
  return {
    schema: SCORE_EXPORT_SCHEMA,
    version: 2,
    generatedAt: new Date().toISOString(),
    source: {
      insightVersion: INSIGHT_VERSION,
      scorerVersion: SCORER_VERSION,
      scorecardSchema: SCORECARD_SCHEMA,
      profile: registry.profile,
    },
    run: { ...run, sessionCount: card?.meta?.sessionCount ?? null },
    scorecard: card,
    scorecardError,
    dimensions: registry.defs,
  };
}
