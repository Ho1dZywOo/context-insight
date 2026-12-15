// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the License for the specific language governing permissions and
// limitations under the License.
"use client";

// 页面内容区：一个页面里会随跳转退后、滑入的那一块。离开时的表现（变模糊、变淡、
// 后退）和到达时的表现（滑入、变清晰）都写在 globals.css，这里只按跳转状态
// 给内容区打上标记：
// - data-nav-stage="leaving"：正在等新页面，当前内容退后；
// - data-nav-stage="entering"：刚到达，新内容滑入。
// 等得久一点还没有到时，在当前内容上盖一层目标页面的骨架（pageSkeletonFor），
// 工具栏（StageChrome）同时退到看不见。
// 会话工作台、对比页不用 AppShell，用 usePageStage 把标记打在各自的内容区上。

import type { ReactNode } from "react";
import { pageSkeletonFor } from "./PageSkeletons";
import type { NavDirection } from "./navigation-state";
import { useNavigation } from "./use-navigation";

type StageProps = {
  "data-nav-stage"?: "leaving" | "entering";
  "data-nav-direction"?: NavDirection;
};

/** 页面内容区在这次跳转里该有的标记 */
export function usePageStage(): StageProps {
  const navigation = useNavigation();
  if (navigation.phase === 'arriving') return { 'data-nav-stage': 'entering', 'data-nav-direction': navigation.direction };
  if (navigation.phase === 'waiting' || navigation.phase === 'stalled') {
    return { 'data-nav-stage': 'leaving', 'data-nav-direction': navigation.direction };
  }
  return {};
}

export function PageStage({ children }: { children: ReactNode }) {
  const stage = usePageStage();
  const navigation = useNavigation();
  const skeleton = navigation.phase === 'stalled' ? pageSkeletonFor(navigation.target) : null;
  return (
    <div className="relative z-10 flex min-h-0 flex-1 flex-col">
      <div data-page-content {...stage} className="nav-stage min-h-0 flex-1 overflow-y-auto">
        {children}
      </div>
      {skeleton && (
        <div data-nav-skeleton aria-hidden="true" className="nav-skeleton absolute inset-0 overflow-hidden bg-background">
          {skeleton}
        </div>
      )}
    </div>
  );
}

/** 页面上属于当前页面的其他部分（工具栏）。盖上目标页面的骨架时，它跟着一起退后，
 *  免得骨架上方还挂着上一页的标题；其余时间原样显示。 */
export function StageChrome({ children }: { children: ReactNode }) {
  const navigation = useNavigation();
  return (
    <div data-nav-stage={navigation.phase === 'stalled' ? 'leaving' : undefined} className="nav-stage nav-stage-out shrink-0">
      {children}
    </div>
  );
}
