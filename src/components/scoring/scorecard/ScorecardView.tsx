// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分卡的版式（只有这一份），做成「结论 → 成绩单 → 对照」三栏：
//   工具条 → 提示 / 评审进度
//   左：结论区（刻度环里的总分 + 评级 + 折算说明 + 分段进度条 + 评分项盘点）和重点提示
//   中：成绩单（六个维度按失分排序，每行权重、百分制得分、一条进度条）
//   右：对照面板（成绩单上扫过 / 点中的那一维的逐项明细）
// 窄屏时三栏自上而下排成单列；左、中两栏在面板内吸顶。「评分怎么算的」是居中弹窗。
// 骨架不认识评分对象：卡上的数据照实摆，证据往哪跳、评审怎么发起、评分标准公示什么都由调用方传进来。

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { AlertTriangleIcon, LoaderIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { Evidence, Scorecard } from '@/lib/scoring/definitions';
import { ScoreHero, KeyFindings } from './ScoreHero';
import { DimensionList, rowsOf } from './DimensionList';
import { DimensionPanel } from './DimensionPanel';
import {
  findingsOf, ringSegmentsOf, summarizeDimension, totalFormulaOf, type DimSummary, type Finding,
} from './score-view';

export type ScorecardState = 'loading' | 'ok' | 'error';

const QUERY = '(min-width: 1280px)';
const mqOf = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null);

/** 三栏是不是并排的（窗口 ≥ 1280px，与下面网格的 xl 断点一致）：只有并排时成绩单和对照面板才在同一屏 */
function useSideBySide(): boolean {
  const [wide, setWide] = useState(() => mqOf()?.matches ?? false);
  useEffect(() => {
    const mq = mqOf();
    if (!mq) return;
    const onChange = () => setWide(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return wide;
}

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
  /** 卡是按旧定义算的：说明原因，并给出重新计算 / 重新评审的入口 */
  outdated?: ReactNode;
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

/** 挂在评分卡上方的提示条：警示（琥珀色）或失败（红色） */
export function ScorecardBanner({ tone, children, ...rest }: { tone: 'warn' | 'bad'; children: ReactNode } & Omit<React.HTMLAttributes<HTMLDivElement>, 'className'>) {
  return (
    <div {...rest} className={cn('flex items-start gap-2 rounded-2xl px-4 py-3 text-[13px]', tone === 'bad' ? 'bg-red-500/10 text-red-700 dark:text-red-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400')}>
      <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
      {children}
    </div>
  );
}

export function ScorecardView(props: ScorecardViewProps) {
  const { toolbar, state, loadingText, error, errorActions, notice, progress, card } = props;
  const showCard = state === 'ok' && card != null && card.status !== 'aborted';

  const summaries = useMemo<DimSummary[]>(() => {
    if (!card) return [];
    const cov = card.framework.coverage ?? 1;
    return card.dimensions.map(d => summarizeDimension(d, card.framework.weightsUsed[d.dimensionId], cov));
  }, [card]);
  const segments = useMemo(() => (card ? ringSegmentsOf(card, summaries) : []), [card, summaries]);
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
  // 鼠标扫过成绩单时，对照面板先显示扫过的那一维；移开就回到固定的那一维。排成单列时面板不在同一屏，扫过不换
  const sideBySide = useSideBySide();
  const [hovered, setHovered] = useState<string | null>(null);
  const shownId = hovered ?? selected;
  const shownRow = rows.find(r => r.dim.dimensionId === shownId) ?? rows[0] ?? null;

  const focus = cur?.focus ?? null;
  useEffect(() => {
    if (!focus) return;
    const t = setTimeout(() => {
      const panel = document.querySelector(`[data-score-detail="${focus.dimId}"]`);
      const item = focus.item ? panel?.querySelector(`[data-score-item="${focus.item}"]`) : null;
      const target = (sideBySide ? item ?? panel : panel ?? item) as Element | null;
      if (!target) return;
      // 并排时面板本来就在眼前，只把那一项滚进来；单列时把整个面板顶到视野上方，维度的名字和得分一起看到
      target.scrollIntoView({ behavior: 'smooth', block: sideBySide ? 'nearest' : 'start' });
    }, 350);
    return () => clearTimeout(t);
  }, [focus, sideBySide]);

  const [criteriaOpen, setCriteriaOpen] = useState(false);

  function selectFinding(f: Finding) {
    if (f.action === 'review') { props.onRequestReview?.(); return; }
    if (!f.dimId) return;
    setHovered(null);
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
        {props.outdated}
        {notice && <ScorecardBanner tone="warn" data-scorecard-notice><p>{notice}</p></ScorecardBanner>}
        {progress}
        {props.reviewFailure && (
          <ScorecardBanner tone="bad" data-scorecard-review-failure>
            <p>
              <span className="font-medium">评审没有跑成，下面仍是规则评分。</span>
              <span className="text-foreground/80">{props.reviewFailure}</span>
            </p>
          </ScorecardBanner>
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
          <div className="grid gap-4 xl:grid-cols-[minmax(320px,390px)_minmax(270px,330px)_minmax(0,1fr)]">
            <div className="space-y-4 xl:sticky xl:top-0 xl:self-start">
              <ScoreHero card={card} dims={summaries} segments={segments} onOpenCriteria={() => setCriteriaOpen(true)} />
              <KeyFindings items={findings} onSelect={selectFinding} onRequestReview={props.onRequestReview} />
            </div>
            <div className="xl:sticky xl:top-0 xl:self-start">
              <DimensionList
                rows={rows}
                weights={card.framework.weightsUsed}
                shown={shownId}
                selected={selected}
                hoverPreview={sideBySide}
                onHover={setHovered}
                onSelect={dimId => { setHovered(null); setView({ key: cardKey, picked: dimId, focus: null }); }}
              />
            </div>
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
        )}
      </div>

      <Dialog open={criteriaOpen} onOpenChange={setCriteriaOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-lg" data-score-criteria>
          <DialogTitle>评分怎么算的</DialogTitle>
          {showCard && card && (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-muted-foreground">
                总分 = 各维度得分 × 权重后相加，再按「已评分的项占多少」折算。没评分的项越多，折算后的总分越低。
              </p>
              <p className="font-mono text-xs text-muted-foreground" data-score-formula-detail>{totalFormulaOf(card)}</p>
              {props.criteria}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
