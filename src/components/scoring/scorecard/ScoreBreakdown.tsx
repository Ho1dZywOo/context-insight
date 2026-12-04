// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

'use client';

// 「分数是怎么丢的」构成条：一整条横条代表 100 分，从左到右依次是总分、各个维度的失分、
// 其他失分、没评审的折算。失分的几段可以点，点了切换到那一维；下面的图例写明每段扣了几分。

import type { DimensionResult } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import type { DimRow } from './DimensionSwitcher';

export interface Segment {
  key: string;
  label: string;
  /** 这一段占的分数（百分制） */
  points: number;
  kind: 'total' | 'loss' | 'other' | 'discount';
  /** 失分段对应的维度 */
  dim?: DimensionResult;
}

/** 单独成段的失分：至少 0.5 分，最多前四个；其余失分合并成「其他失分」 */
export function breakdownSegments(rows: DimRow[], weighted: number, total: number): Segment[] {
  const weightedPoints = Math.round(weighted * 100);
  const totalPoints = Math.round(total * 100);
  const losses = rows
    .filter(r => r.loss != null && r.loss >= 0.5 && r.summary.score != null)
    .sort((a, b) => (b.loss ?? 0) - (a.loss ?? 0))
    .slice(0, 4)
    .map(r => ({
      key: r.dim.dimensionId, label: r.dim.name, points: Math.round((r.loss ?? 0) * 10) / 10, kind: 'loss' as const, dim: r.dim,
    }));
  const lost = losses.reduce((s, x) => s + x.points, 0);
  // 各维度加权分离 100 分的差额里，没有单独成段的部分
  const other = Math.round((100 - weightedPoints - lost) * 10) / 10;
  const discount = Math.round((weightedPoints - lost - totalPoints) * 10) / 10;
  const segments: Segment[] = [{ key: 'total', label: '总分', points: totalPoints, kind: 'total' }, ...losses];
  if (other >= 0.5) segments.push({ key: 'other', label: '其他失分', points: other, kind: 'other' });
  if (discount >= 0.5) segments.push({ key: 'discount', label: '未评审折算', points: discount, kind: 'discount' });
  return segments;
}

/** 失分段按排名递减的透明度：分得出先后，又不引入第二种语义色 */
const LOSS_ALPHA = [1, 0.8, 0.65, 0.5];

function dotOf(seg: Segment): string {
  if (seg.kind === 'discount') return 'bg-amber-500';
  if (seg.kind === 'other') return 'bg-foreground/25 dark:bg-white/30';
  return 'bg-foreground/70 dark:bg-white/70';
}

export function ScoreBreakdown({ segments, toneHex, selected, onSelect }: {
  segments: Segment[];
  /** 总分段的颜色（评级色） */
  toneHex: string;
  selected: string | null;
  onSelect: (dimId: string) => void;
}) {
  return (
    <div data-score-breakdown>
      <div className="flex h-9 w-full gap-0.5 overflow-hidden rounded-xl">
        {segments.map((seg, i) => {
          const active = seg.dim != null && selected === seg.dim.dimensionId;
          const dim = seg.dim;
          const onClick = dim ? () => onSelect(dim.dimensionId) : undefined;
          return (
            <button
              key={seg.key}
              type={onClick ? 'button' : undefined}
              onClick={onClick}
              aria-label={onClick ? `查看${seg.label}` : undefined}
              data-score-segment={seg.key}
              style={{
                width: `${seg.points}%`,
                opacity: seg.kind === 'loss' ? LOSS_ALPHA[i - 1] : 1,
                background: seg.kind === 'total' ? toneHex
                  : seg.kind === 'discount' ? 'rgb(245 158 11 / 0.5)'
                    : undefined,
              }}
              className={cn(
                'h-full min-w-0 transition-opacity duration-200',
                seg.kind === 'total' && 'rounded-l-xl',
                i === segments.length - 1 && 'rounded-r-xl',
                seg.kind === 'loss' && 'bg-foreground/70 dark:bg-white/70',
                seg.kind === 'other' && 'bg-foreground/20 dark:bg-white/20',
                onClick && 'cursor-pointer hover:!opacity-100',
                active && 'ring-2 ring-inset ring-foreground dark:ring-white',
              )}
            />
          );
        })}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-1 gap-y-1">
        {segments.map(seg => {
          const dim = seg.dim;
          const onClick = dim ? () => onSelect(dim.dimensionId) : undefined;
          const active = seg.dim != null && selected === seg.dim.dimensionId;
          const cls = cn(
            'flex items-center gap-1.5 rounded-full px-2 py-1 text-xs tabular-nums transition-colors',
            onClick && 'cursor-pointer hover:bg-foreground/[0.05]',
            active ? 'font-semibold text-foreground' : onClick ? 'text-foreground/80' : 'text-muted-foreground',
          );
          const inner = (
            <>
              <span
                aria-hidden
                className={cn('size-2 rounded-full', seg.kind === 'total' ? '' : dotOf(seg))}
                style={seg.kind === 'total' ? { background: toneHex } : undefined}
              >
              </span>
              <span>{seg.kind === 'total' ? `总分 ${seg.points}` : `${seg.label} −${seg.points}`}</span>
            </>
          );
          return (
            <li key={seg.key} data-score-legend={seg.key}>
              {onClick
                ? <button type="button" onClick={onClick} className={cls}>{inner}</button>
                : <span className={cls}>{inner}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
