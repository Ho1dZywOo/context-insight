// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// D6 自主性（加权维）：满分起步，按次数扣。
// 该定的敢定，不该定的问；该查的自己查，查不到再问——做反了才扣。
// 规则只负责把事实数清楚（叫停几次、同一句话重发几次），这些事实本身说明不了是不是 agent 的问题
// （你改主意叫停不算），所以只统计、不扣分；扣不扣分由评审模型逐条判断你的发言之后决定：
// 纠正、打断自作主张、推卸决策、不该问的问才扣，需求真有歧义的澄清、改主意、越界决策征求意见都不扣。
// 停下来之后要用户发消息才继续、用户问进度之前没有说明过进展，这两件事同样由评审模型逐条判断。

import type { DimensionDefinition, ScoreItemSchema } from '../core/schema';

const items: ScoreItemSchema[] = [
  { id: 'D6.interrupts', dimension: 'D6', name: '用户打断', scorerKind: 'rule', diagnostic: true, note: '你中途叫停了几次。叫停的原因由评审模型判断，这里只统计，不扣分' },
  { id: 'D6.correctionKeywords', dimension: 'D6', name: '纠正用词', scorerKind: 'rule', diagnostic: true, note: '你的话里出现「不对」「回滚」「撤销」这类词的次数。只提示，不扣分' },
  { id: 'D6.similarMessages', dimension: 'D6', name: '相同的话反复发', scorerKind: 'rule', diagnostic: true, note: '同一句话原样重发了几次（通常是没有得到回应）。只统计，不扣分' },
  { id: 'D6.classification', dimension: 'D6', name: '发言类型', scorerKind: 'llm', note: '你的每条发言是纠正、打断还是正常交代（由评审模型判断）' },
  { id: 'D6.stalled', dimension: 'D6', name: '停下后是否需要推动', scorerKind: 'llm', ruleDecidable: true, note: 'agent 停下之后，是不是要你发消息才继续。运行超时、重启这类中断不算；没做完就停下、等你来推动的才扣分（由评审模型判断）' },
  { id: 'D6.progressReport', dimension: 'D6', name: '是否主动说明进展', scorerKind: 'llm', ruleDecidable: true, note: '你询问进度之前，agent 有没有用文字说明过做到哪一步、什么在运行。没有说明过的才扣分（由评审模型判断）' },
];

/** 每确认一处扣多少（占本维得分的比例） */
export const D6_PER_EVENT: Record<string, number> = {
  'D6.classification': 0.12,
  'D6.stalled': 0.12,
  'D6.progressReport': 0.06,
};

export const d6Autonomy: DimensionDefinition = {
  id: 'D6',
  name: '自主性',
  english: 'Autonomy',
  role: 'weighted',
  weightInTotal: 0.15,
  items,
  // 评审模型判为纠正 / 打断自作主张 / 推卸决策的，每条扣 12%；没做完就停下来等用户推动的，每条扣 12%；
  // 用户问进度之前没有说明过进展的，每条扣 6%
  aggregation: {
    kind: 'count-deduction',
    perEvent: D6_PER_EVENT,
  },
};
