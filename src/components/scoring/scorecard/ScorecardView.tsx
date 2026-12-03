// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分卡的版式（只有这一份），自上而下：
//   工具条 → 提示 / 评审进度
//   → 主视觉（深色卡：按权重分段的分数环 + 评级与折算说明 + 四个指标块）
//   → 重点提示（卡片，扣分最多的排前面）
//   → 六个维度色块（图标 / 大号分数 / 子项色带）+ 选中那一维的明细
//   → 「评分怎么算的」折叠在页尾。
// 骨架不认识评分对象：卡上的数据照实摆，证据往哪跳、评审怎么发起、评分标准公示什么都由调用方传进来。

import { useMemo, useState, type ComponentType, type ReactNode } from 'react';
import {
  AlertCircleIcon, AlertTriangleIcon, CheckCircle2Icon, ChevronDownIcon, ChevronRightIcon, LoaderIcon,
  type LucideProps,
} from 'lucide-react';
import type { Evidence, Scorecard } from '@/lib/scoring/definitions';
import { cn } from '@/lib/utils';
import { ScoreRing } from './ScoreRing';
import { DimensionTile, DimIcon } from './DimensionTile';
import { DimensionDetail } from './DimensionDetail';
import {
  CARD, TONE_HEX, TONE_TEXT, findingsOf, formatCount, ringSegmentsOf, reviewLine,
  summarizeDimension, totalFormulaOf, weightedOf, type DimSummary, type Finding, type Tone,
} from './score-view';

export type ScorecardState = 'loading' | 'ok' | 'error';

export interface ScorecardViewProps {
  /** 工具条：leading = 标题，actions = 评审入口与次要动作，trailing = 宿主动作；null = 没有工具条 */
  toolbar: { leading?: ReactNode; actions?: ReactNode; trailing?: ReactNode } | null;
  state: ScorecardState;
  /** 确定性层计算中的文案 */
  loadingText: string;
  error: string | null;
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
  /** 页尾「评分怎么算的」展开后的正文（评分标准公示） */
  criteria?: ReactNode;
}

const TASK_TYPE_TEXT: Record<Scorecard['taskType'], string> = { operator: '算子任务', general: '通用任务', unknown: '未识别' };
/** 深色主视觉上的文字色：取亮一档，保证对比 */
const TONE_ON_DARK: Record<Tone, string> = {
  good: 'text-emerald-400', warn: 'text-amber-400', bad: 'text-red-400', none: 'text-zinc-400',
};

function toneOfTotal(total: number | null, vetoed: boolean): Tone {
  if (vetoed) return 'bad';
  if (total == null) return 'none';
  if (total >= 0.85) return 'good';
  if (total >= 0.6) return 'warn';
  return 'bad';
}

/** 主视觉里的指标块：标签 + 数值，可点（点了去评审 / 去确认） */
function Stat({ label, value, tone, bar, onClick, title }: {
  label: string; value: string; tone?: Tone; bar?: number; onClick?: () => void; title?: string;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      title={title}
      className={cn('rounded-2xl bg-white/[0.07] px-4 py-3 text-left ring-1 ring-white/10', onClick && 'cursor-pointer transition-colors hover:bg-white/[0.12]')}
    >
      <p className="text-xs text-zinc-400">{label}</p>
      <p className={cn('mt-1 text-xl font-semibold tabular-nums text-zinc-50', tone && TONE_ON_DARK[tone])}>{value}</p>
      {bar != null && (
        <span className="mt-2 block h-1 overflow-hidden rounded-full bg-white/10">
          <span className="block h-full rounded-full" style={{ width: `${Math.round(bar * 100)}%`, background: TONE_HEX[tone ?? 'none'] }} />
        </span>
      )}
    </Tag>
  );
}

/** 主视觉：分数环 + 评级 + 折算说明 + 事实 + 指标块 */
function Hero({ card, dims, onRequestReview }: { card: Scorecard; dims: DimSummary[]; onRequestReview?: () => void }) {
  const vetoed = card.framework.veto?.triggered === true;
  const total = card.framework.totalScore;
  const tone = toneOfTotal(total, vetoed);
  const weighted = weightedOf(card);
  const gap = card.framework.coverageGap?.length ?? 0;
  const cov = card.framework.coverage ?? 1;
  const pending = dims.reduce((n, d) => n + d.pending, 0);
  const ctx = card.context;
  const facts = [
    TASK_TYPE_TEXT[card.taskType],
    ctx?.models.join(' / '),
    ctx && ctx.turns > 0 ? `${formatCount(ctx.turns)} 轮` : null,
    ctx && ctx.totalTokens > 0 ? `${formatCount(ctx.totalTokens)} token` : null,
  ].filter(Boolean);
  return (
    <section data-scorecard-hero className="relative overflow-hidden rounded-3xl bg-zinc-950 text-zinc-50">
      <div aria-hidden className="pointer-events-none absolute inset-0"
        style={{ background: `radial-gradient(55% 75% at 12% 8%, ${TONE_HEX[tone]}4d, transparent 62%), radial-gradient(40% 60% at 92% 100%, rgba(99,102,241,0.22), transparent 62%)` }} />
      <div className="relative flex flex-col gap-8 p-6 sm:p-8 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 flex-col items-center gap-6 sm:flex-row">
          <ScoreRing score={vetoed ? 0 : total} segments={ringSegmentsOf(card, dims)} />
          <div className="min-w-0 text-center sm:text-left">
            <p className={cn('text-[34px] font-semibold leading-none tracking-tight', TONE_ON_DARK[tone])}>{vetoed ? '未通过' : totalLabel(total)}</p>
            {!vetoed && total != null && (
              <p className="mt-3 text-sm leading-relaxed text-zinc-400" data-score-formula title={totalFormulaOf(card)}>
                各维度加权 <b className="font-semibold text-zinc-100">{Math.round(weighted! * 100)}</b> 分
                {gap > 0 ? <>，<b className="font-semibold text-zinc-100">{gap}</b> 项未评审，总分按 <b className="font-semibold text-zinc-100">{Math.round(cov * 100)}%</b> 折算</> : null}
              </p>
            )}
            {vetoed && card.framework.veto?.reasons.length ? (
              <div className="mt-3 space-y-1 text-sm text-red-300" data-score-veto-reasons>
                {card.framework.veto.reasons.map((r, i) => <p key={i}>{r}</p>)}
              </div>
            ) : null}
            <p className="mt-3 flex flex-wrap justify-center gap-x-2 gap-y-1 text-[13px] text-zinc-300 sm:justify-start">
              {facts.map((f, i) => (
                <span key={i} className="inline-flex items-center gap-2">
                  {i > 0 && <span className="text-zinc-600">·</span>}
                  <span className="truncate">{f}</span>
                </span>
              ))}
            </p>
            <p className="mt-3 text-xs text-zinc-500" title={card.review?.durationMs != null ? `评审耗时 ${Math.round(card.review.durationMs / 1000)} 秒` : undefined}>
              {reviewLine(card)}
              {card.framework.profile ? <span className="ml-2 rounded-full bg-white/10 px-2 py-px text-zinc-300">评分模板 {card.framework.profile.name}</span> : null}
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 lg:w-[360px] lg:shrink-0">
          <Stat label="覆盖度" value={`${Math.round(cov * 100)}%`} tone={cov >= 0.85 ? 'good' : cov >= 0.6 ? 'warn' : 'bad'} bar={cov} />
          <Stat label="未评审" value={`${gap} 项`} tone={gap > 0 ? 'warn' : 'good'} onClick={gap > 0 ? onRequestReview : undefined} title={gap > 0 ? '运行评审后这些项会出分' : undefined} />
          <Stat label="待确认" value={`${pending} 项`} tone={pending > 0 ? 'warn' : 'good'} />
          <Stat label="会话" value={card.meta?.sessionCount != null ? `${card.meta.sessionCount} 个` : '—'} />
        </div>
      </div>
    </section>
  );
}

function totalLabel(total: number | null | undefined): string {
  if (total == null) return '无法评分';
  if (total >= 0.9) return '优秀';
  if (total >= 0.75) return '良好';
  if (total >= 0.6) return '及格';
  return '待改进';
}

const FINDING_ICON: Record<Tone, ComponentType<LucideProps>> = {
  bad: AlertCircleIcon, warn: AlertTriangleIcon, good: CheckCircle2Icon, none: ChevronRightIcon,
};

/** 重点提示：卡片一排，扣分最多的排前面；点一张就跳到对应维度的明细 */
function Findings({ items, card, onSelect }: { items: Finding[]; card: Scorecard; onSelect: (f: Finding) => void }) {
  const nameOf = (id: string | null) => card.dimensions.find(d => d.dimensionId === id)?.name ?? '';
  if (items.length === 0) {
    return (
      <section data-score-findings className={cn(CARD, 'flex items-center gap-3 px-5 py-4 text-sm text-emerald-700 dark:text-emerald-400')}>
        <CheckCircle2Icon className="size-5 shrink-0" />
        <span className="font-medium">没有发现明显问题</span>
      </section>
    );
  }
  return (
    <section data-score-findings className={cn('grid gap-3 sm:grid-cols-2', items.length <= 4 ? 'xl:grid-cols-4' : 'xl:grid-cols-3')}>
      {items.map(f => {
        const Icon = FINDING_ICON[f.tone];
        return (
          <button
            key={f.key}
            type="button"
            data-score-finding={f.key}
            onClick={() => onSelect(f)}
            className={cn(CARD, 'group flex flex-col gap-2 p-4 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_8px_24px_-8px_rgba(0,0,0,0.14),0_0_0_1px_rgba(0,0,0,0.06)]')}
          >
            <span className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                {f.dimId ? <DimIcon id={f.dimId} className="size-3.5 shrink-0" /> : <Icon className="size-3.5 shrink-0" />}
                <span className="truncate">{f.dimId ? nameOf(f.dimId) : f.action === 'review' ? '评审' : '评审'}</span>
              </span>
              {f.loss != null
                ? <span className={cn('shrink-0 text-2xl font-semibold tracking-tight tabular-nums', TONE_TEXT[f.tone])}>−{f.loss.toFixed(1)}</span>
                : f.action !== 'open'
                  ? <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">{f.action === 'review' ? '运行评审' : '去确认'}<ChevronRightIcon className="size-3.5" /></span>
                  : <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />}
            </span>
            <span className="text-[15px] font-semibold leading-snug text-foreground">{f.title}</span>
            <span className="text-xs leading-relaxed text-muted-foreground">{f.detail}</span>
          </button>
        );
      })}
    </section>
  );
}

function SectionTitle({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between">
      <h2 className="text-sm font-semibold text-foreground">{children}</h2>
      {extra}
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
  const findings = useMemo(() => (card ? findingsOf(card, summaries) : []), [card, summaries]);
  const cardKey = card ? `${card.subject.id}:${card.computedAt}` : '';

  // 默认选中最吃亏且能归因的那一维（没有就第一维）；换了一张卡就按新卡重算，用户点过的选择随之作废
  const defaultSelected = useMemo(() => {
    if (!card) return null;
    const worst = summaries
      .map((sm, i) => ({ id: card.dimensions[i].dimensionId, loss: sm.loss ?? -1, cause: sm.cause }))
      .filter(x => x.loss >= 0.5 && x.cause)
      .sort((a, b) => b.loss - a.loss)[0]?.id;
    return worst ?? card.dimensions[0]?.dimensionId ?? null;
  }, [card, summaries]);
  const [picked, setPicked] = useState<{ key: string; id: string | null } | null>(null);
  const [focus, setFocus] = useState<{ key: string; item: string | null } | null>(null);
  const selected = picked && picked.key === cardKey ? picked.id : defaultSelected;

  function showDim(dimId: string, itemId: string | null) {
    setPicked({ key: cardKey, id: dimId });
    setFocus({ key: cardKey, item: itemId });
    requestAnimationFrame(() => {
      document.querySelector(`[data-score-detail="${dimId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  function selectFinding(f: Finding) {
    if (f.action === 'review') { props.onRequestReview?.(); return; }
    if (f.dimId) showDim(f.dimId, f.itemId);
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
          <>
            <Hero card={card} dims={summaries} onRequestReview={props.onRequestReview} />
            <SectionTitle>重点提示</SectionTitle>
            <Findings items={findings} card={card} onSelect={selectFinding} />
            <SectionTitle extra={<span className="text-xs text-muted-foreground">点一个维度看明细</span>}>六个维度</SectionTitle>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
              {card.dimensions.map((dim, i) => (
                <DimensionTile key={dim.dimensionId} dim={dim} summary={summaries[i]} weight={card.framework.weightsUsed[dim.dimensionId]}
                  selected={selected === dim.dimensionId} onSelect={() => showDim(dim.dimensionId, null)} index={i} />
              ))}
            </div>
            {selected && (() => {
              const i = card.dimensions.findIndex(d => d.dimensionId === selected);
              if (i < 0) return null;
              return (
                <DimensionDetail dim={card.dimensions[i]} summary={summaries[i]} weight={card.framework.weightsUsed[selected]}
                  coverage={card.framework.coverage ?? 1} onClose={() => setPicked({ key: cardKey, id: null })}
                  focusItem={focus && focus.key === cardKey ? focus.item : null} memberLabel={props.memberLabel}
                  onEvidence={props.onEvidence} onAdjudicate={props.onAdjudicate} adjBusy={props.adjBusy} />
              );
            })()}
          </>
        )}
        {showCard && card && props.criteria && (
          <details className={cn(CARD, 'group')} data-score-criteria>
            <summary className="flex cursor-pointer select-none items-center gap-2 px-5 py-4 text-sm font-medium text-foreground">
              评分怎么算的
              <ChevronDownIcon className="ml-auto size-4 text-muted-foreground transition-transform duration-200 group-open:rotate-180" />
            </summary>
            <div className="space-y-3 border-t border-foreground/[0.06] px-5 py-4">
              <p className="text-xs leading-relaxed text-muted-foreground">总分 = 各维度得分 × 权重，加总后乘以覆盖度（没评审的项会拉低覆盖度）。</p>
              <p className="font-mono text-xs text-muted-foreground" data-score-formula-detail>{totalFormulaOf(card)}</p>
              {props.criteria}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
