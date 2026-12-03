// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.


'use client';

// 评分卡 v2（六维评价体系）：会话卡的页级编排——取卡 / 重算 / 评审 / 基线 /
// 配置入口 + 总分横幅 + 雷达图；维度卡与子项行是通用件（dimension-card.tsx，
// run 六维卡共用），遍历 dimensions 按角色出组件，D7 用户自定义维度自动有完整
// 呈现。三态结论 + 逐项明细（公式/证据 §N 可跳回会话），不出伪精确数字。


import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ArrowLeftIcon, LoaderIcon, AlertTriangleIcon, SettingsIcon, TargetIcon, FlaskConicalIcon, ShareIcon, RefreshCwIcon } from 'lucide-react';
import { sessionViewUrlFor, type ViewUrlFor } from '@/lib/observe/member-url';
import { useRunHostCaps } from '@/lib/run/host-caps';
import { BRAND_NAME, BAY_NAME } from '@/lib/branding';
import { VERSION_DISPLAY } from '@/lib/version';
import { loadProviderConfig } from '@/lib/ai-provider-config';
import type { Evidence, Scorecard } from '@/lib/scoring';
import { BUILTIN_DIMENSIONS } from '@/lib/scoring/definitions';
import { ScoringCriteria } from '@/components/scoring/ScoringCriteria';
import { UserDimensionManager } from '@/components/scoring/UserDimensionManager';
import { ProfileManager } from '@/components/scoring/ProfileManager';
import { BenchReportDialog } from '@/components/scoring/BenchReportDialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScorecardView } from '@/components/scoring/scorecard/ScorecardView';
import { ReviewProgressCard } from '@/components/scoring/scorecard/ReviewProgress';
import { ReviewerActions } from '@/components/scoring/scorecard/ReviewerActions';
import { useReviewRun } from '@/components/scoring/scorecard/useReviewRun';

export function TrajectoryScoring({ taskId, framework, embedded = false, onJumpToTurn, urlFor, toolbar }: {
  taskId: string;
  framework?: string;
  embedded?: boolean;
  onJumpToTurn?: (turnIndex: number) => void;
  urlFor?: ViewUrlFor;
  /** 嵌入态吸顶工具条的两端：leading = 宿主的层级导航（返回 Run 评分 / 成员翻页），trailing = 宿主的动作（导出） */
  toolbar?: { leading?: ReactNode; trailing?: ReactNode };
}) {
  // 宿主能力门控：离线导出档案只读（评审/重算/上报/基线/配置全隐藏）
  const { offline } = useRunHostCaps();
  const buildUrl = urlFor ?? sessionViewUrlFor;
  const [card, setCard] = useState<Scorecard | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | '404' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 确定性层在重算 / 上报 / 设基线（与评审互斥） */
  const [busy, setBusy] = useState<'none' | 'det'>('none');
  // 换会话/换记录类（App Router 同位复用不重挂载）后的旧流守卫：fetchCard 与
  // 评审 done 的 setCard 只对发起时的 taskId/framework 生效——晚到的旧响应
  // 后到者胜，会把 A 会话的卡写进 B 的 Score 页
  const runTokenRef = useRef(0);
  const runTokenFirstRef = useRef(true);
  useEffect(() => {
    if (runTokenFirstRef.current) { runTokenFirstRef.current = false; return; }
    runTokenRef.current++;
  }, [taskId, framework]);
  const [showUserDefs, setShowUserDefs] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [showBenchReport, setShowBenchReport] = useState(false);
  const [reportConfirm, setReportConfirm] = useState<{ latest: { totalScore?: number | null; completedAt?: string } } | null>(null);

  /** force=false 读缓存（首开零等待）；force=true POST 强制重算（重算按钮用） */
  const fetchCard = useCallback(async (force = false): Promise<Scorecard | null> => {
    const token = runTokenRef.current;
    const stale = () => runTokenRef.current !== token;
    setState('loading');
    setBusy('det');
    try {
      const res = force
        ? await fetch(buildUrl('scorecard'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskId, framework }),
          })
        : await fetch(buildUrl(`scorecard?taskId=${encodeURIComponent(taskId)}${framework ? `&framework=${encodeURIComponent(framework)}` : ''}`));
      if (res.status === 404) { if (!stale()) setState('404'); return null; }
      const data = await res.json();
      if (!res.ok) { if (!stale()) { setError(data.error ?? `HTTP ${res.status}`); setState('error'); } return null; }
      if (!data?.framework) { if (!stale()) setState('404'); return null; }   // 空壳/非评分卡载荷：按"还没有卡"处理，不渲染
      if (stale()) return null;   // 旧会话的晚到响应：不覆盖新会话的卡
      setCard(data as Scorecard);
      setState('ok');
      return data as Scorecard;
    } catch (e) {
      if (!stale()) { setError(e instanceof Error ? e.message : 'network error'); setState('error'); }
      return null;
    } finally {
      if (!stale()) setBusy('none');
    }
  }, [taskId, framework, buildUrl]);

  // setState 放微任务：避免 effect 体内同步 setState（仓库既有模式）
  useEffect(() => {
    queueMicrotask(() => { void fetchCard(); });
  }, [fetchCard]);

  // 评审（Mate Agent / LLM）：入口、进度流读取与骨架共用；这里只定端点与结果怎么落
  const review = useReviewRun(
    {
      mateUrl: buildUrl('mate-agent'),
      llmUrl: buildUrl('scorecard/semantic'),
      llmBody: () => {
        // LLM 配置复用 AI 分析设置（localStorage），不另建配置入口
        const cfg = loadProviderConfig();
        return cfg?.apiKey && cfg.baseUrl && cfg.model
          ? { taskId, framework, provider: { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model } }
          : null;
      },
      mateTotal: 5,
    },
    {
      onStart: reviewer => { if (reviewer === 'llm') setState('loading'); },
      onDone: (got, failureNote) => {
        setCard(got);
        setState('ok');
        if (failureNote) setNotice(`Mate Agent 部分维度失败，对应子项按规则层/无法评判回退：${failureNote}`);
      },
      onError: message => { setError(message); setState('error'); },
      onNotice: setNotice,
    },
  );
  // 评审进行中也算 busy：配置 / 上报 / 重算入口一并禁用
  const busyAll = review.run ? review.run.reviewer : busy;

  // 评审运行中（mate/llm 长窗口）配置变更不触发重算：fetchCard 会抢占 busy
  //（运行横幅消失、按钮解禁），评审 done 事件随后用旧 profile 的卡覆盖回来
  // ——配置入口已随 busy 禁用，这里是回调侧的兜底守卫
  const onUserDefsChanged = useCallback(() => { if (busy === 'none') void fetchCard(); }, [busy, fetchCard]);

  /** 疑似点人工复核：确认一条（problem=有问题扣分 / fine=没问题出池），服务端返回重聚合后的整卡 */
  const [adjBusy, setAdjBusy] = useState(false);
  const adjudicate = useCallback(async (itemId: string, e: Evidence, confirmed: 'problem' | 'fine') => {
    setAdjBusy(true);
    try {
      const res = await fetch(buildUrl('scorecard/adjudicate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, framework, itemId, turnIndex: e.turnIndex, label: e.label, confirmed }),
      });
      const data = await res.json();
      if (!res.ok) { setNotice(data.error ?? `HTTP ${res.status}`); return; }
      if (data?.framework) setCard(data as Scorecard);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'network error');
    } finally {
      setAdjBusy(false);
    }
  }, [taskId, framework, buildUrl]);

  // 上报评分卡快照到数据湖（实验记录 notes）：覆盖写——旧 scorecard 记录整类替换
  // 为当前快照（历史仍在 git 提交里），总分算式/模板/评审工具/耗时齐带，不动本地卡。
  // 框架定记录位：-proxy 行报捕获位、原生行报 native 位。库里已有快照时先弹确认
  const lakeNotes = useCallback((body?: Record<string, unknown>): Promise<Response> => {
    const recording = framework?.endsWith('-proxy') ? 'capture' : framework ? 'native' : '';
    return fetch('/api/ingest/lake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'lake-notes', sid: taskId, ...(recording ? { recording } : {}), ...(body ?? {}) }),
    });
  }, [taskId, framework]);

  const doReportToLake = useCallback(async () => {
    setBusy('det');
    try {
      const res = await lakeNotes({ kind: 'scorecard' });
      const data = await res.json() as { error?: string; records?: unknown[] };
      if (!res.ok) {
        // 上传失败不打成整页「评分失败」：评分本身完好，降级为可重试的提示
        setNotice(`上报 ${BAY_NAME} 失败：${data.error ?? `HTTP ${res.status}`}——本地评分卡不受影响，稍后重试上传即可。`);
        return;
      }
      const latest = (data.records ?? []).filter((r): r is { type: string; totalScore?: number | null } =>
        typeof r === 'object' && r !== null && (r as { type?: string }).type === 'scorecard').pop();
      setNotice(`已上报 ${BAY_NAME}：评分卡快照已覆盖${latest?.totalScore != null ? `（总分 ${Math.round(latest.totalScore * 100)}）` : ''}。`);
    } catch (e) {
      setNotice(`上报 ${BAY_NAME} 失败：${e instanceof Error ? e.message : 'network error'}——本地评分卡不受影响，稍后重试上传即可。`);
    } finally {
      setBusy('none');
    }
  }, [lakeNotes]);

  const reportToLake = useCallback(async () => {
    setNotice(null);
    setError(null);
    setBusy('det');
    try {
      const res = await lakeNotes();
      const data = await res.json() as { error?: string; records?: Array<{ type?: string; totalScore?: number | null; completedAt?: string }> };
      if (!res.ok) {
        setNotice(`上报 ${BAY_NAME} 失败：${data.error ?? `HTTP ${res.status}`}——本地评分卡不受影响，稍后重试上传即可。`);
        return;
      }
      const snaps = (data.records ?? []).filter(r => r.type === 'scorecard');
      if (snaps.length > 0) {
        setReportConfirm({ latest: snaps[snaps.length - 1] });
        return;   // 已有快照：先让用户确认
      }
      await doReportToLake();
    } catch (e) {
      setNotice(`上报 ${BAY_NAME} 失败：${e instanceof Error ? e.message : 'network error'}——本地评分卡不受影响，稍后重试上传即可。`);
    } finally {
      setBusy('none');
    }
  }, [lakeNotes, doReportToLake]);
  /** 把本会话设为其任务类型的基线样例（单会话基线：新会话与它比比值） */
  const setBaseline = useCallback(async () => {
    setBusy('det');
    try {
      const res = await fetch(buildUrl('scorecard/baseline'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, framework }),
      });
      const data = await res.json();
      if (!res.ok) { setNotice(data.error ?? `HTTP ${res.status}`); return; }
      setNotice(`已设为 ${data.taskType} 类基线会话「${data.label}」（${data.metricsCount} 项度量）。重算后 D4/D5 按它评比值。`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'network error');
    } finally {
      setBusy('none');
    }
  }, [taskId, framework, buildUrl]);

  // 使用频率排序：评审器+运行（最常用）→ 填报/上报 → 设为基线 → 评分配置（最不常用）
  const actions = offline ? null : (
    <div className="flex items-center gap-1.5">
      <ReviewerActions review={review} />
      {state === 'ok' && card && card.status === 'completed' && card.taskType === 'operator' && (
        <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => setShowBenchReport(true)} disabled={busyAll !== 'none'} title="填入排行榜总分（百分制），D3「基准测试评分」按它折算 0-10；未填默认 80 持平档">
          <FlaskConicalIcon className="size-3.5" />
          基准测试填报
        </Button>
      )}
      {state === 'ok' && card && card.status === 'completed' && (
        <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => void reportToLake()} disabled={busyAll !== 'none'} title={`把当前评分卡快照上传到 ${BAY_NAME} 的实验记录（notes）：总分算式、评分模板、评审工具、评完时间与耗时都随快照带走；本地卡不动；已有快照时覆盖（先确认）`}>
          {busy === 'det' ? <LoaderIcon className="size-3.5 animate-spin" /> : <ShareIcon className="size-3.5" />}
          评分上传
        </Button>
      )}
      {state === 'ok' && card && card.status === 'completed' && card.taskType !== 'unknown' && (
        <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => void setBaseline()} disabled={busyAll !== 'none'} title={`把本会话设为 ${card.taskType} 类任务的基线样例——D4/D5 的新会话与它比比值`}>
          {busy === 'det' ? <LoaderIcon className="size-3.5 animate-spin" /> : <TargetIcon className="size-3.5" />}
          设为基线
        </Button>
      )}
      <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => { void fetchCard(true); }} disabled={busyAll !== 'none'} title="重算确定性层（零 LLM）：源数据更新/自动同步后评分卡是陈旧缓存时用它刷新；评审运行中不可用">
        <RefreshCwIcon className="size-3.5" />
        重算
      </Button>
      <Button variant="outline" size="sm" className="h-7 text-xs gap-1" onClick={() => setShowProfile(true)} disabled={busyAll !== 'none'} title="评分配置 profile：勾选子项 / 双级权重 / 维度内自定义项 / 模板 / 导入导出；D7 自定义维度入口在内；评审运行中暂不可改（改了也不会作用于进行中的评审）">
        <SettingsIcon className="size-3.5" />
        评分配置
      </Button>
    </div>
  );


  const body = (
    <>
      <ScorecardView
        toolbar={embedded ? { leading: toolbar?.leading, actions, trailing: toolbar?.trailing } : null}
        state={state === '404' ? 'not-found' : state}
        loadingText="计算评分卡（确定性层，零 LLM）..."
        error={error}
        errorActions={!offline && <Button variant="outline" size="sm" onClick={() => void fetchCard(true)}>重试</Button>}
        notFound={(
          <div className="text-center py-16 space-y-2">
            <p className="text-sm text-muted-foreground">未找到 session：<span className="font-mono">{taskId}</span></p>
            <Link href="/" className="inline-flex items-center px-3 py-1.5 rounded-md border text-sm font-medium hover:bg-accent/30 transition-colors">返回首页</Link>
          </div>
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
                  <p className="font-medium text-orange-600 dark:text-orange-400">评价中止：session 被截断（stop_reason=max_tokens）</p>
                  <p className="text-muted-foreground">截断的轨迹评不出完成度，整卡不评、不进基线语料。</p>
                </div>
              </div>
            </CardContent>
          </Card>
        )}
        evidenceTaskId={taskId}
        onEvidence={onJumpToTurn ? e => { if (e.turnIndex != null) onJumpToTurn(e.turnIndex); } : undefined}
        onAdjudicate={(iid, e, c) => void adjudicate(iid, e, c)}
        adjBusy={adjBusy}
        criteria={(
          <>
            <p className="text-[11px] text-muted-foreground">
              确定性子项零 LLM、可复算；语义子项由「LLM / Mate Agent 评审」激活；基准测试评分按用户填报折算（未填默认 80）。
              评分模板由「评分配置」管理，跨模板总分不可直接比；评分卡随时可重算。
            </p>
            <ScoringCriteria
              definitions={BUILTIN_DIMENSIONS}
              formula="总分 = 否决（D1 未完成 → 总分 0，其他维度照常评供诊断）→ 加权（D2 行为可信 15% · D3 质量 35% · D4 效率 15% · D5 冗余度 15% · D6 自主性 20%）× 覆盖度折扣。"
              profilesUrl="/api/observe/scoring/profiles"
            />
          </>
        )}
      />
      <UserDimensionManager open={showUserDefs} onOpenChange={setShowUserDefs} onChanged={onUserDefsChanged} taskId={taskId} />
      <ProfileManager open={showProfile} onOpenChange={setShowProfile} onChanged={() => { if (busyAll === 'none') void fetchCard(true); }} onOpenD7={() => setShowUserDefs(true)} />
      <Dialog open={reportConfirm != null} onOpenChange={o => { if (!o) setReportConfirm(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>评分上传确认</DialogTitle>
            <DialogDescription>
              {BAY_NAME} 上已有本会话的评分卡快照
              {reportConfirm?.latest?.totalScore != null ? `（总分 ${Math.round(reportConfirm.latest.totalScore * 100)}${reportConfirm.latest.completedAt ? `，评于 ${reportConfirm.latest.completedAt.slice(0, 16).replace('T', ' ')}` : ''}）` : ''}。确认用当前快照覆盖？旧快照只留在 git 提交历史里，记录中不再保留。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="outline" onClick={() => setReportConfirm(null)}>取消</Button>
            <Button size="sm" onClick={() => { setReportConfirm(null); void doReportToLake(); }}>确认上传</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <BenchReportDialog open={showBenchReport} onOpenChange={setShowBenchReport} taskId={taskId} framework={framework} urlFor={urlFor} onSaved={() => {
        // 填报是读时覆盖：GET 刷新即生效，不整卡重算（不动评审卡）；未跑评审时提醒
        void fetchCard().then(c => {
          if (c && !c.review) {
            setNotice('基准测试填报已保存（立即生效）。当前卡尚未跑 LLM / Mate Agent 评审——语义子项还没有分，建议跑一次评审。');
          }
        });
      }} />
    </>
  );


  if (embedded) {
    return body;
  }

  return (
    <div className="@container flex flex-col min-h-screen bg-background">
      <div className="shrink-0 border-b px-4 py-3">
        <div className="flex items-center gap-3 flex-wrap">
          <Link
            href={`/run/solo:${encodeURIComponent(taskId)}`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-sm font-medium text-muted-foreground hover:bg-accent/30 transition-colors"
          >
            <ArrowLeftIcon className="size-4" />
            返回 Run
          </Link>
          <div className="flex items-center gap-1.5">
            <span className="text-2xl font-bold tracking-tight text-foreground">{BRAND_NAME}</span>
            <span className="text-xs text-muted-foreground">{VERSION_DISPLAY}</span>
          </div>
          <h1 className="text-xl font-bold truncate">轨迹评分：{taskId}</h1>
          <div className="ml-auto">{actions}</div>
        </div>
      </div>

      <main className="flex-1 overflow-auto px-4 py-4 max-w-6xl w-full mx-auto">
        {body}
      </main>
    </div>
  );
}
