"use client";
// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Run Score tab：整个 run 一张评分卡。证据芯片跳到来源会话的那一轮——轮次序号是该会话
// 自己的，先取该会话的 turn-digest 轻摘要换成 turnId，再交给宿主打开。
// 导出评分 JSON（issue #116，RSI 自循环演进语料）：这个 run 的评分卡 + 维度定义快照，
// 页面按钮与 score-export 端点同款载荷。

import { useEffect, useRef, useState } from "react";
import { FileJsonIcon, Loader2Icon } from "lucide-react";
import { ScrollFade } from "@/components/ui/scroll-fade";
import { toast } from "sonner";
import { notifyError } from "@/components/NoticeHud";
import { RunScorecard } from "@/components/scoring/RunScorecard";
import { fallbackDownload } from "@/lib/observe/export-download";
import { scoreExportFileName } from "@/lib/observe/score-export-name";
import { runMemberUrlFor } from "@/lib/observe/member-url";
import { isSoloRunId, soloTaskIdOf } from "@/lib/run/identity";
import { useRunDataEpoch } from "@/lib/run/data-epoch";
import { useRunHostCaps } from "@/lib/run/host-caps";
import type { RunMemberRow } from "@/lib/run/member-rows";
import { buildMainAgentTurnMap, type TurnDigest } from "@/lib/shared/turn-digest";
import type { Evidence } from "@/lib/scoring";

export interface RunScoreTabProps {
  runId: string;
  /** run 显示名（bundle 导出文件名用；solo 用成员 taskId） */
  runName?: string | null;
  members: RunMemberRow[];
  member: string | null;
  onMemberChange: (member: string | null) => void;
  /** 打开某个会话的某一轮（member 缺省 = 当前选中的会话） */
  onOpenTurn: (turnId: string, member?: string) => void;
}

export function RunScoreTab({ runId, runName, members, onMemberChange, onOpenTurn }: RunScoreTabProps) {
  const dataEpoch = useRunDataEpoch();
  const { offline } = useRunHostCaps();
  const [exporting, setExporting] = useState(false);
  /** solo run 成员会话的 framework（同 sid 双行消歧——评分页与导出取同一行） */
  const soloFramework = isSoloRunId(runId) ? members[0]?.framework : undefined;
  /** 各会话的 轮次序号 → turnId 映射（按数据纪元取，取不到只损失跳转） */
  const turnMaps = useRef(new Map<string, Map<number, string>>());

  useEffect(() => {
    turnMaps.current.clear();
  }, [dataEpoch]);

  async function openEvidence(e: Evidence) {
    const taskId = e.member ?? members[0]?.taskId;
    if (!taskId) return;
    if (e.turnIndex == null) {
      onMemberChange(taskId);
      return;
    }
    let map = turnMaps.current.get(taskId);
    if (!map) {
      try {
        const res = await fetch(runMemberUrlFor(runId, taskId)("turn-digest"));
        const digest = res.ok ? (await res.json()) as TurnDigest | null : null;
        map = buildMainAgentTurnMap(digest?.turns ?? []);
      } catch {
        map = new Map();
      }
      turnMaps.current.set(taskId, map);
    }
    const turnId = map.get(e.turnIndex);
    if (turnId) onOpenTurn(turnId, taskId);
    else onMemberChange(taskId);
  }

  async function handleExportScore() {
    if (exporting) return;
    setExporting(true);
    try {
      // 离线档案的 score-export 键无 query（export-html 按无 query 归档）：离线不拼 framework
      const fw = !offline && soloFramework ? `?framework=${encodeURIComponent(soloFramework)}` : '';
      const res = await fetch(`/api/observe/run/${encodeURIComponent(runId)}/score-export${fw}`);
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        notifyError("Export score failed", err?.error ?? "Unknown error");
        return;
      }
      const blob = new Blob([await res.text()], { type: "application/json" });
      // 文件名单一源：与服务端 content-disposition 同款命名（solo 会话口径 / bundle run 身份）
      const filename = scoreExportFileName({
        solo: isSoloRunId(runId),
        runId,
        taskId: soloTaskIdOf(runId),
        runName,
      });
      fallbackDownload(blob, filename);
      toast.success("Score data exported", { description: `${filename} — 评分卡 + 维度定义快照（RSI 演进语料）` });
    } catch {
      notifyError("Export score failed", "Network error");
    } finally {
      setExporting(false);
    }
  }

  const exportButton = (
    <button
      type="button"
      className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-60"
      onClick={handleExportScore}
      disabled={exporting}
      title="导出评分 JSON（这个 run 的评分卡 + 维度定义快照——RSI 自循环演进语料）"
    >
      {exporting ? <Loader2Icon className="size-3.5 animate-spin" /> : <FileJsonIcon className="size-3.5" />}
      导出评分 JSON
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-muted/30" data-run-score-layer="run">
      <ScrollFade className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-2">
        <RunScorecard runId={runId} members={members} framework={soloFramework} onEvidence={e => void openEvidence(e)} actions={exportButton} />
      </ScrollFade>
    </div>
  );
}
