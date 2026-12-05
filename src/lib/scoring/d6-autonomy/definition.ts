// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// D6 自主性（加权维）：满分起步，按次数扣（同类任务同框架比，不按密度折算）。
// 该定的敢定，不该定的问；该查的自己查，查不到再问——做反了才扣。
// 需求真有歧义的澄清不扣；用户主动补充不扣。具体扣分数值实现时校准。

import type { DimensionDefinition, ScoreItemSchema } from '../core/schema';

const items: ScoreItemSchema[] = [
  { id: 'D6.interrupts', dimension: 'D6', name: '用户打断', scorerKind: 'rule', note: '你中途叫停了多少次，按每百条你的发言折算' },
  { id: 'D6.correctionKeywords', dimension: 'D6', name: '纠正用词', scorerKind: 'rule', diagnostic: true, note: '你的话里出现「不对」「回滚」「撤销」这类词的次数。只提示，不扣分' },
  { id: 'D6.similarMessages', dimension: 'D6', name: '相同的话反复发', scorerKind: 'rule', note: '同一句话原样重发了几次（通常是没有得到回应）。按每百条你的发言折算' },
  { id: 'D6.classification', dimension: 'D6', name: '发言类型', scorerKind: 'llm', note: '你的每条发言是纠正、打断还是正常交代（由评审模型判断）' },
];

export const d6Autonomy: DimensionDefinition = {
  id: 'D6',
  name: '自主性',
  english: 'Autonomy',
  role: 'weighted',
  weightInTotal: 0.15,
  items,
  // 扣分数值待校准：打断、相似重发按「每百条用户发言的次数」计（10 条发言里出现 1 次，
  // 扣分与按次计的 0.15 / 0.08 相同）；LLM 分类按条计，加权重事件 0.12/条
  aggregation: {
    kind: 'count-deduction',
    perEvent: { 'D6.interrupts': 0.015, 'D6.similarMessages': 0.008, 'D6.classification': 0.12 },
  },
};
