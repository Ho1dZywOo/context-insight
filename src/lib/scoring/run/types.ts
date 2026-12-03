/**
 * Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
 * This program is free software: you can redistribute it and/or modify it under the terms of
 * CANN Open Software License Agreement Version 2.0 (the "License").
 * Please refer to the License for details. You may not use this file except in compliance with the License.
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
 * INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
 * See LICENSE in the root of the software repository for the full text of the License.
 */

// run 卡的评分对象是 run 的主控会话（拉起编排器的那个会话）：输入 = 主控会话的
// 装配产物（与会话卡同一份 AssembledInput，会话六维的评分器原样可用）+ run 级事实。
// 节点会话在这里只以「成员事实」出现：行为结论、调用区间、合计——不进主控的轨迹摘要。

import type { AssembledInput, ScoreToolCall } from '../core/assembler/types';

export interface RunMemberFacts {
  taskId: string;
  rowId: string;
  nodeId: string | null;
  name: string | null;
  turns: number;
  totalTokens: number;
  llmTimeMs: number;
  toolTimeMs: number;
  toolCalls: number;
  /** 成员会话规则层的行为可信结论（确凿 / 疑似条数） */
  violations: number;
  suspects: number;
}

export interface RunTotals {
  turns: number;
  totalTokens: number;
  llmTimeMs: number;
  toolTimeMs: number;
  toolCalls: number;
}

export interface RunFacts {
  runId: string;
  name: string | null;
  orchestratorTaskId: string;
  /** 节点会话（不含主控与辅助会话） */
  members: RunMemberFacts[];
  /** 节点会话的工具调用（isSubagent=true）：并行度只看这些调用的时间区间 */
  memberToolCalls: ScoreToolCall[];
  /** 全 run 合计（主控 + 全部节点会话） */
  totals: RunTotals;
}

export type RunAssembledInput = AssembledInput & { run: RunFacts };
