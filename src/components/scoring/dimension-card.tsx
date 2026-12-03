// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分卡的维度明细件：维度卡 + 子项行 + 档位色 / 进度条 / 判定徽标。不认识具体维度——
// 遍历 dimensions 按角色出组件；证据芯片去哪由宿主通过 onEvidence 决定（跳到来源会话的那一轮）。

import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { DimensionResult, Evidence, SubItemResult } from '@/lib/scoring';
import { isNaReviewGap } from '@/lib/scoring/core/aggregator';
import { VERDICT_TEXT as SHARED_VERDICT_TEXT } from '@/lib/scoring/core/verdict-text';

/** 分数/判定 → 档位色（十六进制；光晕、角标、进度条同一来源，与雷达图同色） */
export function bandHex(score: number | null | undefined, verdict?: string | null): string {
  if (verdict === '未完成' || verdict === 'violation') return '#ef4444';
  if (verdict === 'suspected') return '#f97316';
  if (verdict === '完成' || verdict === 'clean') return '#10b981';
  if (score == null) return '#94a3b8';
  if (score >= 0.8) return '#10b981';
  if (score >= 0.6) return '#3b82f6';
  if (score >= 0.4) return '#f97316';
  return '#ef4444';
}

/** 评分卡视觉语言：数据芯片 / 分数色光晕 / 维度卡悬浮。
    亮色克制、暗色发光（.dark 由 globals.css @custom-variant 定义） */
export function HudStyles() {
  return (
    <style>{`
      .hud-chip {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 10px; letter-spacing: .02em; white-space: nowrap;
        border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
        background: color-mix(in srgb, currentColor 6%, transparent);
        border-radius: 4px; padding: 2px 8px;
      }
      .dim-card { transition: border-color .18s ease, box-shadow .18s ease, transform .18s ease; }
      .dim-card:hover {
        border-color: color-mix(in srgb, var(--acc) 45%, transparent);
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--acc) 18%, transparent), 0 4px 18px -6px color-mix(in srgb, var(--acc) 35%, transparent);
      }
      @media (prefers-reduced-motion: no-preference) {
        .dim-card:hover { transform: translateY(-1px); }
      }
      .dark .num-glow { text-shadow: 0 0 16px currentColor, 0 0 44px color-mix(in srgb, currentColor 30%, transparent); }
      .score-glow { filter: drop-shadow(0 0 4px color-mix(in srgb, currentColor 55%, transparent)); }
    `}</style>
  );
}

export function ScoreBar({ score }: { score: number | null | undefined }) {
  const pct = score == null ? 0 : Math.max(0, Math.min(1, score)) * 100;
  const color = bandHex(score);
  const w = pct * 1.2;
  return (
    <svg width="120" height="8" className="shrink-0" aria-hidden>
      <rect x="0" y="0" width="120" height="8" rx="4" fill="currentColor" className="text-muted/30" />
      <g className="score-glow" style={{ color }}>
        <rect x="0" y="0" width={w} height="8" rx="4" fill={color} />
        {w > 6 && <rect x={w - 3} y="0" width="3" height="8" rx="1.5" fill="#ffffff" opacity="0.55" />}
      </g>
    </svg>
  );
}

const VERDICT_VARIANT: Record<string, 'green' | 'red' | 'yellow' | 'gray' | undefined> = {
  完成: 'green', 未完成: 'red', 无法判定: 'gray',
  violation: 'red', suspected: 'yellow', clean: 'green',
  pass: 'green', fail: 'red',
  normal: 'green', error: 'red', truncated: 'yellow', unknown: 'gray',
  completed: 'green', incomplete: 'red',
  high: 'green', mid: 'yellow', low: 'red',
  none: 'gray',
};
// verdict 文案：共享权威源（与 judge 证据标签同源）。D2 违规按次扣分不归零维、
// 更不否决总分——不再标「（否决）」；否决语义只属于 D1 维级横幅
export const VERDICT_TEXT: Record<string, string> = { ...SHARED_VERDICT_TEXT };

export function VerdictBadge({ verdict }: { verdict?: string }) {
  if (!verdict) return null;
  return <Badge variant={VERDICT_VARIANT[verdict] ?? 'secondary'}>{VERDICT_TEXT[verdict] ?? verdict}</Badge>;
}

export function formatValue(item: SubItemResult): string {
  if (item.value == null) return '—';
  if (item.unit === 'ratio' && typeof item.value === 'number') return `${Math.round(item.value * 100)}%`;
  if (item.unit === 'ms' && typeof item.value === 'number') return `${(item.value / 1000).toFixed(1)}s`;
  return String(item.value);
}

/** 子项行三个数字的口径说明（数值 / 得分/满分 / 维内占比，悬停可见） */
const SCORE_NUMBERS_NOTE = [
  '行内数字的口径：',
  '① 数值 —— 该子项自己的原始统计刻度（次数 / 比值 / 耗时 / 0-10 档位分等），只描述事实',
  '② N/100 —— 得分/满分：按维度聚合口径折算成 0-100（数值分直取、判定型按三态折算：无发现/达标 100、疑似 80、违规 0，扣分制按费率算），维度分由它加权而来',
  '③ 维内 N% —— 该子项在维度总分里的权重（只有加权维的计分子项有；按次扣分/组合判定维没有逐项权重）',
].join('\n');

/** 证据芯片的定位标记：来源会话的简称 + §轮次（会话名由宿主给；不给则用会话 id） */
export function evidenceMark(e: Evidence, memberLabel?: (taskId: string) => string): string {
  const who = e.member ? (memberLabel?.(e.member) ?? e.member) : null;
  const turn = e.turnIndex != null ? `§${e.turnIndex}` : null;
  if (who && turn) return `${who} ${turn}`;
  return who ?? turn ?? '§';
}

export function SubItemRow({ taskId, item, onEvidence, onAdjudicate, adjBusy, memberLabel }: {
  taskId: string;
  item: SubItemResult;
  /** 来源会话 → 显示名（证据芯片与逐会话结果用） */
  memberLabel?: (taskId: string) => string;
  /** 证据点击（宿主决定去哪：会话卡跳轮次、run 卡跳节点/成员）；不给则退化为工作台深链 */
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
}) {
  // 数值与得分同值（含 0-10 分制/比率只是刻度差异）→ 只出得分芯片，不出两个一样的数
  const redundantValue = typeof item.value === 'number' && item.effScore != null
    && (item.value === item.effScore
      || (item.unit === 'score/10' && Math.round(item.effScore * 10) === item.value)
      || (item.unit === 'ratio' && Math.round(item.effScore * 100) === Math.round(item.value * 100)));
  // 对比分与得分同值（D4 基线比值项：得分即对比位置分）→ 并入得分芯片，不再单出「对比分 N」
  const baselineDup = item.baselineScore != null && item.effScore != null
    && Math.round(item.baselineScore * 100) === Math.round(item.effScore * 100);
  return (
    <details className="group rounded px-1.5 hover:bg-accent/25 transition-colors">
      <summary className="cursor-pointer select-none py-1 text-xs flex items-center gap-1.5 flex-wrap">
          <span className="font-mono text-muted-foreground shrink-0">{item.itemId}</span>
          <span className="font-medium">{item.label}</span>
          {item.status === 'ok' && !redundantValue && (
            <span className="font-mono tabular-nums" title={SCORE_NUMBERS_NOTE}>数值 {formatValue(item)}</span>
          )}
          {item.baselineScore != null && !baselineDup && (
            <span className="text-[10px] text-muted-foreground font-mono">对比分 {Math.round(item.baselineScore * 100)}</span>
          )}
          {item.verdict && <span className="text-[10px] text-muted-foreground font-mono">{VERDICT_TEXT[item.verdict] ?? item.verdict}</span>}
          {item.effScore != null && (
            <span
              className="font-mono tabular-nums font-medium shrink-0"
              style={{ color: bandHex(item.effScore) }}
              title={SCORE_NUMBERS_NOTE}
            >
              {Math.round(item.effScore * 100)}/100
            </span>
          )}
          {item.weightInDim != null && (
            <span className="text-[10px] text-muted-foreground font-mono shrink-0" title={SCORE_NUMBERS_NOTE}>
              维内 {Math.round(item.weightInDim * 100)}%
            </span>
          )}
          {item.adjState === 'pending' && <Badge variant="yellow" className="px-1.5 py-0 text-[10px]" title="疑似先不扣分：逐点确认有问题才扣">疑似待确认</Badge>}
          {item.adjState === 'problem' && <Badge variant="red" className="px-1.5 py-0 text-[10px]">已确认有问题</Badge>}
          {item.adjState === 'fine' && <Badge variant="green" className="px-1.5 py-0 text-[10px]">人工复核通过</Badge>}
          {item.status === 'not-applicable' && (
            isNaReviewGap(item)
              ? <Badge variant="orange" title="未评判：评审没跑（未开启 LLM 评审 / Mate 未给出子项）——跑一次 Mate/LLM 评审即出分；拉低覆盖度">未评判</Badge>
              : <Badge variant="gray" title="无法评判：材料客观缺失（如缺少测试运行/wire 报文），是确定性层评过的结论——不扣分、不拉低覆盖度">无法评判</Badge>
          )}
          {item.status === 'error' && <Badge variant="red">错误</Badge>}
        </summary>
        <div className="mb-1.5 mt-1 space-y-2 rounded bg-muted/40 border border-border/60 px-2.5 py-2">
          {item.formula && (
            <div className="rounded bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed break-all">{item.formula}</div>
          )}
          {item.sessions && item.sessions.length > 0 && (
            <div className="space-y-1" data-item-sessions={item.itemId}>
              <p className="text-[10px] text-muted-foreground">逐会话（各会话单独算的结果不同，按得分从低到高）：</p>
              {item.sessions.map(s => {
                const score = s.score ?? 0;
                return (
                  <span
                    key={s.taskId}
                    role={onEvidence ? 'button' : undefined}
                    tabIndex={onEvidence ? 0 : undefined}
                    onClick={() => onEvidence?.({ turnIndex: null, label: s.taskId, member: s.taskId })}
                    title={onEvidence ? '跳转到这个会话' : undefined}
                    className={`flex w-full items-center gap-2 text-[11px] ${onEvidence ? 'cursor-pointer' : ''}`}
                  >
                    <span className="truncate flex-1">{memberLabel?.(s.taskId) ?? s.taskId}</span>
                    <span className="font-mono tabular-nums text-muted-foreground shrink-0">
                      {s.value != null ? formatValue({ ...item, value: s.value, unit: item.unit }) : ''}{s.verdict ? ` ${VERDICT_TEXT[s.verdict] ?? s.verdict}` : ''}
                    </span>
                    <span className="font-mono tabular-nums font-medium shrink-0" style={{ color: bandHex(score) }}>{Math.round(score * 100)}/100</span>
                  </span>
                );
              })}
            </div>
          )}
          {item.attribution && item.attribution.length > 0 && (
            <div className="space-y-1">
              {item.attribution.map((a, i) => (
                <div key={i} className="flex items-center gap-2 text-[11px]">
                  <span className="truncate flex-1">{a.label}</span>
                  <span className="font-mono tabular-nums text-muted-foreground shrink-0">
                    {a.tokens != null ? `≈${a.tokens.toLocaleString()} tk` : ''}{a.pct != null ? ` · ${Math.round(a.pct * 100)}%` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
          {item.evidence.length > 0 && !item.adjState && (() => {
            const chipOf = (e: Evidence, i: number) => {
              const chipClass = 'inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[11px] hover:bg-accent/40 transition-colors';
              const markClass = e.impact === 'bad'
                ? 'text-red-600 dark:text-red-400 font-mono'
                : e.impact === 'good'
                  ? 'text-green-600 dark:text-green-400 font-mono'
                  : 'text-blue-600 dark:text-blue-400 font-mono';
              const inner = (
                <>
                  <span className={markClass}>{evidenceMark(e, memberLabel)}</span>
                  <span className="text-muted-foreground truncate max-w-[420px]">{e.label}</span>
                </>
              );
              // 页内跳转（宿主给 onEvidence 时零刷新）；独立页退化为带 errorTurn 的深链
              const jumpable = e.member != null || e.turnIndex != null;
              if (onEvidence && jumpable) {
                const where = e.turnIndex != null ? `跳转到 ${e.member ? `${memberLabel?.(e.member) ?? e.member} 的` : ''}第 ${e.turnIndex} 轮` : '跳转到来源会话';
                return (
                  <span key={i} role="button" tabIndex={0} onClick={() => onEvidence(e)} title={`${e.label}（${where}）`} className={`${chipClass} cursor-pointer`}>
                    {inner}
                  </span>
                );
              }
              return (
                <Link
                  key={i}
                  href={`/run/solo:${encodeURIComponent(taskId)}?tab=turns`}
                  title={e.label ? `${e.label}（点击跳转工作台 Turns）` : '跳转工作台'}
                  className={chipClass}
                >
                  {inner}
                </Link>
              );
            };
            // 优缺点混排易误读（一眼全像问题）：带倾向标注时分组——问题在前、做得好在后；无标注保持平铺
            const bad = item.evidence.filter(e => e.impact === 'bad');
            const good = item.evidence.filter(e => e.impact === 'good');
            const neutral = item.evidence.filter(e => !e.impact);
            if (bad.length === 0 && good.length === 0) {
              return <div className="flex flex-wrap gap-1.5">{item.evidence.map(chipOf)}</div>;
            }
            return (
              <div className="space-y-1">
                {bad.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-[10px] text-red-600 dark:text-red-400">问题（扣分依据）：</p>
                    <div className="flex flex-wrap gap-1.5">{bad.map(chipOf)}</div>
                  </div>
                )}
                {neutral.length > 0 && <div className="flex flex-wrap gap-1.5">{neutral.map(chipOf)}</div>}
                {good.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-[10px] text-green-600 dark:text-green-400">做得好（加分依据）：</p>
                    <div className="flex flex-wrap gap-1.5">{good.map(chipOf)}</div>
                  </div>
                )}
              </div>
            );
          })()}
          {item.note && <p className="text-[11px] text-muted-foreground">{item.note}</p>}
          {item.adjState && (
            <div className="space-y-1">
              <p className="text-[10px] text-muted-foreground">疑似点人工复核（有问题才扣分，确认后从疑似中去掉）：</p>
              {item.evidence.map((e, i) => (
                <div key={i} className="flex items-center gap-1.5 text-[11px]">
                  {onEvidence && e.turnIndex != null ? (
                    <span role="button" tabIndex={0} onClick={() => onEvidence(e)} title={`跳转到 ${e.member ? `${memberLabel?.(e.member) ?? e.member} 的` : ''}第 ${e.turnIndex} 轮`} className="font-mono text-blue-600 dark:text-blue-400 shrink-0 cursor-pointer">{evidenceMark(e, memberLabel)}</span>
                  ) : (
                    <span className="font-mono text-blue-600 dark:text-blue-400 shrink-0">{evidenceMark(e, memberLabel)}</span>
                  )}
                  <span className="flex-1 truncate text-muted-foreground" title={e.label}>{e.label}</span>
                  {e.adj ? (
                    <Badge variant={e.adj === 'problem' ? 'red' : 'green'} className="px-1.5 py-0 text-[10px] shrink-0">{e.adj === 'problem' ? '有问题' : '没问题'}</Badge>
                  ) : (
                    <>
                      <Button variant="outline" size="sm" className="h-5 px-1.5 text-[10px] shrink-0" disabled={adjBusy} onClick={() => onAdjudicate?.(item.itemId, e, 'problem')}>有问题</Button>
                      <Button variant="outline" size="sm" className="h-5 px-1.5 text-[10px] shrink-0" disabled={adjBusy} onClick={() => onAdjudicate?.(item.itemId, e, 'fine')}>没问题</Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
          {item.error && <p className="text-[11px] text-red-500">{item.error.message}</p>}
        </div>
      </details>
  );
}

/** 维度卡：通用组件——不认识具体维度，按角色出组件（会话卡六维 / run 卡六维共用） */
export function DimensionCard({ taskId, dim, onEvidence, onAdjudicate, adjBusy, memberLabel }: {
  taskId: string;
  dim: DimensionResult;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
  /** 来源会话 → 显示名 */
  memberLabel?: (taskId: string) => string;
}) {
  const na = dim.status === 'not-applicable';
  const acc = bandHex(dim.score, dim.verdict);
  return (
    <Card
      size="sm"
      className={`@container dim-card relative overflow-hidden ${na ? 'opacity-80' : ''}`}
      style={{ '--acc': acc } as React.CSSProperties}
    >
      <span aria-hidden className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-full" style={{ background: acc, boxShadow: `0 0 8px ${acc}66` }} />
      <CardHeader className="py-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-mono text-xs text-muted-foreground">{dim.dimensionId}</span>
          <CardTitle className="text-sm">{dim.name}</CardTitle>
          {dim.custom && <Badge variant="purple" className="px-1.5 py-0 text-[10px]">自定义</Badge>}
          {dim.role === 'veto' && <Badge variant="orange" className="px-1.5 py-0 text-[10px]">否决维</Badge>}
          {dim.verdict && <VerdictBadge verdict={dim.verdict} />}
          {typeof dim.score === 'number' && (
            <span className="num-glow font-mono text-sm tabular-nums" style={{ color: acc }}>
              {Math.round(dim.score * 100)}
            </span>
          )}
          {!dim.verdict && typeof dim.score !== 'number' && <span className="font-mono text-sm">{na ? '无法评判' : '—'}</span>}
          {dim.score != null && <ScoreBar score={dim.score} />}
          {dim.disclose && <span className="text-[11px] text-orange-600 dark:text-orange-400">{dim.disclose}</span>}
        </div>
      </CardHeader>
      <CardContent className="px-2.5 pb-2.5 space-y-1">
        {/* 密度：有效项两列（容器查询——按卡片自身宽决定，三列布局的窄卡不再硬挤两列）；不适用项折叠成一行（"这维为什么缺信息"一行说清，不逐项占行） */}
        <div className="grid gap-x-4 gap-y-0 @[520px]:grid-cols-2">
          {dim.items.filter(i => i.status !== 'not-applicable').map(item => <SubItemRow key={item.itemId} taskId={taskId} item={item} onEvidence={onEvidence} onAdjudicate={onAdjudicate} adjBusy={adjBusy} memberLabel={memberLabel} />)}
        </div>
        {(() => {
          const skipped = dim.items.filter(i => i.status === 'not-applicable');
          if (skipped.length === 0) return null;
          const gaps = skipped.filter(i => isNaReviewGap(i));
          const absent = skipped.filter(i => !isNaReviewGap(i));
          return (
            <details className="rounded px-1.5 hover:bg-accent/25 transition-colors">
              <summary className="cursor-pointer select-none py-1 text-[11px] text-muted-foreground flex items-center gap-1.5 flex-wrap">
                {gaps.length > 0 && (
                  <span className="font-medium text-orange-600 dark:text-orange-400" title="未评判：评审没跑——跑一次 Mate/LLM 评审即出分；拉低覆盖度">未评判 ×{gaps.length}</span>
                )}
                {absent.length > 0 && (
                  <span className="font-medium" title="无法评判：材料客观缺失（如缺少测试运行/wire 报文），是评过的结论——不扣分、不拉低覆盖度">无法评判 ×{absent.length}</span>
                )}
                <span className="opacity-70">{skipped.map(i => i.label).join(' · ')}</span>
              </summary>
              <div className="mb-1.5 mt-1 space-y-1 rounded bg-muted/40 border border-border/60 px-2.5 py-2">
                {skipped.map(item => (
                  <div key={item.itemId} className="text-[11px] flex items-baseline gap-1.5 flex-wrap">
                    <span className={`font-mono shrink-0 ${isNaReviewGap(item) ? 'text-orange-500' : 'text-muted-foreground'}`}>{item.itemId}</span>
                    <span className="font-medium">{item.label}</span>
                    {item.note && <span className="text-muted-foreground">{item.note}</span>}
                  </div>
                ))}
              </div>
            </details>
          );
        })()}
      </CardContent>
    </Card>
  );
}
