// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Score 面板的层级规则（纯函数，界面与 run-scorecard 端点共用一条）。
// 评分按「Run 总览 → 成员会话」两级递进，Run 这一层只在这次运行有多个成员会话时
// 成立：run 级评分审的是成员之间的编排（交接、并行、收敛、纪律汇总），单会话
// （solo，或图里只挂一个会话——Graph N=1）没有编排可审，run 分只会退化成会话分
// 的噪声副本。此时根就是那个会话：面板直接展示会话评分，不出 Run 总览，端点也
// 不出卡。

export type ScoreLevel = 'overview' | 'session';

/** Run 层成立的最少成员会话数 */
export const RUN_SCORE_MIN_MEMBERS = 2;

/** 选中成员为空 → Run 总览；选中了成员 → 该成员的会话视图；成员不足 → 恒为会话视图 */
export function scoreLevelOf(memberCount: number, selectedTaskId: string | null): ScoreLevel {
  if (memberCount < RUN_SCORE_MIN_MEMBERS) return 'session';
  return selectedTaskId == null ? 'overview' : 'session';
}
