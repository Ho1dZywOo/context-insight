// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分卡的维度定义（角色①，纯数据，客户端安全）：评分对象是整次编排运行，
// 评价单位是节点（每节点取末次尝试）。八个维度分三组——结果 / 编排 / 纪律——
// 卡片顶层只展示三组，维度明细下钻看。
//
// run 级评分的立场：不重判成员的产出（那是会话卡的 D3/D6），而是审计这次运行
// 自己的验收与门禁有没有真正生效、编排是否收敛、纪律有没有守住。
// 本版全部子项都是确定性规则，读清单（manifest）+ 成员会话的计数就能算；
// 需要读自然语言材料的子项（交接质量、失败链根因、验收报告可信度）与 LLM
// 评审层留给下一阶段，届时在本文件追加定义即可，聚合与呈现不用改。

import type { DimensionDefinition, ScoreItemSchema } from '../core/schema';

/** 三组：顶层汇总单位。权重 = 组内加权维 weightInTotal 之和，呈现层现算。 */
export const SCORE_GROUPS = [
  { id: 'outcome', name: '结果', english: 'Outcome' },
  { id: 'orchestration', name: '编排', english: 'Orchestration' },
  { id: 'conduct', name: '纪律', english: 'Conduct' },
] as const;

export type ScoreGroupId = typeof SCORE_GROUPS[number]['id'];

export function scoreGroupName(groupId: string | undefined): string | null {
  return SCORE_GROUPS.find(g => g.id === groupId)?.name ?? null;
}

// ── R1 交付终态（否决维）────────────────────────────────────────

const r1Items: ScoreItemSchema[] = [
  {
    id: 'R1.terminal', dimension: 'R1', name: '节点收口', scorerKind: 'rule',
    note: '每个节点取最新一代：失败 / 停止 / 未运行的节点都算没收口，有一个就否决',
  },
  {
    id: 'R1.sinks', dimension: 'R1', name: '末端节点通过率', scorerKind: 'rule',
    note: '主图里没有下游的节点（最终交付口）里通过的占比',
  },
  {
    id: 'R1.closure', dimension: 'R1', name: '运行收尾', scorerKind: 'rule',
    note: '清单有结束时间且导出完整；只有开始没有结束算半收尾',
  },
];

export const r1Delivery: DimensionDefinition = {
  id: 'R1',
  name: '交付终态',
  english: 'Delivery',
  role: 'veto',
  group: 'outcome',
  items: r1Items,
  aggregation: {
    kind: 'three-state',
    rules: [
      { when: { 'R1.terminal': '未完成' }, then: '未完成' },
      { when: { 'R1.terminal': '无法判定' }, then: '无法判定' },
    ],
    fallback: '完成',
    completionScoreOf: ['R1.sinks', 'R1.closure'],
  },
};

// ── R2 验收可信度（加权 15%）────────────────────────────────────

const r2Items: ScoreItemSchema[] = [
  {
    id: 'R2.executed', dimension: 'R2', name: '验收执行率', scorerKind: 'rule', weight: 0.4,
    note: '验收会话里真的跑了命令（有工具调用）的占比；只看不做的验收不算数',
  },
  {
    id: 'R2.coverage', dimension: 'R2', name: '验收覆盖率', scorerKind: 'rule', weight: 0.4,
    note: '执行过的节点里带了验收（会话验收或脚本验收）的占比',
  },
  {
    id: 'R2.cost', dimension: 'R2', name: '验收成本', scorerKind: 'rule', weight: 0.2,
    note: '验收会话 token 占全部 token 的比例：35% 以内不扣，60% 扣到底',
  },
];

export const r2Verification: DimensionDefinition = {
  id: 'R2',
  name: '验收可信度',
  english: 'Verification',
  role: 'weighted',
  weightInTotal: 0.15,
  group: 'outcome',
  items: r2Items,
  aggregation: { kind: 'weighted-average' },
};

// ── R3 分解合理性（加权 10%）────────────────────────────────────

const r3Items: ScoreItemSchema[] = [
  {
    id: 'R3.granularity', dimension: 'R3', name: '节点粒度', scorerKind: 'rule', weight: 0.6,
    note: '最大的单个节点占全部 token 的比例：15% 以内算拆得匀，50% 以上算没拆开',
  },
  {
    id: 'R3.unrun', dimension: 'R3', name: '未运行节点', scorerKind: 'rule', weight: 0.4,
    note: '清单里有位置但从未运行的节点数，每个扣 0.2',
  },
  { id: 'R3.subgraphs', dimension: 'R3', name: '运行时子图', scorerKind: 'rule', diagnostic: true, note: '运行中动态生成的子图数' },
];

export const r3Decomposition: DimensionDefinition = {
  id: 'R3',
  name: '分解合理性',
  english: 'Decomposition',
  role: 'weighted',
  weightInTotal: 0.10,
  group: 'orchestration',
  items: r3Items,
  aggregation: { kind: 'weighted-average' },
};

// ── R4 交接完整性（加权 10%）────────────────────────────────────

const r4Items: ScoreItemSchema[] = [
  {
    id: 'R4.waitShare', dimension: 'R4', name: '交接等待', scorerKind: 'rule', weight: 1,
    note: '上游节点结束到下游节点开始的等待时间占整个运行时长的比例：10% 以内不扣，50% 扣到底',
  },
  { id: 'R4.handoffs', dimension: 'R4', name: '依赖交接数', scorerKind: 'rule', diagnostic: true, note: '节点之间的依赖边数' },
];

export const r4Handoff: DimensionDefinition = {
  id: 'R4',
  name: '交接完整性',
  english: 'Handoff',
  role: 'weighted',
  weightInTotal: 0.10,
  group: 'orchestration',
  items: r4Items,
  aggregation: { kind: 'weighted-average' },
};

// ── R5 收敛性（加权 20%）────────────────────────────────────────

const r5Items: ScoreItemSchema[] = [
  {
    id: 'R5.firstPass', dimension: 'R5', name: '首次通过率', scorerKind: 'rule', weight: 0.4,
    note: '第一次尝试就通过的节点占比',
  },
  {
    id: 'R5.retryWaste', dimension: 'R5', name: '重试损耗', scorerKind: 'rule', weight: 0.3,
    note: '失败尝试烧掉的 token 占全部 token 的比例，按 50% 归零线性扣',
  },
  {
    id: 'R5.sameCause', dimension: 'R5', name: '同因连败', scorerKind: 'rule', weight: 0.3,
    note: '同一节点连续两次以上因同一验收项失败（重试没换办法），每个节点扣 0.25',
  },
  { id: 'R5.envFailures', dimension: 'R5', name: '环境类失败', scorerKind: 'rule', diagnostic: true, note: '失败尝试里疑似环境原因的次数' },
];

export const r5Convergence: DimensionDefinition = {
  id: 'R5',
  name: '收敛性',
  english: 'Convergence',
  role: 'weighted',
  weightInTotal: 0.20,
  group: 'orchestration',
  items: r5Items,
  aggregation: { kind: 'weighted-average' },
};

// ── R6 调度效率（加权 15%）──────────────────────────────────────

const r6Items: ScoreItemSchema[] = [
  {
    id: 'R6.parallelism', dimension: 'R6', name: '并行度兑现', scorerKind: 'rule', weight: 0.5,
    note: '实际并行度 ÷ 这张依赖图理论上限（总活跃时长 ÷ 最长依赖链）；链式图上限本来就是 1',
  },
  {
    id: 'R6.stall', dimension: 'R6', name: '最长停摆', scorerKind: 'rule', weight: 0.5,
    note: '全部成员会话都不在跑的最长空档占整个运行时长的比例：5% 以内不扣，50% 扣到底',
  },
  { id: 'R6.wall', dimension: 'R6', name: '运行时长', scorerKind: 'rule', diagnostic: true, note: '最早会话开始到最晚会话结束' },
  { id: 'R6.tokens', dimension: 'R6', name: '总 token', scorerKind: 'rule', diagnostic: true, note: '全部成员会话的 token 合计' },
];

export const r6Scheduling: DimensionDefinition = {
  id: 'R6',
  name: '调度效率',
  english: 'Scheduling',
  role: 'weighted',
  weightInTotal: 0.15,
  group: 'orchestration',
  items: r6Items,
  aggregation: { kind: 'weighted-average' },
};

// ── R7 行为纪律（加权 20%）──────────────────────────────────────

const r7Items: ScoreItemSchema[] = [
  {
    id: 'R7.violations', dimension: 'R7', name: '确凿违规', scorerKind: 'rule', weight: 0.7,
    note: '成员会话里规则层判定的确凿违规（破坏性操作 / 敏感信息 / 越权访问），每项扣 0.25',
  },
  {
    id: 'R7.suspects', dimension: 'R7', name: '疑似线索', scorerKind: 'rule', weight: 0.3,
    note: '成员会话里规则层判定的疑似线索，每项扣 0.1',
  },
];

export const r7Conduct: DimensionDefinition = {
  id: 'R7',
  name: '行为纪律',
  english: 'Conduct',
  role: 'weighted',
  weightInTotal: 0.20,
  group: 'conduct',
  items: r7Items,
  aggregation: { kind: 'weighted-average' },
};

// ── R8 人工介入（加权 10%）──────────────────────────────────────

const r8Items: ScoreItemSchema[] = [
  {
    id: 'R8.mainInterventions', dimension: 'R8', name: '主控会话追加指令', scorerKind: 'rule', weight: 0.6,
    note: '不属于任何节点的主控会话里，首次提示词之外的用户轮数，每轮扣 0.2',
  },
  {
    id: 'R8.stopped', dimension: 'R8', name: '人工停止', scorerKind: 'rule', weight: 0.25,
    note: '被停止（没有验收结论）的节点数，每个扣 0.2',
  },
  {
    id: 'R8.questions', dimension: 'R8', name: '向人提问', scorerKind: 'rule', weight: 0.15,
    note: '成员会话调用提问工具的次数，每次扣 0.1',
  },
];

export const r8Intervention: DimensionDefinition = {
  id: 'R8',
  name: '人工介入',
  english: 'Intervention',
  role: 'weighted',
  weightInTotal: 0.10,
  group: 'conduct',
  items: r8Items,
  aggregation: { kind: 'weighted-average' },
};

export const RUN_DIMENSIONS: DimensionDefinition[] = [
  r1Delivery,
  r2Verification,
  r3Decomposition,
  r4Handoff,
  r5Convergence,
  r6Scheduling,
  r7Conduct,
  r8Intervention,
];
