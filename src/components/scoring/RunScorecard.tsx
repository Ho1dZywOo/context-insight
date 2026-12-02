// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// run 评分卡（评分对象 = 整次运行），Score 面板 Run 总览层的主卡：hero 区放
// 总分 / 否决 / 六维分数块（与会话卡同一副骨架），其下四个关键数字；维度明细与
// 评分标准折叠在卡内下钻。维度卡与子项行是通用件（dimension-card.tsx，与会话卡
// 共用），分数块与成员卡共用 score-tiles。证据芯片点击：节点 → 图视图定位，
// 成员 → 进入该成员的会话视图。

import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Loader2Icon, RefreshCwIcon } from 'lucide-react';
import { notifyError } from '@/components/NoticeHud';
import type { DimensionResult, Scorecard } from '@/lib/scoring/definitions';
import { RUN_DIMENSIONS } from '@/lib/scoring/definitions';
import { useRunDataEpoch } from '@/lib/run/data-epoch';
import { useRunHostCaps } from '@/lib/run/host-caps';
import { Card } from '@/components/ui/card';
import { DimensionCard, HudStyles, bandHex } from '@/components/scoring/dimension-card';
import { ScoreTile } from '@/components/scoring/score-tiles';

/** 顶层关键数字：从卡上按子项 id 取（value 已是百分数；无法评判显示 —） */
const KEY_ITEM_IDS = ['D3.firstPass', 'D4.parallelism', 'D5.retryWaste', 'D4.stall'] as const;

const KEY_LABELS: Record<(typeof KEY_ITEM_IDS)[number], string> = {
  'D3.firstPass': '首次通过率',
  'D4.parallelism': '并行度兑现',
  'D5.retryWaste': '重试 token 占比',
  'D4.stall': '最长停摆',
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

/** 维度分（百分数）：完成度给的是完成度分（门禁之外的那部分）；无法评判 → null */
export function dimScoreOf(card: Scorecard, dimensionId: string): number | null {
  const dim = card.dimensions.find(d => d.dimensionId === dimensionId);
  return dim && dim.status === 'scored' && typeof dim.score === 'number' ? Math.round(dim.score * 100) : null;
}

/** 评分标准里的权重文案：从定义现算，不手抄 */
function weightsText(): string {
  return RUN_DIMENSIONS.map(def => `${def.name} ${Math.round((def.weightInTotal ?? 0) * 100)}%`).join(' · ');
}

/** 维内占比文案：加权维与「完成度分进总分」的否决维才有逐项权重 */
function itemShareText(def: (typeof RUN_DIMENSIONS)[number], itemId: string): string {
  const item = def.items.find(i => i.id === itemId);
  const weighted = def.aggregation.kind === 'weighted-average' || def.completionInTotal === true;
  if (!item || item.diagnostic) return '（只披露不计分）';
  return weighted ? `（维内 ${Math.round((item.weight ?? 1) * 100)}%）` : '';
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

  // 离线档案不带 run 卡；run 级评分不适用（端点回 null）时这一层不出卡，总览只剩成员卡墙
  if (offline || (fresh && state === 'none')) return null;

  if (state !== 'ok' || !card) {
    return (
      <Card className="items-center gap-2 py-6 text-xs text-muted-foreground" data-run-scorecard>
        {state === 'loading' && (<><Loader2Icon className="size-3.5 animate-spin" /> 正在计算 run 评分</>)}
        {state === 'error' && (
          <>
            run 评分取不到。
            <button type="button" className="cursor-pointer underline" onClick={() => void read().then(got => setSnap({ ...got, epoch: dataEpoch }))}>重试</button>
          </>
        )}
      </Card>
    );
  }

  const total = card.framework.totalScore;
  const veto = card.framework.veto;
  const coverage = card.framework.coverage;
  const totalText = total == null ? '—' : String(Math.round(total * 100));
  const totalColor = veto?.triggered ? '#ef4444' : bandHex(total);
  const outcome = card.dimensions.find(d => d.dimensionId === 'D1')?.items[0]?.value ?? '';

  return (
    <Card className="@container gap-0 py-0" data-run-scorecard>
      <HudStyles />
      <div className="flex items-center gap-2.5 px-5 pt-4">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Run 评分</h3>
        {veto?.triggered ? (
          <Badge variant="red" title={veto.reasons.join('\n')}>否决：{veto.reasons[0]}</Badge>
        ) : (
          <Badge variant="gray">否决未触发</Badge>
        )}
        {!offline && (
          <button
            type="button"
            className="ml-auto flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"
            onClick={() => void recompute()}
            disabled={busy}
            title="按清单与成员会话重算 run 评分"
          >
            {busy ? <Loader2Icon className="size-3.5 animate-spin" /> : <RefreshCwIcon className="size-3.5" />}
            重算
          </button>
        )}
      </div>

      {/* hero：总分 + 六维 */}
      <div className="grid gap-4 px-5 pt-4 @[560px]:grid-cols-[auto_1fr] @[560px]:items-center @[560px]:gap-8">
        <div className="min-w-0">
          <div className="score-glow font-mono text-6xl font-semibold leading-none tabular-nums" style={{ color: totalColor }}>
            {totalText}
          </div>
          <div className="mt-2 text-[11px] text-muted-foreground tabular-nums">
            总分 · 覆盖 {Math.round(coverage * 100)}%{outcome ? ` · ${outcome}` : ''}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3 @[900px]:grid-cols-6">
          {card.dimensions.map((dim: DimensionResult) => (
            <ScoreTile key={dim.dimensionId} label={dim.name} score={dimScoreOf(card, dim.dimensionId)} anchor={dim.dimensionId} />
          ))}
        </div>
      </div>

      {/* 关键数字 */}
      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 px-5 @[560px]:grid-cols-4">
        {KEY_ITEM_IDS.map(id => {
          const item = itemOf(card, id);
          // 子项值是百分数：取整显示；非数值（如时长文案）原样
          const shown = item?.status !== 'ok' ? null : typeof item.value === 'number' ? `${Math.round(item.value)}%` : item.value;
          return (
            <div key={id} className="min-w-0" data-run-score-key={id}>
              <div className="truncate text-[11px] text-muted-foreground">{KEY_LABELS[id]}</div>
              <div className="font-mono text-base font-medium tabular-nums">{shown ?? '—'}</div>
            </div>
          );
        })}
      </div>

      {/* 下钻：维度明细 */}
      <details className="group mt-4 border-t border-border/60 px-5 py-3">
        <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
          维度明细（{card.dimensions.length}）
        </summary>
        <div className="mt-3 grid gap-3 xl:grid-cols-2">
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
      <details className="border-t border-border/60 px-5 py-3">
        <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">评分标准</summary>
        <div className="mt-2 space-y-1.5 text-xs">
          <p className="text-muted-foreground">
            总分 = 否决（节点没收口 → 总分 0，其他维度照常评供诊断）→ 加权（{weightsText()}）× 覆盖度。权重来自真实运行语料上的实验，完成度的权重作用在它的完成度分上。全部子项是清单与成员会话的确定性规则，不请 LLM。
          </p>
          {RUN_DIMENSIONS.map(def => (
            <div key={def.id} className="rounded border border-border bg-card/50 px-3 py-1.5">
              <span className="font-mono text-muted-foreground">{def.id}</span>{' '}
              <span className="font-medium">{def.name}</span>
              <span className="text-muted-foreground"> · {def.role === 'veto' ? `否决维，完成度分进总分 ${Math.round((def.weightInTotal ?? 0) * 100)}%` : `${Math.round((def.weightInTotal ?? 0) * 100)}%`}</span>
              <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                {def.items.map(item => (
                  <li key={item.id}>
                    <span className="font-mono">{item.id}</span> {item.name}
                    {itemShareText(def, item.id)}
                    ：{item.note}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </details>
    </Card>
  );
}
