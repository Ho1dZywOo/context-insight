"use client";
// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the LICENSE in the root of the software repository for
// the full text of the License.
// 站内跳转的进行中状态。
//
// 切换页面时，新页面的数据没到之前界面上还是原来的页面。原来这里没有任何提示，
// 数据慢的时候看起来像「点了没反应」。现在：
// - 跳转一开始就登记目标地址（AppLink 的点击，或调用 beginNavigation）；
// - 地址栏的路径或参数一变（也就是新页面到了）就清除；20 秒没变化也清除，
//   避免跳转失败后一直显示；
// - NavigationProgress 在页面顶部画一条细进度条，useNavigationPending 给出当前
//   是否在跳转、跳往哪里，各个入口可以据此给出自己的反馈（如把点中的链接变淡）。
//
// 进度条在 120 毫秒之后才出现：很快就能到的页面不闪一下。

import Link from 'next/link';
import type { LinkProps } from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** 跳转开始后地址这么久还没变化，就不再显示进行中 */
const PENDING_TIMEOUT_MS = 20_000;

let pendingHref: string | null = null;
let timeout: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** 一次跳转开始。href 是要去的地址。 */
export function beginNavigation(href: string): void {
  pendingHref = href;
  if (timeout) clearTimeout(timeout);
  timeout = setTimeout(endNavigation, PENDING_TIMEOUT_MS);
  emit();
}

/** 跳转结束（新页面到了，或者被放弃） */
export function endNavigation(): void {
  if (pendingHref == null) return;
  pendingHref = null;
  if (timeout) {
    clearTimeout(timeout);
    timeout = null;
  }
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 当前正在跳往的地址；不在跳转时为 null */
export function useNavigationPending(): string | null {
  return useSyncExternalStore(subscribe, () => pendingHref, () => null);
}

/** 地址变化（新页面到了）之后清除进行中状态。读取地址会让静态页面改为在
 *  浏览器里渲染，所以本组件要放在 Suspense 里，影响只限于此。 */
export function NavigationProgress() {
  const pathname = usePathname();
  const search = useSearchParams();
  const pending = useNavigationPending();

  // 地址变化（新页面到了），或者点的就是当前页面的地址（地址不会变）：跳转结束
  const here = search.toString() ? `${pathname}?${search}` : pathname;
  const arrived = pendingHref == null || pendingHref === here;
  useEffect(() => {
    if (arrived) endNavigation();
  }, [pathname, search, arrived]);

  return (
    <div aria-hidden="true" data-nav-progress={pending == null ? 'idle' : 'pending'} className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5">
      <div
        className={cn(
          'nav-progress-bar h-full w-2/5 rounded-full bg-primary shadow-[0_0_8px_color-mix(in_oklab,var(--primary)_60%,transparent)]',
          pending == null && 'hidden',
        )}
      />
    </div>
  );
}

type AppLinkProps = LinkProps & { children?: ReactNode; className?: string };

/** 站内链接：点击后登记跳转，跳转期间这一条链接变淡 */
export function AppLink({ children, className, onNavigate, href, ...rest }: AppLinkProps) {
  const pendingHref = useNavigationPending();
  const target = typeof href === 'string' ? href : href.toString();
  const pending = pendingHref === target;
  return (
    <Link
      {...rest}
      href={href}
      onNavigate={event => {
        // 调用方阻止了这次跳转（比如改为弹窗打开）就不算进行中
        let cancelled = false;
        onNavigate?.({
          preventDefault: () => {
            cancelled = true;
            event.preventDefault();
          },
        });
        if (!cancelled) beginNavigation(target);
      }}
      className={cn(className, pending && 'opacity-60 transition-opacity')}
      aria-busy={pending || undefined}
    >
      {children}
    </Link>
  );
}
