// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// run 评分卡（评分对象 = 这次 run 的主控会话），Score 面板 Run 总览层的主卡：hero 区放
// 总分 / 否决 / 六维分数块（与会话卡同一副骨架），其下四个关键数字；维度明细与
// 评分标准折叠在卡内下钻。维度卡与子项行是通用件（dimension-card.tsx，与会话卡
// 共用），分数块与成员卡共用 score-tiles。证据芯片点击：成员证据 → 进入该成员的
// 会话视图，轮次证据属于主控会话 → 进入主控的会话视图。
// 评审分两档：打开看到的是规则评审（不用 LLM，随时可重算）；「运行评审」评 LLM 子项，评审器二选一——
// Mate Agent（本机的 claude / opencode 读材料取证，不需要模型配置，与会话卡一致）或 LLM（浏览器带上
// 本地保存的模型配置，服务端直连模型）。两种评审器产出同一张卡，后跑的覆盖先跑的。

import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Loader2Icon, LoaderIcon, RefreshCwIcon, BotIcon, SparklesIcon, PlayIcon, AlertTriangleIcon } from 'lucide-react';
import { notifyError } from '@/components/NoticeHud';
import type { DimensionResult, Scorecard } from '@/lib/scoring/definitions';
import { RUN_DIMENSIONS } from '@/lib/scoring/definitions';
import { useRunDataEpoch } from '@/lib/run/data-epoch';
import { useRunHostCaps } from '@/lib/run/host-caps';
import { loadProviderConfig } from '@/lib/ai-provider-config';
import { Card, CardContent } from '@/components/ui/card';
import { DimensionCard, HudStyles, bandHex } from '@/components/scoring/dimension-card';
import { ScoreTile } from '@/components/scoring/score-tiles';
import { MateProgressText } from '@/components/scoring/TrajectoryScoring';

/** 顶层关键数字：从卡上按子项 id 取（计数或比率原样显示；无法评判显示 —） */
const KEY_ITEM_IDS = ['D1.verifiedRun', 'D4.parallel', 'D5.repeat', 'D2.members'] as const;

const KEY_LABELS: Record<(typeof KEY_ITEM_IDS)[number], string> = {
  'D1.verifiedRun': '运行状态',
  'D4.parallel': '并行度',
  'D5.repeat': '原样重复',
  'D2.members': '成员违规',
};

type CardState = 'ok' | 'none' | 'error';

type Reviewer = 'mate' | 'llm';

/** 评审进行中的一段：Mate 按维度计进度，LLM 按子项计进度 */
interface ReviewRun {
  reviewer: Reviewer;
  startedAt: number;
  done: number;
  total: number;
  current: string;
}

/** Mate Agent 要评的维度数（有 LLM 子项的维度），进度条的总数 */
const MATE_DIM_TOTAL = RUN_DIMENSIONS.filter(def => def.items.some(i => i.scorerKind === 'llm')).length;
/** run 卡 Mate 每维实测均值（主控会话材料比单个会话大）：进度估算用 */
const MATE_PER_DIM_MS = 140_000;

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

export function RunScorecard({ runId, onSelectMember }: {
  runId: string;
  onSelectMember: (taskId: string) => void;
}) {
  const { offline } = useRunHostCaps();
  const dataEpoch = useRunDataEpoch();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  /** 评审进行中（Mate / LLM）：null = 没有评审在跑 */
  const [reviewRun, setReviewRun] = useState<ReviewRun | null>(null);
  /** 评审结束后的说明（部分维度没评出来等），卡上方的一条橙色提示 */
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewer, setReviewer] = useState<Reviewer>('mate');
  const [mateTools, setMateTools] = useState<string[]>([]);
  const [mateTool, setMateTool] = useState('opencode');

  const mateUrl = `/api/observe/run/${encodeURIComponent(runId)}/run-scorecard/mate-agent`;

  // 本机装了哪些 agent 工具（claude / opencode）；探测失败只影响 Mate 入口，规则评审照常
  useEffect(() => {
    let cancelled = false;
    void fetch(mateUrl)
      .then(res => res.json() as Promise<{ tools?: string[] }>)
      .then(data => {
        if (cancelled) return;
        const tools = data.tools ?? [];
        setMateTools(tools);
        if (tools.length > 0 && !tools.includes(mateTool)) setMateTool(tools[0]);
      })
      .catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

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

  /** 运行评审：规则部分重算 + LLM 子项。评审器二选一：Mate Agent（本机 claude / opencode）或 LLM（设置页的模型配置） */
  async function runReview() {
    if (busy || reviewRun) return;
    let url = mateUrl;
    let body: Record<string, unknown>;
    const mate = reviewer === 'mate';
    if (mate) {
      if (!mateTool) return;
      body = { tool: mateTool };
    } else {
      const cfg = loadProviderConfig();
      if (!cfg?.apiKey || !cfg.baseUrl || !cfg.model) {
        notifyError('未配置 LLM', '先到「设置」页填好 baseUrl / apiKey / model 并保存再运行，或者把评审器切到 Mate Agent（不需要模型配置）。规则评审不受影响。');
        return;
      }
      url = `/api/observe/run/${encodeURIComponent(runId)}/run-scorecard/semantic`;
      body = { provider: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model } };
    }
    const title = mate ? 'Mate Agent 评审失败' : '完整评审失败';
    setNotice(null);
    // 与会话卡同一副进度：Mate 一开始就按维度数打底（当前段按均值估算爬升），LLM 等第一条进度事件给总数
    setReviewRun({ reviewer, startedAt: Date.now(), done: 0, total: mate ? MATE_DIM_TOTAL : 0, current: mate ? '评分中' : '' });
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok || !res.body) {
        throw new Error(String((await res.json().catch(() => null))?.error ?? res.status));
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const evt = JSON.parse(line) as {
            type: 'progress' | 'done' | 'error'; current?: string; done?: number; total?: number;
            card?: Scorecard; message?: string; failureNote?: string;
          };
          if (evt.type === 'progress') {
            setReviewRun(r => r && {
              ...r,
              done: evt.done ?? r.done,
              total: evt.total ?? r.total,
              current: evt.current ?? '',
            });
          } else if (evt.type === 'done' && evt.card) {
            setSnap({ epoch: dataEpoch, state: 'ok', card: evt.card });
            // 部分维度没评出来不算失败：卡照常落，没评出的 LLM 子项保持「无法评判」，卡上方说明是哪几维
            if (evt.failureNote) setNotice(`Mate Agent 部分维度失败，对应子项按规则层 / 无法评判回退：${evt.failureNote}`);
          } else if (evt.type === 'error') throw new Error(evt.message ?? '评审失败');
        }
      }
    } catch (e) {
      notifyError(title, e instanceof Error ? e.message : 'Network error');
    } finally {
      setReviewRun(null);
    }
  }

  // 离线档案不带 run 卡；run 级评分不适用（没有主控会话、成员不足两个）时这一层不出卡，总览只剩成员卡墙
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
  const completion = card.dimensions.find(d => d.dimensionId === 'D1');
  const outcome = completion?.verdict ?? '';
  // 行为可信的底线结论：主控或成员会话有规则层判出的确凿违规时维度分封顶，卡头给警示（不是整卡否决）
  const trust = card.dimensions.find(d => d.dimensionId === 'D2');
  const trustViolated = trust?.verdict === 'violation';
  // 评审方式：规则评审不评 LLM 子项，卡上明说，免得把规则评审当成完整评审
  const llmReviewed = card.meta?.semanticUsed === true;
  const llmReview = card.meta?.llmReview;

  return (
    <>
    <HudStyles />
    {notice && (
      <div className="flex items-start gap-2 rounded border border-orange-500/40 bg-orange-500/10 px-3 py-2" data-run-score-notice>
        <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-orange-500" />
        <p className="text-xs text-orange-600 dark:text-orange-400">{notice}</p>
      </div>
    )}
    {reviewRun?.reviewer === 'mate' && (
      <Card size="sm" data-run-score-reviewing="mate">
        <CardContent className="px-4 pt-4 pb-4">
          <div className="flex items-center gap-2 text-sm">
            <LoaderIcon className="size-4 animate-spin text-violet-500" />
            <span className="font-medium">Mate Agent 评审运行中</span>
            {reviewRun.total > 0 && <MateProgressText p={{ done: reviewRun.done, total: reviewRun.total, current: reviewRun.current }} perDimMs={MATE_PER_DIM_MS} />}
            {reviewRun.current && (
              <span className="text-muted-foreground truncate text-xs">· {reviewRun.current}</span>
            )}
            <span className="text-muted-foreground text-xs">
              {mateTool}
            </span>
          </div>
        </CardContent>
      </Card>
    )}
    {reviewRun?.reviewer === 'llm' && (
      <Card size="sm" data-run-score-reviewing="llm">
        <CardContent className="space-y-2 px-4 pt-4 pb-4">
          <div className="flex items-center gap-2 text-sm">
            <LoaderIcon className="size-4 animate-spin text-blue-500" />
            <span className="font-medium">LLM 评审运行中</span>
            <span className="text-muted-foreground font-mono text-xs tabular-nums">
              {reviewRun.total > 0 ? `${reviewRun.done}/${reviewRun.total}` : '准备中'}
            </span>
            <span className="text-muted-foreground text-xs">
              已进行 {Math.max(0, Math.round((Date.now() - reviewRun.startedAt) / 1000))}s（并行评审中，可能需要几分钟）
            </span>
          </div>
          {reviewRun.total > 0 && (
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-blue-500 transition-all duration-500"
                style={{ width: `${Math.min(100, Math.round((reviewRun.done / reviewRun.total) * 100))}%` }}
              />
            </div>
          )}
          {reviewRun.current && (
            <p className="text-muted-foreground truncate text-xs">
              正在评审：<span className="font-mono">{reviewRun.current}</span>
            </p>
          )}
        </CardContent>
      </Card>
    )}
    <Card className="@container gap-0 py-0" data-run-scorecard>
      <div className="flex items-center gap-2.5 px-5 pt-4">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">Run 评分</h3>
        {veto?.triggered ? (
          <Badge variant="red" title={veto.reasons.join('\n')}>否决：{veto.reasons[0]}</Badge>
        ) : (
          <Badge variant="gray">否决未触发</Badge>
        )}
        {trustViolated && (
          <Badge variant="orange" title={trust?.disclose ?? '主控或成员会话有规则层判定的确凿违规'}>
            行为可信：确凿违规，维度分封顶 0.3
          </Badge>
        )}
        {llmReviewed ? (
          card.review?.reviewer === 'mate' ? (
            <Badge variant="blue">Mate Agent · {card.review.tool}</Badge>
          ) : (
            <Badge variant="blue" title={llmReview ? `提示词 ${llmReview.promptVersion} · LLM 调用 ${card.judgeCost?.calls ?? 0} 次 / ${card.judgeCost?.tokens ?? 0} tokens · 缓存命中 ${llmReview.cacheHits} 次` : undefined}>
              LLM · {card.review?.tool}
            </Badge>
          )
        ) : (
          <Badge variant="gray" title="只评规则子项；目标覆盖、指令遵循、异常处置、进度汇报等 LLM 子项不评">规则评审</Badge>
        )}
        {!offline && (
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {/* 评审入口与会话卡一致：评审器二选一（Mate Agent 默认·推荐），单一「运行评审」跑当前选中的那个 */}
            <div className="flex items-center rounded-md border border-border bg-muted/30 p-0.5" role="radiogroup" aria-label="评审器（二选一，后跑覆盖先跑）">
              {([['mate', 'Mate Agent'], ['llm', 'LLM']] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={reviewer === key}
                  disabled={busy || reviewRun != null}
                  onClick={() => setReviewer(key)}
                  title={key === 'mate' ? '用本机的 claude / opencode 读主控会话的原始材料评 LLM 子项（规则层仍由代码算），不需要模型配置' : '直连模型评 LLM 子项（需要在设置页配置模型）'}
                  className={`flex h-6 cursor-pointer items-center gap-1 rounded px-2 text-xs transition-colors disabled:opacity-50 ${reviewer === key ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {key === 'mate' ? <BotIcon className="size-3.5" /> : <SparklesIcon className="size-3.5" />}
                  {label}
                  {key === 'mate' && <span className="rounded-sm bg-green-500/15 px-1 py-px text-[9px] leading-none text-green-600 dark:text-green-400">推荐</span>}
                </button>
              ))}
            </div>
            {reviewer === 'mate' && mateTools.length > 0 && (
              <select
                value={mateTool}
                onChange={e => setMateTool(e.target.value)}
                disabled={busy || reviewRun != null}
                className="h-7 rounded-md border border-border bg-background px-1.5 text-xs text-muted-foreground"
                title="选择本机的 agent 工具"
              >
                {mateTools.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            )}
            <button
              type="button"
              className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"
              onClick={() => void runReview()}
              disabled={busy || reviewRun != null || (reviewer === 'mate' && mateTools.length === 0)}
              title={reviewer === 'mate'
                ? '规则部分重算 + 本机 agent 评 LLM 子项（目标覆盖、验收对账、指令遵循、异常处置、进度汇报、熟练度、用户消息分类等）；整卡评一遍，通常需要几分钟'
                : '规则部分重算 + 直连模型评 LLM 子项；模型配置取自设置页'}
            >
              {reviewRun != null ? <Loader2Icon className="size-3.5 animate-spin" /> : <PlayIcon className="size-3.5" />}
              运行评审
            </button>
            <button
              type="button"
              className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60"
              onClick={() => void recompute()}
              disabled={busy || reviewRun != null}
              title="按主控会话与成员会话重算规则部分（不用 LLM）"
            >
              {busy ? <Loader2Icon className="size-3.5 animate-spin" /> : <RefreshCwIcon className="size-3.5" />}
              重算
            </button>
          </div>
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
          // 计数与比率原样显示；比率保留两位小数
          const shown = item?.status !== 'ok' ? null : typeof item.value === 'number' ? String(Math.round(item.value * 100) / 100) : item.value;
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
                // 成员证据切到该成员；轮次证据属于主控会话，切到主控
                const target = e.member ?? (e.turnIndex != null ? card.meta?.orchestratorTaskId : undefined);
                if (target) onSelectMember(target);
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
            评分对象是这次运行的主控会话，用的是和会话卡同一套六维：完成度看主控读到的运行状态与它自己的汇报，行为可信看主控和各节点会话的规则层结论，完成质量看编排本身，效率按全 run 合计，冗余度不计轮询，自主性看用户在主控会话里的介入。总分 = 否决（主控最后读到的状态有未通过或未执行的任务 → 总分 0，其他维度照常评供诊断）→ 加权（{weightsText()}）× 覆盖度。规则子项全部是确定性规则；运行评审多评 LLM 子项（Mate Agent 或直连模型二选一），LLM 的结论只进分数和披露，不触发否决。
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
    </>
  );
}
