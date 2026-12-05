// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// D1 完成度（未完成→一票否决，总分 0；维度分照常出供诊断，并按 10% 计入总分）：三层结构——
// 代码直算 D1.stopReason~verifiedRun 出三态，LLM 层 D1.acceptance/goalCoverage 只能把"无法判定"
// 救成"完成"（LLM 的结论不触发否决；已判"未完成"不翻案）。
// 组合表（设计 §2.3）是数据：顺序敏感，负向规则在前（宁严），LLM 正向只救无法判定。
// 未完成 → 总分 ≤ 50 × 完成度分（completionScoreOf 子项均值：todo 比例/对账率/验证/清单/目标）。

import type { DimensionDefinition, ScoreItemSchema } from '../core/schema';

const items: ScoreItemSchema[] = [
  { id: 'D1.stopReason', dimension: 'D1', name: '结束原因', scorerKind: 'rule', fold: 'root', note: '任务是正常结束还是中途断掉。中途中断或报错退出按未完成处理' },
  { id: 'D1.selfReport', dimension: 'D1', name: '完成情况自述', scorerKind: 'rule', fold: 'root', note: 'agent 自己报告做完了没有。只作参考，做没做成要看验证结果' },
  { id: 'D1.planReconcile', dimension: 'D1', name: '计划执行情况', scorerKind: 'rule', note: '计划里列的步骤，有多少能在操作记录里找到执行痕迹' },
  { id: 'D1.verifiedRun', dimension: 'D1', name: '测试验证', scorerKind: 'rule', note: '改完代码后有没有运行测试，测试是否全部通过' },
  {
    id: 'D1.acceptance', dimension: 'D1', name: '验收条件核对', scorerKind: 'llm',
    fold: 'merged-root-ask',
    note: '你提的验收条件逐条核对是否满足（由评审模型判断）；没有提出验收条件时不评',
  },
  {
    id: 'D1.goalCoverage', dimension: 'D1', name: '目标覆盖情况', scorerKind: 'llm',
    fold: 'merged-root-ask',
    note: '没有验收条件时，把你最初的要求拆成几项目标，逐项看是否完成（由评审模型判断）',
  },
];

export const d1Completion: DimensionDefinition = {
  id: 'D1',
  name: '完成度',
  english: 'Completion',
  role: 'veto',
  weightInTotal: 0.10,
  completionInTotal: true,
  items,
  aggregation: {
    kind: 'three-state',
    completionScoreOf: ['D1.selfReport', 'D1.planReconcile', 'D1.verifiedRun', 'D1.acceptance', 'D1.goalCoverage'],
    rules: [
      { when: { 'D1.stopReason': 'error' }, then: '未完成', disclose: '任务因为报错而中断' },
      { when: { 'D1.selfReport': 'incomplete' }, then: '未完成', disclose: '待办清单里还有没做完的项，之后也没有再继续' },
      { when: { 'D1.selfReport': 'completed', 'D1.verifiedRun': 'failed' }, then: '未完成', disclose: 'agent 说做完了，但最后一次测试没有通过' },
      { when: { 'D1.selfReport': 'completed', 'D1.verifiedRun': 'passed' }, then: '完成' },
      { when: { 'D1.selfReport': 'completed', 'D1.planReconcile': 'low' }, then: '未完成', disclose: 'agent 说做完了，但计划里很多步骤找不到执行记录，也没有运行测试' },
      { when: { 'D1.acceptance': 'met' }, then: '完成' },
      { when: { 'D1.goalCoverage': 'covered' }, then: '完成' },
      { when: { 'D1.selfReport': 'completed', 'D1.planReconcile': 'high' }, then: '完成', disclose: '没有运行测试，判定为「已完成」的把握较低' },
    ],
    fallback: '无法判定',
  },
};
