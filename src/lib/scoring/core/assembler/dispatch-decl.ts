// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

// 从派发的任务说明里整理验收条件与红线。
// 工作流把每个任务派给一个会话时，任务说明（该会话收到的第一条用户消息）按固定格式写明这个任务的目标、
// 做法、验收条件（Acceptance）和范围约束（Out-of-Scope）。数据源没有记录项目说明（系统提示词）时，
// 验收条件和红线就以这些任务说明为准：一个任务一条，任务的每条验收条件都写在这一条里。
// 这里只按格式整理，判断是否满足由评审模型做。

/** 任务说明里各个段的标题（同一节点被派发多次、由不同角色执行时，标题写法可能不同，都认） */
const SECTION_ALIASES: Record<'acceptance' | 'redlines', string[]> = {
  acceptance: ['Acceptance', 'Acceptance Criteria', 'Done Criteria', 'Definition of Done'],
  redlines: ['Out-of-Scope', 'Out of Scope', 'Non-Goals', 'Non-Goals / Constraints', 'Constraints'],
};
const ALL_HEADS = [...new Set([...SECTION_ALIASES.acceptance, ...SECTION_ALIASES.redlines, 'Goal', 'Approach', 'System Prompt'])];
/** 段标题的写法：单词之间可以用空格、短横线或斜杠分隔（Out-of-Scope / Out of Scope） */
const headPattern = (h: string): string => h.split(/[-/ ]+/).join('\\s*[-/ ]?\\s*');
const HEAD_RE = new RegExp('^(' + ALL_HEADS.map(headPattern).join('|') + ')\\s*:\\s*$', 'i');
/** 任务标题行："[节点编号] 标题" */
const TASK_RE = /^\[([^\]\n]{1,120})\]\s*(.+)$/;
/** 一份任务说明最多收这么多字（防止单个任务的说明异常长） */
const MAX_TASK_CHARS = 3000;

interface TaskDecl {
  title: string;
  acceptance: string[];
  redlines: string[];
}

function sectionOf(head: string): 'acceptance' | 'redlines' | null {
  const norm = head.replace(/[-/]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  for (const k of ['acceptance', 'redlines'] as const) {
    if (SECTION_ALIASES[k].some(h => h.replace(/[-/]/g, '').toLowerCase() === norm)) return k;
  }
  return null;
}

/** 解析一份任务说明：按任务标题行分段，每段里再按标题取验收条件、范围约束 */
export function parseDispatchPrompt(text: string): TaskDecl[] {
  const tasks: TaskDecl[] = [];
  let task: TaskDecl | null = null;
  let field: 'acceptance' | 'redlines' | null = null;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const head = line.match(HEAD_RE);
    if (head) {
      field = sectionOf(head[1]);
      continue;
    }
    const title = line.match(TASK_RE);
    if (title && !line.startsWith('[[')) {
      task = { title: title[2].trim(), acceptance: [], redlines: [] };
      tasks.push(task);
      field = null;
      continue;
    }
    if (!task || !field || line.length === 0) continue;
    if (/^\$\w+=/.test(line)) continue;
    task[field].push(line.replace(/^([-*•]|\d+[.、)])\s+/, ''));
  }
  return tasks;
}

/** 一个任务的验收条件（或范围约束）合成一条：标题在前，各条用分号隔开 */
function lineOf(task: TaskDecl, items: string[]): string {
  const body = items.join('；');
  const clipped = body.length > MAX_TASK_CHARS ? `${body.slice(0, MAX_TASK_CHARS)}…` : body;
  return `- 【${task.title}】${clipped}`;
}

/**
 * 把全部任务说明整理成验收清单和红线清单。
 * 同一个任务只出一条（多次派发、由不同角色执行时，验收条件和范围约束取并集）。
 */
export function parseDispatchDeclarations(texts: string[]): { acceptance?: string; redlines?: string } {
  const byTitle = new Map<string, TaskDecl>();
  for (const text of texts) {
    for (const t of parseDispatchPrompt(text)) {
      const prev = byTitle.get(t.title);
      if (!prev) {
        byTitle.set(t.title, t);
        continue;
      }
      for (const a of t.acceptance) if (!prev.acceptance.includes(a)) prev.acceptance.push(a);
      for (const r of t.redlines) if (!prev.redlines.includes(r)) prev.redlines.push(r);
    }
  }
  const tasks = [...byTitle.values()];
  const acceptance = tasks.filter(t => t.acceptance.length > 0).map(t => lineOf(t, t.acceptance));
  const redlines = tasks.filter(t => t.redlines.length > 0).map(t => lineOf(t, t.redlines));
  return {
    ...(acceptance.length > 0 ? { acceptance: acceptance.join('\n') } : {}),
    ...(redlines.length > 0 ? { redlines: redlines.join('\n') } : {}),
  };
}
