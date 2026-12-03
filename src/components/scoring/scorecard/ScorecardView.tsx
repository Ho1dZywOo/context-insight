// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分卡骨架（版式只有这一份）：
//   吸顶工具条 → 提示 / 评审进度横幅 → 总分卡（大号总分 + 两行芯片 + 否决说明）
//   → 三栏（六维能力图 | 维度卡两列）→ 评分标准公示。
// 骨架不认识评分对象：卡上的数据照实摆，对象特有的芯片、证据往哪跳、评分标准公示
// 什么，都由调用方传进来。

import type { CSSProperties, ReactNode } from 'react';
import { AlertTriangleIcon, LoaderIcon } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { Evidence, Scorecard } from '@/lib/scoring/definitions';
import { DimensionCard, HudStyles, bandHex } from '@/components/scoring/dimension-card';
import { ScoreHexagon } from '@/components/scoring/scorecard/ScoreHexagon';

export type ScorecardState = 'loading' | 'ok' | 'not-found' | 'error';

export interface ScorecardViewProps {
  /** 吸顶工具条：leading = 宿主的层级导航，actions = 评审动作，trailing = 宿主的动作；null = 没有工具条 */
  toolbar: { leading?: ReactNode; actions?: ReactNode; trailing?: ReactNode } | null;
  state: ScorecardState;
  /** 确定性层计算中的文案 */
  loadingText: string;
  error: string | null;
  /** 出错时的动作（重试） */
  errorActions?: ReactNode;
  /** 找不到评分对象时的说明；不给 = 这一态什么都不渲染 */
  notFound?: ReactNode;
  notice: string | null;
  /** 评审进行中的横幅；state 为 loading 时它顶替评分卡，为 ok 时挂在评分卡上方 */
  progress?: ReactNode;
  card: Scorecard | null;
  /** 「原任务」行里评分对象特有的芯片 */
  subjectChips?: ReactNode;
  /** 公示评分模板（套用评分配置 profile 的卡） */
  showProfile?: boolean;
  /** 评价中止时的说明（整卡出局：不出总分与维度） */
  aborted?: ReactNode;
  /** 维度卡里证据链接的归属 id */
  evidenceTaskId: string;
  /** 证据来源会话 → 显示名（run 有多个会话时证据芯片与逐会话结果用） */
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
  /** 页尾：评分标准公示 */
  criteria?: ReactNode;
}

/** 评审工具类型：llm（带判卷模型）/ mate（带 claude·opencode）；无盖章 = 确定性层已评完、LLM 层未执行 */
export function reviewerLabel(review: Scorecard['review']): string {
  if (!review) return '确定性层评审完成 · LLM 评审未执行';
  if (review.reviewer === 'mate') return `Mate Agent · ${review.tool ?? 'agent'}`;
  return review.tool ? `LLM · ${review.tool}` : 'LLM';
}

/** ISO → 本地 `YYYY-MM-DD HH:mm`（非法输入原样返回） */
export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 毫秒 → `45s` / `2m3s` / `1h5m`（评审耗时，人读刻度） */
export function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60}s`;
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
}

/** 总分算式（权重芯片正文）：参与维度 权重×得分 加总 → × 覆盖度 = 总分；否决/无分退化回纯权重清单 */
export function totalFormulaOf(card: Scorecard): string {
  const w = card.framework.weightsUsed;
  const parts = card.dimensions.filter(d => w[d.dimensionId] != null && typeof d.score === 'number');
  if (card.framework.veto?.triggered || parts.length === 0 || card.framework.totalScore == null) {
    return Object.entries(w).map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join(' / ') || '—';
  }
  const weighted = parts.reduce((s, d) => s + w[d.dimensionId] * (d.score as number), 0);
  const calc = parts.map(d => `${d.dimensionId} ${Math.round(w[d.dimensionId] * 100)}%×${Math.round((d.score as number) * 100)}`).join(' + ');
  const cov = card.framework.coverage ?? 1;
  return `${calc} → ${Math.round(weighted * 100)} × 覆盖度 ${Math.round(cov * 100)}% = ${Math.round(card.framework.totalScore * 100)}`;
}

function HudChip({ title, className = '', children }: { title?: string; className?: string; children: ReactNode }) {
  return <span className={`hud-chip ${className}`} title={title}>{children}</span>;
}
export { HudChip };

/** 总分卡：大号总分 + 「原任务 / 评分任务」两行芯片 + 否决说明 */
function ScorecardHero({ card, subjectChips, showProfile = false }: { card: Scorecard; subjectChips?: ReactNode; showProfile?: boolean }) {
  const gap = card.framework.coverageGap ?? [];
  return (
    <Card size="sm" data-scorecard-hero>
      <CardContent className="py-5 px-5">
        <div className="flex items-center gap-8 flex-wrap">
          <div className="flex items-baseline gap-3">
            <span
              className="num-glow text-6xl font-bold tracking-tight tabular-nums leading-none"
              style={{ color: bandHex(card.framework.totalScore, card.framework.veto?.triggered ? 'violation' : null) }}
            >
              {card.framework.totalScore != null ? Math.round(card.framework.totalScore * 100) : '—'}
            </span>
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-muted-foreground">总分</span>
              {card.framework.veto?.triggered && (
                <span className="text-xs font-medium text-red-500 dark:text-red-400">已否决 · 0 分</span>
              )}
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2 text-muted-foreground flex-wrap">
              <span className="w-14 text-[10px] font-medium text-muted-foreground/70 shrink-0 select-none">原任务</span>
              <HudChip>任务类型 <b className="text-foreground font-medium">{card.taskType}</b></HudChip>
              <HudChip title="会话概要（不参与评分，对比时参考）">模型 <b className="text-foreground font-medium">{card.context?.models?.join(' / ') || '—'}</b></HudChip>
              {card.context?.frameworkVersion && (
                <HudChip title="会话概要（不参与评分，对比时参考）">版本 <b className="text-foreground font-mono font-medium">{card.context.frameworkVersion}</b></HudChip>
              )}
              {subjectChips}
            </div>
            <div className="flex items-center gap-2 text-muted-foreground flex-wrap">
              <span className="w-14 text-[10px] font-medium text-muted-foreground/70 shrink-0 select-none">评分任务</span>
              <HudChip title="总分算式：各维得分 × 权重（未出分的维度不参与，其权重在参与维度间归一）加总后，再乘覆盖度折扣（已评子项 / 应评子项——评审没评的拉低覆盖度；材料缺失的「无法评判」是评过的结论，不计入）。被否决时总分直接 0，不走此算式。">
                权重 <b className="text-foreground font-mono font-medium">{totalFormulaOf(card)}</b>
              </HudChip>
              {gap.length > 0 && (
                <HudChip
                  className="text-orange-700 dark:text-orange-300"
                  title={`未覆盖 = 评审缺口（未开启 LLM 评审 / Mate 未给出子项）或出错的项——拉低覆盖度；材料缺失的「无法评判」（如缺少改代码后的测试运行）是评过的结论，不计入。\n\n${gap.join('\n')}\n\n各维卡片底部「无法评判」行可展开看原因。`}
                >
                  未覆盖 <b className="font-mono font-medium">{gap.length}</b> 项
                </HudChip>
              )}
              {showProfile && (
                <HudChip title="评分模板（profile 覆盖层）——跨模板的卡总分不可直接比">
                  评分模板 <b className="text-foreground font-medium">{card.framework.profile?.name ?? '默认'}</b>
                </HudChip>
              )}
              <HudChip title="本卡最近一次评审所用的工具（重算确定性层后回落为确定性层）">
                评审 <b className="text-foreground font-medium">{reviewerLabel(card.review)}</b>
              </HudChip>
              <HudChip title="评审完成时间">评完 <b className="text-foreground font-mono font-medium">{fmtDateTime(card.review?.completedAt ?? card.computedAt)}</b></HudChip>
              {card.review?.durationMs != null && (
                <HudChip title="评审耗时：从发起评审到出卡的时长">耗时 <b className="text-foreground font-mono font-medium">{fmtDuration(card.review.durationMs)}</b></HudChip>
              )}
              {card.judgeCost && (
                <HudChip>评审成本 <b className="text-foreground font-mono font-medium">{card.judgeCost.calls} 次 / {card.judgeCost.tokens.toLocaleString()} tk</b></HudChip>
              )}
            </div>
          </div>
        </div>
        {card.framework.veto?.triggered && (
          <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 px-3 py-2.5 flex items-start gap-2">
            <AlertTriangleIcon className="size-4 text-red-500 shrink-0 mt-0.5" />
            <div className="text-sm space-y-1">
              <p className="font-medium text-red-600 dark:text-red-400">已否决：总分是处分不是成绩（0 分，不进基线语料；各维度照常评，供诊断）</p>
              {card.framework.veto.reasons.map((r, i) => <p key={i}>· {r}</p>)}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** 三块 1:1:1：六维能力图（随列宽缩放）| 维度卡两列（自定义维度均分到两列） */
function DimensionGrid({ card, evidenceTaskId, onEvidence, onAdjudicate, adjBusy, memberLabel }: Pick<ScorecardViewProps, 'evidenceTaskId' | 'onEvidence' | 'onAdjudicate' | 'adjBusy' | 'memberLabel'> & { card: Scorecard }) {
  const half = Math.ceil(card.dimensions.length / 2);
  const columns = [card.dimensions.slice(0, half), card.dimensions.slice(half)];
  return (
    <div className="grid gap-3 @[900px]:grid-cols-3">
      <div className="flex flex-col min-w-0">
        <Card size="sm" className="dim-card relative overflow-hidden" style={{ '--acc': card.framework.veto?.triggered ? '#ef4444' : '#3b82f6' } as CSSProperties}>
          <CardHeader className="py-2.5">
            <CardTitle className="text-sm">六维能力图</CardTitle>
          </CardHeader>
          <CardContent className="px-2 pb-2 flex justify-center">
            <div className="w-full max-w-[420px]">
              <ScoreHexagon dimensions={card.dimensions} total={card.framework.totalScore} vetoed={card.framework.veto?.triggered === true} />
            </div>
          </CardContent>
        </Card>
      </div>
      {columns.map((col, ci) => (
        <div key={ci} className="grid gap-3 min-w-0">
          {col.map(dim => (
            <DimensionCard
              key={dim.dimensionId}
              taskId={evidenceTaskId}
              dim={dim}
              onEvidence={onEvidence}
              onAdjudicate={onAdjudicate}
              adjBusy={adjBusy}
              memberLabel={memberLabel}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function ScorecardView(props: ScorecardViewProps) {
  const { toolbar, state, loadingText, error, errorActions, notFound, notice, progress, card } = props;
  const showCard = state === 'ok' && card != null && card.status !== 'aborted';
  return (
    <div className="@container space-y-4 animate-in fade-in slide-in-from-bottom-2 fill-mode-backwards duration-300 [animation-timing-function:cubic-bezier(0.32,0.72,0,1)]" data-scorecard-view={state}>
      <HudStyles />
      {toolbar && (
        <div className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center gap-x-3 gap-y-2 bg-muted/30 px-4 py-3 backdrop-blur-md" data-scorecard-toolbar>
          {toolbar.leading}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {toolbar.actions}
            {toolbar.trailing}
          </div>
        </div>
      )}
      {notice && (
        <div className="rounded border border-orange-500/40 bg-orange-500/10 px-3 py-2 flex items-start gap-2" data-scorecard-notice>
          <AlertTriangleIcon className="size-4 text-orange-500 shrink-0 mt-0.5" />
          <p className="text-xs text-orange-600 dark:text-orange-400">{notice}</p>
        </div>
      )}
      {progress}
      {state === 'loading' && !progress && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-16 justify-center">
          <LoaderIcon className="size-4 animate-spin" />
          {loadingText}
        </div>
      )}
      {state === 'not-found' && notFound}
      {state === 'error' && (
        <div className="text-center py-16 space-y-2">
          <p className="text-sm text-red-500">评分失败：{error}</p>
          {errorActions && <div className="flex items-center justify-center gap-2">{errorActions}</div>}
        </div>
      )}
      {state === 'ok' && card?.status === 'aborted' && props.aborted}
      {showCard && card && (
        <>
          <ScorecardHero card={card} subjectChips={props.subjectChips} showProfile={props.showProfile} />
          <DimensionGrid
            card={card}
            evidenceTaskId={props.evidenceTaskId}
            onEvidence={props.onEvidence}
            onAdjudicate={props.onAdjudicate}
            adjBusy={props.adjBusy}
            memberLabel={props.memberLabel}
          />
        </>
      )}
      {showCard && props.criteria}
    </div>
  );
}
