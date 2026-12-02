// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分的装配产物类型：view-model（清单索引 → 节点/尝试）+ 成员会话引用
// （DB 行）折叠成评分器直接消费的纯数据。时间统一成毫秒时间戳（null = 无数据），
// 评分器不再碰 ISO 字符串、不再认得 SessionRef / NodeInstance。

import type { FailureKind } from '@/lib/run/failure-attribution';
import type { SessionFootprint } from '@/lib/run/model';
import type { SessionTexts } from './footprint';

/** 一个成员会话在评分眼里的事实（去重到 DB 行） */
export interface SessionFacts {
  /** 成员 taskId（会话行可能没 join 上） */
  taskId: string | null;
  rowId: string | null;
  turns: number;
  totalTokens: number;
  /** 行为统计（attachSessionScores 现算；没跑过的行 null） */
  toolCalls: number | null;
  userTurns: number | null;
  questionCalls: number | null;
  /** 痕迹：写入路径 / 说明里的写入边界 / 自报偏差等（没导入的行 null） */
  footprint: SessionFootprint | null;
  /** 规则层 D2（没跑过的行 null） */
  ruleD2: number | null;
  violations: number;
  suspects: number;
  startTime: number | null;
  endTime: number | null;
}

export interface AttemptFacts {
  ordinal: number;
  status: 'passed' | 'failed' | 'running' | 'stopped' | 'unknown';
  /** 尝试有效跨度：首次会话开始 → 末次会话结束（与时间轴口径同源 attemptSpanMs） */
  start: number | null;
  end: number | null;
  spanMs: number | null;
  verification: { type: string; status: string; reason: string | null };
  exec: SessionFacts | null;
  verify: SessionFacts | null;
  /** 这次会话验收作废：验收会话自己写了产物（独立性缺失，通过不可信） */
  verifyVoided: boolean;
}

export interface NodeFacts {
  key: string;
  nodeId: string;
  generation: number;
  taskType: 'agent' | 'bash' | 'generator' | 'workflow';
  status: 'passed' | 'failed' | 'running' | 'stopped' | 'pending' | 'carried' | 'unknown';
  executionState: 'executed' | 'not_run' | 'carried';
  attempts: AttemptFacts[];
  /** 依赖的来源节点实例 key（全部代际，原样） */
  predecessorKeys: string[];
  parentKey: string | null;
  runOnFailure: boolean | null;
  totalTokens: number;
  failedTokens: number;
  verifyTokens: number;
  activeMs: number;
  failedMs: number;
  turns: number;
  /** 失败归因（attributeFailures 同源；无失败尝试 null） */
  failure: { kind: FailureKind | null; envCount: number; sameCause: boolean } | null;
  /** 误杀：某次失败之后的下一次尝试什么都没改就通过了（验收把对的判成了错的） */
  falseReject: boolean;
  /** 被判误杀的失败尝试烧掉的 token（重试损耗不再计这部分——那不是执行方的浪费） */
  falseRejectTokens: number;
}

export interface RunTiming {
  /** 最早会话开始 → 最晚会话结束 */
  wallMs: number | null;
  /** Σ 成员会话跨度（活跃时长） */
  activeMs: number;
  /** 实际并行度 = activeMs ÷ wallMs */
  parallelism: number | null;
  /** 这张依赖图的并行度理论上限 = activeMs ÷ 最长依赖链 */
  achievableParallelism: number | null;
  criticalPathMs: number | null;
  /** 全部成员会话都不在跑的最长空档 */
  maxGapMs: number | null;
  /** Σ（下游开始 − 上游结束），只算正数 */
  handoffWaitMs: number | null;
}

export interface RunAssembledInput {
  runId: string;
  name: string | null;
  status: NodeFacts['status'];
  exportDataComplete: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  /** 全部节点实例（主图 + 子图，含被回滚取代的旧代）——成本类子项的口径 */
  nodes: NodeFacts[];
  /** 每个 nodeId 的最新一代实例——结果类子项的口径 */
  latest: NodeFacts[];
  rollbacks: number;
  subgraphCount: number;
  /** 全部成员会话（图成员 + 主控 / 独立会话，去重到行） */
  sessions: SessionFacts[];
  /** 不属于任何节点的成员会话（主控 / 独立会话） */
  mainSessions: SessionFacts[];
  /** 成员会话交给 LLM 评审的原文（任务说明 / 报告 / 命令），按会话行 id；规则层不可评的行不在 */
  texts: Record<string, SessionTexts>;
  timing: RunTiming;
  /** 成员总数 / join 上 DB 行的成员数（覆盖缺口披露用） */
  members: { total: number; linked: number };
}
