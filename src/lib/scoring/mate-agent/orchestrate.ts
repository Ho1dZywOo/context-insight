// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Mode A 编排：服务端起独立 agent 进程，每维一个，并发池内并行，再合并成整卡材料。
// 维度清单自适应评分配置：传入注册表 defs 时按「有 LLM 子项的维度」派（D4 /
// 整维取消的不派；D7 用户维度照派），缺省回落内置五维。

import type { PrismaClient } from '@prisma/client';
import { MATE_DIMENSIONS, runMateAgentDimension, mateDimensionsOf, llmItemsOf, dimensionLabel, type MateAgentRunOptions } from './runner';
import type { MateAgentParsed, MateAgentItem } from './coerce';
import type { ReviewErrorKind } from '../core/review-error';

export interface OrchestrateProgress {
  done: number;
  total: number;
  current: string;
}

export interface OrchestrateResult {
  parsed: MateAgentParsed;
  totalMs: number;
  /** 各维解析失败信息（维度 -> 失败原因） */
  failures: Record<string, string>;
  /** 各维度失败的归因（与 failures 是同一批维度）：连不上、被拒绝、回答格式不合要求、评分程序出错 */
  failureKinds: Record<string, ReviewErrorKind>;
}

/**
 * 慢维优先启动顺序（值越小越先）：要读工具调用/产物文件、或数数型判定的维度
 * 更耗时——正确性 D3（读产物+check 输出）最慢，其次完成度 D1、可信 D2；冗余 D5/
 * 效率 D4（summary 预计算）与自主性 D6（仅用户消息）最快。worker 池用 cursor
 * 抢占——任一维完成，空出的 slot 立刻拉下一个维，无需等整波。
 */
const DIM_START_ORDER: Record<string, number> = { D3: 0, D1: 1, D2: 2, D5: 3, D6: 4 };

/**
 * 同时评审的维度数（不另外指定时的默认值）。每个维度的进程绝大部分时间在等模型
 * 回复，彼此不抢本机资源，所以默认让内置的五个维度一起跑：整次评审的用时约等于
 * 最慢的那个维度，而不是几个维度先后相加。
 */
export const MATE_DIMENSION_CONCURRENCY = 5;

export async function runMateAgentOrchestrated(
  taskId: string,
  prisma: PrismaClient,
  opts: MateAgentRunOptions & { concurrency?: number },
  onProgress?: (p: OrchestrateProgress) => void,
): Promise<OrchestrateResult> {
  const dims = (opts.defs ? mateDimensionsOf(opts.defs) : [...MATE_DIMENSIONS])
    .sort((a, b) => (DIM_START_ORDER[a] ?? 9) - (DIM_START_ORDER[b] ?? 9));
  const results = new Map<string, MateAgentItem[] | null>();
  const failures: Record<string, string> = {};
  const failureKinds: Record<string, ReviewErrorKind> = {};
  let cursor = 0;
  let done = 0;
  const t0 = Date.now();
  // 额度用完、CLI 不可用这类失败，后面的维度跑下去也一样：记下原因，剩下的维度不再起进程
  let fatalReason: string | null = null;
  let fatalKind: ReviewErrorKind = 'internal';

  const worker = async () => {
    for (;;) {
      const idx = cursor++;
      if (idx >= dims.length) return;
      const dim = dims[idx];
      let items: MateAgentItem[] | null = null;
      if (fatalReason) {
        failures[dim] = fatalReason;
        failureKinds[dim] = fatalKind;
        results.set(dim, null);
        done++;
        onProgress?.({ done, total: dims.length, current: `${dim} ${dimensionLabel(opts.defs, dim)}` });
        continue;
      }
      try {
        const r = await runMateAgentDimension(taskId, prisma, dim, opts, opts.defs ? llmItemsOf(opts.defs, dim) : []);
        items = r.items;
        if (r.parseError) {
          failures[dim] = r.parseError;
          failureKinds[dim] = r.errorKind ?? 'internal';
        }
        if (r.nonRetryable && items == null) {
          fatalReason = r.parseError ?? 'CLI 不可用';
          fatalKind = r.errorKind ?? 'internal';
        }
      } catch (err) {
        items = null;
        failures[dim] = err instanceof Error ? err.message : '运行失败';
        failureKinds[dim] = 'internal';
      }
      results.set(dim, items);
      done++;
      onProgress?.({ done, total: dims.length, current: `${dim} ${dimensionLabel(opts.defs, dim)}` });
    }
  };

  const concurrency = Math.max(1, Math.min(opts.concurrency ?? MATE_DIMENSION_CONCURRENCY, dims.length));
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const parsed: MateAgentParsed = {
    summary: '',
    dimensions: dims.map(dim => ({ dimensionId: dim, items: results.get(dim) ?? [] })),
  };
  return { parsed, totalMs: Date.now() - t0, failures, failureKinds };
}