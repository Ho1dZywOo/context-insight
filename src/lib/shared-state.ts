// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the LICENSE in the root of the software repository for
// the full text of the License.

// 进程内只有一份的状态。
//
// 生产模式下 Next 给每个路由分别打包一份服务端代码，同一个模块会在一个进程里
// 存在好几份，模块顶部的变量各不相通。缓存这类需要整个进程共用的东西（启动时的
// 预热算一次，所有路由都能用）要放在这里，不能直接写成模块顶部的变量。

export function sharedState<T>(name: string, create: () => T): T {
  const key = Symbol.for(`context-insight:${name}`);
  const holder = globalThis as unknown as Record<symbol, unknown>;
  if (holder[key] === undefined) holder[key] = create();
  return holder[key] as T;
}
