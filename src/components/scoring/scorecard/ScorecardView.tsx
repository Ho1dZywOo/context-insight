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
//   逐项结果：一次只显示点中的那一维，每项一个数据块，点了从右侧滑出这一项的详情；点小环换成那一维；项数少的维度占半宽
// 「评分怎么算的」是居中弹窗。
// 骨架不认识评分对象：卡上的数据照实摆，证据往哪跳、评审怎么发起、评分标准公示什么都由调用方传进来。

import { useMemo, useState, type ReactNode } from 'react';
import { AlertTriangleIcon, LoaderIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { Evidence, Scorecard } from '@/lib/scoring/definitions';
import { ScoreHero } from './ScoreHero';
import { rowsOf } from './DimensionRings';
import { DimensionSection } from './ItemTiles';
import type { ScoreGraph } from '@/lib/run/score-graph';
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
  /** run 的 DAG（「问题落在哪些节点」用）；不给 = 不画 */
  graph?: ScoreGraph;
  /** 发起会话的 taskId：有就和 DAG 第 0 层放在一起 */
  rootTaskId?: string | null;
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

  // 正在看的那一维（小环上高亮，下面显示它的逐项结果）：默认是第一维
  const [selected, setSelected] = useState<string | null>(null);
  // 打开的子项详情：只要那一项还在卡上就继续开着
  const [open, setOpen] = useState<{ dimId: string; item: string } | null>(null);
  const openDim = open ? card?.dimensions.find(d => d.dimensionId === open.dimId) : undefined;
  const openItem = openDim?.items.find(i => i.itemId === open?.item) ?? null;
  const shownRow = rows.find(r => r.dim.dimensionId === selected) ?? rows[0] ?? null;

  function pick(dimId: string) {
    setSelected(dimId);
  }
  function openDetail(dimId: string, item: string) {
    setSelected(dimId);
    setOpen({ dimId, item });
  }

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
              card={card} dims={summaries} rows={rows} findings={findings} selected={selected ?? rows[0]?.dim.dimensionId ?? null}
              onPick={pick}
              onOpenCriteria={() => setCriteriaOpen(true)}
              onFinding={selectFinding}
              onRequestReview={props.onRequestReview}
            />
            {shownRow && (
              <DimensionSection
                key={shownRow.dim.dimensionId}
                row={shownRow}
                weight={card.framework.weightsUsed[shownRow.dim.dimensionId]}
                coverage={card.framework.coverage ?? 1}
                graph={props.graph}
                rootTaskId={props.rootTaskId}
                onOpen={item => openDetail(shownRow.dim.dimensionId, item.itemId)}
              />
            )}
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
