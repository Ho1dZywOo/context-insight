// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// run 评分卡（评分对象 = 整次运行）：顶层只放三组（结果 / 编排 / 纪律）+ 否决 +
// 几个关键数字；八维明细与评分标准折叠在下钻里。维度卡与子项行是通用件
// （dimension-card.tsx，与会话卡共用）。证据芯片点击：节点 → 图视图定位，
// 成员 → 切到该成员的会话卡。

import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Loader2Icon, RefreshCwIcon } from 'lucide-react';
import { notifyError } from '@/components/NoticeHud';
import type { DimensionResult, Scorecard } from '@/lib/scoring/definitions';
import { RUN_DIMENSIONS, SCORE_GROUPS, scoreGroupName } from '@/lib/scoring/definitions';
import { useRunDataEpoch } from '@/lib/run/data-epoch';
import { useRunHostCaps } from '@/lib/run/host-caps';
import { DimensionCard, HudStyles, ScoreBar, bandHex } from '@/components/scoring/dimension-card';

/** 顶层关键数字：从卡上按子项 id 取（value 已是百分数；无法评判显示 —） */
const KEY_ITEM_IDS = ['R5.firstPass', 'R6.parallelism', 'R5.retryWaste', 'R6.stall'] as const;

const KEY_LABELS: Record<(typeof KEY_ITEM_IDS)[number], string> = {
  'R5.firstPass': '首次通过率',
  'R6.parallelism': '并行度兑现',
  'R5.retryWaste': '重试 token 占比',
  'R6.stall': '最长停摆',
};

type CardState = 'ok' | 'none' | 'error';

interface Snapshot {
  /** 取数时 的数据纪元：与当前纪元不符即视为过期（显示加载态） */
  epoch: number;
  state: CardState;
  card: Scorecard | null;
}

function itemOf(card: Scorecard, itemId: string) {
  for (const d of card.dimensions) {
    const hit = d.items.find(i => i.itemId === itemId);
    if (hit) return hit;
  }
  return null;
}

/** 组分 = 组内已评出分数的加权维按权重平均；一组全无法评判 → null */
export function groupScoreOf(card: Scorecard, groupId: string): number | null {
  let wSum = 0;
  let acc = 0;
  for (const dim of card.dimensions) {
    const def = RUN_DIMENSIONS.find(d => d.id === dim.dimensionId);
    if (!def || def.group !== groupId || def.role !== 'weighted') continue;
    if (dim.status !== 'scored' || typeof dim.score !== 'number') continue;
    const w = def.weightInTotal ?? 0;
    wSum += w;
    acc += w * dim.score;
  }
  return wSum > 0 ? Math.round((acc / wSum) * 100) : null;
}

export function RunScorecard({ runId, onOpenNode, onSelectMember }: {
  runId: string;
  onOpenNode: (nodeKey: string) => void;
  onSelectMember: (taskId: string) => void;
}) {
  const { offline } = useRunHostCaps();
  const dataEpoch = useRunDataEpoch();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async (): Promise<Omit<Snapshot, 'epoch'>> => {
    try {
      const res = await fetch(`/api/observe/run/${encodeURIComponent(runId)}/run-scorecard`);
      if (!res.ok) return { state: 'error', card: null };
      const data = (await res.json()) as { scorecard: Scorecard | null; reason: string | null };
      return { state: data.scorecard ? 'ok' : 'none', card: data.scorecard };
    } catch {
      return { state: 'error', card: null };
    }
  }, [runId]);

  // 纪元变化 → 重取；取数期间的旧快照按过期处理（显示加载态）
  useEffect(() => {
    let cancelled = false;
    void read().then(got => { if (!cancelled) setSnap({ ...got, epoch: dataEpoch }); });
    return () => { cancelled = true; };
  }, [read, dataEpoch]);

  const fresh = snap != null && snap.epoch === dataEpoch;
  const state: CardState | 'loading' = fresh ? snap.state : 'loading';
  const card = fresh ? snap.card : null;

  async function recompute() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/observe/run/${encodeURIComponent(runId)}/run-scorecard`, { method: 'POST' });
      if (!res.ok) {
        notifyError('重算失败', String((await res.json().catch(() => null))?.error ?? res.status));
        return;
      }
      const data = (await res.json()) as { scorecard: Scorecard | null };
      setSnap({ epoch: dataEpoch, state: data.scorecard ? 'ok' : 'none', card: data.scorecard });
    } catch {
      notifyError('重算失败', 'Network error');
    } finally {
      setBusy(false);
    }
  }

  if (state !== 'ok' || !card) {
    if (state === 'loading') {
      return (
        <div className="flex shrink-0 items-center gap-2 rounded-2xl bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" /> 正在计算 run 评分
        </div>
      );
    }
    if (state === 'error') {
      return (
        <div className="shrink-0 rounded-2xl bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
          run 评分取不到。
          {!offline && (
            <button type="button" className="ml-2 cursor-pointer underline" onClick={() => void read().then(got => setSnap({ ...got, epoch: dataEpoch }))}>重试</button>
          )}
        </div>
      );
    }
    return null;
  }

  const total = card.framework.totalScore;
  const veto = card.framework.veto;
  const coverage = card.framework.coverage;
  const totalColor = veto?.triggered ? '#ef4444' : bandHex(total);

  return (
    <div data-run-scorecard className="flex max-h-[62%] shrink-0 flex-col overflow-y-auto rounded-2xl bg-muted/30">
      <HudStyles />
      <div className="flex shrink-0 items-center gap-3 px-4 pt-3.5">
        <h3 className="shrink-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Run 评分</h3>
        {!offline && (
          <button
            type="button"
            className="ml-auto flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:cursor-default disabled:opacity-45"
            onClick={() => void recompute()}
            disabled={busy}
            title="按清单与成员会话重算 run 评分"
          >
            {busy ? <Loader2Icon className="size-3.5 animate-spin" /> : <RefreshCwIcon className="size-3.5" />}
            重算
          </button>
        )}
      </div>

      {/* 顶层：总分 + 否决 + 三组 + 关键数字 */}
      <div className="shrink-0 space-y-3 px-4 pt-3 pb-3.5">
        <div className="flex items-center gap-4 flex-wrap">
          <span className="score-glow text-3xl font-semibold tabular-nums" style={{ color: totalColor }}>
            {total == null ? '—' : Math.round(total * 100)}
          </span>
          <div className="flex flex-col gap-0.5">
            {veto?.triggered ? (
              <Badge variant="red" title={veto.reasons.join('\n')}>否决：{veto.reasons[0]}</Badge>
            ) : (
              <Badge variant="gray">否决未触发</Badge>
            )}
            <span className="text-[11px] text-muted-foreground tabular-nums">
              覆盖 {Math.round(coverage * 100)}% · {card.dimensions.find(d => d.dimensionId === 'R1')?.items[0]?.value ?? ''}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          {SCORE_GROUPS.map(g => {
            const score = groupScoreOf(card, g.id);
            return (
              <div key={g.id} className="rounded-xl bg-background/70 px-3 py-2.5" data-run-score-group={g.id}>
                <div className="flex items-baseline justify-between">
                  <span className="text-xs font-medium text-muted-foreground">{g.name}</span>
                  <span className="num-glow font-mono text-lg tabular-nums" style={{ color: bandHex(score == null ? null : score / 100) }}>
                    {score ?? '—'}
                  </span>
                </div>
                <ScoreBar score={score == null ? null : score / 100} />
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
          {KEY_ITEM_IDS.map(id => {
            const item = itemOf(card, id);
            const show = item?.status === 'ok' && typeof item.value === 'number';
            return (
              <span key={id} className="tabular-nums" data-run-score-key={id}>
                <span className="text-muted-foreground">{KEY_LABELS[id]} </span>
                <span className="font-mono font-medium">{show ? `${item.value}%` : '—'}</span>
              </span>
            );
          })}
        </div>
      </div>

      {/* 下钻：八维明细 */}
      <details className="shrink-0 border-t border-border/60 px-4 py-2.5">
        <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground">
          维度明细（{card.dimensions.length}）
        </summary>
        <div className="mt-2.5 grid gap-3 xl:grid-cols-2">
          {card.dimensions.map((dim: DimensionResult) => (
            <DimensionCard
              key={dim.dimensionId}
              taskId={runId}
              dim={dim}
              onEvidence={e => {
                if (e.node) onOpenNode(e.node.key);
                else if (e.member) onSelectMember(e.member);
              }}
            />
          ))}
        </div>
      </details>

      {/* 下钻：评分标准（定义即数据，从注册表直出） */}
      <details className="shrink-0 border-t border-border/60 px-4 py-2.5">
        <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground">评分标准</summary>
        <div className="mt-2 space-y-1.5 text-xs">
          <p className="text-muted-foreground">
            总分 = 否决（交付终态未完成 → 总分 0，其他维度照常评供诊断）→ 加权（验收可信度 15% · 分解合理性 10% · 交接完整性 10% · 收敛性 20% · 调度效率 15% · 行为纪律 20% · 人工介入 10%）× 覆盖度。全部子项是清单与成员会话的确定性规则，不请 LLM。
          </p>
          {RUN_DIMENSIONS.map(def => (
            <div key={def.id} className="rounded border border-border bg-card/50 px-3 py-1.5">
              <span className="font-mono text-muted-foreground">{def.id}</span>{' '}
              <span className="font-medium">{def.name}</span>
              <span className="text-muted-foreground"> · {scoreGroupName(def.group)} · {def.role === 'veto' ? '否决维' : `${Math.round((def.weightInTotal ?? 0) * 100)}%`}</span>
              <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                {def.items.map(item => (
                  <li key={item.id}>
                    <span className="font-mono">{item.id}</span> {item.name}
                    {item.diagnostic ? '（只披露不计分）' : def.aggregation.kind === 'weighted-average' ? `（维内 ${Math.round((item.weight ?? 1) * 100)}%）` : ''}
                    ：{item.note}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
