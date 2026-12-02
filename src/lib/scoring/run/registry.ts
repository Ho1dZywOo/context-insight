// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分注册表：run 维度定义 × 评分器。与会话注册表的差别：没有 profile 覆盖
// （run 维度的权重口径只有一套，校准后再谈覆盖）、没有用户自定义维——所以是
// 同步纯函数，不读盘。新增 run 维度 = definitions.ts 加定义 + scorers.ts 加评分器
// + 在此登记。

import type { DimensionDefinition } from '../core/schema';
import type { Scorer } from '../core/scorer';
import { RUN_DIMENSIONS } from './definitions';
import { runScorers } from './scorers';
import type { RunAssembledInput } from './types';

export interface RunRegistry {
  defs: DimensionDefinition[];
  scorerOf: Map<string, Scorer<RunAssembledInput>>;
}

export function loadRunRegistry(): RunRegistry {
  const defs: DimensionDefinition[] = RUN_DIMENSIONS;
  const scorerOf = new Map(runScorers().map(s => [s.id, s] as const));
  return { defs, scorerOf };
}
