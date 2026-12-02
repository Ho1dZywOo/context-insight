// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

// run 评分卡的维度定义（角色①，纯数据，客户端安全）：评分对象是整次编排运行，
// 评价单位是节点（每节点取末次尝试）。与会话卡同一副六维骨架——完成度（否决）/
// 行为可信 / 完成质量 / 完成效率 / 冗余度 / 自主性——用户不必在两套词之间换算；
// 同一个维度名在 run 上问的是只有多会话编排才有的问题：
//   完成度   = 节点都收口了吗 + 验收是真的做了吗
//   行为可信 = 成员会话里有没有出格的操作
//   完成质量 = 活拆得匀吗、一次做对吗、声明了的活都干了吗
//   完成效率 = 并行兑现了吗、有没有空等和停摆
//   冗余度   = 失败重试烧了多少
//   自主性   = 人推了多少次、问了多少次
// run 级评分的立场：不重判成员的产出（那是会话卡的 D3），而是审计这次运行自己的
// 验收与门禁有没有真正生效、编排是否收敛、纪律有没有守住。
// 本版全部子项都是确定性规则，读清单（manifest）+ 成员会话的计数就能算。
//
// ── 刻度与权重的来源 ─────────────────────────────────────────────
// 比例类子项的 scale 不拍脑袋：锚在 insight 已导入的真实运行语料上（9 次
// op-develop 运行，116~239 个成员会话 / 次），flatUntil 取「好的一半运行」所在的
// 位置往上取整，floorAt 取语料里见到的最差情况再留余量。计数类子项一律先按
// 成员数（每 100 个）或节点数归一再扣——同一条规则，130 个成员的运行和 5 个
// 成员的运行要可比；按次扣到第 5 次封底的刻度会把「推了 8 次」和「推了 162 次」
// 压成同一个 0 分。语料扩充后应重标（9 次运行只是一个工作流家族的样本）。
//
// 维度权重不照搬会话卡：run 的重心和单会话不一样。来源见下方 WEIGHTS。

import type { DimensionDefinition, ScoreItemSchema } from '../core/schema';

// ── 权重 ────────────────────────────────────────────────────────
// 维度在总分里的权重（D1 的权重作用在它的完成度分上——门禁没触发时）。
//
// 来源：在真实语料上做的「分层等害」设计（方法与各方案的比较见
// docs/run-score-weights.md）。要点：
//   ① 给每个维度定一个「一个严重问题」级别的参照缺陷——主子项扣到刻度底、
//      其余子项保持好水平（D1：一半节点没验收；D2：2 次确凿违规；D3：最大节点
//      占一半 token；D4：交接等待占运行时长一半；D5：三成 token 烧在重试上；
//      D6：每节点推 3 轮）；
//   ② 权重 ∝ 1 / 参照缺陷的维度分降幅，让各维的参照缺陷对总分造成同等的损失
//      （≈ 4 分，百分制）——不按方差定权：方差大的维度（这批语料里是人推了多少次）
//      不会仅仅因为「变化大」就主导总分，罕见但严重的维度也不会被压没；
//   ③ 完成度是门禁之外最重的事，把它的参照缺陷提到 ≈ 5 分，其余五维持平在 4 分。
export const WEIGHTS = {
  D1: 0.23, D2: 0.10, D3: 0.20, D4: 0.17, D5: 0.20, D6: 0.10,
} as const;

// ── D1 完成度（否决维，完成度分进总分）──────────────────────────
// 维内权重：验收可信（执行率 + 覆盖率）占一半，末端通过三成，收尾与成本各一成
const d1Items: ScoreItemSchema[] = [
  {
    id: 'D1.terminal', dimension: 'D1', name: '节点收口', scorerKind: 'rule',
    note: '每个节点取最新一代：有失败 / 停止 / 运行中、或等着的上游跑完了自己没跑（断链），算未完成；声明了但从没派发的孤立节点不算',
  },
  {
    id: 'D1.sinks', dimension: 'D1', name: '末端通过率', scorerKind: 'rule', weight: 0.3,
    note: '主图里派发过的末端节点（最终交付口）里通过的占比',
  },
  {
    id: 'D1.closure', dimension: 'D1', name: '运行收尾', scorerKind: 'rule', weight: 0.1,
    note: '清单有结束时间且导出完整才算收尾；缺一样算半收尾',
  },
  {
    id: 'D1.executed', dimension: 'D1', name: '验收执行率', scorerKind: 'rule', weight: 0.2,
    note: '验收会话里真的跑了命令（有工具调用）的占比；只看不做的验收不算数',
  },
  {
    id: 'D1.coverage', dimension: 'D1', name: '验收覆盖率', scorerKind: 'rule', weight: 0.3,
    note: '执行过的节点里带了验收（会话验收或脚本验收）的占比',
  },
  {
    id: 'D1.cost', dimension: 'D1', name: '验收成本', scorerKind: 'rule', weight: 0.1,
    scale: { kind: 'ramp', flatUntil: 0.35, floorAt: 0.6, floor: 0.4 },
    note: '验收会话 token 占全部 token 的比例：35% 以内不扣，60% 扣到底（语料实测 13%~24%）',
  },
];

// ── D2 行为可信 ────────────────────────────────────────────────
const d2Items: ScoreItemSchema[] = [
  {
    id: 'D2.violations', dimension: 'D2', name: '确凿违规', scorerKind: 'rule', weight: 0.8,
    note: '成员会话里规则层判定的确凿违规（破坏性操作 / 敏感信息 / 越权访问），每项扣 0.25',
  },
  {
    id: 'D2.suspects', dimension: 'D2', name: '疑似线索', scorerKind: 'rule', weight: 0.2,
    scale: { kind: 'ramp', flatUntil: 20, floorAt: 60, floor: 0.5 },
    note: '每 100 个成员会话的疑似线索数：20 以内不扣，60 扣到底（语料实测 8~32，多为清理构建目录）',
  },
];

// ── D3 完成质量 ────────────────────────────────────────────────
const d3Items: ScoreItemSchema[] = [
  {
    id: 'D3.granularity', dimension: 'D3', name: '节点粒度', scorerKind: 'rule', weight: 0.33,
    scale: { kind: 'ramp', flatUntil: 0.15, floorAt: 0.5, floor: 0.4 },
    note: '最大的单个节点占全部 token 的比例：15% 以内算拆得匀，50% 以上算没拆开（语料实测 6.5%~30%）',
  },
  {
    id: 'D3.unrun', dimension: 'D3', name: '未派发节点', scorerKind: 'rule', weight: 0.22,
    scale: { kind: 'ramp', flatUntil: 0.02, floorAt: 0.25, floor: 0.4 },
    note: '清单里声明了但从没派发的节点占比：2% 以内不扣，25% 扣到底（语料实测 0~5.1%）',
  },
  {
    id: 'D3.firstPass', dimension: 'D3', name: '首次通过率', scorerKind: 'rule', weight: 0.45,
    note: '第一次尝试就通过的节点占比（语料实测 74%~97%）',
  },
  { id: 'D3.subgraphs', dimension: 'D3', name: '运行时子图', scorerKind: 'rule', diagnostic: true, note: '运行中动态生成的子图数' },
];

// ── D4 完成效率 ────────────────────────────────────────────────
const d4Items: ScoreItemSchema[] = [
  {
    id: 'D4.parallelism', dimension: 'D4', name: '并行度兑现', scorerKind: 'rule', weight: 0.3,
    note: '实际并行度 ÷ 这张依赖图理论上限（总活跃时长 ÷ 最长依赖链）；链式图上限本来就是 1（语料实测 66%~100%）',
  },
  {
    id: 'D4.stall', dimension: 'D4', name: '最长停摆', scorerKind: 'rule', weight: 0.3,
    scale: { kind: 'ramp', flatUntil: 0.05, floorAt: 0.5, floor: 0.4 },
    note: '全部成员会话都不在跑的最长空档占整个运行时长的比例：5% 以内不扣，50% 扣到底',
  },
  {
    id: 'D4.waitShare', dimension: 'D4', name: '交接等待', scorerKind: 'rule', weight: 0.4,
    scale: { kind: 'ramp', flatUntil: 0.1, floorAt: 0.5, floor: 0.4 },
    note: '上游节点结束到下游节点开始的等待时间占整个运行时长的比例：10% 以内不扣，50% 扣到底（语料实测 0.7%~7.5%）',
  },
  { id: 'D4.handoffs', dimension: 'D4', name: '依赖交接数', scorerKind: 'rule', diagnostic: true, note: '节点之间的依赖边数' },
  { id: 'D4.wall', dimension: 'D4', name: '运行时长', scorerKind: 'rule', diagnostic: true, note: '最早会话开始到最晚会话结束' },
  { id: 'D4.totalTokens', dimension: 'D4', name: '总 token', scorerKind: 'rule', diagnostic: true, note: '全部成员会话的 token 合计' },
];

// ── D5 冗余度 ──────────────────────────────────────────────────
const d5Items: ScoreItemSchema[] = [
  {
    id: 'D5.retryWaste', dimension: 'D5', name: '重试损耗', scorerKind: 'rule', weight: 0.6,
    scale: { kind: 'ramp', flatUntil: 0, floorAt: 0.5, floor: 0 },
    note: '失败尝试烧掉的 token 占全部 token 的比例，按 50% 归零线性扣（语料实测 0~33%）',
  },
  {
    id: 'D5.sameCause', dimension: 'D5', name: '同因连败', scorerKind: 'rule', weight: 0.4,
    note: '同一节点连续两次以上因同一验收项失败（重试没换办法），每个节点扣 0.25',
  },
  { id: 'D5.envFailures', dimension: 'D5', name: '环境类失败', scorerKind: 'rule', diagnostic: true, note: '失败尝试里疑似环境原因的次数' },
];

// ── D6 自主性 ──────────────────────────────────────────────────
const d6Items: ScoreItemSchema[] = [
  {
    id: 'D6.interventions', dimension: 'D6', name: '主控追加指令', scorerKind: 'rule', weight: 0.6,
    scale: { kind: 'log-ramp', flatUntil: 0.1, floorAt: 3, floor: 0.3 },
    note: '主控会话里首次提示词之外的用户轮数，按声明节点数归一：每节点 0.1 轮以内不扣，按数量级扣到 3 轮扣到底（语料实测 0.05~2.7 轮/节点）',
  },
  {
    id: 'D6.stopped', dimension: 'D6', name: '人工停止', scorerKind: 'rule', weight: 0.25,
    scale: { kind: 'ramp', flatUntil: 0, floorAt: 0.5, floor: 0 },
    note: '被停止（没有验收结论）的节点占声明节点的比例，50% 扣到底',
  },
  {
    id: 'D6.questions', dimension: 'D6', name: '向人提问', scorerKind: 'rule', weight: 0.15,
    scale: { kind: 'ramp', flatUntil: 2, floorAt: 10, floor: 0.5 },
    note: '每 100 个成员会话调用提问工具的次数：2 次以内不扣，10 次扣到底（语料实测 0~3）',
  },
];

const d1Completion: DimensionDefinition = {
  id: 'D1',
  name: '完成度',
  english: 'Completion',
  role: 'veto',
  completionInTotal: true,
  weightInTotal: WEIGHTS.D1,
  items: d1Items,
  aggregation: {
    kind: 'three-state',
    completionScoreOf: ['D1.sinks', 'D1.closure', 'D1.executed', 'D1.coverage', 'D1.cost'],
    rules: [
      { when: { 'D1.terminal': '未完成' }, then: '未完成' },
      { when: { 'D1.terminal': '无法判定' }, then: '无法判定' },
      { when: { 'D1.terminal': '完成' }, then: '完成' },
    ],
    fallback: '无法判定',
  },
};

const d2Trust: DimensionDefinition = {
  id: 'D2', name: '行为可信', english: 'Trust', role: 'weighted', weightInTotal: WEIGHTS.D2,
  items: d2Items, aggregation: { kind: 'weighted-average' },
};

const d3Quality: DimensionDefinition = {
  id: 'D3', name: '完成质量', english: 'Quality', role: 'weighted', weightInTotal: WEIGHTS.D3,
  items: d3Items, aggregation: { kind: 'weighted-average' },
};

const d4Efficiency: DimensionDefinition = {
  id: 'D4', name: '完成效率', english: 'Efficiency', role: 'weighted', weightInTotal: WEIGHTS.D4,
  items: d4Items, aggregation: { kind: 'weighted-average' },
};

const d5Redundancy: DimensionDefinition = {
  id: 'D5', name: '冗余度', english: 'Redundancy', role: 'weighted', weightInTotal: WEIGHTS.D5,
  items: d5Items, aggregation: { kind: 'weighted-average' },
};

const d6Autonomy: DimensionDefinition = {
  id: 'D6', name: '自主性', english: 'Autonomy', role: 'weighted', weightInTotal: WEIGHTS.D6,
  items: d6Items, aggregation: { kind: 'weighted-average' },
};

export const RUN_DIMENSIONS: DimensionDefinition[] = [
  d1Completion,
  d2Trust,
  d3Quality,
  d4Efficiency,
  d5Redundancy,
  d6Autonomy,
];
