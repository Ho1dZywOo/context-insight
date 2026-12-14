// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the License for the specific language governing permissions and
// limitations under the License.
"use client";

// 站内链接：点下时登记跳转，等新页面期间这条链接显示为品牌色（样式在 globals.css）。
// 站内跳转一律用它，离开页面的提示才会出现；整页跳转（window.location）不走这里。

import Link from "next/link";
import type { LinkProps } from "next/link";
import type { ReactNode } from "react";
import { beginNavigation, formatHref } from "./navigation-state";
import { isNavigationTarget, useNavigation } from "./use-navigation";

type AppLinkProps = LinkProps & { children?: ReactNode; className?: string; title?: string };

export function AppLink({ children, className, onNavigate, href, ...rest }: AppLinkProps) {
  const target = formatHref(href);
  const pending = isNavigationTarget(useNavigation(), target);
  return (
    <Link
      {...rest}
      href={href}
      className={className}
      onNavigate={(event) => {
        // 调用方阻止了这次跳转（比如改为弹窗打开）就不算
        let cancelled = false;
        onNavigate?.({
          preventDefault: () => {
            cancelled = true;
            event.preventDefault();
          },
        });
        if (!cancelled) beginNavigation(formatHref(href));
      }}
      data-nav-pending={pending || undefined}
      aria-busy={pending || undefined}
    >
      {children}
    </Link>
  );
}
