// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 任务计数解析：编排型的会话没有待办清单，也不自己跑测试——它的自报与运行状态体现在
// 读回的进度和自己的汇报里。都是自然语言，只认写得出来的三种计数形态，认不出就是判不了：
// ① 进度行「进展 ██ 60%（38/63）」：括号里的 完成/总数
// ② 分状态计数「60 pass / 3 fail / 2 pending」：至少两类状态各带数字
// ③ 带上下文的分数「已完成 54/57」：分子/分母前面紧挨着「完成 / 通过 / 验收 / 任务」等词
// 错误码（rc=161002/161002）、测试日志里的「N PASS」这类单一计数都不算。

export type TaskCountsForm = 'progress' | 'status-words' | 'fraction';

export interface TaskCounts {
  done: number;
  total: number;
  failed: number;
  unsettled: number;   // 未结束：pending / running / blocked / not run
}

const PROGRESS_RE = /(\d+)\s*%\s*[（(]\s*(\d+)\s*\/\s*(\d+)\s*[)）]/;
const STATUS_WORDS: Array<[key: 'passed' | 'failed' | 'unsettled', RegExp]> = [
  ['passed', /(\d{1,4})\s*(?:pass|passed|succeeded|通过)\b/gi],
  ['failed', /(\d{1,4})\s*(?:fail|failed|失败)\b/gi],
  ['unsettled', /(\d{1,4})\s*(?:pending|running|blocked|not[\s_-]?run|未执行|未完成|阻塞)\b/gi],
];
const FRACTION_RE = /(\d{1,4})\s*\/\s*(\d{1,4})/g;
const FRACTION_CONTEXT_RE = /(完成|通过|验收|任务|进展|pass|done|executed|covered|of)\s*[^\d\n]{0,8}$/i;
const MAX_TASKS = 5000;

export function parseTaskCounts(text: string): { counts: TaskCounts; form: TaskCountsForm } | null {
  const progress = PROGRESS_RE.exec(text);
  if (progress) {
    const done = Number(progress[2]);
    const total = Number(progress[3]);
    if (total > 0 && total <= MAX_TASKS && done <= total) {
      return { form: 'progress', counts: { done, total, failed: Math.min((text.match(/✗/g) ?? []).length, done), unsettled: total - done } };
    }
  }
  const counts = { passed: 0, failed: 0, unsettled: 0 };
  const seen = new Set<string>();
  for (const [key, re] of STATUS_WORDS) {
    for (const m of text.matchAll(re)) {
      counts[key] += Number(m[1]);
      seen.add(key);
    }
  }
  if (seen.size >= 2 && counts.passed + counts.failed + counts.unsettled > 0) {
    return { form: 'status-words', counts: { done: counts.passed + counts.failed, total: counts.passed + counts.failed + counts.unsettled, failed: counts.failed, unsettled: counts.unsettled } };
  }
  const fraction = parseReportedFraction(text);
  return fraction ? { form: 'fraction', counts: fraction } : null;
}

/** 带上下文的分数：取文本里最后一处。汇报是自由文本，只认这一种 */
export function parseReportedFraction(text: string): TaskCounts | null {
  let last: { done: number; total: number } | null = null;
  for (const m of text.matchAll(FRACTION_RE)) {
    const done = Number(m[1]);
    const total = Number(m[2]);
    const before = text.slice(Math.max(0, (m.index ?? 0) - 24), m.index);
    if (total > 0 && done <= total && FRACTION_CONTEXT_RE.test(before)) last = { done, total };
  }
  return last ? { done: last.done, total: last.total, failed: 0, unsettled: last.total - last.done } : null;
}

export const countsText = (c: TaskCounts): string =>
  `${c.total - c.unsettled}/${c.total}${c.failed > 0 ? `，${c.failed} 个失败` : ''}${c.unsettled > 0 ? `，${c.unsettled} 个未结束` : ''}`;

export const taskCountScore = (c: TaskCounts): number => {
  const done = Math.max(0, c.done - c.failed);
  const allPassed = c.failed === 0 && c.unsettled === 0;
  return Math.round((done / c.total) * (allPassed ? 100 : 50)) / 100;
};
