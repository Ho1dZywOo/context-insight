/**
 * Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
 * This program is free software: you can redistribute it and/or modify it under the terms of
 * CANN Open Software License Agreement Version 2.0 (the "License").
 * Please refer to the License for details. You may not use this file except in compliance with the License.
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
 * See LICENSE in the root of the software repository for the full text of the License.
 */

// 装配 run 卡的评分输入。评分对象 = 主控会话；节点会话折成成员事实。
// 只读两样东西：清单里的成员归属（谁是主控、谁属于节点）和会话自己的轮次与工具调用；
// 不读清单里的节点状态、尝试、验收记录——运行结果只从主控会话读到的状态与它自己的汇报里取。

import type { PrismaClient } from '@prisma/client';
import type { RunIndex } from '@/lib/run/reader';
import type { RunMember } from '@/lib/run/model';
import type { SessionRef } from '@/lib/run/model';
import { assembleInput } from '../core/assembler';
import type { RuleInputs } from '../core/assembler/collect';
import type { ScoreToolCall } from '../core/assembler/types';
import type { RunAssembledInput, RunFacts, RunMemberFacts, RunTotals } from './types';

/** 主控会话：不属于任何节点、且真有轮次的成员会话里轮数最多的那个。
 *  同样不带节点的其余会话是辅助会话（装技能、改配置），不进 run 卡。 */
export function orchestratorOf(index: RunIndex, lookup: Map<string, SessionRef>): RunMember | null {
  const candidates = index.sessionMembers
    .map(m => m.member)
    .filter(m => !m.nodeId && typeof m.sessionId === 'string')
    .map(m => ({ member: m, ref: lookup.get(m.sessionId as string) }))
    .filter((x): x is { member: RunMember; ref: SessionRef } => x.ref != null && x.ref.turns > 0);
  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => b.ref.turns - a.ref.turns)[0].member;
}

function memberFactsOf(member: RunMember, ref: SessionRef | undefined, inputs: Map<string, RuleInputs>): RunMemberFacts | null {
  if (!ref) return null;
  const data = inputs.get(ref.rowId);
  const turns = data?.turns ?? [];
  const toolCalls = data?.toolCalls ?? [];
  return {
    taskId: ref.taskId,
    rowId: ref.rowId,
    nodeId: member.nodeId ?? null,
    name: member.name ?? null,
    turns: turns.length || ref.turns,
    totalTokens: ref.totalTokens,
    llmTimeMs: turns.reduce((s, t) => s + (t.latencyMs || 0), 0),
    toolTimeMs: toolCalls.reduce((s, tc) => s + (tc.durationMs || 0), 0),
    toolCalls: toolCalls.length,
    violations: ref.ruleScores?.violations ?? 0,
    suspects: ref.ruleScores?.suspects ?? 0,
  };
}

export interface AssembleRunInputArgs {
  runId: string;
  name: string | null;
  orchestrator: RunMember;
  index: RunIndex;
  lookup: Map<string, SessionRef>;
  /** 成员会话的规则层原料（attachSessionScores 的产出，按 rowId） */
  memberInputs: Map<string, RuleInputs>;
  prisma: PrismaClient;
}

export async function assembleRunInput(args: AssembleRunInputArgs): Promise<RunAssembledInput | null> {
  const { runId, name, orchestrator, index, lookup, memberInputs, prisma } = args;
  const got = await assembleInput(orchestrator.sessionId as string, prisma);
  if (!got) return null;

  const members: RunMemberFacts[] = [];
  const memberToolCalls: ScoreToolCall[] = [];
  for (const { member } of index.sessionMembers) {
    if (!member.nodeId || typeof member.sessionId !== 'string') continue;
    const ref = lookup.get(member.sessionId);
    const facts = memberFactsOf(member, ref, memberInputs);
    if (!facts) continue;
    members.push(facts);
    const data = memberInputs.get(facts.rowId);
    for (const tc of data?.toolCalls ?? []) {
      memberToolCalls.push({ ...tc, isSubagent: true, agentName: facts.name });
    }
  }

  const main = got.input;
  const totals: RunTotals = members.reduce(
    (acc, m) => ({
      turns: acc.turns + m.turns,
      totalTokens: acc.totalTokens + m.totalTokens,
      llmTimeMs: acc.llmTimeMs + m.llmTimeMs,
      toolTimeMs: acc.toolTimeMs + m.toolTimeMs,
      toolCalls: acc.toolCalls + m.toolCalls,
    }),
    {
      turns: main.turns.length,
      totalTokens: main.measures.totalTokens,
      llmTimeMs: main.measures.llmTimeMs,
      toolTimeMs: main.measures.toolTimeMs,
      toolCalls: main.toolCalls.length,
    },
  );

  const run: RunFacts = {
    runId,
    name,
    orchestratorTaskId: orchestrator.sessionId as string,
    members,
    memberToolCalls,
    totals,
  };
  return { ...main, run };
}
