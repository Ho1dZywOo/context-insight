// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评审进行中的横幅（会话卡与 run 卡共用）：Mate Agent 按维度报进度，LLM 按子项报进度。

import { useEffect, useRef, useState } from 'react';
import { LoaderIcon } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import type { Reviewer } from './useReviewRun';

/** 一次进行中的评审：谁在评、评到哪 */
export interface ReviewRun {
  reviewer: Reviewer;
  /** Mate：本机 agent 工具名 */
  tool?: string;
  startedAt: number;
  done: number;
  total: number;
  current: string;
}

/** Mate 进度百分比：维度完成数打底，当前段按实测均值插值爬升（封顶不出 100，等真实 done 事件）。
 *  perDimMs = 每维实测均值：会话卡 ~70s/维（全评 5-6 分钟），run 卡的材料更大（~140s/维） */
export function MateProgressText({ p, perDimMs = 70_000 }: { p: { done: number; total: number; current?: string | null }; perDimMs?: number }) {
  const [now, setNow] = useState(Date.now());
  const timelineRef = useRef<{ segStartMs: number; lastDone: number; lastCurrent: string } | null>(null);
  if (timelineRef.current == null) {
    timelineRef.current = { segStartMs: Date.now(), lastDone: p.done, lastCurrent: p.current ?? '' };
  }
  const timeline = timelineRef.current;
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (p.done !== timeline.lastDone || (p.current ?? '') !== timeline.lastCurrent) {
      timeline.lastDone = p.done;
      timeline.lastCurrent = p.current ?? '';
      timeline.segStartMs = Date.now();
    }
  }, [p.done, p.current, timeline, perDimMs]);
  const frac = Math.min((now - timeline.segStartMs) / perDimMs, 1);
  const pct = Math.min(99, Math.round(((p.done + frac) / p.total) * 100));
  const remainMin = Math.max(1, Math.ceil(((p.total - p.done - frac) * perDimMs) / 60_000));
  return (
    <span className="text-muted-foreground font-mono tabular-nums text-xs" title={`维度完成 ${p.done}/${p.total}；当前段按实测均值 ~${Math.round(perDimMs / 1000)}s/维 估算插值——完成事件落地即对齐，估算只补"正在跑的那一维"的爬升`}>
      {pct}% · 预计还需 ~{remainMin}m
    </span>
  );
}

export function ReviewProgressCard({ run, perDimMs }: { run: ReviewRun; perDimMs?: number }) {
  if (run.reviewer === 'mate') {
    return (
      <Card size="sm" data-score-reviewing="mate">
        <CardContent className="pt-4 pb-4 px-4">
          <div className="flex items-center gap-2 text-sm">
            <LoaderIcon className="size-4 animate-spin text-violet-500" />
            <span className="font-medium">Mate Agent 评审运行中</span>
            {run.total > 0 && <MateProgressText p={run} perDimMs={perDimMs} />}
            {run.current && (
              <span className="text-muted-foreground text-xs truncate">· {run.current}</span>
            )}
            {run.tool && <span className="text-muted-foreground text-xs">{run.tool}</span>}
          </div>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card size="sm" data-score-reviewing="llm">
      <CardContent className="pt-4 pb-4 px-4 space-y-2">
        <div className="flex items-center gap-2 text-sm">
          <LoaderIcon className="size-4 animate-spin text-blue-500" />
          <span className="font-medium">LLM 评审运行中</span>
          <span className="text-muted-foreground font-mono tabular-nums text-xs">
            {run.total > 0 ? `${run.done}/${run.total}` : '准备中'}
          </span>
          <span className="text-muted-foreground text-xs">
            已进行 {Math.max(0, Math.round((Date.now() - run.startedAt) / 1000))}s（并行评审中，可能需要几分钟）
          </span>
        </div>
        {run.total > 0 && (
          <div className="h-2 rounded-full bg-muted overflow-hidden">
            <div
              className="h-full rounded-full bg-blue-500 transition-all duration-500"
              style={{ width: `${Math.min(100, Math.round((run.done / run.total) * 100))}%` }}
            />
          </div>
        )}
        {run.current && (
          <p className="text-xs text-muted-foreground truncate">
            正在评审：<span className="font-mono">{run.current}</span>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
