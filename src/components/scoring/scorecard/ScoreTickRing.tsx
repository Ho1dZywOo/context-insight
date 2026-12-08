// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

'use client';

// 总分的表圈刻度环：一圈固定数量的细刻度，从顶部顺时针逐格点亮到分数为止；环心的数字跟着一起数上去，
// 最后浮出评级。整个入场只有明暗变化，没有位移。样式本身不随分数变，变的只有点亮的格数和颜色。

import { useLayoutEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { TONE_HEX, TONE_SOFT, TONE_TEXT, type Tone } from './score-view';

const TICKS = 72;
const TICK_MS = 14;
const FIRST_TICK_DELAY_MS = 200;

/** 环心的数字（0–100 的整数分）：从 0 数到总分，节奏和刻度点亮一致。系统设了「减少动态效果」就直接显示总分 */
function useCountUp(target: number | null, ms: number): number | null {
  const points = target == null ? null : Math.round(target * 100);
  const [shown, setShown] = useState(points);
  useLayoutEffect(() => {
    const motionOk = window.matchMedia?.('(prefers-reduced-motion: no-preference)')?.matches === true;
    if (points == null || !motionOk) return;
    let raf = 0;
    let t0 = 0;
    const step = (t: number) => {
      if (t0 === 0) {
        t0 = t;
        setShown(0);
      }
      const p = Math.min(1, (t - t0) / ms);
      // 先慢后快再放慢，和刻度逐格点亮同时到位
      setShown(Math.round(points * p * p * (3 - 2 * p)));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [points, ms]);
  return shown;
}

export function ScoreTickRing({ score, tone, grade }: { score: number | null; tone: Tone; grade: string }) {
  const value = score == null ? 0 : Math.max(0, Math.min(1, score));
  const lit = Math.round(value * TICKS);
  const sweepMs = FIRST_TICK_DELAY_MS + lit * TICK_MS;
  const shown = useCountUp(score, sweepMs);
  return (
    <div
      className="relative size-[216px] shrink-0"
      role="img"
      aria-label={`总分 ${score == null ? '—' : Math.round(score * 100)}`}
      data-score-tick-ring
    >
      <svg viewBox="0 0 200 200" className="size-full" aria-hidden>
        {Array.from({ length: TICKS }, (_, i) => {
          const on = i < lit;
          return (
            <line
              key={i}
              x1="100"
              y1="9"
              x2="100"
              y2={i % 6 === 0 ? '24' : '19'}
              transform={`rotate(${(360 / TICKS) * i} 100 100)`}
              stroke={on ? TONE_HEX[tone] : 'currentColor'}
              strokeWidth={on ? '2.6' : '2'}
              strokeLinecap="round"
              className={cn(
                'text-foreground/[0.12] dark:text-white/[0.14]',
                on
                  ? 'score-tick-on motion-reduce:animate-none'
                  // 没点亮的刻度：环出来时整体从透明到半透明，之后一直保持表盘色
                  : 'opacity-0 animate-in fade-in fill-mode-both duration-500',
              )}
              style={on ? { ['--tick-on' as string]: TONE_HEX[tone], animationDelay: `${FIRST_TICK_DELAY_MS + i * TICK_MS}ms` } : undefined}
            />
          );
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        {/* 读屏（和测试）直接拿到最终总分；滚动的是下面那个给人看的数字 */}
        <span className="sr-only" data-score-total>{score == null ? '—' : Math.round(score * 100)}</span>
        <span
          aria-hidden
          className={cn('text-[64px] font-semibold leading-none tracking-tight tabular-nums', score != null ? TONE_TEXT[tone] : 'text-muted-foreground')}
          data-score-total-shown
        >
          {shown == null ? '—' : shown}
        </span>
        <span
          className={cn('mt-2 rounded-full px-3 py-1 text-sm font-semibold animate-in fade-in fill-mode-backwards duration-500', TONE_SOFT[tone])}
          style={{ animationDelay: `${sweepMs + 80}ms` }}
          data-score-grade
        >
          {grade}
        </span>
      </div>
    </div>
  );
}
