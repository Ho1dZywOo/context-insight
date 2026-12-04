// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

'use client';

// 六个维度各一个小环：环上的弧是这一维的分数，环心写分数，下面是名称和这一维让总分少了几分。
// 按失分从大到小排。点哪个环，下面就显示哪个维度的逐项结果。

import type { DimensionResult, Scorecard } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import { TONE_HEX, TONE_TEXT, toneOf, type DimSummary } from './score-view';

export interface DimRow {
  dim: DimensionResult;
  summary: DimSummary;
  /** 让总分少了几分；没有分数的维度是 null */
  loss: number | null;
}

/** 维度的排法：失分多的在前，没有分数的垫底 */
export function rowsOf(card: Scorecard, dims: DimSummary[]): DimRow[] {
  return card.dimensions
    .map((dim, i) => ({ dim, summary: dims[i], loss: dims[i]?.loss ?? null }))
    .sort((a, b) => (b.loss ?? -1) - (a.loss ?? -1));
}

/** 环下的一句话：失分多的写扣了几分，其余写「未失分」，没有分数的写「无法评判」 */
function underText(summary: DimSummary, loss: number | null): { text: string; tone: 'loss' | 'plain' } {
  if (summary.score == null) return { text: '无法评判', tone: 'plain' };
  if (loss != null && loss >= 0.5) return { text: `−${loss.toFixed(1)} 分`, tone: 'loss' };
  return { text: '未失分', tone: 'plain' };
}

export function DimensionRings({ rows, selected, onSelect }: {
  rows: DimRow[];
  /** 下方逐项结果正在显示的那一维 */
  selected: string | null;
  onSelect: (dimId: string) => void;
}) {
  return (
    <div className="flex flex-wrap justify-center gap-1 xl:justify-end" data-score-dims>
      {rows.map(({ dim, summary, loss }, i) => {
        const tone = toneOf(summary.score, dim.verdict);
        const active = selected === dim.dimensionId;
        const score = summary.score;
        const under = underText(summary, loss);
        return (
          <button
            key={dim.dimensionId}
            type="button"
            data-score-dim={dim.dimensionId}
            aria-pressed={active}
            onClick={() => onSelect(dim.dimensionId)}
            className={cn(
              'flex w-[92px] cursor-pointer flex-col items-center rounded-2xl px-2 pb-2.5 pt-3 transition-all duration-200 animate-in fade-in slide-in-from-bottom-2 fill-mode-backwards',
              active ? 'bg-card shadow-[0_2px_10px_rgba(0,0,0,0.08),0_0_0_1px_rgba(0,0,0,0.04)] dark:shadow-[0_2px_10px_rgba(0,0,0,0.4),0_0_0_1px_rgba(255,255,255,0.1)]' : 'hover:bg-foreground/[0.04]',
            )}
            style={{ animationDelay: `${150 + i * 50}ms` }}
          >
            <span className="relative block size-[72px]">
              <svg viewBox="0 0 72 72" className="size-full -rotate-90" aria-hidden>
                <circle cx="36" cy="36" r="30" fill="none" stroke="currentColor" strokeWidth="5" className="text-foreground/[0.07] dark:text-white/[0.1]" />
                {score != null && (
                  <circle
                    cx="36" cy="36" r="30" fill="none" pathLength={100}
                    stroke={TONE_HEX[tone]} strokeWidth="5" strokeLinecap="round"
                    className="score-ring-in"
                    style={{ strokeDashoffset: 100 - Math.max(0, Math.min(1, score)) * 100, animationDelay: `${250 + i * 60}ms` }}
                  />
                )}
              </svg>
              <span className={cn('absolute inset-0 flex items-center justify-center text-[17px] font-semibold tabular-nums', TONE_TEXT[tone])}>
                {score != null ? Math.round(score * 100) : '—'}
              </span>
            </span>
            <span className={cn('mt-2 flex items-center gap-1 text-[13px]', active ? 'font-semibold text-foreground' : 'font-medium text-foreground/75')}>
              {dim.name}
              {dim.custom && <span className="text-[11px] font-normal text-purple-600 dark:text-purple-400">自定义</span>}
            </span>
            <span className={cn('mt-0.5 text-xs tabular-nums', under.tone === 'loss' ? TONE_TEXT[tone] : 'text-muted-foreground')}>
              {under.text}
            </span>
          </button>
        );
      })}
    </div>
  );
}
