// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// Run 评分卡：一个 run 一张卡（只有一个会话的 run 也是它）。这里只做页面的编排——
// 取卡 / 重算 / 评审 / 人工复核 / 基线 / 评分配置，版式走评分卡骨架（scorecard/ScorecardView）。
// 评分口径在 lib/scoring，不在页面上。

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangleIcon, FlaskConicalIcon, LoaderIcon, RefreshCwIcon, SettingsIcon, ShareIcon, TargetIcon, Loader2Icon } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { notifyError } from '@/components/NoticeHud';
import { BAY_NAME } from '@/lib/branding';
import { isSoloRunId, soloTaskIdOf } from '@/lib/run/identity';
import { useRunDataEpoch } from '@/lib/run/data-epoch';
import { useRunHostCaps } from '@/lib/run/host-caps';
import { loadProviderConfig } from '@/lib/ai-provider-config';
import type { Evidence, Scorecard } from '@/lib/scoring/definitions';
import { BUILTIN_DIMENSIONS } from '@/lib/scoring/definitions';
import { ScoringCriteria } from '@/components/scoring/ScoringCriteria';
import { UserDimensionManager } from '@/components/scoring/UserDimensionManager';
import { ProfileManager } from '@/components/scoring/ProfileManager';
import { BenchReportDialog } from '@/components/scoring/BenchReportDialog';
import { HudChip, ScorecardView, type ScorecardState } from '@/components/scoring/scorecard/ScorecardView';
import { ReviewProgressCard } from '@/components/scoring/scorecard/ReviewProgress';
import { ReviewerActions } from '@/components/scoring/scorecard/ReviewerActions';
import { useReviewRun } from '@/components/scoring/scorecard/useReviewRun';

type CardState = 'ok' | 'none' | 'error';

/** Mate Agent 要评的维度数（有 LLM 子项的维度），进度条的总数 */
const MATE_DIM_TOTAL = BUILTIN_DIMENSIONS.filter(def => def.items.some(i => i.scorerKind === 'llm')).length;

/** 总分算式的一句话说明：权重从维度定义现算，不手抄 */
function formula(): string {
  return `总分 = 否决（D1 判为未完成 → 总分 0，其他维度照常评供诊断）→ 加权（${BUILTIN_DIMENSIONS
    .filter(def => (def.weightInTotal ?? 0) > 0)
    .map(def => `${def.id} ${def.name} ${Math.round(def.weightInTotal! * 100)}%`)
    .join(' · ')}）× 覆盖度折扣。`;
}

interface Snapshot {
  /** 取数时的数据纪元：与当前纪元不符即视为过期（显示加载态） */
  epoch: number;
  state: CardState;
  card: Scorecard | null;
}

export function RunScorecard({ runId, members, onEvidence, actions }: {
  runId: string;
  /** run 的会话清单（证据芯片、逐会话结果用它们的名字） */
  members: Array<{ taskId: string; displayName: string }>;
  /** 证据去哪由宿主决定：跳到来源会话的那一轮 */
  onEvidence: (e: Evidence) => void;
  /** 宿主的动作（导出评分 JSON），挂在吸顶工具条尾部 */
  actions?: ReactNode;
}) {
  const { offline } = useRunHostCaps();
  const dataEpoch = useRunDataEpoch();
  const cardUrl = `/api/observe/run/${encodeURIComponent(runId)}/scorecard`;
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [recomputing, setRecomputing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [showUserDefs, setShowUserDefs] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [showBenchReport, setShowBenchReport] = useState(false);
  const [adjBusy, setAdjBusy] = useState(false);
  /** 设为基线 / 上传进行中（与评审互斥） */
  const [busy, setBusy] = useState(false);
  const [reportConfirm, setReportConfirm] = useState<{ latest: { totalScore?: number | null; completedAt?: string } } | null>(null);
  // 换 run（App Router 同位复用不重挂载）后旧请求的晚到响应不覆盖新卡
  const tokenRef = useRef(0);
  const tokenFirstRef = useRef(true);
  useEffect(() => {
    if (tokenFirstRef.current) { tokenFirstRef.current = false; return; }
    tokenRef.current++;
  }, [runId]);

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
    const token = tokenRef.current;
    try {
      const res = await fetch(cardUrl, { method: 'POST' });
      const data = (await res.json().catch(() => null)) as { scorecard: Scorecard | null; error?: string } | null;
      if (!res.ok) {
        notifyError('重算失败', String(data?.error ?? res.status));
        return;
      }
      if (token !== tokenRef.current) return;
      setSnap({ epoch: dataEpoch, state: data?.scorecard ? 'ok' : 'none', card: data?.scorecard ?? null });
    } catch {
      notifyError('重算失败', 'Network error');
    } finally {
      setRecomputing(false);
    }
  }

  // 评审（Mate Agent / LLM）：入口、进度流读取与骨架共用；这里只定端点与结果怎么落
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
  const reviewing = review.run != null;
  const locked = recomputing || reviewing || busy;

  /** 疑似点人工复核：确认一条（problem=有问题扣分 / fine=没问题出池），服务端返回重聚合后的整卡 */
  async function adjudicate(itemId: string, e: Evidence, confirmed: 'problem' | 'fine') {
    setAdjBusy(true);
    try {
      const res = await fetch(`${cardUrl}/adjudicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId, member: e.member ?? null, turnIndex: e.turnIndex, label: e.label, confirmed }),
      });
      const data = await res.json();
      if (!res.ok || !data?.framework) { setNotice(data.error ?? `HTTP ${res.status}`); return; }
      setSnap({ epoch: dataEpoch, state: 'ok', card: data as Scorecard });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'network error');
    } finally {
      setAdjBusy(false);
    }
  }

  /** 把这个 run 设为其任务类型的基线样例 */
  async function setBaseline() {
    setBusy(true);
    try {
      const res = await fetch(`${cardUrl}/baseline`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) { setNotice(data.error ?? `HTTP ${res.status}`); return; }
      setNotice(`已设为 ${data.taskType} 类基线「${data.label}」（${data.metricsCount} 项度量）。重算后 D4/D5 按它评比值。`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'network error');
    } finally {
      setBusy(false);
    }
  }

  // 评分上传（单会话的 run）：把评分卡快照写到数据湖的实验记录里；已有快照时先确认
  const soloTaskId = isSoloRunId(runId) ? soloTaskIdOf(runId) : null;
  const lakeNotes = useCallback((body?: Record<string, unknown>): Promise<Response> =>
    fetch('/api/ingest/lake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'lake-notes', sid: soloTaskId, ...(body ?? {}) }),
    }), [soloTaskId]);
  const uploadToLake = useCallback(async () => {
    setBusy(true);
    try {
      const res = await lakeNotes({ kind: 'scorecard' });
      const data = await res.json() as { error?: string; records?: unknown[] };
      if (!res.ok) {
        setNotice(`上传 ${BAY_NAME} 失败：${data.error ?? `HTTP ${res.status}`}——本地评分卡不受影响，稍后重试即可。`);
        return;
      }
      const latest = (data.records ?? []).filter((r): r is { type: string; totalScore?: number | null } =>
        typeof r === 'object' && r !== null && (r as { type?: string }).type === 'scorecard').pop();
      setNotice(`已上传 ${BAY_NAME}：评分卡快照已覆盖${latest?.totalScore != null ? `（总分 ${Math.round(latest.totalScore * 100)}）` : ''}。`);
    } catch (e) {
      setNotice(`上传 ${BAY_NAME} 失败：${e instanceof Error ? e.message : 'network error'}——本地评分卡不受影响，稍后重试即可。`);
    } finally {
      setBusy(false);
    }
  }, [lakeNotes]);
  const reportToLake = useCallback(async () => {
    setNotice(null);
    setBusy(true);
    try {
      const res = await lakeNotes();
      const data = await res.json() as { error?: string; records?: Array<{ type?: string; totalScore?: number | null; completedAt?: string }> };
      if (!res.ok) {
        setNotice(`上传 ${BAY_NAME} 失败：${data.error ?? `HTTP ${res.status}`}`);
        return;
      }
      const snaps = (data.records ?? []).filter(r => r.type === 'scorecard');
      if (snaps.length > 0) { setReportConfirm({ latest: snaps[snaps.length - 1] }); return; }
      await uploadToLake();
    } catch (e) {
      setNotice(`上传 ${BAY_NAME} 失败：${e instanceof Error ? e.message : 'network error'}`);
    } finally {
      setBusy(false);
    }
  }, [lakeNotes, uploadToLake]);

  if (fresh && snap.state === 'none') return null;

  const rootTaskId = card?.meta?.rootTaskId;
  const memberLabel = (taskId: string): string => {
    if (taskId === rootTaskId && members.length > 1) return '发起会话';
    return members.find(m => m.taskId === taskId)?.displayName ?? taskId;
  };
  const reviewingLlm = review.run?.reviewer === 'llm';
  const fetchFailed = fresh && snap.state === 'error';
  const viewState: ScorecardState = reviewError || fetchFailed ? 'error' : reviewingLlm || !fresh ? 'loading' : 'ok';
  const viewError = reviewError ?? (fetchFailed ? '评分卡取不到' : null);
  const completed = card?.status === 'completed';

  const toolbarActions = (
    <>
      <ReviewerActions review={review} disabled={recomputing || busy} />
      <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => void recompute()} disabled={locked} title="按现行口径重算规则部分（零 LLM）；评审运行中不可用">
        {recomputing ? <Loader2Icon className="size-3.5 animate-spin" /> : <RefreshCwIcon className="size-3.5" />}
        重算
      </Button>
      {completed && card.taskType === 'operator' && (
        <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => setShowBenchReport(true)} disabled={locked} title="填入排行榜总分（百分制），D3「基准测试评分」按它折算 0-10；未填默认 80 持平档">
          <FlaskConicalIcon className="size-3.5" />
          基准测试填报
        </Button>
      )}
      {completed && soloTaskId && (
        <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => void reportToLake()} disabled={locked} title={`把当前评分卡快照上传到 ${BAY_NAME} 的实验记录；本地卡不动；已有快照时覆盖（先确认）`}>
          {busy ? <LoaderIcon className="size-3.5 animate-spin" /> : <ShareIcon className="size-3.5" />}
          评分上传
        </Button>
      )}
      {completed && card.taskType !== 'unknown' && (
        <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => void setBaseline()} disabled={locked} title="把这个 run 的度量设为它的任务类型的基线；重算后 D4/D5 按它评比值">
          <TargetIcon className="size-3.5" />
          设为基线
        </Button>
      )}
      <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => setShowProfile(true)} disabled={locked} title="评分配置：维度开关、子项权重与自定义维度">
        <SettingsIcon className="size-3.5" />
        评分配置
      </Button>
    </>
  );

  return (
    <div data-run-scorecard={viewState}>
      <ScorecardView
        // 离线档案里只有卡：评审、重算、基线、配置这些要服务端的动作不出现，导出照常
        toolbar={{
          leading: <span className="text-sm font-medium" data-run-score-title>Run 评分</span>,
          actions: offline ? undefined : toolbarActions,
          trailing: actions,
        }}
        state={viewState}
        loadingText="正在计算评分（确定性层，零 LLM）..."
        error={viewError}
        errorActions={(
          <Button variant="outline" size="sm" onClick={() => { if (reviewError) setReviewError(null); else void read().then(got => setSnap({ ...got, epoch: dataEpoch })); }}>
            {reviewError ? '返回评分卡' : '重试'}
          </Button>
        )}
        notice={notice}
        progress={review.run && <ReviewProgressCard run={review.run} />}
        card={card}
        showProfile
        aborted={card?.status === 'aborted' && (
          <Card size="sm">
            <CardContent className="pt-4 pb-4">
              <div className="rounded border border-orange-500/40 bg-orange-500/10 px-3 py-2 flex items-start gap-2">
                <AlertTriangleIcon className="size-4 text-orange-500 shrink-0 mt-0.5" />
                <div className="text-xs space-y-0.5">
                  <p className="font-medium text-orange-600 dark:text-orange-400">评价中止：发起会话被截断</p>
                  <p className="text-muted-foreground">截断的轨迹评不出完成度，整卡不评、不进基线语料。</p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}
        subjectChips={card?.context && (
          <>
            <HudChip title={`${card.meta?.sessionCount ?? 1} 个会话合计，不参与评分`}>轮次 <b className="text-foreground font-mono font-medium">{card.context.turns}</b></HudChip>
            <HudChip title="全部会话合计，不参与评分">Token <b className="text-foreground font-mono font-medium">{card.context.totalTokens.toLocaleString()}</b></HudChip>
          </>
        )}
        evidenceTaskId={rootTaskId ?? runId}
        memberLabel={memberLabel}
        onEvidence={e => onEvidence(e.member ? e : { ...e, member: rootTaskId ?? runId })}
        onAdjudicate={(iid, e, c) => void adjudicate(iid, e, c)}
        adjBusy={adjBusy}
        criteria={(
          <>
            <p className="text-[11px] text-muted-foreground">
              确定性子项零 LLM、可复算；语义子项由「LLM / Mate Agent 评审」激活；基准测试评分按用户填报折算（未填默认 80）。
              评分模板由「评分配置」管理，跨模板总分不可直接比；评分卡随时可重算。
            </p>
            <ScoringCriteria definitions={BUILTIN_DIMENSIONS} formula={formula()} profilesUrl="/api/observe/scoring/profiles" />
          </>
        )}
      />
      <UserDimensionManager open={showUserDefs} onOpenChange={setShowUserDefs} onChanged={() => { if (!locked) void recompute(); }} taskId={rootTaskId} />
      <ProfileManager open={showProfile} onOpenChange={setShowProfile} onChanged={() => { if (!locked) void recompute(); }} onOpenD7={() => { setShowProfile(false); setShowUserDefs(true); }} />
      <Dialog open={reportConfirm != null} onOpenChange={o => { if (!o) setReportConfirm(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>评分上传确认</DialogTitle>
            <DialogDescription>
              {BAY_NAME} 上已有这个会话的评分卡快照
              {reportConfirm?.latest?.totalScore != null ? `（总分 ${Math.round(reportConfirm.latest.totalScore * 100)}${reportConfirm.latest.completedAt ? `，评于 ${reportConfirm.latest.completedAt.slice(0, 16).replace('T', ' ')}` : ''}）` : ''}。确认用当前快照覆盖？旧快照只留在 git 提交历史里，记录中不再保留。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => setReportConfirm(null)}>取消</Button>
            <Button size="sm" onClick={() => { setReportConfirm(null); void uploadToLake(); }}>确认上传</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <BenchReportDialog open={showBenchReport} onOpenChange={setShowBenchReport} runId={runId} onSaved={() => {
        // 填报是读时覆盖：GET 刷新即生效，不整卡重算（不动评审卡）；未跑评审时提醒
        void read().then(got => {
          setSnap({ ...got, epoch: dataEpoch });
          if (got.card && !got.card.review) {
            setNotice('基准测试填报已保存（立即生效）。当前卡尚未跑 LLM / Mate Agent 评审——语义子项还没有分，建议跑一次评审。');
          }
        });
      }} />
    </div>
  );
}
