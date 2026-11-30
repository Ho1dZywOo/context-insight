// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Version 2.0 (the "License").
// You should refer to the License for the details.
// You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// run 域会话归属（design 补充决策）——"哪些会话行归 run 所有"的唯一解释点。
//
// 归属事实源：各 run 目录 import.json sidecar 的 ownedSessions，精确到
// (taskId, framework) 对。bundle 导入时只收编 sourcePath 落在包内的行，
// 用户自有会话（导入前已存在、sourcePath 在包外）不在其中。
//
// 归属的两个用途，共用同一条解析链（sidecar 对 → 库内行 id）：
//   ① Sessions 域隔离：owned 行不进首页计数 / 聚合 / 列表
//   ② run 删除级联：清掉 owned 行（含子行）
//
// 规模约束：owned 行数 = 全部 run 成员总数（上千是常态）。把行 id 作为字面量
// 进查询必须走 prisma-list-limit 的分片否定过滤——单条 NOT IN 过千即 P2029。
// 本模块是该规则在会话隔离上的唯一落点，消费方只拿 where 片段并入查询，
// 不自行拼 NOT IN。

import fs from 'node:fs';
import path from 'node:path';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { RunImportMeta } from './run-store';
import { cascadeDeleteSessionRows } from '@/lib/ingest/session-cascade';
import { notInWhere } from '@/lib/prisma-list-limit';

export interface RunOwnedSessionRow {
  sid: string;
  framework: string | null;
}

/** Sessions 域隔离结果：rowIds 供诊断 / 断言，查询一律用 where。 */
export interface SessionIsolation {
  readonly size: number;
  readonly rowIds: readonly string[];
  /** 可直接作为 Session 查询的 where，或并入 AND 条件列表 */
  readonly where: Prisma.SessionWhereInput;
}

function ownedKey(sid: string, framework: string | null): string {
  return `${sid}\u0000${framework ?? ''}`;
}

/** 全部 run 声明的 owned 会话对（扫描各 run 目录的 import.json；坏目录跳过）。 */
export function runOwnedSessionRows(root: string): RunOwnedSessionRow[] {
  if (!fs.existsSync(root)) return [];
  const out: RunOwnedSessionRow[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sidecar = path.join(root, entry.name, 'import.json');
    try {
      const meta = JSON.parse(fs.readFileSync(sidecar, 'utf-8')) as RunImportMeta;
      for (const row of meta?.data?.ownedSessions ?? []) {
        if (row && typeof row.sid === 'string') {
          out.push({ sid: row.sid, framework: typeof row.framework === 'string' ? row.framework : null });
        }
      }
    } catch {
      // 坏 sidecar 不阻断隔离计算（与 listRuns 的降级口径一致）
    }
  }
  return out;
}

/** owned 对 → 库内行 id（隔离排除集与删除级联同一解析）。
 *  先按 taskId 正向 IN 取候选（正向列表 Prisma 可自动分片，不受规模限制），
 *  再按 (taskId, framework) 精确对过滤：同 sid 的用户自有行（不同 framework）
 *  不会被误判为 owned。 */
export async function ownedSessionRowIds(
  prisma: PrismaClient,
  owned: readonly RunOwnedSessionRow[],
): Promise<string[]> {
  if (owned.length === 0) return [];
  const ownedKeys = new Set(owned.map(o => ownedKey(o.sid, o.framework)));
  const sids = [...new Set(owned.map(o => o.sid))];
  const rows = await prisma.session.findMany({
    where: { taskId: { in: sids } },
    select: { id: true, taskId: true, framework: true },
  });
  return rows.filter(r => ownedKeys.has(ownedKey(r.taskId, r.framework))).map(r => r.id);
}

/** Sessions 域隔离集：全部 run 的 owned 行。无 run（或 run 无 owned 行）返回
 *  null —— 调用方按"无附加条件"处理，零参数开销。 */
export async function resolveSessionIsolation(
  prisma: PrismaClient,
  root: string,
): Promise<SessionIsolation | null> {
  const rowIds = await ownedSessionRowIds(prisma, runOwnedSessionRows(root));
  const where = notInWhere(rowIds, 'id');
  if (!where) return null;
  return { size: rowIds.length, rowIds, where };
}

/** run 删除级联：清理由该 run 导入的会话行（owned 对精确匹配，含子行）。 */
export async function deleteOwnedSessionRows(
  prisma: PrismaClient,
  owned: readonly RunOwnedSessionRow[],
): Promise<number> {
  return cascadeDeleteSessionRows(prisma, await ownedSessionRowIds(prisma, owned));
}
