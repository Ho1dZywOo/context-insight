// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 的轨迹摘要（LLM 评审的轨迹材料）：发起会话给完整轨迹（用户最初的要求在这里），
// 其余会话各给一段摘要（任务、末条汇报、规模），再给全 run 的产出文件节选。
// 轮次序号是 run 内的统一序号，与会话卡一样不截尾——结尾信息最关键。

import type { AssembledInput } from './types';
import { buildDigest, changeLines } from './digest';

export interface RunDigestSession {
  taskId: string;
  nodeId: string | null;
  name: string | null;
  input: AssembledInput;
  bridges: Parameters<typeof buildDigest>[2];
}

/** 其余会话摘要的总预算（字符）：会话很多时只列前面的一部分，其余只报数量 */
const OTHERS_BUDGET = 60_000;
/** 全 run 产出文件节选的文件数上限 */
const CHANGE_FILE_LIMIT = 40;

const countOf = (input: AssembledInput): { turns: number; tokens: number; calls: number } => ({
  turns: input.turns.filter(t => !t.isSubagent).length,
  tokens: input.measures.totalTokens,
  calls: input.toolCalls.length,
});

export function buildRunDigest(runId: string, sessions: RunDigestSession[], merged: AssembledInput, rootTaskId: string): string {
  const root = sessions.find(s => s.taskId === rootTaskId) ?? sessions[0];
  const rootTurns = merged.turns.filter(t => t.sessionId === root.taskId);
  const rootCalls = merged.toolCalls.filter(tc => tc.sessionId === root.taskId);
  const head = [
    `## 评分对象\n这是一个 run（${runId}），共 ${sessions.length} 个会话。下面先给发起会话的完整轨迹（用户最初的要求在这个会话里），再给其余会话的摘要，最后是全 run 的产出文件。轮次序号 #N 与 §N 在整个 run 内唯一。`,
    `## 发起会话轨迹\n${buildDigest(rootTurns, rootCalls, root.bridges).trajectoryDigest}`,
  ];

  const sections = [...head];
  const others = sessions.filter(s => s !== root);
  if (others.length > 0) {
    const blocks: string[] = [];
    let used = 0;
    for (const s of others) {
      const c = countOf(s.input);
      const label = s.name ?? s.nodeId ?? s.taskId;
      const refs = merged.turns.filter(t => t.sessionId === s.taskId).map(t => t.turnIndex);
      const range = refs.length > 0
        ? `#${refs.reduce((a, b) => Math.min(a, b))} ~ #${refs.reduce((a, b) => Math.max(a, b))}`
        : '无轮次';
      const task = s.input.userMessages[0]?.text.replace(/\s+/g, ' ').slice(0, 300) ?? '（无用户消息）';
      const last = [...s.input.turns].reverse().find(t => t.role === 'assistant' && !t.isSubagent);
      const report = (last?.contentSummary ?? last?.content ?? '').replace(/\s+/g, ' ').slice(0, 400);
      const block = `### ${label}（${s.nodeId ? `节点 ${s.nodeId}，` : ''}${s.taskId}）\n` +
        `- 规模：${c.turns} 轮 · ${c.tokens} token · ${c.calls} 次工具调用 · 轮次 ${range}\n` +
        `- 收到的任务：${task}\n` +
        `- 末条汇报：${report || '（无）'}`;
      if (used + block.length > OTHERS_BUDGET) {
        const rest = others.length - blocks.length;
        if (rest > 0) blocks.push(`…其余 ${rest} 个会话未列出`);
        break;
      }
      blocks.push(block);
      used += block.length;
    }
    sections.push(`## 其余会话摘要（${others.length} 个）\n${blocks.join('\n\n')}`);
  }

  const changes = changeLines(merged.toolCalls);
  if (changes.length > 0) {
    const shown = changes.slice(0, CHANGE_FILE_LIMIT);
    const rest = changes.length - shown.length;
    sections.push(`## 全 run 产出文件（最终内容节选${rest > 0 ? `，只列前 ${CHANGE_FILE_LIMIT} 个，共 ${changes.length} 个文件` : ''}）\n${shown.join('\n---\n')}`);
  }
  return sections.join('\n\n');
}
