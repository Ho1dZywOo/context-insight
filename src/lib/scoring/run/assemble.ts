// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分装配器（角色③的 run 版，纯函数）：view-model + 清单索引 + 成员会话
// join 结果 → RunAssembledInput。不碰 DB、不读文件——IO 全在 runner。
// 口径决定：
// - 时间单位毫秒时间戳；会话跨度与时间轴同源（attemptSpanMs），部分之和恒等于整体
// - 成员会话去重到行（同一会话被多个尝试引用只算一次）
// - 节点集合分两份：nodes = 全部实例（算成本），latest = 每节点最新一代（算结果）

import type { RunIndex } from '@/lib/run/reader';
import type { SessionRef } from '@/lib/run/model';
import type { RunViewModel, NodeInstance } from '@/lib/run/view-model';
import { attemptSpanMs, validTs } from '@/lib/run/run-metrics';
import { attributeFailures } from '@/lib/run/failure-attribution';
import { isJudgableSession, outOfScopeWrites, type SessionTexts } from './footprint';
import type { AttemptFacts, NodeFacts, RunAssembledInput, RunTiming, SessionFacts } from './types';

/** 这次会话验收作废：验收会话自己的任务说明划了边界（允许写日志 / 记录文件，
 *  或声明只读），而它写了边界之外的产物——自己改了自己要验收的东西 */
function verifyVoided(verify: SessionFacts | null): boolean {
  return verify !== null && isJudgableSession(verify) && outOfScopeWrites(verify).length > 0;
}

function sessionFactsOf(ref: SessionRef | null | undefined): SessionFacts | null {
  if (!ref) return null;
  return {
    taskId: ref.taskId,
    rowId: ref.rowId,
    turns: ref.turns,
    totalTokens: ref.totalTokens,
    toolCalls: ref.interaction?.toolCalls ?? null,
    userTurns: ref.interaction?.userTurns ?? null,
    questionCalls: ref.interaction?.questionCalls ?? null,
    footprint: ref.footprint ?? null,
    ruleD2: ref.ruleScores?.d2 ?? null,
    violations: ref.ruleScores?.violations ?? 0,
    suspects: ref.ruleScores?.suspects ?? 0,
    startTime: validTs(ref.startTime),
    endTime: validTs(ref.endTime),
  };
}

function attemptFactsOf(a: NodeInstance['attempts'][number]): AttemptFacts {
  const range = attemptRange(a);
  return {
    ordinal: a.ordinal,
    status: a.status,
    start: range.start,
    end: range.end,
    spanMs: attemptSpanMs(a),
    verification: a.verification,
    exec: sessionFactsOf(a.executeMember.session),
    verify: sessionFactsOf(a.verifyMember?.session),
    verifyVoided: verifyVoided(sessionFactsOf(a.verifyMember?.session)),
  };
}

/** 尝试起止时间戳（attemptSpanMs 的两端；无数据 null） */
function attemptRange(a: NodeInstance['attempts'][number]): { start: number | null; end: number | null } {
  const stamps = [a.executeMember, a.verifyMember]
    .flatMap(m => (m?.session ? [validTs(m.session.startTime), validTs(m.session.endTime)] : []))
    .filter((t): t is number => t !== null);
  if (stamps.length === 0) return { start: null, end: null };
  return { start: Math.min(...stamps), end: Math.max(...stamps) };
}

function nodeFactsOf(node: NodeInstance): NodeFacts {
  let totalTokens = 0;
  let failedTokens = 0;
  let verifyTokens = 0;
  let activeMs = 0;
  let failedMs = 0;
  let turns = 0;
  const attribution = attributeFailures(node);
  let falseRejectTokens = 0;
  const attempts = node.attempts.map(attemptFactsOf);
  // 环境类失败（网络 / 依赖缺失）重试原样再跑就过，不是验收判错
  const envFailures = attribution?.kind === 'env';
  for (let i = 0; i < attempts.length; i++) {
    const a = attempts[i]!;
    const next = attempts[i + 1];
    // 重试要么没有执行会话（只重新验收），要么执行会话一个写工具都没调、也没写出可识别的文件
    const fp = next?.exec?.footprint;
    const unchanged = next?.exec === null || (fp != null && fp.writeCalls === 0 && fp.writes.length === 0);
    if (!envFailures && a.status === 'failed' && a.verify !== null && next?.status === 'passed' && unchanged) {
      falseRejectTokens += a.exec?.totalTokens ?? 0;
    }
  }
  const falseReject = falseRejectTokens > 0;
  for (const a of node.attempts) {
    const failed = a.status === 'failed';
    const span = attemptSpanMs(a);
    if (span !== null) {
      activeMs += span;
      if (failed) failedMs += span;
    }
    for (const m of [a.executeMember, a.verifyMember]) {
      const s = m?.session;
      if (!s) continue;
      totalTokens += s.totalTokens;
      turns += s.turns;
      if (failed) failedTokens += s.totalTokens;
      if (m?.role === 'verify') verifyTokens += s.totalTokens;
    }
  }
  return {
    key: node.key,
    nodeId: node.nodeId,
    generation: node.generation,
    taskType: node.taskType,
    status: node.status,
    executionState: node.executionState,
    attempts,
    predecessorKeys: node.predecessorKeys,
    parentKey: node.parentKey,
    runOnFailure: node.runOnFailure,
    totalTokens,
    failedTokens,
    verifyTokens,
    activeMs,
    failedMs,
    turns,
    failure: attribution
      ? { kind: attribution.kind, envCount: attribution.envCount, sameCause: attribution.sameCause !== null }
      : null,
    falseReject,
    falseRejectTokens,
  };
}

/** 最长依赖链（按节点活跃时长加权，跨全部实例）：activeMs 的上界并行度分母 */
function criticalPathMs(nodes: NodeFacts[]): number | null {
  const byKey = new Map(nodes.map(n => [n.key, n]));
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const longest = (n: NodeFacts): number => {
    const hit = memo.get(n.key);
    if (hit !== undefined) return hit;
    visiting.add(n.key);
    let best = 0;
    for (const pk of n.predecessorKeys) {
      const pred = byKey.get(pk);
      // 环或悬空边（清单警告里另有披露）：当作 0，不炸整个装配
      if (!pred || visiting.has(pk)) continue;
      best = Math.max(best, longest(pred));
    }
    visiting.delete(n.key);
    const value = best + n.activeMs;
    memo.set(n.key, value);
    return value;
  };
  let max: number | null = null;
  for (const n of nodes) max = Math.max(max ?? 0, longest(n));
  return max;
}

/** 全部成员会话都不在跑的最长空档（区间并集的补集最大段） */
function maxGapMs(intervals: Array<{ start: number; end: number }>): number | null {
  if (intervals.length === 0) return null;
  const sorted = intervals.filter(i => i.end > i.start).sort((a, b) => a.start - b.start);
  if (sorted.length === 0) return null;
  let gap = 0;
  let cursor = sorted[0]!.end;
  for (const iv of sorted.slice(1)) {
    if (iv.start > cursor) gap = Math.max(gap, iv.start - cursor);
    cursor = Math.max(cursor, iv.end);
  }
  return gap;
}

function timingOf(nodes: NodeFacts[], graphSessions: SessionFacts[]): RunTiming {
  const intervals = graphSessions
    .map(s => ({ start: s.startTime, end: s.endTime }))
    .filter((i): i is { start: number; end: number } => i.start !== null && i.end !== null && i.end >= i.start);
  const wallMs = intervals.length > 0
    ? Math.max(...intervals.map(i => i.end)) - Math.min(...intervals.map(i => i.start))
    : null;
  const activeMs = nodes.reduce((s, n) => s + n.activeMs, 0);
  const cp = criticalPathMs(nodes);
  const byKey = new Map(nodes.map(n => [n.key, n]));
  let handoffWaitMs: number | null = null;
  for (const n of nodes) {
    const starts = n.attempts.map(a => a.start).filter((t): t is number => t !== null);
    if (starts.length === 0) continue;
    const start = Math.min(...starts);
    const predEnds = n.predecessorKeys
      .map(pk => byKey.get(pk))
      .filter((p): p is NodeFacts => p != null)
      .flatMap(p => p.attempts.map(a => a.end))
      .filter((t): t is number => t !== null);
    if (predEnds.length === 0) continue;
    const wait = start - Math.max(...predEnds);
    if (wait > 0) handoffWaitMs = (handoffWaitMs ?? 0) + wait;
  }
  return {
    wallMs,
    activeMs,
    parallelism: wallMs !== null && wallMs > 0 ? activeMs / wallMs : null,
    achievableParallelism: cp !== null && cp > 0 ? activeMs / cp : null,
    criticalPathMs: cp,
    maxGapMs: maxGapMs(intervals),
    handoffWaitMs,
  };
}

/** 没有 graph 定位的成员会话 = 主控 / 独立会话（编排提示词本身住这里） */
function mainSessionsOf(index: RunIndex, lookup: Map<string, SessionRef>): SessionFacts[] {
  const seen = new Set<string>();
  const out: SessionFacts[] = [];
  for (const m of index.sessionMembers) {
    if (m.graph !== null) continue;
    const sid = m.member.sessionId;
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    const facts = sessionFactsOf(lookup.get(sid));
    if (facts) out.push(facts);
  }
  return out;
}

/** 装配 run 评分输入；没有图节点（solo / 无图 run）返回 null——run 级评分不适用 */
export function assembleRunInput(
  vm: RunViewModel,
  index: RunIndex,
  lookup: Map<string, SessionRef>,
  /** 成员会话的原文（attachSessionScores 的返回值）；不给 = 没有可交 LLM 的材料 */
  texts: Map<string, SessionTexts> = new Map(),
): RunAssembledInput | null {
  if (vm.nodes.length === 0) return null;
  const nodes = vm.nodes.map(nodeFactsOf);

  const latest = new Map<string, NodeFacts>();
  for (const n of nodes) {
    const cur = latest.get(n.nodeId);
    if (!cur || n.generation > cur.generation) latest.set(n.nodeId, n);
  }

  // 成员会话去重到行：按 taskId 归并（join 结果同 sid 同对象）
  const sessionById = new Map<string, SessionFacts>();
  const graphSessionIds = new Set<string>();
  for (const n of vm.nodes) {
    for (const a of n.attempts) {
      for (const m of [a.executeMember, a.verifyMember]) {
        const ref = m?.session;
        if (!ref) continue;
        if (m.sessionId) graphSessionIds.add(m.sessionId);
        if (!sessionById.has(ref.taskId)) sessionById.set(ref.taskId, sessionFactsOf(ref)!);
      }
    }
  }
  const graphSessions = [...sessionById.values()];
  // 主控 / 独立会话也进 sessions（纪律与提问是全体成员的口径），图内时长只看图成员
  const mainSessions = mainSessionsOf(index, lookup).filter(s => !sessionById.has(s.taskId ?? ''));
  for (const s of mainSessions) if (s.taskId) sessionById.set(s.taskId, s);
  const sessions = [...sessionById.values()];

  const memberTotal = index.sessionMembers.length;
  const linked = new Set(
    index.sessionMembers
      .map(m => m.member.sessionId)
      .filter((sid): sid is string => typeof sid === 'string' && lookup.has(sid)),
  ).size;

  return {
    runId: vm.runId,
    name: vm.name,
    status: vm.status,
    exportDataComplete: vm.exportDataComplete,
    startedAt: validTs(vm.startedAt),
    finishedAt: validTs(vm.finishedAt),
    nodes,
    latest: [...latest.values()],
    rollbacks: vm.rollbacks.length,
    subgraphCount: Math.max(vm.views.length - 1, 0),
    sessions,
    mainSessions,
    texts: Object.fromEntries(texts),
    timing: timingOf(nodes, graphSessions),
    members: { total: memberTotal, linked },
  };
}
