// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 明细区：通栏一块，显示维度卡上点中的那一维的逐项结果，两列排布；有问题的项排在前面。
// 每一项一句话说清看的是什么、结果多少、得几分；证据、各会话结果、算式再点开才看。

import { useState } from 'react';
import type { DimensionResult, Evidence, SubItemResult } from '@/lib/scoring';
import { TONE_HEX, itemLossPoints, rowKind, scoreOf, type DimSummary } from './score-view';
import { SubItemRow } from './SubItemRow';

export function DimensionPanel({ dim, summary, weight, coverage, focusItem, memberLabel, onEvidence, onAdjudicate, adjBusy }: {
  dim: DimensionResult;
  summary: DimSummary;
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
  const tone = summary.tone;
  return (
    <section
      key={dim.dimensionId}
      data-score-detail={dim.dimensionId}
      className="relative overflow-hidden rounded-3xl bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.04)] animate-in fade-in slide-in-from-bottom-2 fill-mode-backwards duration-300 dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]"
    >
      <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: TONE_HEX[tone] }} />
      <p className="px-5 pt-4 text-sm text-muted-foreground sm:px-6">{summary.headline}</p>
      <div className="px-3 pb-3 sm:px-5" data-score-dim-items>
        {dim.items.length === 0 && <p className="px-4 py-4 text-sm text-muted-foreground">这一维没有可评的项。</p>}
        <div className="divide-y divide-foreground/[0.06] md:col-span-2 md:grid md:grid-cols-2 md:gap-x-8">
          {orderedItems(dim).map(item => (
            <PanelRow key={item.itemId} item={item} weight={weight} coverage={coverage} focus={focusItem === item.itemId}
              memberLabel={memberLabel} onEvidence={onEvidence} onAdjudicate={onAdjudicate} adjBusy={adjBusy} />
          ))}
        </div>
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

/** 面板里的行序：等你确认的、丢分的是一档，合格的其次，没评审的、无法评判的垫底；同档保持卡上的原序 */
function orderedItems(dim: DimensionResult): SubItemResult[] {
  const rank = (item: SubItemResult): number => {
    const kind = rowKind(item);
    if (kind === 'pending') return 0;
    if (kind === 'error' || kind === 'na') return 4;
    const s = scoreOf(item);
    if (kind === 'unreviewed' || s == null) return 3;
    return s >= 0.85 ? 2 : 1;
  };
  return dim.items.map((item, i) => ({ item, i, r: rank(item) })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.item);
}
