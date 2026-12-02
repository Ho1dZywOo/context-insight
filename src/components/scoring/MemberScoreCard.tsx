// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 成员评分卡：Run 总览层卡片墙里的一张卡 = 一个成员会话。身份与用量来自
// view-model（即刻可画），会话总分 / 否决 / 六维轮廓自取该成员的会话卡
// （服务端有缓存即读缓存，首访现算，各卡独立到位）。点卡进入会话视图。

import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { bandHex } from '@/components/scoring/dimension-card';
import { DimSparkline } from '@/components/scoring/score-tiles';
import type { Scorecard } from '@/lib/scoring/definitions';
import type { RunMemberRow } from '@/lib/run/member-rows';
import { runMemberUrlFor } from '@/lib/observe/member-url';
import { useRunDataEpoch } from '@/lib/run/data-epoch';

type CardState = 'ok' | 'none' | 'error';

interface Snapshot {
  epoch: number;
  state: CardState;
  card: Scorecard | null;
}

function isScorecard(v: unknown): v is Scorecard {
  return typeof v === 'object' && v !== null && 'framework' in v && 'dimensions' in v;
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function MemberScoreCard({ runId, member, onOpen }: {
  runId: string;
  member: RunMemberRow;
  onOpen: (taskId: string) => void;
}) {
  const dataEpoch = useRunDataEpoch();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const urlFor = runMemberUrlFor(runId, member.taskId);

  const read = useCallback(async (): Promise<Omit<Snapshot, 'epoch'>> => {
    try {
      const res = await fetch(urlFor(`scorecard?taskId=${encodeURIComponent(member.taskId)}&framework=${encodeURIComponent(member.framework)}`));
      if (!res.ok) return { state: 'error', card: null };
      const data: unknown = await res.json();
      return isScorecard(data) ? { state: 'ok', card: data } : { state: 'none', card: null };
    } catch {
      return { state: 'error', card: null };
    }
  }, [urlFor, member.taskId, member.framework]);

  useEffect(() => {
    let cancelled = false;
    void read().then(got => { if (!cancelled) setSnap({ ...got, epoch: dataEpoch }); });
    return () => { cancelled = true; };
  }, [read, dataEpoch]);

  const fresh = snap != null && snap.epoch === dataEpoch;
  const card = fresh ? snap.card : null;
  const vetoed = card?.framework.veto?.triggered === true;
  const total = card?.framework.totalScore;
  const totalText = total == null ? '—' : String(Math.round(total * 100));
  const color = vetoed ? '#ef4444' : bandHex(total);

  return (
    <button
      type="button"
      title={member.taskId}
      data-member-score-card={member.taskId}
      aria-label={`${member.displayName}${vetoed ? '，已否决' : ''}，总分 ${totalText}，${fmtTokens(member.totalTokens)} token，${member.turns} 轮`}
      onClick={() => onOpen(member.taskId)}
      className="group flex w-full min-w-0 cursor-pointer flex-col items-stretch gap-2.5 rounded-xl bg-card p-3.5 text-left ring-1 ring-foreground/10 shadow-sm transition-[box-shadow,transform,border-color] duration-200 hover:-translate-y-0.5 hover:shadow-md hover:ring-foreground/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span className="w-full truncate text-[13px] font-medium">{member.displayName}</span>

      <div className="flex w-full items-center gap-2">
        {card ? (
          <span className="num-glow font-mono text-3xl font-semibold leading-none tabular-nums" style={{ color }} data-member-score={totalText}>
            {totalText}
          </span>
        ) : (
          <span className="h-7 w-12 animate-pulse rounded-md bg-muted" aria-label="评分加载中" />
        )}
        {vetoed && <Badge variant="red">否决</Badge>}
        {fresh && !card && snap!.state === 'error' && (
          <span className="text-[11px] text-muted-foreground">取不到</span>
        )}
      </div>

      <DimSparkline dims={card?.dimensions ?? []} />

      <div className="truncate text-[11px] text-muted-foreground tabular-nums">
        {fmtTokens(member.totalTokens)} tok · {member.turns} 轮
      </div>
    </button>
  );
}
