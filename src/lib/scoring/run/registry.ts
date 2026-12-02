// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for the details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分注册表：run 维度定义 × 评分器。与会话卡同一副六维骨架（D1~D6），但是
// 另一套定义：run 卡**默认不吃**评分配置（profile）——profile 是用户给会话卡调的
// 口径，维度 id 相同不代表含义相同（会话 D4 量的是单会话的 token / 时长，run D4
// 量的是并行与空等），按 id 套过去只会改错对象。run 维度要单独可配时在这里接入，
// 以评分对象类型区分。没有用户自定义维——所以是同步纯函数，不读盘。
// 新增 run 维度 = definitions.ts 加定义 + scorers.ts 加评分器 + 在此登记。
// 会调 LLM 的子项在 scorers-llm.ts：候选挑选（llm-candidates）→ 提示词与判定（llm-judge）
// → 结果缓存（llm-cache），模型须先过金标集（llm-golden）才算验证过。

import type { DimensionDefinition } from '../core/schema';
import type { Scorer } from '../core/scorer';
import { RUN_DIMENSIONS } from './definitions';
import { runScorers } from './scorers';
import type { RunAssembledInput } from './types';

export interface RunRegistry {
  defs: DimensionDefinition[];
  scorerOf: Map<string, Scorer<RunAssembledInput>>;
}

/** 会调 LLM 的子项类型 */
const LLM_KINDS = new Set<string>(['llm', 'rule-with-llm']);

/** run 卡的底线：LLM 的结论只能进分数和披露，不能定罪——否决维的组合规则里不得
 *  出现会调 LLM 的子项；否决维里有这类子项时规则也不得用通配（'*' 会让任何子项的
 *  判定触发否决）。 */
export function assertLlmCannotVeto(defs: DimensionDefinition[]): void {
  for (const def of defs) {
    if (def.role !== 'veto' || def.aggregation.kind !== 'three-state') continue;
    const llmIds = new Set(def.items.filter(i => LLM_KINDS.has(i.scorerKind)).map(i => i.id));
    for (const rule of def.aggregation.rules) {
      for (const key of Object.keys(rule.when)) {
        if (llmIds.has(key)) throw new Error(`${def.id} 的否决规则引用了 LLM 子项 ${key}：LLM 只能提示疑似，不能触发否决`);
        if (key === '*' && llmIds.size > 0) throw new Error(`${def.id} 有 LLM 子项，否决规则不得用通配 '*'`);
      }
    }
  }
}

export function loadRunRegistry(): RunRegistry {
  const defs: DimensionDefinition[] = RUN_DIMENSIONS;
  assertLlmCannotVeto(defs);
  const scorerOf = new Map(runScorers().map(s => [s.id, s] as const));
  return { defs, scorerOf };
}
