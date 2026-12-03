// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评审进行中的横幅：Mate Agent 按维度报进度（文字百分比），LLM 按子项报进度（进度条）。

import { useEffect, useMemo, useState } from 'react';
import { LoaderIcon } from 'lucide-react';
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
/** 当前时刻，每 intervalMs 刷新一次（进度估算用） */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function MateProgressText({ p, perDimMs = 70_000 }: { p: { done: number; total: number; current?: string | null }; perDimMs?: number }) {
  const now = useNow(5000);
  // 当前这一维的开始时刻：完成数或当前维度一变就重新计时
  // 完成数或当前维度一变，这段的起点就重新取一次
  // eslint-disable-next-line react-hooks/purity -- 进度估算要读墙钟；只在换段时取一次
  const segStartMs = useMemo(() => Date.now(), [p.done, p.current]); // eslint-disable-line react-hooks/exhaustive-deps
  const frac = Math.max(0, Math.min((now - segStartMs) / perDimMs, 1));
  const pct = Math.min(99, Math.round(((p.done + frac) / p.total) * 100));
  const remainMin = Math.max(1, Math.ceil(((p.total - p.done - frac) * perDimMs) / 60_000));
  return (
    <span className="tabular-nums text-muted-foreground" title={`维度完成 ${p.done}/${p.total}；当前段按实测均值 ~${Math.round(perDimMs / 1000)}s/维 估算插值——完成事件落地即对齐，估算只补"正在跑的那一维"的爬升`}>
      {pct}% · 预计还需 ~{remainMin}m
    </span>
  );
}

const BANNER = 'flex items-center gap-3 rounded-2xl bg-card px-4 py-3 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.04)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]';

export function ReviewProgressCard({ run, perDimMs }: { run: ReviewRun; perDimMs?: number }) {
  const now = useNow(1000);
  if (run.reviewer === 'mate') {
    return (
      <div data-score-reviewing="mate" className={BANNER}>
        <LoaderIcon className="size-4 shrink-0 animate-spin text-primary" />
        <span className="text-[13px] font-medium">Mate Agent 评审运行中</span>
        {run.total > 0 && <MateProgressText p={run} perDimMs={perDimMs} />}
        {run.current && <span className="min-w-0 truncate text-[13px] text-muted-foreground">· {run.current}</span>}
        {run.tool && <span className="text-[13px] text-muted-foreground">{run.tool}</span>}
      </div>
    );
  }
  const pct = run.total > 0 ? Math.min(100, Math.round((run.done / run.total) * 100)) : 0;
  return (
    <div data-score-reviewing="llm" className={`${BANNER} flex-wrap`}>
      <LoaderIcon className="size-4 shrink-0 animate-spin text-primary" />
      <span className="text-[13px] font-medium">LLM 评审进行中</span>
      <span className="text-[13px] tabular-nums text-muted-foreground">
        {run.total > 0 ? `${run.done}/${run.total}` : '准备中'}
      </span>
      <span className="text-[13px] text-muted-foreground">
        已进行 {Math.max(0, Math.round((now - run.startedAt) / 1000))}s（并行评审中，可能需要几分钟）
      </span>
      {run.total > 0 && (
        <span className="h-1 w-full overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${pct}%` }} />
        </span>
      )}
      {run.current && <span className="min-w-0 truncate text-[13px] text-muted-foreground">正在评审：{run.current}</span>}
    </div>
  );
}
