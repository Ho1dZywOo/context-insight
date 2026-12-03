// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 分数环：一圈按权重分成若干段（一段一个维度），每段从段首填到该维度的得分，
// 没填上的部分就是这一维丢掉的分。纯 SVG，中间写总分。

import { TONE_HEX, type RingSegment } from './score-view';

/** 段与段之间留的空隙（度）——圆头端帽各占一半 */
const GAP_DEG = 9;

function Arc({ cx, cy, r, from, to, color, width, opacity }: {
  cx: number; cy: number; r: number; from: number; to: number; color: string; width: number; opacity?: number;
}) {
  const c = 2 * Math.PI * r;
  const len = Math.max(0, ((to - from) / 360) * c);
  return (
    <circle
      cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round"
      strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-((from / 360) * c)}
      transform={`rotate(-90 ${cx} ${cy})`} opacity={opacity}
    />
  );
}

/** 每段的起止角度与填充比例：从正上方起顺时针排 */
function layoutArcs(segments: RingSegment[]) {
  const shareSum = segments.reduce((n, s) => n + s.share, 0) || 1;
  let cursor = 0;
  return segments.map(seg => {
    const span = (seg.share / shareSum) * 360;
    const from = cursor + GAP_DEG / 2;
    const to = cursor + span - GAP_DEG / 2;
    cursor += span;
    const fill = seg.score == null ? 0 : Math.max(0, Math.min(1, seg.score));
    return { from, to, fill, tone: seg.tone };
  });
}

export function ScoreRing({ score, segments, size = 220, label = '总分', center }: {
  score: number | null;
  segments: RingSegment[];
  size?: number;
  label?: string;
  /** 环心自定义内容；不给就写分数 */
  center?: React.ReactNode;
}) {
  const width = size * 0.07;
  const r = (size - width) / 2 - 1;
  const cx = size / 2;
  const arcs = layoutArcs(segments);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
      aria-label={score == null ? '无法评分' : `${label} ${Math.round(score * 100)}`} data-score-ring>
      {arcs.map((a, i) => (
        <Arc key={`t${i}`} cx={cx} cy={cx} r={r} from={a.from} to={a.to} color="#ffffff" width={width} opacity={0.14} />
      ))}
      {arcs.map((a, i) => a.fill > 0 && (
        <Arc key={`f${i}`} cx={cx} cy={cx} r={r} from={a.from} to={a.from + (a.to - a.from) * a.fill}
          color={TONE_HEX[a.tone]} width={width} />
      ))}
      {center ?? (
        <>
          <text x={cx} y={cx - size * 0.02} textAnchor="middle" dominantBaseline="central" fill="#fafafa"
            style={{ fontSize: size * 0.3, fontWeight: 600, letterSpacing: '-0.03em' }} className="tabular-nums">
            {score == null ? '—' : Math.round(score * 100)}
          </text>
          <text x={cx} y={cx + size * 0.15} textAnchor="middle" dominantBaseline="central" fill="#a1a1aa"
            style={{ fontSize: size * 0.075 }}>
            {label}
          </text>
        </>
      )}
    </svg>
  );
}

/** 小圆环：维度卡和明细用，直径 40–56 */
export function MiniRing({ score, tone, size = 44, children }: {
  score: number | null; tone: keyof typeof TONE_HEX; size?: number; children?: React.ReactNode;
}) {
  const width = 4;
  const r = (size - width) / 2;
  const c = 2 * Math.PI * r;
  const v = score == null ? 0 : Math.max(0, Math.min(1, score));
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={TONE_HEX.none} strokeOpacity={0.45} strokeWidth={width} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={TONE_HEX[tone]} strokeWidth={width} strokeLinecap="round"
          strokeDasharray={`${c * v} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center tabular-nums">{children}</span>
    </span>
  );
}
