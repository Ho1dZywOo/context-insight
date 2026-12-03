// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

'use client';

// run 评分卡：run 的主控会话当一个会话来评，版式与会话卡同一个骨架（scorecard/ScorecardView）。
// 这里只做 run 这个对象自己的事——取数走 run 级端点、评审走 run 级端点、证据按归属
// 切到对应会话、六维细则公示 run 的定义。评分口径在 lib/scoring/run，不在页面上。

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Loader2Icon, RefreshCwIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { notifyError } from '@/components/NoticeHud';
import type { Scorecard } from '@/lib/scoring/definitions';
import { RUN_DIMENSIONS } from '@/lib/scoring/definitions';
import { useRunDataEpoch } from '@/lib/run/data-epoch';
import { useRunHostCaps } from '@/lib/run/host-caps';
import { loadProviderConfig } from '@/lib/ai-provider-config';
import { ScoringCriteria } from '@/components/scoring/ScoringCriteria';
import { HudChip, ScorecardView, type ScorecardState } from '@/components/scoring/scorecard/ScorecardView';
import { ReviewProgressCard } from '@/components/scoring/scorecard/ReviewProgress';
import { ReviewerActions } from '@/components/scoring/scorecard/ReviewerActions';
import { useReviewRun } from '@/components/scoring/scorecard/useReviewRun';

type CardState = 'ok' | 'none' | 'error';

/** Mate Agent 要评的维度数（有 LLM 子项的维度），进度条的总数 */
const MATE_DIM_TOTAL = RUN_DIMENSIONS.filter(def => def.items.some(i => i.scorerKind === 'llm')).length;
/** run 卡 Mate 每维实测均值（主控会话材料比单个会话大）：进度估算用 */
const MATE_PER_DIM_MS = 140_000;

interface Snapshot {
  /** 取数时的数据纪元：与当前纪元不符即视为过期（显示加载态） */
  epoch: number;
  state: CardState;
  card: Scorecard | null;
}

/** 总分算式的一句话说明：权重从 run 六维的定义现算，不手抄 */
function runFormula(): string {
  return `总分 = 否决（主控最后读到的运行状态有未通过或未执行的任务 → 总分 0，其他维度照常评供诊断）→ 加权（${RUN_DIMENSIONS.map(def => `${def.id} ${def.name} ${Math.round((def.weightInTotal ?? 0) * 100)}%`).join(' · ')}）× 覆盖度折扣。`;
}

export function RunScorecard({ runId, onSelectMember, actions }: {
  runId: string;
  onSelectMember: (taskId: string) => void;
  /** 宿主的动作（导出评分 JSON），挂在吸顶工具条尾部 */
  actions?: ReactNode;
}) {
  const { offline } = useRunHostCaps();
  const dataEpoch = useRunDataEpoch();
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [recomputing, setRecomputing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** 评审失败的原因：非空时骨架显示「评分失败」 */
  const [reviewError, setReviewError] = useState<string | null>(null);

  const cardUrl = `/api/observe/run/${encodeURIComponent(runId)}/run-scorecard`;

  const read = useCallback(async (): Promise<Omit<Snapshot, 'epoch'>> => {
    try {
      const res = await fetch(cardUrl);
      if (!res.ok) return { state: 'error', card: null };
      const data = (await res.json()) as { scorecard: Scorecard | null; reason: string | null };
      return { state: data.scorecard ? 'ok' : 'none', card: data.scorecard };
    } catch {
      return { state: 'error', card: null };
    }
  }, [cardUrl]);

  // 纪元变化 → 重取；取数期间的旧快照按过期处理（显示加载态）
  useEffect(() => {
    let cancelled = false;
    void read().then(got => { if (!cancelled) setSnap({ ...got, epoch: dataEpoch }); });
    return () => { cancelled = true; };
  }, [read, dataEpoch]);

  const fresh = snap != null && snap.epoch === dataEpoch;
  const card = fresh ? snap.card : null;

  async function recompute() {
    if (recomputing) return;
    setRecomputing(true);
    try {
      const res = await fetch(cardUrl, { method: 'POST' });
      if (!res.ok) {
        notifyError('重算失败', String((await res.json().catch(() => null))?.error ?? res.status));
        return;
      }
      const data = (await res.json()) as { scorecard: Scorecard | null };
      setSnap({ epoch: dataEpoch, state: data.scorecard ? 'ok' : 'none', card: data.scorecard });
    } catch {
      notifyError('重算失败', 'Network error');
    } finally {
      setRecomputing(false);
    }
  }

  // 评审（Mate Agent / LLM）：入口、进度流读取与骨架共用；这里只定 run 级端点与结果怎么落
  const review = useReviewRun(
    {
      mateUrl: `${cardUrl}/mate-agent`,
      llmUrl: `${cardUrl}/semantic`,
      llmBody: () => {
        const cfg = loadProviderConfig();
        return cfg?.apiKey && cfg.baseUrl && cfg.model
          ? { provider: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model } }
          : null;
      },
      mateTotal: MATE_DIM_TOTAL,
      perDimMs: MATE_PER_DIM_MS,
    },
    {
      onStart: () => { setNotice(null); setReviewError(null); },
      onDone: (got, failureNote) => {
        setSnap({ epoch: dataEpoch, state: 'ok', card: got });
        if (failureNote) setNotice(`Mate Agent 部分维度失败，对应子项按规则层/无法评判回退：${failureNote}`);
      },
      onError: setReviewError,
      onNotice: setNotice,
    },
  );

  // 离线档案不带 run 卡；run 级评分不适用（没有主控会话、成员不足两个）时这一层不出卡，总览只剩成员卡墙
  if (offline || (fresh && snap.state === 'none')) return null;

  const reviewingLlm = review.run?.reviewer === 'llm';
  const fetchFailed = fresh && snap.state === 'error';
  const viewState: ScorecardState = reviewError || fetchFailed ? 'error' : reviewingLlm || !fresh ? 'loading' : 'ok';
  const viewError = reviewError ?? (fetchFailed ? 'run 评分取不到' : null);
  const orchestratorTaskId = card?.meta?.orchestratorTaskId;
  const toolbarActions = offline ? undefined : (
    <>
      <ReviewerActions review={review} disabled={recomputing} />
      <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => void recompute()} disabled={recomputing || review.run != null} title="按主控会话与成员会话重算规则部分（零 LLM）：源数据更新后评分卡是陈旧缓存时用它刷新；评审运行中不可用">
        {recomputing ? <Loader2Icon className="size-3.5 animate-spin" /> : <RefreshCwIcon className="size-3.5" />}
        重算
      </Button>
    </>
  );

  return (
    <div data-run-scorecard={viewState}>
      <ScorecardView
        toolbar={{ leading: <span className="text-sm font-medium" data-run-score-title>Run 评分</span>, actions: toolbarActions, trailing: actions }}
        state={viewState}
        loadingText="正在计算 run 评分（确定性层，零 LLM）..."
        error={viewError}
        errorActions={!offline && (
          <Button variant="outline" size="sm" onClick={() => { if (reviewError) setReviewError(null); else void read().then(got => setSnap({ ...got, epoch: dataEpoch })); }}>
            {reviewError ? '返回评分卡' : '重试'}
          </Button>
        )}
        notice={notice}
        progress={review.run && <ReviewProgressCard run={review.run} perDimMs={MATE_PER_DIM_MS} />}
        card={card}
        subjectChips={card?.context && (
          <>
            <HudChip title="全 run 合计（主控 + 全部节点会话），不参与评分">轮次 <b className="text-foreground font-mono font-medium">{card.context.turns}</b></HudChip>
            <HudChip title="全 run 合计（主控 + 全部节点会话），不参与评分">Token <b className="text-foreground font-mono font-medium">{card.context.totalTokens.toLocaleString()}</b></HudChip>
          </>
        )}
        evidenceTaskId={runId}
        onEvidence={e => {
          // 成员证据切到该成员；轮次证据属于主控会话，切到主控
          const target = e.member ?? (e.turnIndex != null ? orchestratorTaskId : undefined);
          if (target) onSelectMember(target);
        }}
        criteria={(
          <>
            <p className="text-[11px] text-muted-foreground">
              评分对象是这次运行的主控会话（拉起编排器、派发任务、查询进度、向人汇报的那个会话），用的是和会话卡同一套六维。
              确定性子项零 LLM、可复算；语义子项由「LLM / Mate Agent 评审」激活；LLM 的结论只进分数和披露，不触发否决。评分卡随时可重算。
            </p>
            <ScoringCriteria definitions={RUN_DIMENSIONS} formula={runFormula()} />
          </>
        )}
      />
    </div>
  );
}
