"use client";
// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Run Score tab（design: docs/design/run-first-architecture/design.md §3.4，刀I3）。
// 壳：按层级规则（lib/run/score-level）在两层之间切换，持有导出动作。
//  - Run 总览层（成员会话 ≥ 2 且未选中成员）：run 评分主卡 + 成员评分卡片墙
//  - 会话视图层（选中了成员，或 run 只有一个成员会话——Graph N=1 时它就是根）：
//    该成员的完整评分卡，头部可返回总览 / 翻页
// 层级由 view.member 推导（null = 总览），深链与浏览器返回天然可用。
// 板块内导出评分 JSON（issue #116，RSI 自循环演进语料）：动作住在数据所在
// 处——全员评分卡 + 维度定义快照，页面按钮与 score-export 端点同款载荷。

import { useState } from "react";
import { FileJsonIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { notifyError } from "@/components/NoticeHud";
import { ScoreOverview } from "@/components/scoring/ScoreOverview";
import { ScoreSessionView } from "@/components/scoring/ScoreSessionView";
import { fallbackDownload } from "@/lib/observe/export-download";
import { scoreExportFileName } from "@/lib/observe/score-export-name";
import { isSoloRunId, soloTaskIdOf } from "@/lib/run/identity";
import type { RunMemberRow } from "@/lib/run/member-rows";
import { RUN_SCORE_MIN_MEMBERS, scoreLevelOf } from "@/lib/run/score-level";

export interface RunScoreTabProps {
  runId: string;
  /** run 显示名（bundle 导出文件名用；solo 用成员 taskId） */
  runName?: string | null;
  members: RunMemberRow[];
  member: string | null;
  onMemberChange: (member: string | null) => void;
  onOpenTurn: (turnId: string) => void;
  /** run 评分卡证据 → 图视图定位到节点实例 */
  onOpenNode: (nodeKey: string) => void;
}

export function RunScoreTab({ runId, runName, members, member, onMemberChange, onOpenTurn, onOpenNode }: RunScoreTabProps) {
  const [exporting, setExporting] = useState(false);
  // 选中成员不在成员表里（陈旧链接）按未选中处理；只有一个成员会话时它恒为当前成员
  const active = members.find(m => m.taskId === member) ?? (members.length === 1 ? members[0] : null);
  const level = scoreLevelOf(members.length, active?.taskId ?? null);

  async function handleExportScore() {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await fetch(`/api/observe/run/${encodeURIComponent(runId)}/score-export`);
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
      toast.success("Score data exported", { description: `${filename} — 六维评分卡 + 维度定义快照（RSI 演进语料）` });
    } catch {
      notifyError("Export score failed", "Network error");
    } finally {
      setExporting(false);
    }
  }

  const exportButton = (
    <button
      type="button"
      className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"
      onClick={handleExportScore}
      disabled={exporting}
      title="导出评分 JSON（全员评分卡 + 维度定义快照——RSI 自循环演进语料）"
    >
      {exporting ? <Loader2Icon className="size-3.5 animate-spin" /> : <FileJsonIcon className="size-3.5" />}
      导出评分 JSON
    </button>
  );

  if (level === 'overview') {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-muted/30" data-run-score-layer="overview">
        <ScoreOverview
          runId={runId}
          members={members}
          onOpenNode={onOpenNode}
          onSelectMember={onMemberChange}
          actions={exportButton}
        />
      </div>
    );
  }

  if (active == null) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-2xl bg-muted/30 text-xs text-muted-foreground">
        本 run 无成员会话，无评分数据。
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-muted/30" data-run-score-layer="session">
      <ScoreSessionView
        runId={runId}
        active={active}
        members={members}
        onBack={members.length >= RUN_SCORE_MIN_MEMBERS ? () => onMemberChange(null) : undefined}
        onStep={onMemberChange}
        onOpenTurn={onOpenTurn}
        actions={exportButton}
      />
    </div>
  );
}
