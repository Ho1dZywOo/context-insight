// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// D4 完成效率（加权维）：token 25% + LLM 时长 15% + 工具时长 15% + 并行度 25% + 轮次 10% + 压缩 10%。
// token 代表"真正干了多少活"、并行度代表"活干得顺不顺"，各占大头；双时长分开评
//（哪个贵罚哪个，模型慢还是工具慢直接落在分上）；并行度只奖不罚（串行=持平 0.8，
// 任务天生串行不该挨罚）。轮次与压缩信息都与 token/时长重叠（碎开销 / 水位失控的
// 代价已计在 token 里），只补大项罚不到的信号，各 10% 轻罚。浪费只归因不扣分
//（防双重计账）。

import type { DimensionDefinition, ScoreItemSchema } from '../core/schema';

const items: ScoreItemSchema[] = [
  { id: 'D4.tokens', dimension: 'D4', name: 'token 用量', scorerKind: 'baseline-compare', weight: 0.25, note: '一共用了多少 token，和基线相比是多是少' },
  { id: 'D4.llmTime', dimension: 'D4', name: '模型耗时', scorerKind: 'baseline-compare', weight: 0.15, note: '模型思考和生成所花的总时间，和基线相比' },
  { id: 'D4.toolTime', dimension: 'D4', name: '工具耗时', scorerKind: 'baseline-compare', weight: 0.15, note: '工具调用所花的总时间，和基线相比' },
  { id: 'D4.parallel', dimension: 'D4', name: '并行情况', scorerKind: 'rule', weight: 0.25, note: '多个会话是在同时工作，还是一个接一个。完全依次执行得 80 分，两个会话始终同时工作得 100 分，只加分不扣分' },
  { id: 'D4.turns', dimension: 'D4', name: '对话轮数', scorerKind: 'baseline-compare', weight: 0.10, note: '来回对话了多少轮，和基线相比' },
  { id: 'D4.compaction', dimension: 'D4', name: '上下文压缩', scorerKind: 'rule', fold: 'per-session-mean', weight: 0.10, note: '上下文被压缩了几次。每压缩一次扣 20 分，压缩 5 次及以上为 0 分' },
  { id: 'D4.waste', dimension: 'D4', name: '用量去向', scorerKind: 'rule', diagnostic: true, note: 'token 主要花在了哪里。只作解释，不扣分' },
];

export const d4Efficiency: DimensionDefinition = {
  id: 'D4',
  name: '完成效率',
  english: 'Efficiency',
  role: 'weighted',
  weightInTotal: 0.15,   // 起步建议 10~15%（设计 §1），待基线语料攒多后校准
  items,
  aggregation: { kind: 'weighted-average' },
};
