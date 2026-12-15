// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the License for the specific language governing permissions and
// limitations under the License.
"use client";

// 界面读取跳转状态的入口。组件里一律用这里的钩子，不直接订阅 navigation-state。

import { useSyncExternalStore } from "react";
import { getNavigation, pendingTargetOf, sameLocation, subscribeNavigation, type NavigationState } from "./navigation-state";

const IDLE: NavigationState = { phase: "idle", target: null, direction: "forward" };

/** 当前的跳转状态 */
export function useNavigation(): NavigationState {
  return useSyncExternalStore(subscribeNavigation, getNavigation, () => IDLE);
}

/** 正在等新页面时要去的地址；不在跳转中为 null。回退时事先不知道地址，也为 null */
export function useNavigationPending(): string | null {
  return pendingTargetOf(useNavigation());
}

/** 要去的地址是不是 href */
export function isNavigationTarget(current: NavigationState, href: string): boolean {
  const target = pendingTargetOf(current);
  return target != null && sameLocation(target, href);
}
