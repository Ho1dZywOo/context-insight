// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// per-session-mean 子项的进度/过程日志记账回归：LLM 子项声明 fold='per-session-mean' 时，
// 循环尾部的 llmDone++ 与 journal.result 必须照常执行（旧实现 continue 跳过，进度条
// total 计入它而 done 永不递增、过程日志缺这一项）。目前仅 D4.compaction（rule）在用该
// fold，tracked 恒为 false——这里构造一个 LLM 子项直接触发。

import { describe, it, expect, vi } from 'vitest';
import { executeScorecard } from '@/lib/scoring/core/execute';
import { Scorer } from '@/lib/scoring/core/scorer';
import type { DimensionDefinition, ScoreItemSchema } from '@/lib/scoring/core/schema';
import type { RunInput, RunSession } from '@/lib/scoring/core/run-assembler';
import type { AssembledInput } from '@/lib/scoring/core/assembler/types';
import type { SubItemResult } from '@/lib/scoring/core/types';

const emptyInput = (): AssembledInput => ({
  trajectoryDigest: '',
  memoryDigest: '',
  userMessages: [],
  toolCalls: [],
  turns: [],
  measures: { totalTokens: 0, toolTimeMs: 0, llmTimeMs: 0, inputTokens: 0 },
  taskType: 'general',
  workflowDecl: null,
  finishReason: 'normal',
  interrupts: [],
  wire: null,
  redactionEvents: [],
  executions: [],
  workDirs: [],
});

const mkSession = (taskId: string): RunSession => ({
  taskId,
  framework: 'opencode',
  rowId: `row_${taskId}`,
  nodeId: null,
  name: null,
  version: null,
  startedAt: null,
  input: emptyInput(),
  bridges: [],
});

const mkRun = (): RunInput => ({
  runId: 'run-x',
  rootTaskId: 's1',
  sessions: [mkSession('s1'), mkSession('s2')],
  merged: emptyInput(),
});

const itemDef: ScoreItemSchema = {
  id: 'X.llmMean', dimension: 'X', name: 'LLM 均值项', scorerKind: 'llm', fold: 'per-session-mean',
};

const dimDef: DimensionDefinition = {
  id: 'X', name: 'X', english: 'X', role: 'weighted',
  aggregation: { kind: 'weighted-average' },
  items: [itemDef],
};

class MeanScorer extends Scorer {
  readonly id = 'X.llmMean';
  readonly needs = [] as const;
  async run(): Promise<SubItemResult> {
    return { itemId: 'X.llmMean', label: 'LLM 均值项', status: 'ok', score: 0.8, value: 8, evidence: [] };
  }
}

describe('per-session-mean 子项：进度与过程日志记账不因分支提前返回而丢失', () => {
  it('LLM 子项声明 per-session-mean：llmDone 照常递增（进度条不卡死）、journal.result 照常记录', async () => {
    const llm = { model: 'stub', complete: async () => ({ content: '{}', promptTokens: 1, completionTokens: 1 }) };
    const progress: Array<{ done: number; total: number }> = [];
    const journal = { result: vi.fn(), footer: vi.fn() };

    await executeScorecard({
      subject: { kind: 'run', id: 'run-x' },
      defs: [dimDef],
      scorerOf: new Map([['X.llmMean', new MeanScorer() as Scorer]]),
      run: mkRun(),
      llm,
      journal: journal as never,
      onProgress: p => progress.push({ done: p.done, total: p.total }),
    });

    // 总数只含这一个 LLM 子项；done 必须走到 total，否则进度条卡在原地
    expect(progress.at(-1)).toEqual({ done: 1, total: 1 });
    // 过程日志必须记到这一项
    expect(journal.result).toHaveBeenCalledTimes(1);
    expect(journal.result.mock.calls[0][0]).toEqual({ dimensionId: 'X', itemId: 'X.llmMean', itemName: 'LLM 均值项' });
  });
});
