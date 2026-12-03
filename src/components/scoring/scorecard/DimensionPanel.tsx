// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 对照面板：固定显示一个维度的逐项明细。成绩单上扫过 / 点中哪一维，这里就是哪一维。

import { useState } from 'react';
import type { DimensionResult, Evidence, SubItemResult } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import { TONE_TEXT, itemLossPoints, rowKind, scoreOf, type DimSummary } from './score-view';
import { SubItemRow } from './SubItemRow';

export function DimensionPanel({ dim, summary, weight, coverage, focusItem, memberLabel, onEvidence, onAdjudicate, adjBusy }: {
  dim: DimensionResult;
  summary: DimSummary;
  /** 这一维在总分里的权重 */
  weight: number | undefined;
  /** 覆盖度：子项失分按它折算 */
  coverage: number;
  /** 从重点提示跳过来时要展开并高亮的子项 */
  focusItem?: string | null;
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
}) {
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
        {orderedItems(dim).map(item => (
          <PanelRow key={item.itemId} item={item} weight={weight} coverage={coverage} focus={focusItem === item.itemId}
            memberLabel={memberLabel} onEvidence={onEvidence} onAdjudicate={onAdjudicate} adjBusy={adjBusy} />
        ))}
      </div>
    </section>
  );
}

/** 一行的展开态：等你确认的、从重点提示跳过来的默认展开；用户点过就听用户的 */
function PanelRow({ item, weight, coverage, focus, memberLabel, onEvidence, onAdjudicate, adjBusy }: {
  item: SubItemResult;
  weight: number | undefined;
  coverage: number;
  focus: boolean;
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
}) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = focus || (toggled ?? item.adjState === 'pending');
  return (
    <SubItemRow item={item} loss={itemLossPoints(item, weight, coverage)} memberLabel={memberLabel} onEvidence={onEvidence}
      onAdjudicate={onAdjudicate} adjBusy={adjBusy} open={open} onToggle={() => setToggled(!open)} highlight={focus} />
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
