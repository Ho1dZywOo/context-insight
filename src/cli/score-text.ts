// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0.
// Please refer to the License for details on how to use this software in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root directory of the software repository for the full text of the License.

// `ctxi score` 的简版报告（--format text）：给人看的几行结论。
// 完整数据在 JSON 报告里，这里只挑「多少分、有没有被否决、哪里扣了分、怎么评的」。

import type { ScoreExportFile } from '@/lib/scoring/core/score-export';
import { verdictText } from '@/lib/scoring/core/verdict-text';
import { REVIEW_ERROR_TEXT } from '@/lib/scoring/core/review-error';

const pct = (v: number | null | undefined): string => (v == null ? '—' : String(Math.round(v * 100)));

function duration(ms: number | undefined): string {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

export function renderScoreText(report: ScoreExportFile): string {
  const { run, scorecard: card } = report;
  const lines: string[] = [];
  const title = run.name ? `${run.name}（${run.runId}）` : run.runId;
  if (!card) {
    lines.push(`运行 ${title}`, `没有评出分数：${report.scorecardError ?? '未知原因'}`);
    return lines.join('\n');
  }
  lines.push(`运行 ${title}`);
  if (card.status === 'aborted') {
    lines.push('发起会话被截断，这次运行没有评分。');
    return lines.join('\n');
  }
  const fw = card.framework;
  const veto = fw.veto?.triggered ? `触发否决（${fw.veto.reasons.join('；')}）` : '未触发否决';
  lines.push(`总分 ${pct(fw.totalScore)} / 100，${veto}，覆盖度 ${pct(fw.coverage)}%`);

  for (const d of card.dimensions) {
    const shown = d.status === 'scored' ? `${pct(d.score)} / 100` : d.verdict ? verdictText(d.verdict) : '未评分';
    lines.push(`  ${d.name}（${d.dimensionId}）  ${shown}`);
  }

  const deductions = card.dimensions.flatMap(d => d.items
    .filter(i => i.status === 'ok' && typeof i.effScore === 'number' && i.effScore < 0.999)
    .map(i => `  [${d.dimensionId}] ${i.label}  ${pct(i.effScore)} / 100${i.note ? `  ${i.note}` : ''}`));
  if (deductions.length) lines.push('扣了分的子项：', ...deductions);

  // 没评出来的子项：评审时出错的带上原因，还没评审的照实说
  const gaps = fw.coverageGap ?? [];
  if (gaps.length) {
    const errored = new Map(card.dimensions.flatMap(d => d.items).filter(i => i.status === 'error').map(i => [i.itemId, i]));
    lines.push('没有评出来的子项：', ...gaps.map(g => {
      const item = errored.get(g.split(' ')[0]);
      const why = item ? `（${item.error?.kind ? REVIEW_ERROR_TEXT[item.error.kind] : '评分出错'}）` : card.review ? '（评审没有给出结论）' : '（还没评审）';
      return `  ${g}${why}`;
    }));
  }

  const review = card.review;
  if (review) {
    const cost = card.judgeCost;
    lines.push(`评审方式：${review.reviewer === 'mate' ? `本机 agent（${review.tool ?? '—'}）` : `大模型 ${review.tool ?? '—'}`}，用时 ${duration(review.durationMs)}` +
      (cost ? `，调用 ${cost.calls} 次，令牌 ${cost.tokens.toLocaleString('en-US')}` : ''));
  }
  return lines.join('\n');
}
