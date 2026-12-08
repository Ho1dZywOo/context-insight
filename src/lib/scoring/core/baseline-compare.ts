// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 基线对比评分器：本次 / 基线比值 → 分。基线 = 一个标杆 session（同类任务各一，页面「设为基线」
// 写入），不是语料分布。没有基线就没有比较的依据：这一项不出分（不适用，也不算评审缺口），
// 用量照实写在说明里；度量本身测不到 → 无法评判。

import type { AssembledInput } from './assembler/types';
import { Scorer, okResult, notApplicable, type ScorerContext } from './scorer';
import type { ScoreItemSchema } from './schema';
import type { SubItemResult } from './types';
import { displayBaselineValue } from './baseline/service';
import { loadSessionBaseline, ratioGrade, ratioScore } from './baseline/session-baseline';

export interface BaselineCompareConfig {
  baselineKey: string;
  measure: (input: AssembledInput) => number | null;
  /** 测不到这个量时的原因（如非 proxy 无 wire） */
  notApplicableNote: string;
  unit?: string;
}

export class BaselineCompareScorer extends Scorer {
  readonly id: string;
  readonly needs = ['measures'] as const;

  constructor(private readonly def: ScoreItemSchema, private readonly cfg: BaselineCompareConfig) {
    super();
    this.id = def.id;
  }

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const value = this.cfg.measure(ctx.input);
    if (value == null) return notApplicable(ctx.def, this.cfg.notApplicableNote);

    const base = await loadSessionBaseline(ctx.input.taskType);
    const ref = base?.metrics[this.cfg.baselineKey];
    // 没有基线 → 不出分（见文件头）
    if (!base || !ref) {
      const reason = !base ? '还没有设置基线' : '基线里没有这项数据';
      const amount = this.cfg.unit ? `${value.toLocaleString('en-US')} ${this.cfg.unit}` : String(value);
      return notApplicable(ctx.def, `${reason}，无法比较（本次 ${amount}）`, { naKind: 'absent' });
    }
    const pos = ratioScore(value, ref.value);
    const grade = ratioGrade(value, ref.value);
    const ratio = ref.value > 0 ? value / ref.value : Infinity;
    // 基线为 0 时比值退化（除零）：公式不拼"比值 Infinity"这种误导性字样，直接说结论
    const ratioText = ref.value > 0 ? `${Math.round(ratio * 100)}%` : grade;
    // 概要参考：基线与本次模型不同 → 比值参考性降级，明说（对比信息进不了分）
    const currentModels = new Set(ctx.input.turns.map(t => t.model).filter((m): m is string => m != null));
    const baseModel = base.context?.models?.find(m => currentModels.has(m));
    const modelNote = base.context && base.context.models.length > 0 && !baseModel
      ? `；基线是 ${base.context.models.join('/')} 跑的，与本次模型不同，比值仅供参考`
      : '';
    return okResult(ctx.def, {
      value,
      unit: this.cfg.unit ?? ref.unit,
      baselineScore: pos,
      score: pos,
      formula: `基线「${base.label.slice(0, 16)}」用量 ${displayBaselineValue(ref.value, ref.unit)}，本次 ${displayBaselineValue(value, ref.unit)} → 本次是基线的 ${ratioText} → 得分 ${Math.round(pos * 100)} 分`,
      evidence: [],
      note: `${grade}（基准设于 ${base.computedAt.slice(0, 10)}${modelNote}）`,
    });
  }
}
