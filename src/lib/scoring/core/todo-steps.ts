// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// agent 自己列的待办清单（最后一次更新时的状态）。勾选是 agent 自己打的，只说明它声称做到哪一步；
// 每一步有没有真的做，由目标覆盖（评审模型）对着操作记录核对。

import type { ScoreToolCall } from './assembler/types';

export interface TodoStep {
  content: string;
  status: string;
}


export function extractTodoSteps(toolCalls: ScoreToolCall[]): TodoStep[] | null {
  const todoCalls = toolCalls.filter(tc => {
    const n = tc.toolName.toLowerCase();
    return n === 'todowrite' || n === 'todo_write' || n === 'todo';
  });
  if (todoCalls.length === 0) return null;
  const last = todoCalls[todoCalls.length - 1];
  if (!last.argsJson) return null;
  try {
    const parsed = JSON.parse(last.argsJson) as { todos?: Array<{ content?: unknown; status?: unknown }> };
    if (!Array.isArray(parsed.todos) || parsed.todos.length === 0) return null;
    const steps = parsed.todos
      .map(t => ({ content: typeof t.content === 'string' ? t.content : '', status: typeof t.status === 'string' ? t.status : '' }))
      .filter(t => t.content.length > 0);
    return steps.length > 0 ? steps : null;
  } catch {
    return null;
  }
}
