// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 基准测试评分器（用户填报）：值来自用户在 Score 页填报的排行榜总分（百分制折 0-10）。
// 没有依据不出分：未填报 → 不适用；非算子任务 → 不适用。

import { Scorer, okResult, notApplicable, round2, type ScorerContext } from '../scorer';
import type { ScoreItemSchema } from '../schema';
import type { SubItemResult } from '../types';
import { benchToScore10, loadSessionBenchReport } from './session-bench-report';

export class BenchReportScorer extends Scorer {
  readonly id: string;
  readonly needs = ['taskType'] as const;

  constructor(private readonly def: ScoreItemSchema) {
    super();
    this.id = def.id;
  }

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    if (ctx.input.taskType !== 'operator') {
      return notApplicable(ctx.def, '这类任务没有基准测试，无法评判');
    }
    const bench = ctx.subjectId ? await loadSessionBenchReport(ctx.subjectId) : null;
    if (!bench) {
      return notApplicable(ctx.def, '还没有填写基准测试成绩，无法评判', { naKind: 'absent' });
    }
    const v = benchToScore10(bench.score);
    return okResult(ctx.def, {
      value: v,
      unit: 'score/10',
      score: round2(v / 10),
      formula: `基准测试排行榜总分 ${bench.score} 分`,
      note: bench.note?.trim() ? bench.note.trim() : `填报于 ${bench.filledAt.slice(0, 10)}`,
    });
  }
}
