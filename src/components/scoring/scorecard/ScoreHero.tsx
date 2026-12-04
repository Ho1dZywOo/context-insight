// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 结论区（左栏）：表圈刻度环里的总分和评级，旁边一句最该先看的话；下面是其余几条重点提示。
// 只放和分数有关的内容——运行的基本数字在 Overview 里看。

import { CheckCircle2Icon, ChevronRightIcon } from 'lucide-react';
import type { Scorecard } from '@/lib/scoring/definitions';
import { cn } from '@/lib/utils';
import { TONE_SOFT, TONE_TEXT, reviewLine, weightedOf, type DimSummary, type Finding, type Tone } from './score-view';
import { ScoreTickRing } from './ScoreTickRing';

/** 评级文字与颜色：否决时一律是「未通过」 */
export function gradeOf(total: number | null, vetoed: boolean): { grade: string; tone: Tone } {
  if (vetoed) return { grade: '未通过', tone: 'bad' };
  if (total == null) return { grade: '无法评分', tone: 'none' };
  if (total >= 0.9) return { grade: '优秀', tone: 'good' };
  if (total >= 0.75) return { grade: '良好', tone: 'good' };
  if (total >= 0.6) return { grade: '及格', tone: 'warn' };
  return { grade: '待改进', tone: 'bad' };
}

/** 结论区底色的光晕颜色 */
const GLOW: Record<Tone, string> = {
  good: '#34c759', warn: '#ff9f0a', bad: '#ff3b30', none: '#c7c7cc',
};

export function ScoreHero({ card, dims, findings, onOpenCriteria, onFinding, onRequestReview }: {
  card: Scorecard;
  dims: DimSummary[];
  findings: Finding[];
  onOpenCriteria: () => void;
  onFinding: (f: Finding) => void;
  onRequestReview?: () => void;
}) {
  const vetoed = card.framework.veto?.triggered === true;
  const total = card.framework.totalScore;
  const { grade, tone } = gradeOf(total, vetoed);
  const weighted = weightedOf(card);
  const gap = card.framework.coverageGap?.length ?? 0;
  const cov = card.framework.coverage ?? 1;
  const pending = dims.reduce((n, d) => n + d.pending, 0);

  const [lead, ...rest] = findings;
  return (
    <section
      data-scorecard-hero
      className="relative overflow-hidden rounded-3xl bg-card p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.04)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute -left-20 -top-24 size-72 rounded-full blur-3xl"
        style={{ background: GLOW[tone], opacity: 0.14 }}
      />
      <div className="relative flex flex-col items-center gap-6 sm:flex-row">
        <ScoreTickRing score={vetoed ? 0 : total} tone={tone} grade={grade} />
        {lead ? (
          <button
            type="button"
            data-score-finding={lead.key}
            onClick={() => (lead.action === 'review' ? onRequestReview?.() : onFinding(lead))}
            className="min-w-0 flex-1 cursor-pointer rounded-2xl text-left transition-colors hover:bg-foreground/[0.03]"
          >
            <h2 className="text-2xl font-semibold leading-snug tracking-tight text-foreground" data-score-headline>{lead.title}</h2>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground" data-score-veto-reasons={lead.key === 'veto' ? '' : undefined}>{lead.detail}</p>
          </button>
        ) : (
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 text-2xl font-semibold leading-snug tracking-tight text-foreground" data-score-headline>
              <CheckCircle2Icon className={cn('size-6', TONE_TEXT.good)} />
              没有发现明显问题
            </h2>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">各项都在正常范围内，继续保持。</p>
          </div>
        )}
      </div>

      <div className="relative mt-5 border-t border-foreground/[0.06] pt-4">
        {!vetoed && total != null && weighted != null && (
          <p className="text-sm text-muted-foreground" data-score-formula>
            各维度加权 <b className="font-semibold text-foreground">{Math.round(weighted * 100)}</b> 分
            {gap > 0 && <>，{gap} 项未评审，按 <b className="font-semibold text-foreground">{Math.round(cov * 100)}%</b> 折算</>}
            {pending > 0 && <>，{pending} 项等你确认</>}
          </p>
        )}
        {rest.length > 0 && (
          <ul className="mt-2 space-y-0.5" data-score-findings>
            {rest.map(f => (
              <li key={f.key}>
                <button
                  type="button"
                  data-score-finding={f.key}
                  onClick={() => (f.action === 'review' ? onRequestReview?.() : onFinding(f))}
                  className="group flex w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-foreground/[0.04]"
                >
                  <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', DOT[f.tone])} />
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground/90">
                    <span className="font-medium">{f.title}</span>
                    <span className="text-muted-foreground">　{f.detail}</span>
                  </span>
                  {f.loss != null ? (
                    <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums', TONE_SOFT[f.tone])}>−{f.loss.toFixed(1)}</span>
                  ) : f.action === 'review' ? (
                    <span className="shrink-0 rounded-full bg-primary px-2.5 py-0.5 text-xs font-semibold text-primary-foreground">运行评审</span>
                  ) : (
                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 flex flex-wrap items-center gap-x-3 px-2 text-xs text-muted-foreground">
          <span title={card.review?.durationMs != null ? `评审耗时 ${Math.round(card.review.durationMs / 1000)} 秒` : undefined}>{reviewLine(card)}</span>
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
    </section>
  );
}

const DOT: Record<Tone, string> = {
  good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', none: 'bg-muted-foreground/40',
};
