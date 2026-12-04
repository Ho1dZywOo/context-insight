// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 成绩单：每个维度一行——名称、这一维拿了多少 / 满分多少、一条进度条、一句结论。
// 失分最多的排在最上面。鼠标扫过去右侧面板即时预览，点一下才固定。

import type { DimensionResult, Scorecard } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import { TONE_HEX, TONE_TEXT, dimPoints, type DimSummary } from './score-view';

export interface DimRow {
  dim: DimensionResult;
  summary: DimSummary;
  /** 让总分少了几分；没有分数的维度是 null */
  loss: number | null;
}

/** 成绩单的行序：失分多的在前，没有分数的垫底 */
export function rowsOf(card: Scorecard, dims: DimSummary[]): DimRow[] {
  return card.dimensions
    .map((dim, i) => ({ dim, summary: dims[i], loss: dims[i]?.loss ?? null }))
    .sort((a, b) => (b.loss ?? -1) - (a.loss ?? -1));
}

export function DimensionList({ rows, weights, shown, selected, onHover, onSelect }: {
  rows: DimRow[];
  weights: Record<string, number | undefined>;
  /** 面板上正在显示的那一维（鼠标扫过的或固定的） */
  shown: string | null;
  selected: string | null;
  onHover: (dimId: string | null) => void;
  onSelect: (dimId: string) => void;
}) {
  return (
    <section data-score-dims className="rounded-3xl border border-foreground/[0.06] bg-card p-2">
      <h2 className="px-3 pt-2 pb-1 text-[13px] font-semibold text-muted-foreground">各维度得分</h2>
      {rows.map(({ dim, summary }, i) => {
        const points = dimPoints(summary.score, weights[dim.dimensionId]);
        const tone = summary.tone;
        const active = shown === dim.dimensionId;
        return (
          <button
            key={dim.dimensionId}
            type="button"
            data-score-dim={dim.dimensionId}
            aria-pressed={selected === dim.dimensionId}
            onMouseEnter={() => onHover(dim.dimensionId)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(dim.dimensionId)}
            onBlur={() => onHover(null)}
            onClick={() => onSelect(dim.dimensionId)}
            className={cn(
              'relative flex w-full cursor-pointer flex-col gap-2 rounded-2xl px-3 py-2.5 text-left transition-colors duration-150',
              active ? 'bg-foreground/[0.05]' : 'hover:bg-foreground/[0.03]',
            )}
          >
            <span
              aria-hidden
              className={cn('absolute inset-y-3 left-0 w-[3px] rounded-full transition-opacity duration-150', selected === dim.dimensionId ? 'opacity-100' : 'opacity-0')}
              style={{ background: TONE_HEX[tone] }}
            />
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-[15px] font-medium text-foreground">
                {dim.name}
                {dim.custom && <span className="ml-2 rounded-full bg-purple-500/12 px-2 py-px text-xs font-medium text-purple-700 dark:text-purple-300">自定义</span>}
              </span>
              <span className="shrink-0 tabular-nums">
                <span className={cn('text-lg font-semibold tracking-tight', TONE_TEXT[tone])}>{points.got}</span>
                {points.full != null && <span className="text-sm text-muted-foreground"> / {points.full}</span>}
              </span>
            </span>
            <span className="block h-1.5 overflow-hidden rounded-full bg-foreground/[0.07]">
              <span
                className="block h-full score-bar-grow rounded-full"
                style={{
                  width: `${summary.score != null ? Math.max(0, Math.min(1, summary.score)) * 100 : 0}%`,
                  background: TONE_HEX[tone],
                  animationDelay: `${i * 50}ms`,
                }}
              />
            </span>
            <span className="truncate text-xs text-muted-foreground" title={summary.headline}>{summary.headline}</span>
          </button>
        );
      })}
    </section>
  );
}
