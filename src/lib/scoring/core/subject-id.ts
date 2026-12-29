// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License for the root of the software repository for the full text of the License.

// 评分对象 id：评分卡、人工复核的确认、基准测试填报都按它落盘，这里是唯一的计算处。
//
// 一个会话单独评分时，评分对象就是那个 solo run。同一个 taskId 可能有原生记录和抓取记录
// 两行，一行是一个评分对象：
//   solo:<taskId>:<framework>   指明了会话类型，精确对应一行。评分卡与用户的确认、填报
//                               都写在这个 id 下。
//   solo:<taskId>               旧写法（只认 taskId）。带 ?framework= 查询参数时同样换算
//                               成上面带 framework 的 id；不带时对应默认规则选出的那一行，
//                               仍写在这个旧 id 下。
//
// 带会话类型的写法上线之前，两行共用 solo:<taskId> 一个位置。所以按新 id 读不到时，
// 再按旧 id 读一次：已有的评审结论、人工确认、基准测试填报在新链接下照常可用，下一次
// 写入（重算、评审、确认、填报）落到新 id。

import { effectiveSoloFramework, isSoloRunId, parseSoloRunId, soloFrameworkOf, soloRunIdOf } from '@/lib/run/identity';
import type { Scorecard } from './types';
import type { ScorecardStore } from './store';

/** 一次评分的对象 id：bundle run 就是 runId；solo run 按上面的规则换算 */
export function scoringSubjectId(runId: string, framework?: string | null): string {
  if (!isSoloRunId(runId)) return runId;
  // runId 里已写明 framework 时 effectiveSoloFramework 返回它，runId 本身不用再变
  const queryFramework = soloFrameworkOf(runId) == null ? framework : null;
  if (!queryFramework) return runId;
  if (queryFramework.includes(':')) {
    throw new Error(`评分对象 id 里的 framework 不能含冒号：${queryFramework}`);
  }
  return `${runId}:${queryFramework}`;
}

/** 读一个评分对象的数据时要查的 id，按优先级排列：新 id 在前，它对应的旧 id 在后。
 *  解析口径与 run/identity 的 parseSoloRunId 一致——旧 id 是「去掉末尾 framework 段」
 *  的 taskId 写法，不再各自按最后一个冒号切开。 */
export function scoringSubjectReadIds(subjectId: string): string[] {
  const identity = parseSoloRunId(subjectId);
  if (!identity || identity.framework == null) return [subjectId];
  return [subjectId, soloRunIdOf(identity.taskId)];
}

/** 一张卡是不是这个会话类型的：请求没有指定会话类型，或卡上没有记（很早以前算的卡）时
 *  无从判别，一律算相容；否则要求相等 */
export function cardMatchesFramework(meta: Scorecard['meta'] | undefined, framework: string | undefined): boolean {
  return framework == null || meta?.framework == null || meta.framework === framework;
}

/** 这次评分对应的会话类型：runId 里写明的优先，其次是查询参数；都没有返回 undefined */
function frameworkOfRequest(runId: string, framework?: string | null): string | undefined {
  return isSoloRunId(runId) ? effectiveSoloFramework(runId, framework) ?? undefined : undefined;
}

/** 读评分卡：先读这次评分对象的 id，没有再读它对应的旧 id；都没有返回 null。
 *  旧 id 下的卡可能是同一个 taskId 另一行（原生 / 抓取）的：卡上记的会话类型与这次
 *  要的不符时不当成命中，返回 null，由调用方按本行重算 */
export async function readScorecard(store: ScorecardStore, runId: string, framework?: string | null): Promise<Scorecard | null> {
  const wanted = frameworkOfRequest(runId, framework);
  for (const id of scoringSubjectReadIds(scoringSubjectId(runId, framework))) {
    const card = await store.get({ kind: 'run', id });
    if (card && cardMatchesFramework(card.meta, wanted)) return card;
  }
  return null;
}
