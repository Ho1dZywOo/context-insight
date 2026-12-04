// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

'use client';

// 某一维的逐项结果：每一项一个数据块，写名称、这一项的分数（或「待评审」「无法评判」）、
// 实测值和一条进度条。只放数字和图形，解释性的内容点了在右侧详情面板里看。有问题的项排在前面。

import { useState } from 'react';
import type { SubItemResult } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import { ProblemDag } from './ProblemDag';
import type { ScoreGraph } from '@/lib/run/score-graph';
import type { DimRow } from './DimensionRings';
import {
  TONE_HEX, TONE_TEXT, formatValue, isDefaulted, rowKind, scoreOf, mainOf, itemLossPoints,
} from './score-view';

/** 块的排法：等你确认的、丢分的是一档，合格的其次，没评审的、无法评判的垫底；同档保持卡上的原序 */
export function orderedItems(items: SubItemResult[]): SubItemResult[] {
  const rank = (item: SubItemResult): number => {
    const kind = rowKind(item);
    if (kind === 'pending') return 0;
    if (kind === 'error' || kind === 'na') return 4;
    const s = scoreOf(item);
    if (kind === 'unreviewed' || s == null) return 3;
    return s >= 0.85 ? 2 : 1;
  };
  return items.map((item, i) => ({ item, i, r: rank(item) })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.item);
}

/** 这一段数据块有几列：按项数定，尽量一行放完或行行对齐，右边少留空；窄屏先收成 2 列 */
function colsOf(count: number): string {
  switch (count) {
    case 1: return 'grid-cols-1';
    case 2: return 'grid-cols-2';
    case 3: return 'grid-cols-2 sm:grid-cols-3';
    case 4: return 'grid-cols-2 sm:grid-cols-4';
    case 5: return 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5';
    case 6: return 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6';
    default: return 'grid-cols-2 sm:grid-cols-3 xl:grid-cols-4';
  }
}

export function ItemTiles({ items, weight, coverage, focus, onFocus, onOpen }: {
  items: SubItemResult[];
  focus: readonly string[];
  onFocus: (itemIds: readonly string[]) => void;
  /** 这一维在总分里的权重：子项失分按它拆 */
  weight: number | undefined;
  coverage: number;
  onOpen: (item: SubItemResult) => void;
}) {
  return (
    <div className={cn('grid gap-3', colsOf(items.length))} data-score-dim-items>
      {orderedItems(items).map((item, i) => (
        <ItemTile key={item.itemId} item={item} loss={itemLossPoints(item, weight, coverage)} index={i} dimmed={focus.length > 0 && !focus.includes(item.itemId)} onFocus={onFocus} onOpen={onOpen} />
      ))}
    </div>
  );
}

const CARD_SHADOW = 'shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.04)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]';

/** 一个维度的逐项结果：标题行（维度名、这一维的结论、权重和失分）+ 数据块 + 问题落在哪些节点 */
export function DimensionSection({ row, weight, coverage, graph, rootTaskId, onOpen }: {
  row: DimRow;
  weight: number | undefined;
  coverage: number;
  /** run 的 DAG（「问题落在哪些节点」用）；不给 = 不画 */
  graph?: ScoreGraph;
  /** 发起会话的 taskId */
  rootTaskId?: string | null;
  onOpen: (item: SubItemResult) => void;
}) {
  const { dim, summary, loss } = row;
  // 悬停的子项：数据块和 DAG 图里的节点互相呼应
  const [focus, setFocus] = useState<readonly string[]>([]);
  return (
    <section data-score-detail={dim.dimensionId} className="animate-in fade-in fill-mode-backwards duration-300">
      <header className="mb-3 flex items-baseline justify-between gap-4 px-1">
        <div className="flex min-w-0 items-baseline gap-3">
          <h2 className="shrink-0 text-xl font-semibold tracking-tight text-foreground">
            {dim.name}
          </h2>
          <p className="truncate text-sm text-muted-foreground">{summary.headline}</p>
        </div>
        <p className="shrink-0 text-sm tabular-nums text-muted-foreground">
          {weight != null && `权重 ${Math.round(weight * 100)}%`}
          {loss != null && loss >= 0.5 && (
            <span className={cn('ml-2 font-semibold', TONE_TEXT[summary.tone])}>让总分少 {loss.toFixed(1)} 分</span>
          )}
        </p>
      </header>
      {dim.items.length > 0 ? (
        <ItemTiles items={dim.items} weight={weight} coverage={coverage} focus={focus} onFocus={setFocus} onOpen={onOpen} />
      ) : (
        <p className={cn('rounded-2xl bg-card px-4 py-6 text-center text-sm text-muted-foreground', CARD_SHADOW)}>这一维没有可评的项</p>
      )}
      {graph && (
        <ProblemDag
          graph={graph} rootTaskId={rootTaskId} items={dim.items}
          focus={focus} onFocus={setFocus} onOpen={onOpen}
        />
      )}
    </section>
  );
}

function ItemTile({ item, loss, index, dimmed, onFocus, onOpen }: {
  item: SubItemResult;
  loss: number | null;
  index: number;
  /** 有别的子项正被呼应，这一块退到后面 */
  dimmed: boolean;
  onFocus: (itemIds: readonly string[]) => void;
  onOpen: (item: SubItemResult) => void;
}) {
  const kind = rowKind(item);
  const main = mainOf(item);
  const score = scoreOf(item);
  const value = formatValue(item);
  const showLoss = loss != null && loss >= 0.5;
  const dashed = kind === 'unreviewed' || kind === 'pending';
  const fontSize = main.isScore || main.text.length <= 3 ? 'text-[32px]' : main.text.length <= 5 ? 'text-[20px]' : 'text-[15px] leading-tight';
  return (
    <button
      type="button"
      data-score-item={item.itemId}
      data-kind={kind}
      onClick={() => onOpen(item)}
      onMouseEnter={() => onFocus([item.itemId])}
      onMouseLeave={() => onFocus([])}
      onFocus={() => onFocus([item.itemId])}
      onBlur={() => onFocus([])}
      style={{ animationDelay: `${index * 40}ms` }}
      className={cn(
        'group flex cursor-pointer flex-col rounded-2xl bg-card p-4 text-left transition-all duration-200 animate-in fade-in fill-mode-backwards', CARD_SHADOW,
        'hover:-translate-y-0.5 hover:shadow-[0_10px_28px_rgba(0,0,0,0.08),0_0_0_1px_rgba(0,0,0,0.04)] dark:hover:shadow-[0_10px_28px_rgba(0,0,0,0.45),0_0_0_1px_rgba(255,255,255,0.1)]',
        kind === 'pending' && 'ring-1 ring-amber-500/50',
        dimmed && 'opacity-40',
      )}
    >
      <span className="flex w-full items-center gap-2">
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: TONE_HEX[main.tone] }} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{item.label}</span>
        {isDefaulted(item) && <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[11px] text-muted-foreground">默认分</span>}
      </span>
      <span className={cn('mt-3 block w-full font-semibold leading-none tracking-tight tabular-nums', fontSize, TONE_TEXT[main.tone])}>
        {main.text}
      </span>
      <span className="mt-2 block h-4 w-full truncate text-xs text-muted-foreground">
        {main.isScore ? value : kind === 'unreviewed' ? '运行评审后出分' : kind === 'pending' ? '确认有问题才扣分' : score != null ? String(Math.round(score * 100)) + ' 分' : ''}
      </span>
      <span className="mt-2 flex w-full items-center gap-2">
        <span className={cn('h-1 flex-1 overflow-hidden rounded-full', dashed ? 'border border-dashed border-amber-500/60' : 'bg-foreground/[0.07] dark:bg-white/[0.1]')}>
          {score != null && !dashed && (
            <span className="score-bar-grow block h-full rounded-full" style={{ width: `${Math.max(0, Math.min(1, score)) * 100}%`, background: TONE_HEX[main.tone] }} />
          )}
        </span>
        {showLoss && <span className="shrink-0 text-xs font-semibold tabular-nums text-red-600 dark:text-red-400">−{loss!.toFixed(1)}</span>}
      </span>
    </button>
  );
}
