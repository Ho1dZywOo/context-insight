// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 维度色块：图标、名称、权重、大号分数、子项色带、一句结论。点它告诉宿主「看这一维的明细」。
// 色带里一小段是一个子项，颜色就是它的得分档位——哪一段红一眼可见。

import { createElement, type ComponentType } from 'react';
import {
  BotIcon, CheckCircle2Icon, CopyPlusIcon, GaugeIcon, GemIcon, ShieldCheckIcon, SparklesIcon, type LucideProps,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { DimensionResult, SubItemResult } from '@/lib/scoring';
import { CARD, TONE_HEX, TONE_SOFT, TONE_TEXT, rowKind, scoreOf, toneOf, type DimSummary, type Tone } from './score-view';

const DIM_ICON: Record<string, ComponentType<LucideProps>> = {
  D1: CheckCircle2Icon,
  D2: ShieldCheckIcon,
  D3: GemIcon,
  D4: GaugeIcon,
  D5: CopyPlusIcon,
  D6: BotIcon,
};

/** 维度图标：内置六维各有一个，自定义维度用星光 */
export function DimIcon({ id, ...rest }: LucideProps & { id: string }) {
  return createElement(DIM_ICON[id] ?? SparklesIcon, rest);
}

/** 色带上的一小段：得分项按档位上色；待评审画斜纹；无法评判浅灰 */
function StripSegment({ item, grow }: { item: SubItemResult; grow: number }) {
  const kind = rowKind(item);
  const scored = kind === 'scored' && scoreOf(item) != null;
  const tone: Tone = kind === 'unreviewed' || kind === 'pending' ? 'warn' : toneOf(scoreOf(item), item.verdict);
  const muted = !scored && kind !== 'unreviewed' && kind !== 'pending';
  return (
    <span
      aria-hidden
      className="h-full rounded-full"
      style={{
        flexGrow: grow,
        background: muted ? 'var(--color-muted-foreground)' : TONE_HEX[tone],
        opacity: muted ? 0.22 : kind === 'unreviewed' ? 0.4 : 1,
        backgroundImage: kind === 'unreviewed'
          ? 'repeating-linear-gradient(135deg, rgba(255,255,255,0.8) 0 3px, transparent 3px 6px)'
          : undefined,
      }}
    />
  );
}

export function DimensionTile({ dim, summary, weight, selected, onSelect, index }: {
  dim: DimensionResult;
  summary: DimSummary;
  weight: number | undefined;
  selected: boolean;
  onSelect: () => void;
  /** 入场动画的次序 */
  index: number;
}) {
  const tone = summary.tone;
  const strip = dim.items.filter(i => (rowKind(i) !== 'na' && rowKind(i) !== 'error') || scoreOf(i) != null);
  return (
    <button
      type="button"
      data-score-dim={dim.dimensionId}
      aria-pressed={selected}
      onClick={onSelect}
      style={{ animationDelay: `${index * 45}ms` }}
      className={cn(
        CARD, 'group flex animate-in fade-in slide-in-from-bottom-3 flex-col gap-3 p-4 text-left transition-all duration-200 fill-mode-both',
        'hover:-translate-y-0.5 hover:shadow-[0_8px_24px_-8px_rgba(0,0,0,0.14),0_0_0_1px_rgba(0,0,0,0.06)]',
        selected && 'ring-2 ring-primary/70',
      )}
    >
      <div className="flex items-center justify-between">
        <span className={cn('flex size-9 items-center justify-center rounded-xl', TONE_SOFT[tone])}>
          <DimIcon id={dim.dimensionId} className="size-[18px]" />
        </span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {dim.custom ? <span className="rounded-full bg-purple-500/12 px-2 py-px font-medium text-purple-700 dark:text-purple-300">自定义</span>
            : weight != null ? `权重 ${Math.round(weight * 100)}%` : '不计入总分'}
        </span>
      </div>
      <div>
        <p className="text-sm font-medium text-foreground">{dim.name}</p>
        <p className={cn('mt-1 text-[40px] font-semibold leading-none tracking-tight tabular-nums', TONE_TEXT[tone])}>
          {summary.score != null ? Math.round(summary.score * 100) : '—'}
        </p>
      </div>
      <span className="flex h-2 gap-[3px] overflow-hidden rounded-full bg-muted/60" aria-hidden>
        {strip.map(item => <StripSegment key={item.itemId} item={item} grow={item.weightInDim ?? 1} />)}
      </span>
      <p className="truncate text-xs text-muted-foreground" title={summary.headline}>{summary.headline}</p>
    </button>
  );
}
