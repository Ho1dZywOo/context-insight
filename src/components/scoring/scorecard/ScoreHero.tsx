// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 结论区：一块按评级着色的浅色区，表圈刻度环里的总分和评级直接给结论，旁边一句话说清分数怎么折算，
// 再用一条分段进度条摆出「分都落在哪」，下面一行盘点评分项出了多少分。最要紧的几件事（重点提示）排在它下面。
// 排成单列时环在左、文字在右；排成三栏时这一栏窄，环和文字上下排。

import type { ReactNode } from 'react';
import { CheckCircle2Icon, ChevronRightIcon } from 'lucide-react';
import type { Scorecard } from '@/lib/scoring/definitions';
import { cn } from '@/lib/utils';
import { ScoreTickRing } from './ScoreTickRing';
import {
  TONE_HEX, TONE_TEXT, fmtLoss, itemCountsOf, reviewLine, ruleRefreshLine, weightedOf, type DimSummary, type Finding, type RingSegment, type Tone,
} from './score-view';

export function toneOfTotal(total: number | null, vetoed: boolean): Tone {
  if (vetoed) return 'bad';
  if (total == null) return 'none';
  if (total >= 0.85) return 'good';
  if (total >= 0.6) return 'warn';
  return 'bad';
}

export function gradeOf(total: number | null, vetoed: boolean): string {
  if (vetoed) return '未通过';
  if (total == null) return '无法评分';
  if (total >= 0.9) return '优秀';
  if (total >= 0.75) return '良好';
  if (total >= 0.6) return '及格';
  return '待改进';
}

/** 结论区的底色：跟着评级走 */
const HERO_TINT: Record<Tone, string> = {
  good: 'from-emerald-500/[0.16]', warn: 'from-amber-500/[0.18]', bad: 'from-red-500/[0.16]', none: 'from-zinc-500/10',
};

/** 一句话里要强调的数字 */
function Num({ children }: { children: ReactNode }) {
  return <b className="font-semibold text-foreground">{children}</b>;
}

/** 分段进度条：一段一个维度，宽度是权重，填满的部分是它的得分 */
function ScoreStrip({ segments }: { segments: RingSegment[] }) {
  return (
    <div className="flex h-2 gap-[3px]" aria-hidden>
      {segments.map((seg, i) => {
        const fill = seg.score == null ? 0 : Math.max(0, Math.min(1, seg.score));
        return (
          <span key={i} className="relative h-full overflow-hidden rounded-full bg-foreground/[0.07]" style={{ flexGrow: seg.share }}>
            {fill > 0 && (
              <span
                className="absolute inset-y-0 left-0 score-bar-grow rounded-full"
                style={{ width: `${fill * 100}%`, background: TONE_HEX[seg.tone], animationDelay: `${i * 60}ms` }}
              />
            )}
          </span>
        );
      })}
    </div>
  );
}

export function ScoreHero({ card, dims, segments, onOpenCriteria }: {
  card: Scorecard;
  dims: DimSummary[];
  segments: RingSegment[];
  onOpenCriteria: () => void;
}) {
  const vetoed = card.framework.veto?.triggered === true;
  const total = card.framework.totalScore;
  const tone = toneOfTotal(total, vetoed);
  const weighted = weightedOf(card);
  const gap = card.framework.coverageGap?.length ?? 0;
  const cov = card.framework.coverage ?? 1;
  const pending = dims.reduce((n, d) => n + d.pending, 0);
  // 评分项的盘点：出了多少分、几项评不了。任务类型、模型、会话数这些是 run 的情况，在 Overview 里看
  const counts = itemCountsOf(card);
  const facts = [
    counts.total > 0 ? `${counts.scored} / ${counts.total} 项已出分` : null,
    counts.na > 0 ? `${counts.na} 项无法评判` : null,
    counts.error > 0 ? `${counts.error} 项出错` : null,
  ].filter(Boolean);
  return (
    <section
      data-scorecard-hero
      className={cn(
        'rounded-3xl border border-foreground/[0.06] bg-gradient-to-br via-transparent to-transparent p-6',
        HERO_TINT[tone],
      )}
    >
      <div className="flex flex-col items-center gap-5 sm:flex-row sm:gap-8 xl:flex-col xl:items-start xl:gap-5">
        <ScoreTickRing score={vetoed ? 0 : total} tone={tone} grade={gradeOf(total, vetoed)} />
        <div className="flex min-w-0 flex-1 flex-col items-center sm:items-start">
          {vetoed ? (
            <div className="space-y-1 text-sm text-red-600 dark:text-red-400" data-score-veto-reasons>
              {card.framework.veto?.reasons.map((r, i) => <p key={i}>{r}</p>)}
            </div>
          ) : total != null && weighted != null ? (
            <p className="text-sm leading-relaxed text-foreground/80" data-score-formula>
              各维度加权 <Num>{Math.round(weighted * 100)}</Num> 分
              {gap > 0 && <>，<Num>{gap}</Num> 项未评审，按 <Num>{Math.round(cov * 100)}%</Num> 折算</>}
              {pending > 0 && <>，<Num>{pending}</Num> 项等你确认</>}
            </p>
          ) : null}

          <div className="mt-4 w-full">
            <ScoreStrip segments={segments} />
          </div>

          {facts.length > 0 && (
            <p className="mt-3 flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground" data-score-item-counts>
              {facts.map((f, i) => (
                <span key={i} className="inline-flex items-center gap-2">
                  {i > 0 && <span className="text-foreground/20">·</span>}
                  <span className="truncate">{f}</span>
                </span>
              ))}
            </p>
          )}
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span title={card.review?.durationMs != null ? `评审耗时 ${Math.round(card.review.durationMs / 1000)} 秒` : undefined}>{reviewLine(card)}</span>
            {ruleRefreshLine(card) && <span data-score-rule-refresh>{ruleRefreshLine(card)}</span>}
            {card.framework.profile && <span>评分模板 {card.framework.profile.name}</span>}
            <button
              type="button"
              onClick={onOpenCriteria}
              className="cursor-pointer font-medium text-foreground underline decoration-foreground/30 underline-offset-4 transition-colors hover:decoration-foreground"
              data-score-criteria-open
            >
              评分怎么算的
            </button>
          </p>
        </div>
      </div>
    </section>
  );
}

const DOT: Record<Tone, string> = {
  good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', none: 'bg-muted-foreground/40',
};

/** 重点提示：哪件事让总分少了几分、什么还没评审、什么等你确认；点一条，右侧对照面板翻到对应的那一项 */
export function KeyFindings({ items, onSelect, onRequestReview }: {
  items: Finding[];
  onSelect: (f: Finding) => void;
  onRequestReview?: () => void;
}) {
  return (
    <section data-score-findings className="rounded-3xl border border-foreground/[0.06] p-5">
      <h2 className="text-[13px] font-semibold text-muted-foreground">重点提示</h2>
      {items.length === 0 ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
          <CheckCircle2Icon className="size-5 shrink-0" />
          <span className="font-medium">没有发现明显问题</span>
        </p>
      ) : (
        <ul className="mt-1 divide-y divide-foreground/[0.06]">
          {items.map(f => (
            <li key={f.key}>
              <button
                type="button"
                data-score-finding={f.key}
                onClick={() => (f.action === 'review' ? onRequestReview?.() : onSelect(f))}
                className="group flex w-full cursor-pointer items-center gap-3 py-2.5 text-left"
              >
                <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT[f.tone])} />
                <span className="min-w-0 flex-1 text-sm leading-snug">
                  <span className="font-medium text-foreground">{f.title}</span>
                  <span className="text-muted-foreground">　{f.detail}</span>
                </span>
                {f.loss != null ? (
                  <span className={cn('shrink-0 text-lg font-semibold tracking-tight tabular-nums', TONE_TEXT[f.tone])}>−{fmtLoss(f.loss)}</span>
                ) : f.action === 'review' ? (
                  <span className="shrink-0 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90">运行评审</span>
                ) : (
                  <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
