// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// Score 面板的卡片视觉件：run 卡与成员卡共用，两种卡才是同一种语言。
// ScoreTile = 一个分数块（名称 + 分数 + 进度条）；DimSparkline = 一排按维度
// 着色的迷你竖条，成员卡用它在一眼之内给出六维轮廓，细节点进会话视图再看。

import type { ReactNode } from 'react';
import { bandHex } from '@/components/scoring/dimension-card';
import type { DimensionResult } from '@/lib/scoring/definitions';

/** score 为百分数（0–100）；null = 无法评判 */
export function ScoreTile({ label, score, footnote, accent, anchor }: {
  label: string;
  score: number | null;
  footnote?: ReactNode;
  /** 指定颜色（否决红等）；缺省按分数档位 */
  accent?: string;
  anchor?: string;
}) {
  const color = accent ?? bandHex(score == null ? null : score / 100);
  return (
    <div className="min-w-0 rounded-xl bg-muted/40 px-3.5 py-3" data-score-tile={anchor}>
      <div className="truncate text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className="num-glow mt-1 font-mono text-2xl font-semibold leading-none tabular-nums" style={{ color }}>
        {score == null ? '—' : score}
      </div>
      <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${score == null ? 0 : Math.max(0, Math.min(100, score))}%`, background: color }} />
      </div>
      {footnote != null && <div className="mt-1.5 truncate text-[11px] text-muted-foreground tabular-nums">{footnote}</div>}
    </div>
  );
}

/** 迷你竖条：每维一根，高度 = 分数，颜色 = 档位；无法评判给一根灰色短桩 */
export function DimSparkline({ dims, height = 22 }: {
  dims: ReadonlyArray<Pick<DimensionResult, 'name' | 'score' | 'verdict' | 'status'>>;
  height?: number;
}) {
  return (
    <div className="flex items-end gap-1" style={{ height }} aria-hidden>
      {dims.map(d => {
        const na = d.status !== 'scored' || d.score == null;
        return (
          <span
            key={d.name}
            title={`${d.name} ${na ? '—' : Math.round(d.score! * 100)}`}
            className="w-1.5 shrink-0 rounded-full"
            style={{ height: na ? 3 : Math.max(3, Math.round(d.score! * height)), background: bandHex(na ? null : d.score, d.verdict) }}
          />
        );
      })}
    </div>
  );
}
