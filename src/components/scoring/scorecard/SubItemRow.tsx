// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分卡里的一行子项：收起时只有「名称 · 看的是什么 · 结果 · 得分」，点开才看
// 怎么算的、证据在哪、各会话分别怎样。不认识具体维度——文字来自视图模型。
// 证据按倾向分组：已扣分的问题一条条列全，疑似的（不扣分）只列前几条做样例。

import { useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { REVIEW_ERROR_TEXT } from '@/lib/scoring/core/review-error';
import type { Evidence, SubItemResult } from '@/lib/scoring';
import {
  TONE_HEX, TONE_SOFT, evidenceGroupsOf, evidenceMark, formatCount, formatValue, fmtLoss, itemName, plainOf, TONE_TEXT, rowKind, scoreOf, toneOf, verdictText,
  type RowKind, type Tone,
} from './score-view';

/** 没有分数的几类，右侧直接写原因 */
const KIND_TEXT: Partial<Record<RowKind, string>> = {
  unreviewed: '待评审',
  na: '无法评判',
  pending: '待确认',
  error: '出错',
};

const EVIDENCE_SHOWN = 6;
/** 会话很多时先只列最低的几个，其余点开再看 */
const SESSIONS_SHOWN = 6;

/** 一条证据的芯片：能定位的就点得动（跳到那一轮）；wrap = 整条文字折行显示，不留省略号；detail = 附加一行判定依据 */
function EvidenceChip({ e, tone, wrap, detail, memberLabel, onEvidence }: {
  e: Evidence;
  tone?: 'bad' | 'suspect';
  wrap?: boolean;
  detail?: string;
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
}) {
  const jumpable = e.member != null || e.turnIndex != null;
  const cls = cn(
    'inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition-colors',
    detail && 'flex-col items-start rounded-2xl py-1.5 text-left',
    tone === 'bad' && 'bg-red-500/10 text-red-700 dark:bg-red-500/15 dark:text-red-300',
    tone === 'suspect' && 'bg-muted text-muted-foreground',
    !tone && 'bg-muted text-foreground hover:bg-accent',
  );
  const inner: ReactNode = (
    <>
      <span className="flex min-w-0 max-w-full items-center gap-1.5">
        {jumpable && <span className={cn('shrink-0', tone !== 'bad' && 'text-muted-foreground')}>{evidenceMark(e, memberLabel)}</span>}
        <span className={wrap ? 'min-w-0 break-all' : 'truncate text-muted-foreground'}>{e.label}</span>
      </span>
      {detail && <span className="max-w-full text-xs leading-relaxed text-muted-foreground break-all">{detail}</span>}
    </>
  );
  if (onEvidence && jumpable) {
    return (
      <span role="button" tabIndex={0} className={cn(cls, 'cursor-pointer')} onClick={() => onEvidence(e)}
        title={`${e.label}（点击跳到 ${evidenceMark(e, memberLabel)}）`}>
        {inner}
      </span>
    );
  }
  return <span className={cls} title={e.label}>{inner}</span>;
}

/** 疑似条数不少于这个数、并且不止一类时，按类分组列出 */
const GROUP_MIN = 8;

function groupBy(list: Evidence[]): { name: string; items: Evidence[] }[] {
  const groups = new Map<string, Evidence[]>();
  for (const e of list) {
    const key = e.group ?? '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(e);
  }
  return [...groups].map(([name, items]) => ({ name, items })).sort((a, b) => b.items.length - a.items.length);
}

/** 展开后的证据：标了倾向的分「确凿 / 疑似」两组，没标的照旧平铺；疑似的不抽样，条数多时按类分组 */
function EvidenceList({ item, memberLabel, onEvidence }: {
  item: SubItemResult;
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const { confirmed, suspected, plain } = evidenceGroupsOf(item);
  if (item.evidence.length === 0) return null;
  const kinds = suspected.length >= GROUP_MIN ? groupBy(suspected) : [];
  const grouped = kinds.length >= 2;
  const chips = (list: Evidence[], tone: 'bad' | 'suspect' | undefined, wrap: boolean, shown: number, withDetail: boolean) => (
    <div className="flex flex-wrap gap-1.5">
      {list.slice(0, shown).map((e, i) => (
        <EvidenceChip key={i} e={e} tone={tone} wrap={wrap} detail={withDetail ? e.detail : undefined}
          memberLabel={memberLabel} onEvidence={onEvidence} />
      ))}
    </div>
  );
  const collapsedSuspects = grouped ? kinds.length * EVIDENCE_SHOWN : Math.min(suspected.length, EVIDENCE_SHOWN);
  return (
    <div className="space-y-2" data-item-evidence={item.itemId}>
      {confirmed.length > 0 && (
        <div data-evidence-group="confirmed">
          <p className="mb-1.5 text-xs font-medium text-red-600 dark:text-red-400">已扣分的问题 {confirmed.length} 条</p>
          {chips(confirmed, 'bad', true, Infinity, true)}
        </div>
      )}
      {suspected.length > 0 && (
        <div data-evidence-group="suspected">
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">疑似问题 {suspected.length} 条 · 不扣分，仅供参考</p>
          {grouped ? kinds.map(g => (
            <div key={g.name} className="mt-2 space-y-1.5 first:mt-0" data-evidence-kind={g.name}>
              <p className="text-xs text-muted-foreground">{g.name} {g.items.length} 条</p>
              {chips(g.items, 'suspect', false, showAll ? Infinity : EVIDENCE_SHOWN, showAll)}
            </div>
          )) : chips(suspected, 'suspect', false, showAll ? Infinity : EVIDENCE_SHOWN, false)}
          {collapsedSuspects < suspected.length && (
            <span role="button" tabIndex={0} className="mt-1.5 inline-block cursor-pointer rounded-full px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShowAll(v => !v)} data-item-evidence-more="suspected">
              {showAll ? '收起' : `还有 ${suspected.length - collapsedSuspects} 条`}
            </span>
          )}
        </div>
      )}
      {plain.length > 0 && (
        <div data-evidence-group="plain">
          {chips(plain, undefined, false, EVIDENCE_SHOWN, false)}
          {plain.length > EVIDENCE_SHOWN && (
            <span role="button" tabIndex={0} className="cursor-pointer rounded-full px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShowAll(v => !v)} data-item-evidence-more="plain">
              {showAll ? '收起' : `还有 ${plain.length - EVIDENCE_SHOWN} 条`}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function SubItemRow({ item, loss, memberLabel, onEvidence, onAdjudicate, adjBusy, open, onToggle, highlight }: {
  item: SubItemResult;
  /** 这一项让总分少了几分（能精确拆分时才有） */
  loss: number | null;
  /** 来源会话 → 显示名 */
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
  open: boolean;
  onToggle: () => void;
  /** 从「重点提示」跳过来时高亮这一行 */
  highlight?: boolean;
}) {
  const [showAllSessions, setShowAllSessions] = useState(false);
  const kind = rowKind(item);
  const score = scoreOf(item);
  const tone: Tone = kind === 'pending' ? 'warn' : kind === 'unreviewed' ? 'warn' : toneOf(score, item.verdict);
  const plain = plainOf(item.itemId);
  const value = formatValue(item);
  const valueText = kind === 'scored' || kind === 'pending' ? value : '';
  const showLoss = loss != null && loss >= 0.5;
  const hasDetail = Boolean(plain.fix || item.formula || item.evidence.length > 0 || item.note
    || (item.sessions && item.sessions.length > 0) || (item.attribution && item.attribution.length > 0) || kind !== 'scored');

  return (
    <div data-score-item={item.itemId} data-kind={kind} data-open={open ? '' : undefined}
      className={cn('rounded-xl transition-colors', highlight && 'ring-2 ring-amber-400/70')}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); } }}
        className={cn('flex cursor-pointer items-center gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-muted/40', open && 'bg-muted/40', !hasDetail && 'cursor-default')}
      >
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-muted-foreground/40" style={tone === 'none' ? undefined : { background: TONE_HEX[tone] }} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-foreground">{itemName(item)}</p>
          {plain.what && <p className="truncate text-xs text-muted-foreground">{plain.what}</p>}
        </div>
        {valueText !== '' && (
          <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">{valueText}</span>
        )}
        {showLoss && (
          <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs tabular-nums', loss! >= 2 ? 'bg-red-500/10 text-red-600 dark:text-red-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400')}>
            拉低总分 {fmtLoss(loss!)} 分
          </span>
        )}
        <span
          className={cn('inline-flex min-w-12 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-sm font-semibold tabular-nums', TONE_SOFT[tone])}
          title={item.itemId}
        >
          {KIND_TEXT[kind] ?? (score != null ? `${Math.round(score * 100)} 分` : valueText ? '—' : verdictText(item.verdict) || '—')}
        </span>
        {hasDetail && <ChevronDownIcon className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-180')} />}
      </div>
      {open && (
        <div className="space-y-2.5 px-3 pb-4 pl-8">
          {plain.fix && score != null && score < 0.85 && (
            <p className="text-xs text-foreground">建议：{plain.fix}</p>
          )}
          {kind === 'unreviewed' && <p className="text-xs text-muted-foreground">运行评审后这一项会出分。</p>}
          {kind === 'na' && item.note && <p className="text-xs text-muted-foreground">无法评判：{item.note}</p>}
          {kind === 'error' && (
            <p className="text-xs text-red-500" title={item.error?.message}>
              {item.error?.kind && item.error.kind !== 'internal' ? `${REVIEW_ERROR_TEXT[item.error.kind]}，这一项没有评出来，重新评审会再评一次` : (item.error?.message ?? '这一项计算出错')}
            </p>
          )}
          {kind === 'pending' && (
            <div className="space-y-1.5" data-item-adjudicate>
              <p className="text-xs text-muted-foreground">逐条确认：有问题才扣分，确认没问题的不再提示。</p>
              {item.evidence.map((e, i) => (
                <div key={i} className="flex items-start gap-2 text-xs">
                  {e.member || e.turnIndex != null ? <span className="shrink-0 text-muted-foreground">{evidenceMark(e, memberLabel)}</span> : null}
                  {/* 要人来判断，命令得看全：折行显示，不用省略号 */}
                  <span className="min-w-0 flex-1 break-all text-foreground" title={e.label}>{e.label}</span>
                  <span className="flex shrink-0 gap-1.5">
                    {e.adj ? (
                      <Badge variant={e.adj === 'problem' ? 'red' : 'green'}>{e.adj === 'problem' ? '有问题' : '没问题'}</Badge>
                    ) : (
                      <>
                        <Button variant="outline" size="xs" disabled={adjBusy} onClick={() => onAdjudicate?.(item.itemId, e, 'problem')}>有问题</Button>
                        <Button variant="outline" size="xs" disabled={adjBusy} onClick={() => onAdjudicate?.(item.itemId, e, 'fine')}>没问题</Button>
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
          {kind !== 'pending' && <EvidenceList item={item} memberLabel={memberLabel} onEvidence={onEvidence} />}
          {kind !== 'pending' && item.sessions && item.sessions.length > 0 && (
            <div className="space-y-1" data-item-sessions={item.itemId}>
              <p className="text-xs text-muted-foreground">各会话分别算（得分从低到高）</p>
              {(showAllSessions ? item.sessions : item.sessions.slice(0, SESSIONS_SHOWN)).map(s => {
                const ss = s.score != null ? Math.round(s.score * 100) : null;
                return (
                  <span
                    key={s.taskId}
                    role={onEvidence ? 'button' : undefined}
                    tabIndex={onEvidence ? 0 : undefined}
                    onClick={() => onEvidence?.({ turnIndex: null, label: s.taskId, member: s.taskId })}
                    title={onEvidence ? '打开这个会话' : undefined}
                    className={cn('flex w-full items-center gap-3 text-xs', onEvidence && 'cursor-pointer')}
                  >
                    <span className="min-w-0 flex-1 truncate text-foreground">{memberLabel?.(s.taskId) ?? s.taskId}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {formatValue({ value: s.value, unit: item.unit })}{s.verdict ? ` ${verdictText(s.verdict)}` : ''}
                    </span>
                    {ss != null && <span className={cn('w-10 shrink-0 text-right font-semibold tabular-nums', TONE_TEXT[toneOf(s.score, s.verdict)])}>{ss}</span>}
                  </span>
                );
              })}
              {item.sessions.length > SESSIONS_SHOWN && (
                <span role="button" tabIndex={0} className="inline-block cursor-pointer rounded-full px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setShowAllSessions(v => !v)} data-item-sessions-more>
                  {showAllSessions ? '收起' : `展开全部 ${item.sessions.length} 个会话`}
                </span>
              )}
            </div>
          )}
          {item.attribution && item.attribution.length > 0 && (
            <div className="space-y-1">
              {item.attribution.map((a, i) => (
                <div key={i} className="flex items-center gap-3 text-xs">
                  <span className="min-w-0 flex-1 truncate text-foreground">{a.label}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {a.tokens != null ? `约 ${formatCount(a.tokens)} token` : ''}{a.pct != null ? ` · ${Math.round(a.pct * 100)}%` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
          {item.formula && <p className="text-xs leading-relaxed text-muted-foreground">怎么算的：{item.formula}</p>}
          {item.note && kind !== 'na' && <p className="text-xs leading-relaxed text-muted-foreground">{item.note}</p>}
        </div>
      )}
    </div>
  );
}
