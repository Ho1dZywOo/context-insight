// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// solo run 合成层（design: docs/design/run-first-architecture/design.md §3.2/3.3，
// 刀H）。无 run 归属的 session 读取时合成为 solo run（id 写法见 run/identity）：
// 不落盘（run-store 只持有真 bundle），由最小 manifest → parseAndIndex →
// buildViewModel 复用既有解析/布局/视图链——退化图（单节点/单 attempt/
// 第 1 次运行带）零手写几何，结构工作台零改动消费。

import type { PrismaClient } from '@prisma/client';
import { BUNDLE_SCHEMA, BUNDLE_VERSION } from '@/lib/run/model';
import { parseAndIndex, type RunIndex } from '@/lib/run/reader';
import { resolveSessionRow, type SessionRowSelection } from '@/lib/run/session-link';
import type { SessionRef } from '@/lib/run/model';
import { parseSoloRunId, soloRunIdOf } from '@/lib/run/identity';

export interface SoloRunDetail {
  ref: SessionRef;
  index: RunIndex;
  selection: SessionRowSelection;
}

/** solo run id → 会话行。按 taskId 定位会话的入口都从这里走，不再各自查库：
 *  runId 写明了 framework 就精确命中；只写了 taskId 就按默认规则选行，并在
 *  selection 里说明。queryFramework 只对旧写法（solo:<taskId>）生效，是评分、
 *  导出端点早先支持的 `?framework=` 消歧参数；runId 里写了 framework 时以
 *  runId 为准。会话不存在返回 null。 */
export async function resolveSoloSession(
  runId: string,
  prisma: PrismaClient,
  queryFramework?: string | null,
): Promise<{ ref: SessionRef; selection: SessionRowSelection } | null> {
  const identity = parseSoloRunId(runId);
  if (!identity) return null;
  const choice = await resolveSessionRow(identity.taskId, prisma, identity.framework ?? queryFramework);
  if (choice || identity.framework == null) return choice;
  // 旧链接里的 taskId 本身带冒号，被切成了「taskId:framework」而精确查找查无
  // 此行：把整段当 taskId 再找一次（有行就按默认规则选，并如实标成默认选的）
  return resolveSessionRow(`${identity.taskId}:${identity.framework}`, prisma);
}

/** solo run 详情（run 详情端点 / 节点实例端点用）；签名同 resolveSoloSession */
export async function resolveSoloRun(
  prisma: PrismaClient,
  runId: string,
  queryFramework?: string | null,
): Promise<SoloRunDetail | null> {
  const choice = await resolveSoloSession(runId, prisma, queryFramework);
  if (!choice) return null;
  return { ...choice, index: soloRunIndex(choice.ref) };
}

/** 最小合法 manifest → RunIndex：单 session 成员 + execute 图注解。
 *  solo 只有一个主 Agent，nodeId 固定为 主Agent，避免把 session GUID
 *  当作展示名；attemptResult 恒 succeeded（会话存在即已尝试，节点状态 passed）。
 *  导出供纯函数复用/测试（不触 DB）。 */
export function soloRunIndex(ref: SessionRef): RunIndex {
  return parseAndIndex({
    schema: BUNDLE_SCHEMA,
    version: BUNDLE_VERSION,
    id: soloRunIdOf(ref.taskId),
    kind: 'workflow',
    name: ref.label,
    startedAt: ref.startTime,
    finishedAt: ref.endTime,
    data: {
      exportDataComplete: true,
      members: [{
        id: 'solo-session',
        kind: 'session',
        name: ref.label,
        sessionId: ref.taskId,
        location: 'solo',
        startedAt: ref.startTime,
        finishedAt: ref.endTime,
        annotation: {
          graph: {
            role: 'execute',
            nodeId: '主Agent',
            generation: 0,
            attempt: 1,
            attemptResult: 'succeeded',
          },
        },
      }],
      relations: [],
    },
  });
}
