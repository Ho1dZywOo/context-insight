// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 总分的表圈刻度环：一圈固定数量的细刻度，按分数从顶部顺时针点亮；环心是总分和评级。

import { cn } from '@/lib/utils';
import { TONE_HEX, TONE_SOFT, TONE_TEXT, type Tone } from './score-view';

const TICKS = 72;
const TICK_MS = 14;

export function ScoreTickRing({ score, tone, grade }: { score: number | null; tone: Tone; grade: string }) {
  const value = score == null ? 0 : Math.max(0, Math.min(1, score));
  const lit = Math.round(value * TICKS);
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
              className={on ? 'animate-in fade-in fill-mode-both duration-300' : 'text-foreground/[0.12] dark:text-white/[0.14]'}
              strokeWidth={on ? 2.6 : 2}
              strokeLinecap="round"
              style={on ? { animationDelay: `${200 + i * TICK_MS}ms` } : undefined}
            />
          );
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span
          className={cn('text-[64px] font-semibold leading-none tracking-tight tabular-nums', score != null ? TONE_TEXT[tone] : 'text-muted-foreground')}
          data-score-total
        >
          {score == null ? '—' : Math.round(score * 100)}
        </span>
        <span className={cn('mt-2 rounded-full px-3 py-1 text-sm font-semibold', TONE_SOFT[tone])}>{grade}</span>
      </div>
    </div>
  );
}
