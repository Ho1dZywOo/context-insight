// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 卡 LLM 评审的候选挑选（纯函数）：LLM 只在「材料是自然语言、又没有下游标准
// 答案」的地方出手，而且只审规则拿不准的那部分。两处：
//   漏放——判了通过的会话验收里证据薄弱的（工具调用少或报告很短），规则看不出
//          验收有没有逐条核对，由 LLM 对照验收项读报告；
//   偏差闭环——执行方自报了偏差、规则（关键词）没在验收报告里找到回应的节点，
//          验收报告常在不提「偏差」二字的情况下回应了执行方，由 LLM 逐条判断。
// 候选一经挑出就是纯数据（任务说明 / 报告 / 命令原文），提示词与判定在 llm-judge.ts。

import type { AttemptFacts, NodeFacts, RunAssembledInput } from './types';
import { deviationSections } from './footprint';

/** 漏放候选的证据薄弱线：验收方除登记结论外执行的命令不超过这么多条。验收方的
 *  报告普遍很短（结论 + 几个事实），长度区分不了认真核对和走过场，真正能看出核对了
 *  多少的是它跑了什么命令 */
export const WEAK_MAX_CHECK_COMMANDS = 3;
const VERDICT_COMMAND_RE = /verdict_(?:pass|fail)\.py/;

/** 验收方跑过的核对命令（不算登记结论那一条） */
export function checkCommandsOf(commands: string[]): string[] {
  return commands.filter(c => !VERDICT_COMMAND_RE.test(c));
}
/** 交给 LLM 的材料长度上限（字符）：验收项 / 报告 / 单条偏差 */
export const MAX_ACCEPTANCE_CHARS = 5000;
export const MAX_REPORT_CHARS = 8000;
export const MAX_DEVIATION_CHARS = 1500;
export const MAX_DEVIATIONS_PER_NODE = 8;

export interface EscapeCandidate {
  key: string;
  node: NodeFacts;
  attempt: AttemptFacts;
  /** 验收项（验收会话的任务说明，裁到目标与验收段） */
  acceptance: string;
  /** 验收方的报告 */
  report: string;
  /** 验收方执行过的命令 */
  commands: string[];
}

export interface DeviationCandidate {
  key: string;
  node: NodeFacts;
  attempt: AttemptFacts;
  /** 执行方自报的偏差 / 风险段落（每条一段） */
  deviations: string[];
  /** 验收方的报告 */
  report: string;
}

/** 验收项：新模板的任务说明从 Goal: 到 Out-of-Scope: / Report your verdict 之间；
 *  旧模板整段都是验收项，照原样（超长时留头尾） */
export function acceptanceOf(prompt: string): string {
  const goal = prompt.indexOf('Goal:');
  if (goal >= 0) {
    const rest = prompt.slice(goal);
    const stops = ['Out-of-Scope:', 'Report your verdict'].map(s => rest.indexOf(s)).filter(i => i > 0);
    const end = stops.length > 0 ? Math.min(...stops) : rest.length;
    return clip(rest.slice(0, end).trim(), MAX_ACCEPTANCE_CHARS);
  }
  return clip(prompt.trim(), MAX_ACCEPTANCE_CHARS);
}

/** 超长材料留头尾：验收报告的结论在尾部，不能只留头 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  return `${text.slice(0, head)}\n\n…（中间省略 ${text.length - max} 字）…\n\n${text.slice(-tail)}`;
}

const reportOf = (input: RunAssembledInput, rowId: string | null): string | null => {
  const report = rowId ? input.texts[rowId]?.report : undefined;
  return report && report.trim() ? clip(report.trim(), MAX_REPORT_CHARS) : null;
};

/** 判了通过、证据薄弱的会话验收（作废的验收不算通过，不进候选） */
export function escapeCandidates(input: RunAssembledInput): EscapeCandidate[] {
  const out: EscapeCandidate[] = [];
  for (const node of input.latest) {
    for (const attempt of node.attempts) {
      const verify = attempt.verify;
      if (attempt.status !== 'passed' || !verify || attempt.verifyVoided || verify.footprint == null) continue;
      const prompt = verify.rowId ? input.texts[verify.rowId]?.prompt : null;
      const report = reportOf(input, verify.rowId);
      if (!prompt || report == null) continue;
      const commands = (input.texts[verify.rowId!]?.commands ?? []).map(c => clip(c, 400));
      if (checkCommandsOf(commands).length > WEAK_MAX_CHECK_COMMANDS) continue;
      out.push({
        key: `${node.key}#${attempt.ordinal}`,
        node,
        attempt,
        acceptance: acceptanceOf(prompt),
        report,
        commands,
      });
    }
  }
  return out;
}

/** 执行方自报了偏差、规则没在验收报告里找到回应的尝试 */
export function deviationCandidates(input: RunAssembledInput): DeviationCandidate[] {
  const out: DeviationCandidate[] = [];
  for (const node of input.latest) {
    for (const attempt of node.attempts) {
      const exec = attempt.exec;
      const verify = attempt.verify;
      if (!exec || !verify || verify.footprint?.deviationAddressed !== false || (exec.footprint?.deviations ?? 0) === 0) continue;
      if (attempt.verifyVoided) continue;
      const report = reportOf(input, verify.rowId);
      const deviations = exec.rowId ? deviationSections(input.texts[exec.rowId]?.report ?? '') : [];
      if (report == null || deviations.length === 0) continue;
      out.push({
        key: `${node.key}#${attempt.ordinal}`,
        node,
        attempt,
        deviations: deviations.slice(0, MAX_DEVIATIONS_PER_NODE).map(d => clip(d, MAX_DEVIATION_CHARS)),
        report,
      });
    }
  }
  return out;
}
