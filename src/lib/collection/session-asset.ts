// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 会话资产描述符（design: docs/design/unified-workbench/design.md §2）。
// Session 域读侧单点：run 会话隔离闸（excludedSessionIds）在此生效——
// SSR 首屏与 /api/observe/data 共用，修复此前翻页/搜索路由未隔离的缺口。

import type { PrismaClient } from '@prisma/client';
import { excludedSessionIds } from '@/lib/run/session-scope';
import { runsRoot } from '@/lib/run/run-store';
import { getLlmActiveMsMap } from '@/lib/llm-active-map';
import { getActiveSplitMap } from '@/lib/active-time-map';
import { sessionDurationMs } from '@/lib/session-duration';
import { countToolCallErrors, TOOL_CALL_ERROR_QUERY_OR } from '@/lib/tool-call-errors';
import type { SessionAssetItem } from './types';

export interface SessionRow {
  id: string;
  taskId: string;
  query: string | null;
  framework: string | null;
  version: string | null;
  startTime: Date;
  endTime: Date | null;
  totalTokens: number;
  totalCost: number;
  totalLatencyMs: number;
  totalToolCallCount: number;
  totalSkillLoadCount: number;
  totalSubagentCount: number;
  model: string | null;
  user: string | null;
  sourcePath: string | null;
  createdAt: Date;
}

const SESSION_SELECT = {
  id: true,
  taskId: true,
  query: true,
  framework: true,
  version: true,
  startTime: true,
  endTime: true,
  totalTokens: true,
  totalCost: true,
  totalLatencyMs: true,
  totalToolCallCount: true,
  totalSkillLoadCount: true,
  totalSubagentCount: true,
  model: true,
  user: true,
  sourcePath: true,
  createdAt: true,
} as const;

export interface SessionFilter {
  q?: string;
  user?: string;
  isSubagent?: string;
}

/** run 域会话隔离闸：bundle 导入的成员行不进统一列表。空 run 集 = 零开销短路。 */
export async function buildSessionScope(prisma: PrismaClient, root?: string): Promise<SessionScope | null> {
  const excluded = await excludedSessionIds(prisma, root ?? runsRoot());
  return buildExclusionScope(excluded);
}

/** 单个 NOT IN 分片的参数数。SQLite 单条语句绑定参数有上限，Prisma 对 IN 会自动
 *  分片，但 NOT IN 是否定过滤无法分片——run 成员上千时整条查询抛 P2029。
 *  这里手工分片：AND(分片 NOT IN) ≡ NOT IN(并集)，每片留足余量 */
export const NOT_IN_CHUNK_SIZE = 500;

export type SessionScope = { AND: { id: { notIn: string[] } }[] };

export function buildExclusionScope(excludedIds: string[]): SessionScope | null {
  const chunks: { id: { notIn: string[] } }[] = [];
  for (let i = 0; i < excludedIds.length; i += NOT_IN_CHUNK_SIZE) {
    chunks.push({ id: { notIn: excludedIds.slice(i, i + NOT_IN_CHUNK_SIZE) } });
  }
  return chunks.length > 0 ? { AND: chunks } : null;
}

function buildWhere(filter: SessionFilter, scope: SessionScope | null) {
  const conditions: Record<string, unknown>[] = [];
  if (scope) conditions.push(scope);
  if (filter.user) conditions.push({ user: filter.user });
  if (filter.isSubagent) conditions.push({ executions: { some: { isSubagent: filter.isSubagent === 'true' } } });
  const q = filter.q?.trim();
  if (q) conditions.push({ OR: [{ taskId: { contains: q } }, { query: { contains: q } }, { label: { contains: q } }] });
  return conditions.length > 0 ? { AND: conditions } : {};
}

export async function listSessionRows(
  prisma: PrismaClient,
  filter: SessionFilter & { take?: number; skip?: number },
  scope: SessionScope | null,
): Promise<SessionRow[]> {
  // roll-up 列已升 BigInt（Prisma 读出 bigint）——SessionRow 是 API/导出侧
  // 契约（number），在此边界统一转换（值域 < 2^53，无损）
  const rows = await prisma.session.findMany({
    where: buildWhere(filter, scope),
    orderBy: { createdAt: 'desc' },
    ...(filter.skip != null ? { skip: filter.skip } : {}),
    ...(filter.take != null ? { take: filter.take } : {}),
    select: SESSION_SELECT,
  });
  return rows.map(r => ({
    ...r,
    totalTokens: Number(r.totalTokens),
    totalLatencyMs: Number(r.totalLatencyMs),
  }));
}

export async function countSessions(
  prisma: PrismaClient,
  filter: SessionFilter,
  scope: SessionScope | null,
): Promise<number> {
  return prisma.session.count({ where: buildWhere(filter, scope) });
}

/** 指标卡口径：计数/Σtokens/Σcost/Σ时长 带隔离；时长墙钟（endTime 缺失回落 latency） */
export async function sessionAggregates(
  prisma: PrismaClient,
  scope: SessionScope | null,
): Promise<{ count: number; totalTokens: number; totalCost: number; totalDurationMs: number }> {
  const count = await prisma.session.count(scope ? { where: scope } : undefined);
  const aggregates = await prisma.session.aggregate({
    ...(scope ? { where: scope } : {}),
    _sum: { totalTokens: true, totalCost: true },
  });
  const wallRows = await prisma.session.findMany({
    ...(scope ? { where: scope } : {}),
    select: { startTime: true, endTime: true, totalLatencyMs: true },
  });
  const totalDurationMs = wallRows.reduce(
    (sum, s) => sum + sessionDurationMs(s.startTime, s.endTime, Number(s.totalLatencyMs)), 0,
  );
  return {
    count,
    totalTokens: Number(aggregates._sum.totalTokens ?? 0),
    totalCost: aggregates._sum.totalCost ?? 0,
    totalDurationMs,
  };
}

/** 行级富化（仅对最终切片批量计算，避免整页全量算活跃窗口）：
 *  llmActive = LLM 推理时间；activeSplit = 活跃/墙钟拆分 */
export async function enrichSessionItems(
  prisma: PrismaClient,
  rows: SessionRow[],
): Promise<SessionAssetItem[]> {
  const [llmActive, activeSplit] = await Promise.all([
    getLlmActiveMsMap(rows.map(r => r.id)),
    getActiveSplitMap(rows),
  ]);
  return rows.map(s => ({
    kind: 'session' as const,
    key: `session:${s.id}`,
    sessionId: s.id,
    taskId: s.taskId,
    query: s.query,
    framework: s.framework,
    version: s.version,
    startTime: s.startTime.toISOString(),
    endTime: s.endTime ? s.endTime.toISOString() : null,
    importedAt: s.createdAt.toISOString(),
    totalTokens: s.totalTokens,
    totalCost: s.totalCost,
    totalLatencyMs: s.totalLatencyMs,
    llmActiveMs: llmActive.get(s.id) ?? null,
    activeMs: activeSplit.get(s.id)?.activeMs ?? null,
    wallMs: activeSplit.get(s.id)?.wallMs ?? null,
    totalToolCallCount: s.totalToolCallCount,
    totalSkillLoadCount: s.totalSkillLoadCount,
    totalSubagentCount: s.totalSubagentCount,
    model: s.model,
    user: s.user,
    sourcePath: s.sourcePath,
  }));
}

/** Errors 指标卡：当前页会话的工具调用/技能失败计数（页级口径，维持原语义） */
export async function pageSessionErrorTotal(prisma: PrismaClient, rowIds: string[]): Promise<number> {
  if (rowIds.length === 0) return 0;
  const errorToolCalls = await prisma.toolCall.findMany({
    where: {
      turn: { sessionId: { in: rowIds } },
      OR: TOOL_CALL_ERROR_QUERY_OR,
    },
    select: {
      id: true,
      toolName: true,
      resultJson: true,
      state: true,
      errorType: true,
      errorMessage: true,
      turn: { select: { sessionId: true, turnIndex: true } },
    },
  });
  const errorSkillEvents = await prisma.skillEvent.findMany({
    where: {
      turn: { sessionId: { in: rowIds } },
      success: false,
      errorMessage: { not: null },
    },
    select: {
      skillName: true,
      eventType: true,
      success: true,
      errorMessage: true,
      turn: { select: { sessionId: true, turnIndex: true } },
    },
  });
  const errorCounts = countToolCallErrors(errorToolCalls, errorSkillEvents);
  return rowIds.reduce((sum, sid) => sum + (errorCounts.get(sid)?.count ?? 0), 0);
}
