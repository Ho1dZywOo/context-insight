// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 维度明细：选中的那个维度在色块下方展开——图标、名称、权重、失分去向，然后逐项一行。
// 行本身在 SubItemRow；这里只管外壳与每行的展开态。

import { useState } from 'react';
import { Minimize2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { DimensionResult, Evidence, SubItemResult } from '@/lib/scoring';
import { cn } from '@/lib/utils';
import { CARD, TONE_SOFT, itemLossPoints, type DimSummary } from './score-view';
import { DimIcon } from './DimensionTile';
import { SubItemRow } from './SubItemRow';

export function DimensionDetail({ dim, summary, weight, coverage, onClose, memberLabel, onEvidence, onAdjudicate, adjBusy, focusItem }: {
  dim: DimensionResult;
  summary: DimSummary;
  /** 这一维在总分里的权重 */
  weight: number | undefined;
  /** 覆盖度：子项失分按它折算 */
  coverage: number;
  onClose: () => void;
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
  /** 从「重点提示」跳过来时要展开并高亮的子项 */
  focusItem?: string | null;
}) {
  return (
    <section data-score-detail={dim.dimensionId} className={cn(CARD, 'animate-in fade-in slide-in-from-bottom-2 duration-300 overflow-hidden')}>
      <header className="flex items-center gap-3 border-b border-foreground/[0.06] px-5 py-4">
        <span className={cn('flex size-10 items-center justify-center rounded-xl', TONE_SOFT[summary.tone])}>
          <DimIcon id={dim.dimensionId} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-foreground">{dim.name}</h3>
          <p className="truncate text-xs text-muted-foreground">
            {weight != null ? `权重 ${Math.round(weight * 100)}% · ` : ''}{summary.headline}
          </p>
        </div>
        {summary.loss != null && summary.loss >= 0.5 && (
          <span className={cn('rounded-full px-3 py-1 text-xs font-semibold tabular-nums', TONE_SOFT[summary.tone])}>
            让总分少得 {summary.loss.toFixed(1)} 分
          </span>
        )}
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="收起明细" title="收起">
          <Minimize2Icon className="size-4" />
        </Button>
      </header>
      <div className="divide-y divide-foreground/[0.05] p-2" data-score-dim-items>
        {dim.items.length === 0 && <p className="px-3 py-4 text-sm text-muted-foreground">这一维没有可评的项。</p>}
        {dim.items.map(item => (
          <DetailRow key={item.itemId} item={item} weight={weight} coverage={coverage} focus={focusItem === item.itemId}
            memberLabel={memberLabel} onEvidence={onEvidence} onAdjudicate={onAdjudicate} adjBusy={adjBusy} />
        ))}
      </div>
    </section>
  );
}

/** 一行的展开态：等你确认的、从重点提示跳过来的默认展开；用户点过就听用户的 */
function DetailRow({ item, weight, coverage, focus, memberLabel, onEvidence, onAdjudicate, adjBusy }: {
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
