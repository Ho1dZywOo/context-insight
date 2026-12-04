// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

'use client';

// 某一维的逐项结果：每一项一个数据块，写名称、这一项的分数（或「待评审」「无法评判」）、实测值和一条进度条。
// 只放数字和图形，解释性的内容点了在右侧详情面板里看。有问题的项排在前面。

import type { SubItemResult } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import {
  TONE_HEX, TONE_TEXT, formatValue, isDefaulted, rowKind, scoreOf, toneOf, verdictText, itemLossPoints, type Tone,
} from './score-view';

/** 没有分数的几类，数据块中间直接写原因 */
const KIND_TEXT: Record<ReturnType<typeof rowKind>, string | null> = {
  scored: null, unreviewed: '待评审', na: '无法评判', pending: '待确认', error: '出错',
};

/** 数据块中间那个大字：有分数写分数，没有分数写原因或判定 */
export function mainOf(item: SubItemResult): { text: string; tone: Tone; isScore: boolean } {
  const kind = rowKind(item);
  const score = scoreOf(item);
  if (kind !== 'scored' && KIND_TEXT[kind]) return { text: KIND_TEXT[kind]!, tone: kind === 'na' ? 'none' : kind === 'error' ? 'bad' : 'warn', isScore: false };
  if (score != null) return { text: String(Math.round(score * 100)), tone: toneOf(score, item.verdict), isScore: true };
  const v = verdictText(item.verdict);
  if (v) return { text: v, tone: toneOf(null, item.verdict), isScore: false };
  return { text: formatValue(item) || '—', tone: 'none', isScore: false };
}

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

export function ItemTiles({ items, weight, coverage, onOpen }: {
  items: SubItemResult[];
  /** 这一维在总分里的权重：子项失分按它拆 */
  weight: number | undefined;
  coverage: number;
  onOpen: (item: SubItemResult) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5" data-score-dim-items>
      {orderedItems(items).map((item, i) => (
        <ItemTile key={item.itemId} item={item} loss={itemLossPoints(item, weight, coverage)} index={i} onOpen={onOpen} />
      ))}
    </div>
  );
}

function ItemTile({ item, loss, index, onOpen }: { item: SubItemResult; loss: number | null; index: number; onOpen: (item: SubItemResult) => void }) {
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
      style={{ animationDelay: `${index * 40}ms` }}
      className={cn(
        'group flex cursor-pointer flex-col rounded-2xl bg-card p-4 text-left shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.04)] transition-all duration-200 animate-in fade-in slide-in-from-bottom-2 fill-mode-backwards',
        'hover:-translate-y-0.5 hover:shadow-[0_10px_28px_rgba(0,0,0,0.08),0_0_0_1px_rgba(0,0,0,0.04)]',
        'dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)] dark:hover:shadow-[0_10px_28px_rgba(0,0,0,0.45),0_0_0_1px_rgba(255,255,255,0.1)]',
        kind === 'pending' && 'ring-1 ring-amber-500/50',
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
