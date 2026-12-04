// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

'use client';

// 子项详情：从右侧滑出的面板。数据块上只看数字，这里才展开解释——这一项看的是什么、
// 证据在哪（点一下跳到对应的会话和轮次）、各会话分别怎样、怎么算的；等你确认的项在这里逐条确认。

import { useState, type ReactNode } from 'react';
import { XIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { Evidence, SubItemResult } from '@/lib/scoring';
import { mainOf } from './ItemTiles';
import {
  TONE_SOFT, TONE_TEXT, evidenceMark, formatCount, formatValue, isDefaulted, plainOf, rowKind, scoreOf, toneOf, verdictText,
} from './score-view';

const EVIDENCE_SHOWN = 6;
/** 会话很多时先只列最低的几个，其余点开再看 */
const SESSIONS_SHOWN = 6;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="text-xs font-semibold tracking-wide text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

export function ItemDrawer({ item, dimName, loss, memberLabel, onEvidence, onAdjudicate, adjBusy, onClose }: {
  item: SubItemResult | null;
  dimName: string;
  /** 这一项让总分少了几分（能精确拆分时才有） */
  loss: number | null;
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={item != null} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent
        side="right"
        showCloseButton={false}
        className="flex max-w-full flex-col gap-0 p-0 sm:max-w-[520px]"
        data-score-item-detail={item?.itemId}
      >
        {item && (
          <ItemDetail
            key={item.itemId}
            item={item} dimName={dimName} loss={loss} memberLabel={memberLabel}
            onEvidence={onEvidence} onAdjudicate={onAdjudicate} adjBusy={adjBusy} onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ItemDetail({ item, dimName, loss, memberLabel, onEvidence, onAdjudicate, adjBusy, onClose }: {
  item: SubItemResult;
  dimName: string;
  loss: number | null;
  memberLabel?: (taskId: string) => string;
  onEvidence?: (e: Evidence) => void;
  onAdjudicate?: (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => void;
  adjBusy?: boolean;
  onClose: () => void;
}) {
  const [showAllEvidence, setShowAllEvidence] = useState(false);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const kind = rowKind(item);
  const score = scoreOf(item);
  const main = mainOf(item);
  const tone: Tone2 = kind === 'pending' || kind === 'unreviewed' ? 'warn' : main.tone;
  const plain = plainOf(item.itemId);
  const value = formatValue(item);
  const showLoss = loss != null && loss >= 0.5;
  const chips = showAllEvidence ? item.evidence : item.evidence.slice(0, EVIDENCE_SHOWN);
  const jump = (e: Evidence) => {
    onEvidence?.(e);
    onClose();
  };

  const chip = (e: Evidence, i: number) => {
    const jumpable = e.member != null || e.turnIndex != null;
    const cls = 'inline-flex max-w-full items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-accent';
    const inner: ReactNode = (
      <>
        {jumpable && <span className="shrink-0 text-muted-foreground">{evidenceMark(e, memberLabel)}</span>}
        <span className="truncate text-muted-foreground">{e.label}</span>
      </>
    );
    if (onEvidence && jumpable) {
      return (
        <span key={i} role="button" tabIndex={0} className={cn(cls, 'cursor-pointer')} onClick={() => jump(e)}
          title={`${e.label}（点击跳到 ${evidenceMark(e, memberLabel)}）`}>
          {inner}
        </span>
      );
    }
    return <span key={i} className={cls} title={e.label}>{inner}</span>;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-score-item-body>
      <header className="flex items-start gap-3 border-b border-foreground/[0.06] p-5 pb-4">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-muted-foreground">{dimName}</p>
          <DialogTitle className="mt-1 text-xl font-semibold leading-tight tracking-tight text-foreground">{item.label}</DialogTitle>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          data-score-item-close
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <XIcon className="size-4" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
        <div className="flex items-end gap-3">
          <span className={cn('text-[44px] font-semibold leading-none tracking-tight tabular-nums', TONE_TEXT[tone])}>{main.text}</span>
          {main.isScore && value && <span className="pb-1 text-[15px] text-muted-foreground">{value}</span>}
          {showLoss && <span className="mb-1 rounded-full bg-red-500/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-red-600 dark:text-red-400">让总分少 {loss!.toFixed(1)} 分</span>}
          {!showLoss && main.isScore && <span className={cn('mb-1 rounded-full px-2 py-0.5 text-xs font-semibold', TONE_SOFT[tone])}>{verdictLabel(score)}</span>}
        </div>

        {plain.what && <p className="text-sm leading-relaxed text-foreground">{plain.what}</p>}
        {plain.fix && score != null && score < 0.85 && (
          <p className="rounded-xl bg-foreground/[0.04] px-3 py-2 text-sm text-foreground">建议：{plain.fix}</p>
        )}
        {kind === 'unreviewed' && <p className="text-sm text-muted-foreground">运行评审后这一项会出分。</p>}
        {kind === 'na' && item.note && <p className="text-sm text-muted-foreground">无法评判：{item.note}</p>}
        {kind === 'error' && <p className="text-sm text-red-500">{item.error?.message ?? '这一项计算出错'}</p>}

        {kind === 'pending' && (
          <Section title="逐条确认（有问题才扣分）">
            <div className="space-y-1.5" data-item-adjudicate>
              {item.evidence.map((e, i) => (
                <div key={i} className="flex items-center gap-2 rounded-xl bg-muted/60 px-3 py-2 text-[13px]">
                  {e.member || e.turnIndex != null ? <span className="shrink-0 text-xs text-muted-foreground">{evidenceMark(e, memberLabel)}</span> : null}
                  <span className="min-w-0 flex-1 truncate text-foreground" title={e.label}>{e.label}</span>
                  {e.adj ? (
                    <Badge variant={e.adj === 'problem' ? 'red' : 'green'}>{e.adj === 'problem' ? '有问题' : '没问题'}</Badge>
                  ) : (
                    <>
                      <Button variant="outline" size="xs" disabled={adjBusy} onClick={() => onAdjudicate?.(item.itemId, e, 'problem')}>有问题</Button>
                      <Button variant="outline" size="xs" disabled={adjBusy} onClick={() => onAdjudicate?.(item.itemId, e, 'fine')}>没问题</Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          </Section>
        )}

        {kind !== 'pending' && item.evidence.length > 0 && (
          <Section title="证据">
            <div className="flex flex-wrap gap-1.5">
              {chips.map(chip)}
              {item.evidence.length > EVIDENCE_SHOWN && (
                <span role="button" tabIndex={0} className="cursor-pointer rounded-full px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setShowAllEvidence(v => !v)}>
                  {showAllEvidence ? '收起' : `还有 ${item.evidence.length - EVIDENCE_SHOWN} 条`}
                </span>
              )}
            </div>
          </Section>
        )}

        {item.sessions && item.sessions.length > 0 && (
          <Section title="各会话分别算（得分从低到高）">
            <div className="divide-y divide-foreground/[0.06]" data-item-sessions={item.itemId}>
              {(showAllSessions ? item.sessions : item.sessions.slice(0, SESSIONS_SHOWN)).map(s => {
                const ss = s.score != null ? Math.round(s.score * 100) : null;
                return (
                  <span
                    key={s.taskId}
                    role={onEvidence ? 'button' : undefined}
                    tabIndex={onEvidence ? 0 : undefined}
                    onClick={() => onEvidence?.({ turnIndex: null, label: s.taskId, member: s.taskId })}
                    title={onEvidence ? '打开这个会话' : undefined}
                    className={cn('flex w-full items-center gap-3 py-2 text-[13px]', onEvidence && 'cursor-pointer')}
                  >
                    <span className="min-w-0 flex-1 truncate text-foreground">{memberLabel?.(s.taskId) ?? s.taskId}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {formatValue({ value: s.value, unit: item.unit })}{s.verdict ? ` ${verdictText(s.verdict)}` : ''}
                    </span>
                    {ss != null && <span className={cn('w-10 shrink-0 text-right font-semibold tabular-nums', TONE_TEXT[toneOf(s.score, s.verdict)])}>{ss}</span>}
                  </span>
                );
              })}
            </div>
            {item.sessions.length > SESSIONS_SHOWN && (
              <span role="button" tabIndex={0} className="inline-block cursor-pointer rounded-full px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                onClick={() => setShowAllSessions(v => !v)} data-item-sessions-more>
                {showAllSessions ? '收起' : `展开全部 ${item.sessions.length} 个会话`}
              </span>
            )}
          </Section>
        )}

        {item.attribution && item.attribution.length > 0 && (
          <Section title="用量去向">
            {item.attribution.map((a, i) => (
              <div key={i} className="flex items-center gap-3 text-[13px]">
                <span className="min-w-0 flex-1 truncate text-foreground">{a.label}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {a.tokens != null ? `约 ${formatCount(a.tokens)} token` : ''}{a.pct != null ? ` · ${Math.round(a.pct * 100)}%` : ''}
                </span>
              </div>
            ))}
          </Section>
        )}

        {item.formula && <Section title="怎么算的"><p className="text-[13px] leading-relaxed text-muted-foreground">{item.formula}</p></Section>}
        {item.note && kind !== 'na' && <Section title="备注"><p className="text-[13px] leading-relaxed text-muted-foreground">{item.note}</p></Section>}
        {isDefaulted(item) && <p className="text-xs text-muted-foreground">这一分是默认分，不算评出来的失分。</p>}
      </div>
    </div>
  );
}

type Tone2 = ReturnType<typeof mainOf>['tone'];

function verdictLabel(score: number | null): string {
  if (score == null) return '';
  if (score >= 0.85) return '达标';
  if (score >= 0.6) return '注意';
  return '有问题';
}
