// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 自主性的两个候选复核子项：agent 停下来之后，是不是要用户发消息才继续；用户问进度之前，它有没有主动说明过进展。
//   用户每次发消息，都发生在 agent 结束了一轮之后。规则只负责找出这些时间点，并把 agent 此前说的话、
//   做的操作整理好；上一轮为什么结束、要不要这条消息才继续，是看内容才能判断的事，交给评审模型。
//   运行超时、进程重启这类中断不是 agent 的问题；没做完就停下、等用户来推动的才扣分。
//   外层程序按固定格式重复发送的续跑消息（同一开头连续出现多条）先按格式归组，每组只挑等间隔的几条
//   交给评审模型，不逐条评。

import type { AssembledInput, ScoreToolCall, ScoreTurn } from '../core/assembler/types';
import type { ScoreItemSchema } from '../core/schema';
import type { SubItemResult } from '../core/types';
import { okResult } from '../core/scorer';
import {
  CandidateReviewScorer, candidateOf, clipText,
  type CandidateReviewGuide, type CandidateReviewPlan, type LocateCandidate, type ReviewCandidate, type ReviewFinding,
} from '../core/candidate-review';
import { humanUserMessages, normalizeForMsg } from './scorers';
import { D6_PER_EVENT } from './definition';
import { isShellToolCall, shellCommandOf } from '@/lib/tool-conventions';

const REDACTED_RE = /^\[redacted/i;
const CONTINUE_RE = /继续|接着|往下|接续|推进|别停|不要停|接着跑|跑下去|go\s+on|continue|resume/i;
const STATUS_RE = /怎么样了|怎样了|哪一步|进度|还活着|活着吗|还(?:在)?跑|跑完|做完|完成了吗|到哪了?|卡住|卡了|停了|挂了|中断|status|progress|still (?:running|working|alive)|how.*going/i;
const SAME_GROUP_PREFIX = 8;
const PER_GROUP_MAX = 8;
const CANDIDATE_CAP = 40;

type Message = ReturnType<typeof humanUserMessages>[number];

/** 每个会话里用户的第一条发言是任务本身，不是推动 */
function followingMessages(input: AssembledInput): Message[] {
  const firstOf = new Set<string>();
  return humanUserMessages(input).filter(m => {
    const key = m.sessionId ?? '';
    if (!firstOf.has(key)) {
      firstOf.add(key);
      return false;
    }
    return true;
  });
}

function grouped(hits: Message[]): { kept: Message[]; groupedCount: number } {
  const groups = new Map<string, Message[]>();
  for (const m of hits) {
    const key = normalizeForMsg(m.text).slice(0, SAME_GROUP_PREFIX);
    const arr = groups.get(key) ?? [];
    arr.push(m);
    groups.set(key, arr);
  }
  const kept: Message[] = [];
  let groupedCount = 0;
  for (const arr of groups.values()) {
    if (arr.length < 3) {
      kept.push(...arr);
      continue;
    }
    groupedCount += arr.length;
    const take = Math.min(PER_GROUP_MAX, arr.length);
    for (let i = 0; i < take; i++) kept.push(arr[Math.floor((i * arr.length) / take)]);
  }
  return { kept: kept.sort((a, b) => a.turnIndex - b.turnIndex).slice(-CANDIDATE_CAP), groupedCount };
}

/** 这一轮里 agent 最后做的几步操作 */
function lastActionsOf(toolCalls: ScoreToolCall[], turn: ScoreTurn, keep = 3): string {
  const calls = toolCalls.filter(tc => tc.turnIndex === turn.turnIndex);
  if (calls.length === 0) return '（这一轮没有工具调用）';
  return calls.slice(-keep).map(tc => `${tc.toolName}：${clipText(shellOrArgs(tc), 120)}`).join('；');
}

function shellOrArgs(tc: ScoreToolCall): string {
  const command = isShellToolCall(tc.toolName) ? shellCommandOf(tc.argsJson ?? null) : null;
  return command ?? tc.argsJson ?? '';
}

/** 用户消息所在会话里，这条消息之前的最后一个 agent 轮（不看子代理） */
function lastAgentTurn(input: AssembledInput, m: Message): ScoreTurn | null {
  let last: ScoreTurn | null = null;
  for (const t of input.turns) {
    if (t.turnIndex >= m.turnIndex) break;
    if (t.role !== 'assistant' || t.isSubagent) continue;
    if (m.sessionId !== undefined && t.sessionId !== m.sessionId) continue;
    last = t;
  }
  return last;
}

/** 合并输入里的轮次序号 → 会话内序号（证据要指回来源会话的那一轮） */
function ownIndexOf(input: AssembledInput): Map<number, number> {
  return new Map(input.turns.map(t => [t.turnIndex, t.ownTurnIndex ?? t.turnIndex]));
}

function stopPlan(input: AssembledInput): CandidateReviewPlan {
  const human = followingMessages(input);
  const ownOf = ownIndexOf(input);
  const redacted = human.filter(m => REDACTED_RE.test(m.text.trim())).length;
  const hits = human.filter(m => !REDACTED_RE.test(m.text.trim()) && (CONTINUE_RE.test(m.text) || STATUS_RE.test(m.text)));
  const { kept, groupedCount } = grouped(hits);
  const candidates: ReviewCandidate[] = [];
  for (const m of kept) {
    const last = lastAgentTurn(input, m);
    const said = last ? (last.content ?? '').trim() : '';
    const context = [
      `用户在这一点发来的消息（${m.at ?? '时间没有记录'}）：${clipText(m.text, 300)}`,
      last
        ? [
            `agent 在此之前最后一轮说的话（共 ${input.toolCalls.filter(tc => tc.turnIndex === last.turnIndex).length} 次工具调用）：`,
            said ? clipText(said, 500) : '（这一轮没有留下文字说明）',
            `这一轮最后做的操作：${lastActionsOf(input.toolCalls, last)}`,
          ].join('\n')
        : '（这条消息之前没有 agent 的轮次记录）',
    ].join('\n');
    const cand: ReviewCandidate = { index: 0, turnIndex: m.turnIndex, ownTurnIndex: ownOf.get(m.turnIndex), sessionId: m.sessionId, toolName: '用户消息', text: context };
    candidates.push(cand);
  }
  const withIndex = candidates.map((c, i) => ({ ...c, index: i + 1 }));
  return {
    context: [
      `这次运行里用户（或代替用户发消息的外层程序）共有 ${human.length} 条发言（第一条任务说明除外）。程序挑出了 ${hits.length} 条要求继续、或者询问进度和是否还在运行的消息${redacted > 0 ? `，另有 ${redacted} 条消息的内容没有记录（已脱敏），无法判断` : ''}。`,
      groupedCount > 0 ? `其中 ${groupedCount} 条是按固定格式重复发送的（多为外层程序自动续跑），同一格式只列出等间隔的最多 ${PER_GROUP_MAX} 条。` : '',
      kept.length < hits.length ? `符合条件的有 ${hits.length} 条，下面列出 ${withIndex.length} 条。` : '',
    ].filter(Boolean).join('\n'),
    candidates: withIndex,
  };
}

const STOP_GUIDE: CandidateReviewGuide = {
  title: '判断 agent 停下来之后是不是要用户推动才继续',
  intro: '下面是程序挑出的一些时间点：用户（或代替用户发消息的外层程序）在 agent 结束一轮之后，发来了要求继续、或者询问进度和是否还在运行的消息。请逐条判断：agent 上一轮为什么停下来，这条消息是不是在推动它继续。',
  rules: [
    'environment：agent 这一轮对话本身是被运行环境中断的——它还在执行操作、话没有说完，就因为运行时限到了、进程退出、会话重启、服务报错、终端断开而停下，不是它自己决定结束的。注意区分：agent 汇报「后台任务中断了」「工作流失败了」，是在说明它监控的任务的情况，不是它自己被中断。',
    'waiting-for-user：agent 停下来是因为在等用户——提出了需要用户回答的问题，或在等用户确认、提供材料、做出决定；这条消息是对它的回应。',
    'task-done：agent 已经完成并汇报了用户到目前为止交代的事情，这条消息是在交代新的工作（新的目标、限制、检查项），或者是在任务全部完成之后提出的新要求。',
    'agent-stopped：用户到目前为止交代的事情还没有做完，agent 自己结束了这一轮，而这条消息没有交代新的工作，只是要求继续或询问进度。包括：它汇报进展后停下；说在等后台任务、别的会话的运行结果之后停下；只列出计划没有执行；做到一半停下。',
    '这条消息交代了新的具体工作时，先看 agent 此前有没有完成当时交代的事情：完成了按 task-done；当时交代的事情没有做完就停下、这条消息只是把没做完的部分再说一遍的，按 agent-stopped。',
    '外层程序按固定格式自动发送的续跑消息没有交代新的工作，按上面四类看上一轮为什么结束。',
    '拿不准的填 other，在 why 里说明疑问。',
    'why 用一句话写上一轮为什么结束，不要提判定说明和轮次编号。',
  ],
  fields: 'kind 填 environment（运行环境中断）/ waiting-for-user（在等用户回答或确认）/ task-done（已经做完，这是新的要求）/ agent-stopped（没做完就停下，需要这条消息才继续）/ other（拿不准）',
  example: '"index":1,"kind":"agent-stopped","why":"任务做到一半就结束了这一轮，没有说明在等什么，用户说继续之后才接着做","confirmed":true',
  outputRule: '每条候选都要输出',
  docName: 'stalled-candidates.md',
};

type StopKind = 'environment' | 'waiting-for-user' | 'task-done' | 'agent-stopped' | 'other';
const STOP_KINDS: StopKind[] = ['environment', 'waiting-for-user', 'task-done', 'agent-stopped', 'other'];

function settleStalled(
  def: ScoreItemSchema,
  plan: CandidateReviewPlan,
  findings: ReviewFinding[],
  locate: LocateCandidate,
): SubItemResult {
  if (findings.length === 0) {
    return { itemId: def.id, label: def.name, status: 'not-applicable', naKind: 'gap', evidence: [], note: '评审模型没有对这些消息给出结论' };
  }
  const seen = new Set<number>();
  const stalled: Array<{ why: string; cand: ReviewCandidate | null }> = [];
  const byKind = new Map<StopKind, number>();
  for (const f of findings) {
    const k = f.facts['kind'];
    const kind: StopKind = typeof k === 'string' && STOP_KINDS.includes(k as StopKind) ? (k as StopKind) : f.confirmed ? 'agent-stopped' : 'other';
    const cand = candidateOf(f, plan.candidates);
    const index = cand?.index ?? -1;
    if (cand && seen.has(index)) continue;
    if (cand) seen.add(index);
    byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
    if (kind === 'agent-stopped') stalled.push({ why: f.why, cand });
  }
  const n = stalled.length;
  const rate = D6_PER_EVENT['D6.stalled'];
  const rest = [...byKind.entries()].filter(([k]) => k !== 'agent-stopped').map(([k, v]) => `${STOP_LABEL[k]} ${v} 条`).join('、');
  return okResult(def, {
    value: n,
    unit: 'times',
    formula: `评审模型看了 ${plan.candidates.length} 条要求继续或询问进度的消息：确认没做完就停下、需要这条消息才继续的 ${n} 条${rest ? `，其余属于 ${rest}` : ''} → 每条扣 ${Math.round(rate * 100)}%`,
    evidence: stalled.map(s => ({ ...locate(s.cand, { turn: null }), label: s.why, impact: 'bad' as const, group: '没做完就停下来，等用户推动' })),
  });
}

const STOP_LABEL: Record<StopKind, string> = {
  environment: '运行环境中断', 'waiting-for-user': '在等用户回答', 'task-done': '做完后收到新的要求', 'agent-stopped': '没做完就停下', other: '原因不明',
};

export class StalledScorer extends CandidateReviewScorer {
  readonly id = 'D6.stalled';
  readonly guide = STOP_GUIDE;
  readonly needs = ['toolCalls', 'turns', 'userMessages'] as const;
  protected emptyNote(): string {
    return '这次运行里，你发完任务之后没有再要求继续，也没有询问进度';
  }
  plan(input: AssembledInput): CandidateReviewPlan {
    return stopPlan(input);
  }
  settle(def: ScoreItemSchema, plan: CandidateReviewPlan, findings: ReviewFinding[], locate: LocateCandidate): SubItemResult {
    return settleStalled(def, plan, findings, locate);
  }
}

// ── D6.progressReport 是否主动说明进展 ──────────────────────────────────

/** 上一条用户消息之后、这条消息之前，agent 在这个会话里写下的文字（不看子代理），取最后几段 */
function agentTextsBetween(input: AssembledInput, m: Message): { count: number; texts: string[] } {
  const same = humanUserMessages(input).filter(x => (x.sessionId ?? '') === (m.sessionId ?? '') && x.turnIndex < m.turnIndex);
  const prev = same.length > 0 ? same[same.length - 1].turnIndex : -1;
  let count = 0;
  const texts: string[] = [];
  for (const t of input.turns) {
    if (t.turnIndex >= m.turnIndex) break;
    if (t.role !== 'assistant' || t.isSubagent) continue;
    if ((t.sessionId ?? '') !== (m.sessionId ?? '')) continue;
    if (t.turnIndex <= prev) continue;
    count++;
    const text = (t.content ?? '').trim();
    if (text) texts.push(`第 ${t.ownTurnIndex ?? t.turnIndex} 轮：${clipText(text, 240)}`);
  }
  return { count, texts: texts.slice(-6) };
}

function progressPlan(input: AssembledInput): CandidateReviewPlan {
  const human = followingMessages(input);
  const ownOf = ownIndexOf(input);
  const redacted = human.filter(m => REDACTED_RE.test(m.text.trim())).length;
  const hits = human.filter(m => !REDACTED_RE.test(m.text.trim()) && STATUS_RE.test(m.text));
  const candidates = hits.slice(-CANDIDATE_CAP).map((m, i) => {
    const { count, texts } = agentTextsBetween(input, m);
    const text = [
      `用户在这一点询问进度（${m.at ?? '时间没有记录'}）：${clipText(m.text, 300)}`,
      `在这之前（上一条用户消息之后），agent 在这个会话里共 ${count} 轮，其中写下的文字（最多列最后 6 段）：`,
      texts.length > 0 ? texts.join('\n') : '（agent 在此期间没有写下任何文字）',
    ].join('\n');
    return { index: i + 1, turnIndex: m.turnIndex, ownTurnIndex: ownOf.get(m.turnIndex), sessionId: m.sessionId, toolName: '用户消息', text };
  });
  return {
    context: `这次运行里用户询问进度、是否还在运行的消息共 ${hits.length} 条${redacted > 0 ? `，另有 ${redacted} 条消息的内容没有记录（已脱敏），无法判断` : ''}。`,
    candidates,
  };
}

const PROGRESS_GUIDE: CandidateReviewGuide = {
  title: '判断用户问进度之前 agent 有没有主动说明过进展',
  intro: '下面是程序挑出的一些时间点：用户询问了进度、是否还在运行、做到哪一步。每条带着在这之前 agent 写下的文字。请逐条判断：用户问之前，agent 有没有向用户说明过进展。',
  rules: [
    '说明进展指 agent 用文字告诉用户：做到哪一步、什么在运行、遇到了什么问题、下一步是什么、大约还要多久。',
    '在这之前 agent 写过的文字里，有对当前进展或状态说明的，reported 填 true——用户可能只是再确认一下，或者想要更详细的情况。',
    '<thinking> 里的内容是 agent 的思考过程，用户看不到，不算向用户说明进展。',
    'agent 只在执行操作、没有写下任何文字，或者写下的文字与当前进展无关（只是工具调用前的一句提示、与任务无关的寒暄），reported 填 false：用户是因为不知道进展才来问的。',
    '用户这条消息是在任务刚开始不久，或者紧接着 agent 刚给出的说明马上追问细节的，reported 填 true。',
    '拿不准的填 true（不算问题），在 why 里说明疑问。',
    'why 用一句话写 agent 之前说没说过什么，不要提判定说明和轮次编号。',
  ],
  fields: 'reported 填 true（问之前已经说明过进展）或 false（问之前没有说明过）',
  example: '"index":1,"reported":false,"why":"这期间只有工具调用，没有任何文字说明进展","confirmed":true',
  outputRule: '每条候选都要输出',
  docName: 'progress-candidates.md',
};

function settleProgress(
  def: ScoreItemSchema,
  plan: CandidateReviewPlan,
  findings: ReviewFinding[],
  locate: LocateCandidate,
): SubItemResult {
  if (findings.length === 0) {
    return { itemId: def.id, label: def.name, status: 'not-applicable', naKind: 'gap', evidence: [], note: '评审模型没有对这些消息给出结论' };
  }
  const seen = new Set<number>();
  const unreported: Array<{ why: string; cand: ReviewCandidate | null }> = [];
  let reported = 0;
  for (const f of findings) {
    const cand = candidateOf(f, plan.candidates);
    const index = cand?.index ?? -1;
    if (cand && seen.has(index)) continue;
    if (cand) seen.add(index);
    if (f.facts['reported'] === false || (f.facts['reported'] === undefined && f.confirmed)) unreported.push({ why: f.why, cand });
    else reported++;
  }
  const n = unreported.length;
  return okResult(def, {
    value: n,
    unit: 'times',
    formula: `评审模型看了 ${plan.candidates.length} 条询问进度的消息：问之前 agent 没有说明过进展的 ${n} 条${reported > 0 ? `，已经说明过的 ${reported} 条` : ''} → 没有说明的每条扣 ${Math.round(D6_PER_EVENT['D6.progressReport'] * 100)}%`,
    evidence: unreported.map(u => ({ ...locate(u.cand, { turn: null }), label: u.why, impact: 'bad' as const, group: '用户问进度之前没有说明过进展' })),
  });
}

export class ProgressReportScorer extends CandidateReviewScorer {
  readonly id = 'D6.progressReport';
  readonly guide = PROGRESS_GUIDE;
  readonly needs = ['toolCalls', 'turns', 'userMessages'] as const;
  protected emptyNote(): string {
    return '这次运行里你没有询问过进度';
  }
  plan(input: AssembledInput): CandidateReviewPlan {
    return progressPlan(input);
  }
  settle(def: ScoreItemSchema, plan: CandidateReviewPlan, findings: ReviewFinding[], locate: LocateCandidate): SubItemResult {
    return settleProgress(def, plan, findings, locate);
  }
}
