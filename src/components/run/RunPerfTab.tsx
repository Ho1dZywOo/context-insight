"use client";
// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT OF MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Run Perf tab：run 视角观测工作台外壳。PerfPanorama 复用（不 fork）——
// 恒为全成员合并端点，无会话隔离；定位出口（onOpenTurn）由页面外壳接
// Turns 深链管线，与 Graph 成员定位同一收口。画布与 Overview 同款
//（全宽滚动 + bg-muted/30 衬底 + gap-4 卡片栈）。

import { useEffect, useMemo } from "react";
import { PerfPanorama } from "@/components/observe/PerfPanorama";
import { notifyNotice } from "@/components/NoticeHud";
import { useRunDataEpoch } from "@/lib/run/data-epoch";
import { TURNS_PAGE_CAP, turnsTotalOf, turnsTruncatedNotice } from "@/lib/run/overview-data";
import type { RunTimeSummary } from "@/lib/observe/run-time-summary";

export interface RunPerfTabProps {
  runId: string;
  timeSummary?: RunTimeSummary | null;
  /** 定位出口：turnId → Turns 深链（工作台外壳收口） */
  onOpenTurn: (turnId: string) => void;
  /** 搜索出口：Turns 搜索语法深链（工具耗时卡下钻——工作台外壳收口） */
  onOpenSearch?: (q: string) => void;
}

export function RunPerfTab({ runId, timeSummary, onOpenTurn, onOpenSearch }: RunPerfTabProps) {
  const dataEpoch = useRunDataEpoch();
  const endpoints = useMemo(() => {
    const base = `/api/observe/run/${encodeURIComponent(runId)}`;
    return {
      executions: `${base}/executions`,
      // 全景一次请求到单页上限；超出的轮次不进时间线（见下方提示）
      turns: `${base}/turns?page=1&pageSize=${TURNS_PAGE_CAP}`,
      bridges: `${base}/bridges`,
      toolStats: `${base}/tool-stats`,
    };
  }, [runId, dataEpoch]);

  // 轮次超过单页上限时全景只画了前一段：取一次总数（pageSize=1，不拉正文），
  // 没取全就如实提示，不让人把「前 N 轮」当成整个 run
  useEffect(() => {
    let cancelled = false;
    const base = `/api/observe/run/${encodeURIComponent(runId)}`;
    void fetch(`${base}/turns?page=1&pageSize=1`)
      .then(r => (r.ok ? r.json() : null))
      .then((body: { total?: unknown } | null) => {
        if (cancelled || !body) return;
        const total = turnsTotalOf(body, 0);
        const msg = turnsTruncatedNotice("Perf 全景", Math.min(total, TURNS_PAGE_CAP), total);
        if (msg) notifyNotice({ tone: "warning", title: "轮次未全部统计", description: msg });
      })
      .catch(() => { /* 取数失败不打扰：全景自身呈现 */ });
    return () => { cancelled = true; };
  }, [runId, dataEpoch]);

  return (
    <div className="flex flex-col gap-4 overflow-y-auto rounded-2xl bg-muted/30 p-4">
      <PerfPanorama endpoints={endpoints} timeSummary={timeSummary ?? null} onOpenTurn={onOpenTurn} onOpenSearch={onOpenSearch} />
    </div>
  );
}
