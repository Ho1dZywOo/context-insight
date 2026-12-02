// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// Score 面板 · Run 总览层（成员会话 ≥ 2 才有这一层，见 lib/run/score-level）：
// 一张 run 评分主卡（整次运行的总分 / 否决 / 六维分数 / 关键数字，明细卡内下钻），
// 其下是成员评分卡片墙——每个成员会话一张卡，点卡进入会话视图。两层同一个
// 滚动容器，不再各自套滚动。

import type { ReactNode } from 'react';
import { RunScorecard } from '@/components/scoring/RunScorecard';
import { MemberScoreCard } from '@/components/scoring/MemberScoreCard';
import type { RunMemberRow } from '@/lib/run/member-rows';

export function ScoreOverview({ runId, members, onOpenNode, onSelectMember, actions }: {
  runId: string;
  members: RunMemberRow[];
  onOpenNode: (nodeKey: string) => void;
  onSelectMember: (taskId: string) => void;
  /** 壳的头部动作（导出） */
  actions: ReactNode;
}) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-3 px-4 py-3">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">评分</h3>
        <div className="ml-auto flex items-center gap-1.5">{actions}</div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div className="space-y-5">
          <RunScorecard runId={runId} onOpenNode={onOpenNode} onSelectMember={onSelectMember} />
          <section data-run-score-members>
            <div className="mb-2.5 flex items-baseline gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">成员评分</h3>
              <span className="text-[11px] text-muted-foreground tabular-nums">{members.length} 个会话</span>
            </div>
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(176px,1fr))]">
              {members.map(m => (
                <MemberScoreCard key={m.taskId} runId={runId} member={m} onOpen={onSelectMember} />
              ))}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
