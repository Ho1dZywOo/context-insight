// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分卡的版式（只有这一份），铺满面板，左右两栏：
//   左：结论区（表圈刻度环里的总分和评级 + 最该先看的一句 + 其余重点提示）
//   右：「分数是怎么丢的」构成条 → 维度分段控件 → 选中那一维的逐项明细（两列）
// 窄屏时左右两栏上下排列；「评分怎么算的」是居中弹窗。
// 骨架不认识评分对象：卡上的数据照实摆，证据往哪跳、评审怎么发起、评分标准公示什么都由调用方传进来。

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangleIcon, LoaderIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { Evidence, Scorecard } from '@/lib/scoring/definitions';
import { ScoreHero, gradeOf } from './ScoreHero';
import { DimensionSwitcher, rowsOf } from './DimensionSwitcher';
import { ScoreBreakdown, breakdownSegments } from './ScoreBreakdown';
import { DimensionPanel } from './DimensionPanel';
import {
  TONE_HEX, findingsOf, summarizeDimension, totalFormulaOf, weightedOf, type DimSummary, type Finding,
} from './score-view';

export type ScorecardState = 'loading' | 'ok' | 'error';

export interface ScorecardViewProps {
  /** 工具条：leading = 标题，actions = 评审入口与次要动作，trailing = 宿主动作；null = 没有工具条 */
  toolbar: { leading?: ReactNode; actions?: ReactNode; trailing?: ReactNode } | null;
  state: ScorecardState;
  /** 确定性层计算中的文案 */
  loadingText: string;
  error: string | null;
  /** 评审没跑成的说明；卡还在，只是语义层没评上——挂在卡上方，卡照常展示 */
  reviewFailure?: string | null;
  /** 出错时的动作（重试） */
  errorActions?: ReactNode;
  notice: string | null;
  /** 评审进行中的横幅；state 为 loading 时它顶替评分卡，为 ok 时挂在评分卡上方 */
  progress?: ReactNode;
  card: Scorecard | null;
  /** 评价中止时的说明（整卡出局：不出总分与维度） */
  aborted?: ReactNode;
  /** 证据来源会话 → 显示名 */
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
  /** 点「还没评审」时发起评审；不给 = 这条提示只说明、不可点 */
  onRequestReview?: () => void;
  /** 「评分怎么算的」弹窗正文（评分标准公示） */
  criteria?: ReactNode;
}

export function ScorecardView(props: ScorecardViewProps) {
  const { toolbar, state, loadingText, error, errorActions, notice, progress, card } = props;
  const showCard = state === 'ok' && card != null && card.status !== 'aborted';

  const summaries = useMemo<DimSummary[]>(() => {
    if (!card) return [];
    const cov = card.framework.coverage ?? 1;
    return card.dimensions.map(d => summarizeDimension(d, card.framework.weightsUsed[d.dimensionId], cov));
  }, [card]);
  const rows = useMemo(() => (card ? rowsOf(card, summaries) : []), [card, summaries]);
  const findings = useMemo(() => (card ? findingsOf(card, summaries) : []), [card, summaries]);
  const cardKey = card ? `${card.subject.id}:${card.computedAt}` : '';

  // 固定选中的那一维：默认是最吃亏且能归因的（没有就成绩单第一行）；换了一张卡按新卡重算
  const defaultSelected = useMemo(() => {
    if (!card) return null;
    const worst = summaries
      .map((sm, i) => ({ id: card.dimensions[i].dimensionId, loss: sm.loss ?? -1, cause: sm.cause }))
      .filter(x => x.loss >= 0.5 && x.cause)
      .sort((a, b) => b.loss - a.loss)[0]?.id;
    return worst ?? card.dimensions[0]?.dimensionId ?? null;
  }, [card, summaries]);
  // 用户点过的选择、从重点提示跳过来要高亮的子项：按卡记住，换卡即作废
  const [view, setView] = useState<{ key: string; picked: string | null; focus: { dimId: string; item: string | null } | null } | null>(null);
  const cur = view && view.key === cardKey ? view : null;
  const selected = cur?.picked ?? defaultSelected;
  // 构成条的分段：没有否决、有总分时才画
  const segments = useMemo(() => {
    if (!card || card.framework.veto?.triggered || card.framework.totalScore == null) return [];
    return breakdownSegments(rows, weightedOf(card) ?? 0, card.framework.totalScore);
  }, [card, rows]);
  function pick(dimId: string) {
    setView({ key: cardKey, picked: dimId, focus: null });
  }
  const shownRow = rows.find(r => r.dim.dimensionId === selected) ?? rows[0] ?? null;
  const focus = cur?.focus ?? null;
  useEffect(() => {
    if (!focus) return;
    const t = setTimeout(() => {
      document.querySelector(`[data-score-detail="${focus.dimId}"] [data-score-item="${focus.item}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 350);
    return () => clearTimeout(t);
  }, [focus]);

  const [criteriaOpen, setCriteriaOpen] = useState(false);

  function selectFinding(f: Finding) {
    if (f.action === 'review') { props.onRequestReview?.(); return; }
    if (!f.dimId) return;
    setView({ key: cardKey, picked: f.dimId, focus: { dimId: f.dimId, item: f.itemId } });
  }

  return (
    <div className="@container animate-in fade-in fill-mode-backwards duration-300" data-scorecard-view={state}>
      {toolbar && (
        <div className="flex items-center gap-2 py-1" data-scorecard-toolbar>
          {toolbar.leading}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {toolbar.actions}
            {toolbar.trailing}
          </div>
        </div>
      )}
      <div className="space-y-4">
        {notice && (
          <div className="flex items-start gap-2 rounded-2xl bg-amber-500/10 px-4 py-3 text-[13px] text-amber-700 dark:text-amber-400" data-scorecard-notice>
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
            <p>{notice}</p>
          </div>
        )}
        {progress}
        {props.reviewFailure && (
          <div
            className="flex items-start gap-2 rounded-2xl bg-red-500/10 px-4 py-3 text-[13px] text-red-700 dark:text-red-400"
            data-scorecard-review-failure
          >
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
            <p>
              <span className="font-medium">评审没有跑成，下面仍是规则评分。</span>
              <span className="text-foreground/80">{props.reviewFailure}</span>
            </p>
          </div>
        )}
        {state === 'loading' && !progress && (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
            <LoaderIcon className="size-4 animate-spin" />
            {loadingText}
          </div>
        )}
        {state === 'error' && (
          <div className="space-y-2 py-16 text-center">
            <p className="text-sm text-red-500">评分失败：{error}</p>
            {errorActions && <div className="flex items-center justify-center gap-2">{errorActions}</div>}
          </div>
        )}
        {state === 'ok' && card?.status === 'aborted' && props.aborted}
        {showCard && card && (
          <div className="grid gap-4 lg:grid-cols-[minmax(340px,2fr)_minmax(0,3fr)]">
            <div className="lg:sticky lg:top-0 lg:self-start">
              <ScoreHero
                card={card} dims={summaries} findings={findings}
                onOpenCriteria={() => setCriteriaOpen(true)}
                onFinding={selectFinding}
                onRequestReview={props.onRequestReview}
              />
            </div>
            <div className="min-w-0 space-y-4">
              {segments.length > 0 && (
                <section className="rounded-3xl bg-card p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.04)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]">
                  <h2 className="mb-4 text-sm font-semibold text-foreground">分数是怎么丢的</h2>
                  <ScoreBreakdown
                    segments={segments} toneHex={TONE_HEX[gradeOf(card.framework.totalScore, false).tone]}
                    selected={selected} onSelect={pick}
                  />
                </section>
              )}
              <DimensionSwitcher rows={rows} selected={selected} onSelect={pick} />
              {shownRow && (
                <DimensionPanel
                  dim={shownRow.dim}
                  summary={shownRow.summary}
                  weight={card.framework.weightsUsed[shownRow.dim.dimensionId]}
                  coverage={card.framework.coverage ?? 1}
                  focusItem={focus && focus.dimId === shownRow.dim.dimensionId ? focus.item : null}
                  memberLabel={props.memberLabel}
                  onEvidence={props.onEvidence}
                  onAdjudicate={props.onAdjudicate}
                  adjBusy={props.adjBusy}
                />
              )}
            </div>
          </div>
        )}
      </div>

      <Dialog open={criteriaOpen} onOpenChange={setCriteriaOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-xl" data-score-criteria>
          <DialogTitle>评分怎么算的</DialogTitle>
          {showCard && card && (
            <div className="space-y-3">
              <p className="rounded-xl bg-foreground/[0.03] px-3 py-2 font-mono text-xs leading-relaxed text-muted-foreground" data-score-formula-detail>{totalFormulaOf(card)}</p>
              {props.criteria}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
