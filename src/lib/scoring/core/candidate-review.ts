// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 候选复核：要判断的内容是自然语言、规则判不了的子项，统一按「规则筛候选 → 评审模型逐条判断 → 程序汇总」来做。
//   1. 规则筛候选（plan）：只把可能相关的挑出来交给评审模型，规则已经能确定的事实写进背景说明；
//   2. 评审模型判断：直连模型按批读提示词，本机 Agent 读材料目录里的候选清单，两条路径用同一份判定说明；
//   3. 程序汇总（settle）：把模型的结论换算成子项结果，能核对的事实由程序核对。
// 规则自己就能定下结果时（这一项不适用、没有候选、事实已经足够），不调用评审模型，直接出结果。

import type { AssembledInput } from './assembler/types';
import type { ScoreItemSchema } from './schema';
import type { SubItemResult } from './types';
import { Scorer, notApplicable, errorResult } from './scorer';
import { GENERIC_JUDGE_SYSTEM, parseJudgeJson } from './llm';
import type { MateAgentEvidence } from '../mate-agent/coerce';

export type ReviewFact = string | number | boolean | null;

export interface ReviewCandidate {
  /** 从 1 开始的编号，评审模型的结论按它指回候选 */
  index: number;
  /** 合并输入里的轮次序号（证据定位用） */
  turnIndex: number;
  ownTurnIndex?: number;
  sessionId?: string;
  toolName: string;
  /** 交给评审模型看的材料（已经截断） */
  text: string;
  /** 这条命令在运行哪个检查：命令里出现的脚本、用例集文件名（排序后）。同一个检查后来又运行了的，以最近一次为准 */
  check?: string;
}

/** 评审模型对一条候选给出的结论 */
export interface ReviewFinding {
  index: number | null;
  turn: number | null;
  /** 证据所在的会话（不给 = 按合并后的轮次序号找） */
  sessionId?: string;
  /** 一句话说明 */
  why: string;
  /** 模型是否认定这条候选有问题 */
  confirmed: boolean;
  /** 该子项自己的结论字段 */
  facts: Record<string, ReviewFact>;
}

/** 一条证据落在哪一轮、哪个会话：对得上候选的按候选定位，对不上的按结论里给的轮次 */
export type LocateCandidate = (cand: ReviewCandidate | null, fallback: { turn: number | null; sessionId?: string }) => { turnIndex: number | null; member?: string };

/** 判定说明：直连模型的提示词与本机 Agent 的评审说明共用同一份 */
export interface CandidateReviewGuide {
  title: string;
  /** 为什么要看这些候选（一两句） */
  intro: string;
  rules: string[];
  /** 结论里除 index / why / confirmed 以外的字段及取值 */
  fields: string;
  /** 一条结论的写法示例 */
  example: string;
  /** 哪些候选要写进结论：只写有问题的，还是判断过的都要写 */
  outputRule: string;
  /** 候选清单文件名（本机 Agent 的材料目录里） */
  docName: string;
  /** 直连模型每批看多少条 */
  batch?: number;
}

export interface CandidateReviewPlan {
  /** 写在候选前面的背景：规则已经确定的事实 */
  context: string;
  candidates: ReviewCandidate[];
}

const DEFAULT_BATCH = 40;
const NO_LLM_NOTE = '需要运行评审才能评分';
const FACT_KEYS = new Set(['index', 'turn', 'session', 'why', 'confirmed', 'note', 'impact']);

/** 太长的材料只留中间一段：优先留在 anchor 附近 */
export function clipText(text: string, keep: number, anchor?: RegExp): string {
  const flat = text.replace(/\s*\n\s*/g, ' ⏎ ');
  if (flat.length <= keep) return flat;
  let start = 0;
  const at = anchor ? flat.search(anchor) : -1;
  if (at >= 0) start = Math.max(0, at - Math.floor(keep / 3));
  else if (keep >= 200) start = Math.max(0, flat.length - keep);
  const end = Math.min(flat.length, start + keep);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/** 候选在清单里的抬头：直连提示词用合并后的轮次序号，本机 Agent 的清单用会话自己的轮次序号 */
function headingOf(c: ReviewCandidate, sessionName?: string): string {
  const session = sessionName === undefined ? '' : sessionName === '发起会话' ? '' : `会话 ${sessionName} · `;
  return `${session}第 ${sessionName === undefined ? c.turnIndex : c.ownTurnIndex ?? c.turnIndex} 轮 · ${c.toolName}`;
}

const rulesText = (rules: string[]): string => rules.map((line, i) => `${i + 1}. ${line}`).join('\n');

/** 直连模型的提示词（一批候选） */
export function buildReviewAsk(guide: CandidateReviewGuide, plan: CandidateReviewPlan, batch: ReviewCandidate[]): string {
  return `## 本次评审任务：${guide.title}

${guide.intro}

${plan.context}

候选（共 ${plan.candidates.length} 条，下面是第 ${batch[0].index} 到 ${batch[batch.length - 1].index} 条；格式：编号. 第几轮 · 工具，下一行是内容）：
${batch.map(c => `${c.index}. ${headingOf(c)}\n${c.text}`).join('\n\n')}

判定说明：
${rulesText(guide.rules)}

严格输出 JSON（无 markdown 代码块标记）：
{"findings":[{${guide.example}}]}
结论字段：${guide.fields}。${guide.outputRule}。没有要输出的候选时输出 {"findings":[]}。`;
}

/** 本机 Agent 材料目录里的候选清单 */
export function renderReviewDoc(
  guide: CandidateReviewGuide,
  plan: CandidateReviewPlan,
  sessionNameOf: (sessionId?: string) => string,
): string {
  const lines = [
    `# ${guide.title}`,
    '',
    guide.intro,
    '',
    plan.context,
    '',
    `程序挑出了下面 ${plan.candidates.length} 条候选（宁可多挑，不漏）。每条前面写明了它在哪个会话、第几轮（轮次序号是该会话自己的），写证据时照此填写 session 与 turn。`,
    '',
    ...plan.candidates.map(c => `${c.index}. ${headingOf(c, sessionNameOf(c.sessionId))}\n   ${c.text}`),
    '',
    '判定说明：',
    rulesText(guide.rules),
    '',
    `结论字段：${guide.fields}。${guide.outputRule}。`,
  ];
  return `${lines.join('\n')}\n`;
}

function factValue(v: unknown): ReviewFact | undefined {
  if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return undefined;
}

/** 直连模型的一条结论 → ReviewFinding */
function findingOf(raw: unknown): ReviewFinding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  const why = typeof f['why'] === 'string' ? f['why'].trim() : '';
  if (!why) return null;
  const facts: Record<string, ReviewFact> = {};
  for (const [k, v] of Object.entries(f)) {
    if (FACT_KEYS.has(k)) continue;
    const val = factValue(v);
    if (val !== undefined) facts[k] = val;
  }
  return {
    index: typeof f['index'] === 'number' ? f['index'] : null,
    turn: typeof f['turn'] === 'number' ? f['turn'] : null,
    sessionId: typeof f['session'] === 'string' ? f['session'] : undefined,
    why,
    confirmed: f['confirmed'] === true,
    facts,
  };
}

/** 解析直连模型的输出；不是 {"findings":[…]} 的形状时返回 null */
export function parseReviewFindings(content: string): ReviewFinding[] | null {
  const parsed = parseJudgeJson(content);
  const list = parsed?.['findings'];
  if (!Array.isArray(list)) return null;
  return list.map(findingOf).filter((f): f is ReviewFinding => f != null);
}

/** 本机 Agent 的一条证据 → ReviewFinding（证据上多出的字段原样带过来，由各子项的汇总步骤读取） */
export function findingsFromMate(evidence: MateAgentEvidence[], sessionIdOf: (session: string) => string | undefined): ReviewFinding[] {
  const out: ReviewFinding[] = [];
  for (const e of evidence) {
    const why = (e.note ?? '').trim();
    if (!why) continue;
    const facts: Record<string, ReviewFact> = {};
    for (const [k, v] of Object.entries(e as Record<string, unknown>)) {
      if (FACT_KEYS.has(k)) continue;
      const val = factValue(v);
      if (val !== undefined) facts[k] = val;
    }
    out.push({
      index: typeof e.index === 'number' ? e.index : null,
      turn: typeof e.turn === 'number' ? e.turn : null,
      sessionId: e.session ? sessionIdOf(e.session) ?? undefined : undefined,
      why,
      confirmed: e.impact === 'bad',
      facts,
    });
  }
  return out;
}

/** 一条结论指回哪条候选：先按编号，再按会话与轮次 */
export function candidateOf(f: ReviewFinding, candidates: ReviewCandidate[]): ReviewCandidate | null {
  if (typeof f.index === 'number' && candidates[f.index - 1] != null) return candidates[f.index - 1];
  if (typeof f.turn === 'number') {
    const own = f.sessionId !== undefined;
    return candidates.find(c => (!own || c.sessionId === f.sessionId)
      && (own ? c.ownTurnIndex ?? c.turnIndex : c.turnIndex) === f.turn) ?? null;
  }
  return null;
}

/**
 * 按候选复核方式评分子项的基类。子项只写三件事：这一项什么时候不适用、候选怎么挑（plan）、
 * 结论怎么汇总（settle）。直连模型与本机 Agent 两条评审路径共用这三件事。
 */
export abstract class CandidateReviewScorer extends Scorer {
  /** 要用的材料：候选只从工具调用里挑；子项要用轮次或用户消息时在自己的类里改写 */
  readonly needs: readonly (keyof AssembledInput)[] = ['toolCalls'];
  abstract readonly guide: CandidateReviewGuide;
  /** 没有候选时的说明（「没有派出子任务」这类） */
  protected abstract emptyNote(input: AssembledInput): string;
  abstract plan(input: AssembledInput): CandidateReviewPlan;
  abstract settle(def: ScoreItemSchema, plan: CandidateReviewPlan, findings: ReviewFinding[], locate: LocateCandidate): SubItemResult;
  /** 不需要评审模型就能定下的结果；需要评审模型时返回 undefined。
   *  没有候选时这一项不适用；子项另有规则能直接读出的事实时（如测试输出里的标准汇总行）在这里给出结果 */
  decide(input: AssembledInput, def: ScoreItemSchema, plan: CandidateReviewPlan): SubItemResult | undefined {
    if (plan.candidates.length === 0) return notApplicable(def, this.emptyNote(input), { naKind: 'absent' });
    return undefined;
  }

  /** 不调用评审模型就能定下的结果（规则层出卡用）；需要评审模型时返回 undefined */
  settleWithoutModel(ctx: { input: AssembledInput; def: ScoreItemSchema }): SubItemResult | undefined {
    return this.decide(ctx.input, ctx.def, this.plan(ctx.input));
  }

  async run(ctx: Parameters<Scorer['run']>[0]): Promise<SubItemResult> {
    const plan = this.plan(ctx.input);
    const settled = this.decide(ctx.input, ctx.def, plan);
    if (settled) return settled;
    // 评分配置勾掉了评审：这一项只按规则能定下的部分出结果
    if (ctx.def.scorerKind !== 'llm') {
      return notApplicable(ctx.def, '当前评分配置不调用评审模型，这一项里需要评审判断的部分没有评', { naKind: 'absent' });
    }
    if (!ctx.llm) return notApplicable(ctx.def, NO_LLM_NOTE, { naKind: 'gap' });
    const size = this.guide.batch ?? DEFAULT_BATCH;
    const findings: ReviewFinding[] = [];
    ctx.progress?.(`检查 ${plan.candidates.length} 条候选`);
    try {
      for (let at = 0; at < plan.candidates.length; at += size) {
        const batch = plan.candidates.slice(at, at + size);
        const out = await ctx.llm.complete(GENERIC_JUDGE_SYSTEM, buildReviewAsk(this.guide, plan, batch), {
          dimensionId: ctx.def.dimension, itemId: ctx.def.id, itemName: ctx.def.name,
        });
        const parsed = parseReviewFindings(out.content);
        if (!parsed) return errorResult(ctx.def, '评审输出解析失败（需要 {"findings":[…]}）');
        findings.push(...parsed);
      }
    } catch (err) {
      return errorResult(ctx.def, err instanceof Error ? err.message : 'LLM 调用失败');
    }
    return this.settle(ctx.def, plan, findings, (cand, fallback) => ({ turnIndex: cand ? cand.turnIndex : fallback.turn }));
  }
}
