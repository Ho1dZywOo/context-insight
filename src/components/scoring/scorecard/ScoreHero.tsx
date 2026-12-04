// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

'use client';

// 结论带（通栏一条）：左边是表圈刻度环里的总分和评级，中间是一句话结论和几条可点的提示，
// 右边是六个维度的小环。整页先看这一条就能得到结论，细节去下面点和看。
// 这里只放和分数有关的内容——运行的基本数字在 Overview 里看。

import { CheckCircle2Icon } from 'lucide-react';
import type { Scorecard } from '@/lib/scoring/definitions';
import { cn } from '@/lib/utils';
import {
  TONE_SOFT, TONE_TEXT, reviewLine, weightedOf, type DimSummary, type Finding, type Tone,
} from './score-view';
import { DimensionRings, type DimRow } from './DimensionRings';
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

const GLOW: Record<Tone, string> = {
  good: '#34c759', warn: '#ff9f0a', bad: '#ff3b30', none: '#c7c7cc',
};

const DOT: Record<Tone, string> = {
  good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', none: 'bg-muted-foreground/40',
};

export function ScoreHero({ card, dims, rows, findings, selected, onPick, onOpenCriteria, onFinding, onRequestReview }: {
  card: Scorecard;
  dims: DimSummary[];
  rows: DimRow[];
  findings: Finding[];
  selected: string | null;
  onPick: (dimId: string) => void;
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
  const click = (f: Finding) => (f.action === 'review' ? onRequestReview?.() : onFinding(f));

  const [lead, ...rest] = findings;
  return (
    <section
      data-scorecard-hero
      className="relative overflow-hidden rounded-[28px] bg-card shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.04)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute -left-24 -top-32 size-[420px] rounded-full blur-3xl"
        style={{ background: GLOW[tone], opacity: 0.18 }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-40 left-[38%] size-[380px] rounded-full blur-3xl"
        style={{ background: GLOW[tone], opacity: 0.07 }}
      />
      <div className="relative grid gap-6 p-6 sm:p-8 xl:grid-cols-[auto_minmax(320px,1fr)_auto] xl:items-center xl:gap-10">
        <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-center xl:contents">
        <ScoreTickRing score={vetoed ? 0 : total} tone={tone} grade={grade} />

        <div className="w-full min-w-0 xl:w-auto">
          {lead ? (
            <button
              type="button"
              data-score-finding={lead.key}
              onClick={() => click(lead)}
              className="block w-full cursor-pointer rounded-2xl text-left transition-colors hover:bg-foreground/[0.03]"
            >
              <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-foreground sm:text-[28px]" data-score-headline>{lead.title}</h2>
              <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground" data-score-veto-reasons={lead.key === 'veto' ? '' : undefined}>{lead.detail}</p>
            </button>
          ) : (
            <div>
              <h2 className="flex items-center gap-2 text-[26px] font-semibold leading-tight tracking-tight text-foreground sm:text-[28px]" data-score-headline>
                <CheckCircle2Icon className={cn('size-7', TONE_TEXT.good)} />
                没有发现明显问题
              </h2>
              <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">各项都在正常范围内，继续保持。</p>
            </div>
          )}

          {!vetoed && total != null && weighted != null && (
            <p className="mt-3 text-sm text-muted-foreground" data-score-formula>
              各维度加权 <b className="font-semibold text-foreground">{Math.round(weighted * 100)}</b> 分
              {gap > 0 && <>，{gap} 项未评审，按 <b className="font-semibold text-foreground">{Math.round(cov * 100)}%</b> 折算</>}
              {pending > 0 && <>，{pending} 项等你确认</>}
            </p>
          )}

          {rest.length > 0 && (
            <ul className="mt-4 flex flex-wrap gap-2" data-score-findings>
              {rest.map(f => (
                <li key={f.key}>
                  <button
                    type="button"
                    data-score-finding={f.key}
                    onClick={() => click(f)}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-full py-1.5 pl-3 pr-3 text-[13px] transition-all duration-200 hover:-translate-y-px hover:shadow-sm',
                      TONE_SOFT[f.tone],
                    )}
                  >
                    <span aria-hidden className={cn('size-1.5 rounded-full', DOT[f.tone])} />
                    <span className="font-medium">{f.title}</span>
                    {f.loss != null && <span className="font-semibold tabular-nums">−{f.loss.toFixed(1)}</span>}
                    {f.loss == null && f.action === 'review' && <span className="font-semibold">运行评审</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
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
        </div>

        <DimensionRings rows={rows} selected={selected} onSelect={onPick} />
      </div>
    </section>
  );
}
