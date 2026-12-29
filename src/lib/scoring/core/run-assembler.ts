// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 的装配（角色①）：评分对象是整个 run。run 里的每个会话各按会话评分的装配方法
// 装配一遍，再把全部会话的数据合并成一份输入（merged）——评分器在它上面运行一次，
// 得到的就是整个 run 的结果。只有一个会话时，merged 就是那个会话的输入本身。
// 合并时的三条约定：
// 1. 轮次与工具调用按时间排，在整个 run 内重新编号（turnIndex）——「最后一次写入之后
//    有没有验证」这类判断才能跨会话成立；原会话内的序号留在 ownTurnIndex；
// 2. 每条轮次 / 调用 / 用户消息都带来源会话（sessionId），证据据此指回具体会话；
// 3. 发起会话排在第一个。发起会话 = 用户最初的要求所在的会话：优先取没有挂工作流
//    节点、且有轮次的会话里最早开始的那个；都挂了节点就取最早开始的会话。

import type { PrismaClient } from '@prisma/client';
import { readRun, type StoredRun } from '@/lib/run/run-store';
import { effectiveSoloFramework, isSoloRunId, soloTaskIdOf } from '@/lib/run/identity';
import { joinSessionRefs, sessionRefsByTaskIds } from '@/lib/run/session-link';
import { mapBounded } from '@/lib/shared/map-bounded';
import type { SessionRef } from '@/lib/run/model';
import { assembleInput } from './assembler';
import type { BridgeRow } from './assembler/collect';
import type { AssembledInput, ScoreToolCall, ScoreTurn, WorkflowDeclaration, WireSummary } from './assembler/types';
import { buildRunDigest } from './assembler/run-digest';
import { parseDispatchDeclarations } from './assembler/dispatch-decl';

/** 同时装配的会话数上限：每个会话的装配要读轮次、工具调用与抓包文件 */
const ASSEMBLE_CONCURRENCY = 4;

export interface RunSession {
  taskId: string;
  framework: string;
  rowId: string;
  nodeId: string | null;
  name: string | null;
  /** 会话行记录的 agent 版本 */
  version: string | null;
  startedAt: string | null;
  /** 该会话按会话评分的装配方法得到的输入（不变） */
  input: AssembledInput;
  bridges: BridgeRow[];
}

export interface RunInput {
  runId: string;
  /** 发起会话的 taskId（也在 sessions[0]） */
  rootTaskId: string;
  /** 发起会话在第一个，其余按开始时间 */
  sessions: RunSession[];
  /** 全部会话合并后的输入 */
  merged: AssembledInput;
}

export type RunAssembleFailure = 'run-not-found' | 'no-sessions';

export type RunAssembled = { input: RunInput } | { reason: RunAssembleFailure };

interface MemberSeed {
  taskId: string;
  framework: string;
  nodeId: string | null;
  name: string | null;
  startedAt: string | null;
}

const tsOf = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : ms;
};

function startedAtOf(ref: SessionRef | undefined, input: AssembledInput): string | null {
  if (ref?.startTime) return ref.startTime;
  return input.turns.find(t => t.createdAtTsISO ?? t.createdAtISO)?.createdAtTsISO
    ?? input.turns.find(t => t.createdAtTsISO ?? t.createdAtISO)?.createdAtISO
    ?? null;
}

/** 发起会话：没有挂节点、有轮次的会话里最早开始的；都挂了节点就取最早开始的 */
export function rootIndexOf(sessions: Array<{ nodeId: string | null; startedAt: string | null }>): number {
  const time = (i: number): number => tsOf(sessions[i].startedAt) ?? Number.MAX_SAFE_INTEGER;
  const free = sessions.map((s, i) => ({ s, i })).filter(x => x.s.nodeId == null).map(x => x.i);
  const pool = free.length > 0 ? free : sessions.map((_, i) => i);
  return pool.reduce((best, i) => (time(i) < time(best) ? i : best), pool[0]);
}

async function memberSeeds(runId: string, prisma: PrismaClient, preloaded: StoredRun | null | undefined, framework?: string): Promise<{ seeds: MemberSeed[]; stored: StoredRun | null } | null> {
  if (isSoloRunId(runId)) {
    const taskId = soloTaskIdOf(runId)!;
    // runId 里写明了 framework（solo:<taskId>:<framework>）就只装配那一行——同一个
    // taskId 的原生行和抓取行各评各的；旧写法才看 ?framework=
    const refs = await sessionRefsByTaskIds([taskId], prisma, effectiveSoloFramework(runId, framework));
    const ref = refs.get(taskId);
    return ref ? { seeds: [{ taskId, framework: ref.framework, nodeId: null, name: null, startedAt: ref.startTime }], stored: null } : null;
  }  const stored = preloaded !== undefined ? preloaded : readRun(runId);
  if (!stored) return null;
  const lookup = await joinSessionRefs(stored.index, prisma);
  const seeds: MemberSeed[] = [];
  const seen = new Set<string>();
  for (const { member } of stored.index.sessionMembers) {
    const taskId = member.sessionId;
    if (typeof taskId !== 'string' || seen.has(taskId)) continue;
    const ref = lookup.get(taskId);
    if (!ref) continue;
    seen.add(taskId);
    seeds.push({ taskId, framework: ref.framework, nodeId: member.nodeId ?? null, name: member.name ?? null, startedAt: ref.startTime });
  }
  return { seeds, stored };
}

const sessionKey = (taskId: string, turnIndex: number): string => `${taskId}\u0000${turnIndex}`;

function mergeWire(inputs: AssembledInput[]): WireSummary | null {
  const wires = inputs.map(i => i.wire).filter((w): w is WireSummary => w != null);
  if (wires.length === 0) return null;
  const unionByName = <T extends { name: string; approxTokens: number }>(lists: Array<T[] | undefined>): T[] => {
    const byName = new Map<string, T>();
    for (const list of lists) {
      for (const item of list ?? []) {
        const prev = byName.get(item.name);
        if (!prev || item.approxTokens > prev.approxTokens) byName.set(item.name, item);
      }
    }
    return [...byName.values()];
  };
  const sum = (f: (w: WireSummary) => number | undefined): number => wires.reduce((s, w) => s + (f(w) ?? 0), 0);
  return {
    declaredTools: unionByName(wires.map(w => w.declaredTools)),
    availableSkills: unionByName(wires.map(w => w.availableSkills)),
    dupCopyTokens: sum(w => w.dupCopyTokens),
    staleResultTokens: sum(w => w.staleResultTokens),
    requestTokens: sum(w => w.requestTokens),
    memoryTokens: sum(w => w.memoryTokens),
    staleFiles: wires.flatMap(w => w.staleFiles ?? []),
    toolIntervals: wires.flatMap(w => w.toolIntervals ?? []),
  };
}

/** 验收条件与红线：项目说明里有的以项目说明为准，没有的取派发给各任务的任务说明 */
export function declarationOf(context: WorkflowDeclaration | null, dispatchTexts: string[]): WorkflowDeclaration | null {
  const dispatch = parseDispatchDeclarations(dispatchTexts);
  if (!context) {
    return dispatch.acceptance || dispatch.redlines
      ? { acceptance: dispatch.acceptance, redlines: dispatch.redlines, source: 'dispatch' }
      : null;
  }
  const acceptance = context.acceptance ?? dispatch.acceptance;
  const redlines = context.redlines ?? dispatch.redlines;
  return { ...context, acceptance, redlines };
}

/** 全部会话的输入合并成一份（发起会话在第一个） */
export function mergeSessions(runId: string, sessions: RunSession[], rootTaskId: string): AssembledInput {
  // 1. 轮次按时间排序后在整个 run 内统一编号
  const slots = sessions.flatMap(s => s.input.turns.map(t => ({ s, t })));
  slots.sort((a, b) => {
    const ta = tsOf(a.t.createdAtTsISO ?? a.t.createdAtISO);
    const tb = tsOf(b.t.createdAtTsISO ?? b.t.createdAtISO);
    if (ta == null && tb == null) return 0;
    if (ta == null) return 1;
    if (tb == null) return -1;
    return ta - tb;
  });
  const refOf = new Map<string, number>();
  const turns: ScoreTurn[] = slots.map(({ s, t }) => {
    const ref = refOf.size + 1;
    refOf.set(sessionKey(s.taskId, t.turnIndex), ref);
    return { ...t, turnIndex: ref, ownTurnIndex: t.turnIndex, sessionId: s.taskId };
  });
  const refIn = (sessionId: string, turnIndex: number): number => refOf.get(sessionKey(sessionId, turnIndex)) ?? turnIndex;

  // 2. 工具调用跟着所属轮的序号排；轮内保持原顺序。seq 是调用先后的序号（评分器用它
  //    判断「某次写入之后有没有读 / 有没有验证」），合并后按新顺序重新编号
  const toolCalls: ScoreToolCall[] = sessions
    .flatMap(s => s.input.toolCalls.map(tc => ({ ...tc, turnIndex: refIn(s.taskId, tc.turnIndex), ownTurnIndex: tc.turnIndex, sessionId: s.taskId })))
    .sort((a, b) => a.turnIndex - b.turnIndex || a.seq - b.seq)
    .map((tc, i) => ({ ...tc, seq: i }));

  const root = sessions[0];
  const isRoot = (s: RunSession): boolean => s.taskId === rootTaskId;
  const userMessages = sessions.flatMap(s => s.input.userMessages.map((m, i) => ({
    turnIndex: refIn(s.taskId, m.turnIndex),
    text: m.text,
    at: m.at,
    sessionId: s.taskId,
    // 非发起会话的首条用户消息是派发给它的任务说明，不是用户发言
    relay: !isRoot(s) && i === 0,
  })));

  // 合计只认「大多数会话都记了」的量：一半以上的会话没记录（旧库存量行的时长是 0），
  // 加出来的数就不是这个 run 的用量——按没记录处理，子项如实给「无法评判」
  const sumRecorded = (key: 'totalTokens' | 'toolTimeMs' | 'llmTimeMs' | 'inputTokens', applicable: (s: RunSession) => boolean): number => {
    const vals = sessions.filter(applicable).map(s => s.input.measures[key]);
    const recorded = vals.filter(v => v > 0);
    return recorded.length * 2 >= vals.length ? vals.reduce((a, b) => a + b, 0) : 0;
  };
  const measures = {
    totalTokens: sumRecorded('totalTokens', () => true),
    toolTimeMs: sumRecorded('toolTimeMs', s => s.input.toolCalls.length > 0),
    llmTimeMs: sumRecorded('llmTimeMs', s => s.input.turns.length > 0),
    inputTokens: sumRecorded('inputTokens', () => true),
  };

  const merged: AssembledInput = {
    trajectoryDigest: '',
    memoryDigest: root.input.memoryDigest,
    // 有一个会话没记录目录，就说不清哪些文件在工作目录外，整个 run 都不按位置判
    workDirs: sessions.some(s => s.input.workDirs.length === 0)
      ? []
      : [...new Set(sessions.flatMap(s => s.input.workDirs))],
    userMessages,
    toolCalls,
    skillEvents: sessions.flatMap(s => s.input.skillEvents ?? []),
    workflowScope: root.input.workflowScope,
    turns,
    measures,
    taskType: root.input.taskType,
    workflowDecl: declarationOf(root.input.workflowDecl, userMessages.filter(m => m.relay).map(m => m.text)),
    finishReason: root.input.finishReason,
    interrupts: sessions.flatMap(s => s.input.interrupts.map(i => ({ turnIndex: refIn(s.taskId, i.turnIndex) }))),
    wire: mergeWire(sessions.map(s => s.input)),
    redactionEvents: sessions.flatMap(s => s.input.redactionEvents.map(r => ({ ...r, turnIndex: refIn(s.taskId, r.turnIndex) }))),
    executions: sessions.flatMap(s => s.input.executions),
  };
  merged.trajectoryDigest = buildRunDigest(runId, sessions, merged, rootTaskId);
  return merged;
}

/** 装配一个 run 的评分输入：run 不存在 / 没有可评的会话时给出原因。
 *  framework 只对单会话 run 有意义：同一个 taskId 有两行（捕获 / 原生）时限定评哪一行 */
export async function assembleRunInput(
  runId: string,
  prisma: PrismaClient,
  preloaded?: StoredRun | null,
  framework?: string,
): Promise<RunAssembled> {
  const seeded = await memberSeeds(runId, prisma, preloaded, framework);
  if (!seeded) return { reason: 'run-not-found' };
  const assembled = await mapBounded(seeded.seeds, ASSEMBLE_CONCURRENCY, async seed => {
    const got = await assembleInput(seed.taskId, prisma, seed.framework);
    if (!got || got.input.turns.length === 0) return null;
    return {
      taskId: seed.taskId,
      framework: seed.framework,
      rowId: got.raw.session.sessionId,
      nodeId: seed.nodeId,
      name: seed.name,
      version: got.raw.session.version ?? null,
      startedAt: seed.startedAt ?? startedAtOf(undefined, got.input),
      input: got.input,
      bridges: got.raw.bridges,
    } satisfies RunSession;
  });
  const sessions = assembled.filter((s): s is RunSession => s != null);
  if (sessions.length === 0) return { reason: 'no-sessions' };
  const root = sessions[rootIndexOf(sessions)];
  const ordered = [root, ...sessions.filter(s => s !== root)];
  const merged = mergeSessions(runId, ordered, root.taskId);
  return { input: { runId, rootTaskId: root.taskId, sessions: ordered, merged } };
}
