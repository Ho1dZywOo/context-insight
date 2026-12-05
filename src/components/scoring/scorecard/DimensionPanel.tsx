// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 对照面板：固定显示一个维度的逐项明细。成绩单上扫过 / 点中哪一维，这里就是哪一维。
// 材料不够、评不出分的子项收成底部的一行，点开才逐条看——它们既不扣分也无处可改，不该占着明细的位置。

import { useMemo, useState } from 'react';
import type { DimensionResult, Evidence, SubItemResult } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import { ChevronDownIcon } from 'lucide-react';
import { TONE_TEXT, itemLossPoints, rowKind, scoreOf, type DimSummary } from './score-view';
import { SubItemRow } from './SubItemRow';

type RowProps = {
  /** 这一维在总分里的权重 */
  weight: number | undefined;
  /** 覆盖度：子项失分按它折算 */
  coverage: number;
  /** 来源会话 → 显示名 */
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
};

export function DimensionPanel({ dim, summary, weight, coverage, focusItem, memberLabel, onEvidence, onAdjudicate, adjBusy }: RowProps & {
  dim: DimensionResult;
  summary: DimSummary;
  /** 从重点提示跳过来时要展开并高亮的子项 */
  focusItem?: string | null;
}) {
  const rowProps = { weight, coverage, memberLabel, onEvidence, onAdjudicate, adjBusy };
  const { main, unscoreable } = useMemo(() => {
    const ordered = orderedItems(dim);
    return {
      main: ordered.filter(item => rowKind(item) !== 'na'),
      unscoreable: ordered.filter(item => rowKind(item) === 'na'),
    };
  }, [dim]);
  return (
    <section
      key={dim.dimensionId}
      data-score-detail={dim.dimensionId}
      className="animate-in fade-in slide-in-from-right-2 fill-mode-both duration-300 overflow-hidden rounded-3xl border border-foreground/[0.06] bg-card"
    >
      <header className="flex items-start justify-between gap-4 border-b border-foreground/[0.06] px-5 py-4">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold text-foreground">{dim.name}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {weight != null ? `权重 ${Math.round(weight * 100)}% · ` : ''}{summary.headline}
          </p>
        </div>
        <p className="shrink-0 text-right tabular-nums">
          <span className={cn('text-4xl font-semibold leading-none tracking-tight', TONE_TEXT[summary.tone])}>
            {summary.score != null ? Math.round(summary.score * 100) : '—'}
          </span>
          <span className="ml-1 text-sm text-muted-foreground">分</span>
        </p>
      </header>
      <div className="divide-y divide-foreground/[0.06] p-2" data-score-dim-items>
        {dim.items.length === 0 && <p className="px-3 py-4 text-sm text-muted-foreground">这一维没有可评的项。</p>}
        {main.map(item => (
          <PanelRow key={item.itemId} item={item} focus={focusItem === item.itemId} {...rowProps} />
        ))}
        {unscoreable.length > 0 && (
          <UnscoreableGroup items={unscoreable} focusItem={focusItem} {...rowProps} />
        )}
      </div>
    </section>
  );
}

/** 评不出分的子项：收起时一行「另有 N 项无法评判」，点开逐条看各自缺什么 */
function UnscoreableGroup({ items, focusItem, ...rowProps }: RowProps & { items: SubItemResult[]; focusItem?: string | null }) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  // 从重点提示跳到其中某一项时默认展开，其余情况听用户的
  const focused = items.some(item => item.itemId === focusItem);
  const open = toggled ?? focused;
  return (
    <div data-score-unscoreable={items.length} data-open={open ? '' : undefined}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setToggled(!open)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setToggled(!open); } }}
        className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-[13px] transition-colors hover:bg-muted/40"
      >
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-muted-foreground/40" />
        <span className="min-w-0 flex-1 text-muted-foreground">另有 {items.length} 项材料不足，无法评判</span>
        <ChevronDownIcon className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-180')} />
      </div>
      {open && (
        <div className="divide-y divide-foreground/[0.06]">
          {items.map(item => <PanelRow key={item.itemId} item={item} focus={item.itemId === focusItem} {...rowProps} />)}
        </div>
      )}
    </div>
  );
}

/** 一行的展开态：等你确认的、从重点提示跳过来的默认展开；用户点过就听用户的 */
function PanelRow({ item, focus, ...rest }: RowProps & { item: SubItemResult; focus: boolean }) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = focus || (toggled ?? item.adjState === 'pending');
  return (
    <SubItemRow item={item} loss={itemLossPoints(item, rest.weight, rest.coverage)} {...rest} open={open} onToggle={() => setToggled(!open)} highlight={focus} />
  );
}

/** 面板里的行序：等你确认的、丢分的、没评审的排前面，合格的其次，无法评判的垫底；同档保持卡上的原序 */
function orderedItems(dim: DimensionResult): SubItemResult[] {
  const rank = (item: SubItemResult): number => {
    const kind = rowKind(item);
    if (kind === 'pending') return 0;
    if (kind === 'error' || kind === 'na') return 5;
    const s = scoreOf(item);
    if (kind === 'unreviewed' || s == null) return 3;
    return s >= 0.85 ? 4 : 1;
  };
  return dim.items.map((item, i) => ({ item, i, r: rank(item) })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.item);
}
