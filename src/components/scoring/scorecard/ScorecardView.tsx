// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分卡的版式（只有这一份），铺满面板，自上而下两段：
//   结论带（通栏）：表圈刻度环里的总分和评级 · 一句话结论与几条可点的提示 · 六个维度的小环
//   逐项结果：六个维度各一段、全部铺开（项数不超过 3 的并排），每项一个数据块，点了从右侧滑出这一项的详情；点小环滚到对应的那一维
// 「评分怎么算的」是居中弹窗。
// 骨架不认识评分对象：卡上的数据照实摆，证据往哪跳、评审怎么发起、评分标准公示什么都由调用方传进来。

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangleIcon, LoaderIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { Evidence, Scorecard } from '@/lib/scoring/definitions';
import { ScoreHero } from './ScoreHero';
import { rowsOf } from './DimensionRings';
import { DimensionSection } from './ItemTiles';
import { ItemDrawer } from './ItemDrawer';
import { findingsOf, itemLossPoints, summarizeDimension, totalFormulaOf, type DimSummary, type Finding } from './score-view';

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

  // 点中的那一维（小环上高亮，页面滚过去）；页面滚动时跟着当前读到的那一维走
  const [selected, setSelected] = useState<string | null>(null);
  // 打开的子项详情：只要那一项还在卡上就继续开着
  const [open, setOpen] = useState<{ dimId: string; item: string } | null>(null);
  const openDim = open ? card?.dimensions.find(d => d.dimensionId === open.dimId) : undefined;
  const openItem = openDim?.items.find(i => i.itemId === open?.item) ?? null;
  const listRef = useRef<HTMLDivElement>(null);
  // 还没点过、也没滚动过时，第一维算作当前读到的
  const current = selected ?? rows[0]?.dim.dimensionId ?? null;

  function sectionOf(dimId: string) {
    return listRef.current?.querySelector<HTMLElement>(`[data-score-detail="${CSS.escape(dimId)}"]`) ?? null;
  }

  function pick(dimId: string) {
    setSelected(dimId);
    const el = sectionOf(dimId);
    const scroller = listRef.current?.closest<HTMLElement>('.overflow-y-auto');
    if (!el || !scroller) return;
    scroller.scrollTo({
      top: scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12,
      behavior: 'smooth',
    });
  }
  function openDetail(dimId: string, item: string) {
    setSelected(dimId);
    setOpen({ dimId, item });
  }

  // 滚动时把小环的高亮换到现在读到的那一维
  useEffect(() => {
    const list = listRef.current;
    const scroller = list?.closest<HTMLElement>('.overflow-y-auto');
    if (!list || !scroller) return;
    const sync = () => {
      const sections = Array.from(list.querySelectorAll<HTMLElement>('[data-score-detail]'));
      if (sections.length === 0) return;
      const line = scroller.getBoundingClientRect().top + 140;
      let current = sections[0].dataset.scoreDetail ?? null;
      for (const sec of sections) {
        if (sec.getBoundingClientRect().top <= line) current = sec.dataset.scoreDetail ?? current;
      }
      setSelected(current);
    };
    const first = requestAnimationFrame(sync);
    scroller.addEventListener('scroll', sync, { passive: true });
    return () => {
      cancelAnimationFrame(first);
      scroller.removeEventListener('scroll', sync);
    };
  }, [showCard]);

  // 哪些维度并排：项数不超过 3 的占半宽；半宽的个数是单数时，最后一个改占整行，右边不留空
  const halves = useMemo(() => {
    const halfIdx = rows.map((r, i) => (r.dim.items.length <= 3 ? i : -1)).filter(i => i >= 0);
    const last = halfIdx.length % 2 === 1 ? halfIdx[halfIdx.length - 1] : -1;
    return new Set(halfIdx.filter(i => i !== last));
  }, [rows]);

  const [criteriaOpen, setCriteriaOpen] = useState(false);

  function selectFinding(f: Finding) {
    if (f.action === 'review') { props.onRequestReview?.(); return; }
    if (!f.dimId) return;
    if (f.itemId) openDetail(f.dimId, f.itemId);
    else pick(f.dimId);
  }
  function closeDetail() {
    setOpen(null);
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
          <div className="space-y-6">
            <ScoreHero
              card={card} dims={summaries} rows={rows} findings={findings} selected={current}
              onPick={pick}
              onOpenCriteria={() => setCriteriaOpen(true)}
              onFinding={selectFinding}
              onRequestReview={props.onRequestReview}
            />
            <div ref={listRef} className="grid grid-cols-12 gap-x-3 gap-y-8" data-score-sections>
              {rows.map(row => {
                const dimId = row.dim.dimensionId;
                return (
                  <DimensionSection
                    key={dimId}
                    row={row}
                    active={current === dimId}
                    half={halves.has(rows.indexOf(row))}
                    weight={card.framework.weightsUsed[dimId]}
                    coverage={card.framework.coverage ?? 1}
                    onOpen={item => openDetail(dimId, item.itemId)}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>

      <ItemDrawer
        item={openItem} dimName={openDim?.name ?? ''} memberLabel={props.memberLabel}
        loss={openItem && openDim ? itemLossPoints(openItem, card?.framework.weightsUsed[openDim.dimensionId], card?.framework.coverage ?? 1) : null}
        onEvidence={props.onEvidence} onAdjudicate={props.onAdjudicate} adjBusy={props.adjBusy}
        onClose={closeDetail}
      />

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
