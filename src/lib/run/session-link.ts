// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Run 域 ↔ Session 域 join（design.md §4.4，Run 域唯一触 DB 模块）。
// 弱关联：成员 sessionId → Session.taskId；同 sid 双记录（wire 捕获 vs 原生）
// 必须消歧——bundle 会话全部是原生记录，匹配走 agentFrameworkOf 谓词族，
// 禁止对 framework 裸等值。

import type { PrismaClient } from '@prisma/client';
import type { RunIndex } from './reader';
import type { SessionRef } from './model';
import type { RunViewModel, SessionMemberRef } from './view-model';
import { agentFrameworkOf } from '@/lib/shared/session-format';
import { listRuns, readRun } from './run-store';

/** 反向归属条目（session 详情页徽标数据源）。 */
export interface RunMembership {
  runId: string;
  runName: string | null;
  nodeId: string;
  generation: number;
  attempt: number;
  role: 'execute' | 'verify';
  memberName: string | null;
  kind: 'process' | 'session' | 'workflow';
}

/** 成员 sid → 落库行的批量 join。每 sid 最多返回一条（消歧规则见内注释）。 */
export async function joinSessionRefs(
  index: RunIndex,
  prisma: PrismaClient,
): Promise<Map<string, SessionRef>> {
  return sessionRefsByTaskIds(sessionMemberIds(index), prisma);
}

/** run 的成员会话编号（去重、去掉空值）——join 与成员统计缓存的签名共用 */
export function sessionMemberIds(index: RunIndex): string[] {
  return [
    ...new Set(
      index.sessionMembers
        .map(m => m.member.sessionId)
        .filter((sid): sid is string => typeof sid === 'string' && sid.length > 0),
    ),
  ];
}

/** 按 taskId 集合 join 会话行（run 成员 join / solo 合成共用）。每 sid 最多
 *  返回一条。framework 显式传入时精确命中（同 sid 双行：proxy + native）；没有
 *  传入时按默认规则选一行——规则只有一份，见 pickDefaultRow。 */
export async function sessionRefsByTaskIds(
  sids: string[],
  prisma: PrismaClient,
  framework?: string,
): Promise<Map<string, SessionRef>> {
  const result = new Map<string, SessionRef>();
  if (sids.length === 0) return result;

  const rows = await prisma.session.findMany({
    where: framework != null ? { taskId: { in: sids }, framework } : { taskId: { in: sids } },
    select: {
      id: true, taskId: true, framework: true, label: true,
      startTime: true, endTime: true, totalTokens: true, totalLatencyMs: true,
      totalCacheReadTokens: true, model: true, totalCost: true, version: true,
      sourcePath: true,
    },
    orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
  });

  // turns 计数 + 上下文峰值水位（turn 级 contextWindowPct 的最大值，导入时已
  //  按 inputTokens÷窗口上限 计算并单调化）：Turn 外键是 Session.id（cuid），
  //  按 rowId 一次 groupBy 拿齐
  const turnsByRow = new Map<string, number>();
  const contextPeakByRow = new Map<string, number | null>();
  if (rows.length > 0) {
    const turnGroups = await prisma.turn.groupBy({
      by: ['sessionId'],
      where: { sessionId: { in: rows.map(r => r.id) } },
      _count: { _all: true },
      _max: { contextWindowPct: true },
    });
    for (const g of turnGroups) {
      turnsByRow.set(g.sessionId, g._count._all);
      contextPeakByRow.set(g.sessionId, g._max.contextWindowPct);
    }
  }

  const byTaskId = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byTaskId.get(row.taskId) ?? [];
    list.push(row);
    byTaskId.set(row.taskId, list);
  }

  for (const sid of sids) {
    const candidates = byTaskId.get(sid);
    if (!candidates || candidates.length === 0) continue;
    const chosen = pickDefaultRow(candidates, turnsByRow);
    result.set(sid, {
      taskId: sid,
      framework: chosen.framework,
      rowId: chosen.id,
      turns: turnsByRow.get(chosen.id) ?? 0,
      totalTokens: Number(chosen.totalTokens),
      durationMs: chosen.endTime
        ? chosen.endTime.getTime() - chosen.startTime.getTime()
        : null,
      label: chosen.label,
      startTime: chosen.startTime ? chosen.startTime.toISOString() : null,
      endTime: chosen.endTime ? chosen.endTime.toISOString() : null,
      cacheReadTokens: Number(chosen.totalCacheReadTokens),
      contextPeakPct: contextPeakByRow.get(chosen.id) ?? null,
      model: chosen.model,
      totalCost: chosen.totalCost,
      version: chosen.version,
      totalLatencyMs: Number(chosen.totalLatencyMs),
      sourcePath: chosen.sourcePath,
    });
  }
  return result;
}

type SessionRowLite = { id: string; framework: string; startTime: Date };

/** 同一个 taskId 有多行、调用方没有指定 framework 时选哪一行。规则只有这一份
 *  （bundle 成员 join 与 solo run 共用），不依赖数据库返回顺序：
 *  ① 原生行优先（agentFrameworkOf 剥 -proxy 后缀后等于原值 = 不是抓取记录；
 *     同一会话的原生记录比 cpx 抓取记录信息全）；
 *  ② 仍有并列时有轮次的行优先；
 *  ③ 仍有并列取开始时间最早的，再按行 id 升序（查询已按这个顺序排好）。 */
function pickDefaultRow<T extends SessionRowLite>(
  candidates: readonly T[],
  turnsByRow: Map<string, number>,
): T {
  const native = candidates.filter(r => agentFrameworkOf(r.framework) === r.framework);
  const pool = native.length > 0 ? native : candidates;
  const withTurns = pool.filter(r => (turnsByRow.get(r.id) ?? 0) > 0);
  return (withTurns.length > 0 ? withTurns : pool)[0];
}

/** 一次按 taskId 取行的结果说明：调用方有没有把行定死 */
export interface SessionRowSelection {
  /** true = 调用方给了 framework，按 taskId + framework 精确命中；
   *  false = 只给了 taskId，这一行是按默认规则（pickDefaultRow）选出来的 */
  pinned: boolean;
  /** 这个 taskId 在库里的全部 framework（升序）。pinned 时只有命中的这一行 */
  candidates: string[];
}

export interface SessionRowChoice {
  ref: SessionRef;
  selection: SessionRowSelection;
}

/** 会话身份（taskId，可选的 framework）→ 落库行。只给 taskId 时走默认规则，
 *  并在 selection 里说明这是默认选的、同 taskId 还有哪些行。查无此行返回 null。 */
export async function resolveSessionRow(
  taskId: string,
  prisma: PrismaClient,
  framework?: string | null,
): Promise<SessionRowChoice | null> {
  const explicit = framework ?? undefined;
  const lookup = await sessionRefsByTaskIds([taskId], prisma, explicit);
  const ref = lookup.get(taskId);
  if (!ref) return null;
  if (explicit != null) {
    return { ref, selection: { pinned: true, candidates: [ref.framework] } };
  }
  const rows = await prisma.session.findMany({
    where: { taskId },
    select: { framework: true },
    orderBy: { framework: 'asc' },
  });
  return {
    ref,
    selection: { pinned: rows.length <= 1, candidates: rows.map(r => r.framework) },
  };
}

/** 把 join 结果注入 view-model 的成员引用（API 层组装，view-model 保持纯函数）。 */
export function attachSessionRefs(
  vm: RunViewModel,
  lookup: Map<string, SessionRef>,
): void {
  const attach = (ref: SessionMemberRef): void => {
    ref.session = ref.sessionId ? lookup.get(ref.sessionId) ?? null : null;
  };
  for (const node of vm.nodes) {
    for (const attempt of node.attempts) {
      attach(attempt.executeMember);
      if (attempt.verifyMember) attach(attempt.verifyMember);
    }
    for (const pending of node.pendingMembers) attach(pending);
  }
}

/** 反向归属：扫描 runs/ 全部 manifest，找出引用该 sid 的成员（五键还原）。
 * 只读 manifest 不触 DB；run 量级小，扫描代价可忽略。 */
export function findRunMemberships(
  taskId: string,
  opts?: { root?: string },
): RunMembership[] {
  const memberships: RunMembership[] = [];
  const { runs } = listRuns(opts?.root);
  for (const item of runs) {
    const stored = readRun(item.runId, opts?.root);
    if (!stored) continue;
    for (const m of stored.index.members) {
      if (m.member.sessionId !== taskId) continue;
      memberships.push({
        runId: item.runId,
        runName: stored.manifest.name ?? null,
        nodeId: m.graph?.nodeId ?? m.member.id,
        generation: m.graph?.generation ?? 0,
        attempt: m.graph?.attempt ?? 0,
        role: m.graph?.role ?? 'execute',
        memberName: m.member.name ?? null,
        kind: m.member.kind,
      });
    }
  }
  return memberships;
}
