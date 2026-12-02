// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// Score 面板 · 会话视图层：一个成员会话的完整评分卡（TrajectoryScoring 嵌入）。
// 两种进入方式共用这一层：从 Run 总览点成员卡进来（头部有「← Run 评分」与
// 成员翻页），或 run 只有一个成员会话（Graph N=1：这一层就是根，无返回、
// 无翻页）。头部与评分卡自带的评审动作同住一条吸顶工具条（toolbar）。
// §N 跳转映射走 turn-digest 轻摘要（只要 turnIndex→turnId，不拉全量轮次）。

import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { TrajectoryScoring } from '@/components/scoring/TrajectoryScoring';
import { runMemberUrlFor } from '@/lib/observe/member-url';
import { RUN_SCORE_MIN_MEMBERS } from '@/lib/run/score-level';
import type { RunMemberRow } from '@/lib/run/member-rows';
import { useRunDataEpoch } from '@/lib/run/data-epoch';
import { buildMainAgentTurnMap, type TurnDigest } from '@/lib/shared/turn-digest';

const NAV_BUTTON = "flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent";

export function ScoreSessionView({ runId, active, members, onBack, onStep, onOpenTurn, actions }: {
  runId: string;
  active: RunMemberRow;
  members: RunMemberRow[];
  /** 回 Run 总览（成员不足两个时宿主不传） */
  onBack?: () => void;
  /** 切到相邻成员 */
  onStep: (taskId: string) => void;
  onOpenTurn: (turnId: string) => void;
  /** 壳的动作（导出） */
  actions: ReactNode;
}) {
  const dataEpoch = useRunDataEpoch();
  const [turnMap, setTurnMap] = useState<Map<number, string>>(() => new Map());
  const index = members.findIndex(m => m.taskId === active.taskId);
  const pageable = members.length >= RUN_SCORE_MIN_MEMBERS && index >= 0;

  useEffect(() => {
    let cancelled = false;
    fetch(runMemberUrlFor(runId, active.taskId)("turn-digest"))
      .then(r => (r.ok ? r.json() : null))
      .then((d: TurnDigest | null) => {
        if (cancelled || !d) return;
        setTurnMap(buildMainAgentTurnMap(d.turns ?? []));
      })
      .catch(() => {
        /* 映射取不到只损失跳转，评分卡本体不受影响 */
      });
    return () => { cancelled = true; };
  }, [runId, active, dataEpoch]);

  const leading = (
    <div className="flex min-w-0 items-center gap-2" data-score-session-nav>
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
          Run 评分
        </button>
      )}
      <span className="truncate text-sm font-medium" title={active.taskId}>{active.displayName}</span>
      {pageable && (
        <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-border bg-background px-1">
          <button
            type="button"
            className={NAV_BUTTON}
            disabled={index <= 0}
            onClick={() => onStep(members[index - 1].taskId)}
            aria-label="上一个成员"
          >
            <ChevronLeftIcon className="size-3.5" />
          </button>
          <span className="min-w-10 text-center text-[11px] text-muted-foreground tabular-nums">{index + 1} / {members.length}</span>
          <button
            type="button"
            className={NAV_BUTTON}
            disabled={index >= members.length - 1}
            onClick={() => onStep(members[index + 1].taskId)}
            aria-label="下一个成员"
          >
            <ChevronRightIcon className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4" data-score-session={active.taskId}>
      <TrajectoryScoring
        taskId={active.taskId}
        framework={active.framework}
        embedded
        urlFor={runMemberUrlFor(runId, active.taskId)}
        toolbar={{ leading, trailing: actions }}
        onJumpToTurn={turnIndex => {
          const id = turnMap.get(turnIndex);
          if (id) onOpenTurn(id);
        }}
      />
    </div>
  );
}
