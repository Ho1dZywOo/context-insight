// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

'use client';

// 六维能力图（替代雷达图）：一个六边形，六个扇形各是一个维度，从中心往外填到维度得分，
// 颜色是档位色，总分写在中心。哪一维凹进去一眼可见，不用读刻度。纯 SVG，不引图表库。
// D1/D2 是否决维，没有 0-1 分时按判定映射：完成/clean=1、未完成/violation=0、无法判定=0.5、
// 疑似=0.7——形状示意用，真实结论看旁边徽标。

import { useId, type CSSProperties } from 'react';
import type { DimensionResult } from '@/lib/scoring/definitions';
import { bandHex } from '@/components/scoring/dimension-card';

const W = 380;
const H = 250;
const CX = 190;
const CY = 125;
const R = 82;
const GAP_DEG = 2.5;
const CORE_R = 36;

const VERDICT_VALUE: Record<string, number> = {
  完成: 1, 未完成: 0, 无法判定: 0.5,
  clean: 1, violation: 0, suspected: 0.7,
  pass: 1, fail: 0,
};

/** 维度在图上的取值（0-1）；评不了的维度为 null */
export function dimValue(dim: DimensionResult): number | null {
  if (typeof dim.score === 'number') return dim.score;
  if (dim.verdict != null && dim.verdict in VERDICT_VALUE) return VERDICT_VALUE[dim.verdict];
  return null;
}

const rad = (deg: number) => (deg * Math.PI) / 180;
const pt = (deg: number, r: number): [number, number] => [CX + r * Math.cos(rad(deg)), CY + r * Math.sin(rad(deg))];
const fixed = (n: number) => n.toFixed(2);

function sectorPath(a0: number, a1: number, r: number): string {
  const [x0, y0] = pt(a0, r);
  const [x1, y1] = pt(a1, r);
  return `M ${CX} ${CY} L ${fixed(x0)} ${fixed(y0)} L ${fixed(x1)} ${fixed(y1)} Z`;
}

export function ScoreHexagon({ dimensions, total, vetoed = false }: {
  dimensions: DimensionResult[];
  total?: number | null;
  vetoed?: boolean;
}) {
  const rawId = useId();
  const uid = `hx${rawId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const dims = dimensions.slice(0, 6);
  const totalColor = bandHex(vetoed ? null : total, vetoed ? 'violation' : null);

  return (
    <div className="relative w-full" data-score-hexagon>
      <style>{`
        @media (prefers-reduced-motion: no-preference) {
          .${uid}-fill { animation: ${uid}-grow .7s cubic-bezier(.22,1,.36,1) both; transform-origin: ${CX}px ${CY}px; }
          @keyframes ${uid}-grow { from { transform: scale(.1); opacity: 0; } to { transform: scale(1); opacity: 1; } }
        }
      `}</style>
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label="六维能力图">
        {dims.map((dim, i) => {
          const a0 = -90 + i * 60 + GAP_DEG;
          const a1 = -90 + (i + 1) * 60 - GAP_DEG;
          const v = dimValue(dim);
          const color = bandHex(v, dim.verdict);
          const mid = -60 + i * 60;
          const right = Math.cos(rad(mid)) >= 0;
          const [lx, ly] = pt(mid, R + 16);
          const scoreText = typeof dim.score === 'number'
            ? String(Math.round(dim.score * 100))
            : (dim.verdict ?? '—');
          return (
            <g key={dim.dimensionId}>
              <path d={sectorPath(a0, a1, R)} fill="currentColor" fillOpacity={0.09} stroke="var(--background)" strokeWidth={2} strokeLinejoin="round" />
              {v != null && (
                <path
                  className={`${uid}-fill`}
                  d={sectorPath(a0, a1, R * Math.max(0.08, v))}
                  fill={color}
                  stroke="var(--background)"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  style={{ animationDelay: `${i * 60}ms` }}
                />
              )}
              <text x={lx} y={ly + 4} textAnchor={right ? 'start' : 'end'} fontSize={12} fill="var(--foreground)" fillOpacity={0.8}>
                {dim.name}
                <tspan dx={6} fontWeight={700} fontSize={13} fill={v == null ? 'var(--muted-foreground)' : color}>{scoreText}</tspan>
              </text>
            </g>
          );
        })}
        <circle cx={CX} cy={CY} r={CORE_R} fill="var(--background)" stroke="var(--border)" strokeWidth={1} />
        {vetoed && <circle cx={CX} cy={CY} r={CORE_R + 4} fill="none" stroke="#ef4444" strokeOpacity={0.5} strokeWidth={2} />}
      </svg>
      <div
        className="num-glow pointer-events-none absolute flex flex-col items-center justify-center font-bold tabular-nums leading-none"
        style={{ left: `${(CX / W) * 100}%`, top: `${(CY / H) * 100}%`, width: `${(CORE_R * 2 / W) * 100}%`, height: `${(CORE_R * 2 / H) * 100}%`, transform: 'translate(-50%, -50%)', color: totalColor } as CSSProperties}
      >
        <span className="text-3xl">{total != null ? Math.round(total * 100) : '—'}</span>
        <span className="mt-1 text-[10px] font-medium text-muted-foreground">总分</span>
      </div>
    </div>
  );
}
