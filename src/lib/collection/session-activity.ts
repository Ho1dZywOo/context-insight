// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the LICENSE in the root of the software repository for
// the full text of the License.

// 资产列表里每个会话的活跃时间（LLM 推理时间、活跃 / 墙钟拆分）。
//
// 这两个数要把会话的全部轮次读出来才能算。库里有几万轮的大会话，第一页里有一个
// 就要多花几百毫秒，而每次打开首页、翻页都会重算。轮次只在导入、刷新会话时变化，
// 变化时会话行的 updatedAt 一定跟着更新，所以按「会话行 + updatedAt」把算好的结果
// 留着，没有变化就直接用。
//
// 结果只放在内存里，服务重启后清空。启动时 warmSessionActivity 在后台把最新的一批
// 会话先算好，之后打开首页就不用现算。

import type { PrismaClient } from '@prisma/client';
import { sharedState } from '@/lib/shared-state';
import { getActiveSplitMap, type SessionActiveEntry } from '@/lib/active-time-map';
import { getLlmActiveMsMap } from '@/lib/llm-active-map';

export interface ActivityRow {
  id: string;
  updatedAt: Date;
  startTime: Date;
  endTime: Date | null;
  version: string | null;
}

export interface SessionActivity {
  llmActiveMs: number | null;
  active: SessionActiveEntry | null;
}

interface CacheEntry {
  signature: string;
  value: SessionActivity;
}

/** 留在内存里的会话数上限；超过后整体清空，下一批请求重新算 */
const CACHE_MAX = 20_000;

// 放在进程级，所有路由共用（见 shared-state）
const cache = sharedState('session-activity', () => new Map<string, CacheEntry>());

function signatureOf(row: ActivityRow): string {
  return [
    row.updatedAt.getTime(),
    row.startTime.getTime(),
    row.endTime ? row.endTime.getTime() : '',
    row.version ?? '',
  ].join('|');
}

/** 一批会话的活跃时间：算过的直接给，没算过的（或轮次变过的）现算 */
export async function sessionActivity(rows: ActivityRow[]): Promise<Map<string, SessionActivity>> {
  const result = new Map<string, SessionActivity>();
  const missing: ActivityRow[] = [];
  for (const row of rows) {
    const hit = cache.get(row.id);
    if (hit && hit.signature === signatureOf(row)) {
      result.set(row.id, hit.value);
    } else {
      missing.push(row);
    }
  }
  if (missing.length === 0) return result;

  const [llmActive, activeSplit] = await Promise.all([
    getLlmActiveMsMap(missing.map(r => r.id)),
    getActiveSplitMap(missing),
  ]);
  if (cache.size + missing.length > CACHE_MAX) cache.clear();
  for (const row of missing) {
    const value: SessionActivity = {
      llmActiveMs: llmActive.get(row.id) ?? null,
      active: activeSplit.get(row.id) ?? null,
    };
    cache.set(row.id, { signature: signatureOf(row), value });
    result.set(row.id, value);
  }
  return result;
}

/** 测试用：清空缓存 */
export function resetSessionActivityCache(): void {
  cache.clear();
}

/** 启动后把最新的会话先算好，分批进行，每批之后让出事件循环，不挡住页面请求 */
export async function warmSessionActivity(prisma: PrismaClient): Promise<{ warmed: number }> {
  const rows = await prisma.session.findMany({
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { id: true, updatedAt: true, startTime: true, endTime: true, version: true },
  });
  let warmed = 0;
  for (let i = 0; i < rows.length; i += 20) {
    warmed += (await sessionActivity(rows.slice(i, i + 20))).size;
    await new Promise(resolve => setImmediate(resolve));
  }
  return { warmed };
}
