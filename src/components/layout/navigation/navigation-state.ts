// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the License for the specific language governing permissions and
// limitations under the License.
// 站内跳转的状态。
//
// 一次跳转从点下链接开始，到新页面出现为止。这段时间里新页面的数据还没到，界面上
// 仍是原来的页面；各处的提示都按同一个状态变化：
//
//   idle ──点下链接──▶ pending ──120 毫秒──▶ waiting ──450 毫秒──▶ stalled
//                        │                      │                    │
//                        └────────── 地址变成目标地址 ──────────────────┘
//                                          ▼
//                                       arriving ──440 毫秒──▶ idle
//
// - pending：点下的链接变成品牌色；
// - waiting：当前页面的内容变模糊、变淡、向后退一点；
// - stalled：当前内容上盖一层目标页面的骨架；
// - arriving：新页面的内容滑入、变清晰；这段时间过去后回到 idle。
//
// 这里只管状态，不依赖 React，也不读浏览器地址：要去的地址由 beginNavigation 登记，
// 「地址已经变了」由外面在地址变化时调用 arriveNavigation 告知。
// 点下当前页面的链接、20 秒内没有等到新页面，都直接回到 idle。

export type NavDirection = 'forward' | 'back';
export type NavPhase = 'idle' | 'pending' | 'waiting' | 'stalled' | 'arriving';

export interface NavigationState {
  phase: NavPhase;
  /** 要去的地址；回退（浏览器后退）时记为 BACK_TARGET，因为目标地址事先不知道 */
  target: string | null;
  direction: NavDirection;
}

/** beginNavigation 的这个参数表示「回退到上一个地址」 */
export const BACK_TARGET = 'back';

/** 点下链接后多久开始让当前内容退后 */
export const NAV_WAITING_AFTER_MS = 120;
/** 点下链接后多久盖上目标页面的骨架 */
export const NAV_STALLED_AFTER_MS = 450;
/** 新页面滑入用的时间（样式里的动画时长与此一致） */
export const NAV_ARRIVE_MS = 440;
/** 这么久还没等到新页面就不再提示 */
export const NAV_GIVE_UP_MS = 20_000;

const IDLE: NavigationState = { phase: 'idle', target: null, direction: 'forward' };

let state: NavigationState = IDLE;
let timers: ReturnType<typeof setTimeout>[] = [];
const listeners = new Set<() => void>();

function set(next: NavigationState): void {
  state = next;
  for (const listener of listeners) listener();
}

function clearTimers(): void {
  for (const timer of timers) clearTimeout(timer);
  timers = [];
}

function after(ms: number, update: () => void): void {
  timers.push(setTimeout(update, ms));
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 把地址拆成路径和查询参数。查询参数逐项排序，先后顺序不同也算同一个地址 */
function splitLocation(href: string): { path: string; query: string } {
  const withoutHash = href.split('#', 1)[0];
  const mark = withoutHash.indexOf('?');
  const path = mark < 0 ? withoutHash : withoutHash.slice(0, mark);
  const query = mark < 0 ? '' : withoutHash.slice(mark + 1);
  return {
    path: decode(path),
    query: query
      .split('&')
      .filter(Boolean)
      .map(decode)
      .sort()
      .join('&'),
  };
}

/** 链接的地址写成字符串（href 是对象时把路径和查询参数拼起来） */
export function formatHref(href: string | { pathname?: string | null; search?: string | null; hash?: string | null }): string {
  if (typeof href === 'string') return href;
  const search = href.search ?? '';
  return `${href.pathname ?? ''}${search && !search.startsWith('?') ? `?${search}` : search}${href.hash ?? ''}`;
}

/** 两个地址是不是同一页（路径相同、查询参数相同，不看参数顺序和锚点） */
export function sameLocation(a: string, b: string): boolean {
  const left = splitLocation(a);
  const right = splitLocation(b);
  return left.path === right.path && left.query === right.query;
}

/** 浏览器当前的地址（路径 + 查询参数）；不在浏览器里时为 null */
function currentLocation(): string | null {
  if (typeof window === 'undefined') return null;
  return window.location.pathname + window.location.search;
}

export function getNavigation(): NavigationState {
  return state;
}

export function subscribeNavigation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 还在等新页面时要去的地址；不在跳转中为 null */
export function pendingTargetOf(current: NavigationState): string | null {
  const waiting = current.phase === 'pending' || current.phase === 'waiting' || current.phase === 'stalled';
  return waiting && current.target !== BACK_TARGET ? current.target : null;
}

/** 一次跳转开始。target 是要去的地址，BACK_TARGET 表示回退到上一个地址 */
export function beginNavigation(target: string): void {
  const here = currentLocation();
  if (target !== BACK_TARGET && here != null && sameLocation(target, here)) return;
  clearTimers();
  const direction: NavDirection = target === BACK_TARGET ? 'back' : 'forward';
  const next: NavigationState = { phase: 'pending', target, direction };
  set(next);
  after(NAV_WAITING_AFTER_MS, () => set({ ...next, phase: 'waiting' }));
  after(NAV_STALLED_AFTER_MS, () => set({ ...next, phase: 'stalled' }));
  after(NAV_GIVE_UP_MS, () => set(IDLE));
}

/** 浏览器地址变了。变成的是要去的地址（或者是回退），这次跳转算到达 */
export function arriveNavigation(href: string): void {
  if (state.phase === 'idle') return;
  if (state.target !== BACK_TARGET && !sameLocation(state.target ?? '', href)) return;
  clearTimers();
  const arrived: NavigationState = { ...state, phase: 'arriving' };
  set(arrived);
  after(NAV_ARRIVE_MS, () => set(IDLE));
}

/** 跳转结束，不再提示 */
export function endNavigation(): void {
  clearTimers();
  set(IDLE);
}
