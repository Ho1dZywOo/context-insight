// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 维度切换的分段控件（iOS 那种一排圆角按钮，选中的浮起）：每个维度一格，写着名称和这一维的分数，
// 按失分从大到小排。选中哪一格，下面的明细就是哪一维。

import type { DimensionResult, Scorecard } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import { TONE_TEXT, toneOf, type DimSummary } from './score-view';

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

export function DimensionSwitcher({ rows, selected, onSelect }: {
  rows: DimRow[];
  selected: string | null;
  onSelect: (dimId: string) => void;
}) {
  return (
    <div className="flex gap-1 overflow-x-auto rounded-2xl bg-foreground/[0.05] p-1 dark:bg-white/[0.06]" role="tablist" data-score-dims>
      {rows.map(({ dim, summary }) => {
        const active = selected === dim.dimensionId;
        const tone = toneOf(summary.score, dim.verdict);
        return (
          <button
            key={dim.dimensionId}
            type="button"
            role="tab"
            aria-selected={active}
            data-score-dim={dim.dimensionId}
            onClick={() => onSelect(dim.dimensionId)}
            className={cn(
              'flex min-w-[96px] flex-1 cursor-pointer items-baseline justify-center gap-2 rounded-xl px-3 py-2.5 transition-all duration-200',
              active
                ? 'bg-card shadow-[0_1px_3px_rgba(0,0,0,0.1),0_0_0_1px_rgba(0,0,0,0.04)] dark:bg-background dark:shadow-[0_0_0_1px_rgba(255,255,255,0.1)]'
                : 'hover:bg-foreground/[0.04]',
            )}
          >
            <span className={cn('truncate text-sm', active ? 'font-semibold text-foreground' : 'font-medium text-foreground/75')}>
              {dim.name}
              {dim.custom && <span className="ml-1.5 text-xs font-normal text-purple-600 dark:text-purple-400">自定义</span>}
            </span>
            <span className={cn('text-sm font-semibold tabular-nums', TONE_TEXT[tone])}>
              {summary.score != null ? Math.round(summary.score * 100) : '—'}
            </span>
          </button>
        );
      })}
    </div>
  );
}
