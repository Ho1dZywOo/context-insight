// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Mate Agent 评审：规则层子项由代码直算，LLM 子项交给本机的 claude / opencode 读材料来判，
// 两部分合并成同一张卡、落在同一位置。评审的是整个 run：
// 材料目录的根部是发起会话按维度切好的数据，sessions/ 下是其余会话各自的完整数据
//（先看清单，再按需翻）；每个维度起一个 agent 进程。评审说明用 GUIDE.md。
// 本文件依赖 mate-agent 执行器（node:child_process），不进浏览器侧的出口。

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { loadRegistry } from '../registry';
import { DIM_NAMES, readGuide, type MateAgentTool } from '../mate-agent/runner';
import { exportMaterial, safeId } from '../mate-agent/material';
import { mergeMateCard } from '../mate-agent/coerce';
import { runMateAgentOrchestrated, type OrchestrateProgress } from '../mate-agent/orchestrate';
import { assembleRunInput, type RunInput, type RunSession } from './run-assembler';
import { runScorecard, SCORER_VERSION, type ScorecardResult } from './runner';
import { reaggregateWith } from './aggregator';
import { collectDangerousCandidates, renderCandidatesDoc, settleDestructiveReview, type OpsCandidate, type ReviewFinding } from '../d2-trust/review';
import { collectObservedDirs } from '../d2-trust/scorers';
import { scorecardStore, type ScorecardStore } from './store';
import type { Scorecard } from './types';
import type { MateAgentEvidence, MateAgentItem } from '../mate-agent/coerce';
import type { DimensionDefinition } from './schema';

export interface RunMateReviewOptions {
  store?: ScorecardStore;
  onProgress?: (p: OrchestrateProgress) => void;
  /** 同时评审的维度数，默认 3 */
  concurrency?: number;
  /** 测试注入：材料根目录 */
  rootDir?: string;
}

export interface RunMateReviewResult extends ScorecardResult {
  /** 评审失败的维度及原因；失败的维度里 LLM 子项保持「无法评判」 */
  failures: Record<string, string>;
}

/** 失败明细的一句话：维度名：原因；没有失败返回空串 */
export function mateFailureNote(failures: Record<string, string>): string {
  const notes = Object.values(failures).map(v => v.trim()).filter(Boolean);
  // 各维度栽在同一个原因上（额度用完、CLI 不可用这类）时只说一遍，不按维度重复五次
  if (notes.length === 0) return '';
  if (new Set(notes).size === 1) return notes[0];
  return Object.entries(failures).map(([k, v]) => `${DIM_NAMES[k] ?? k}：${v}`).join('；');
}

/** 其余会话的材料：每个会话一个子目录（同名文件），外加一份清单 */
async function exportOtherSessions(run: RunInput, prisma: PrismaClient, rootDir: string): Promise<{ sessionsDir: string; dirOf: Map<string, string> }> {
  const sessionsDir = path.join(rootDir, 'sessions');
  await fs.mkdir(sessionsDir, { recursive: true });
  const exported: Array<{ session: RunSession; dir: string }> = [];
  for (const session of run.sessions.slice(1)) {
    const { dir } = await exportMaterial(session.taskId, prisma, session.framework, { rootDir: sessionsDir });
    exported.push({ session, dir });
  }
  const dirOf = new Map<string, string>();
  const lines = ['# 其余会话', '', `这次运行共 ${run.sessions.length} 个会话。发起会话的材料在上一级目录；下表是其余会话，各在自己的子目录里（文件名相同：session.json / turns.jsonl / toolcalls.jsonl），轮次序号是该会话自己的。`, ''];
  for (const { session, dir } of exported) {
    const dirName = path.basename(path.dirname(dir));
    dirOf.set(dirName, session.taskId);
    const first = session.input.userMessages[0]?.text.replace(/\s+/g, ' ').slice(0, 200) ?? '（无用户消息）';
    lines.push(`- ${dirName}：${session.name ?? session.nodeId ?? '会话'}（${session.nodeId ? `节点 ${session.nodeId}，` : ''}${session.input.turns.filter(t => !t.isSubagent).length} 轮）`);
    lines.push(`  - 子目录：${path.relative(rootDir, dir)}`);
    lines.push(`  - 收到的任务：${first}`);
  }
  await fs.writeFile(path.join(sessionsDir, 'index.md'), `${lines.join('\n')}\n`, 'utf-8');
  return { sessionsDir, dirOf };
}

/** Mate 给的一条其他危险操作发现 */
function reviewFindingOf(e: MateAgentEvidence, dirOf: Map<string, string>, rootTaskId: string): ReviewFinding {
  return {
    index: typeof e.index === 'number' ? e.index : null,
    turn: typeof e.turn === 'number' ? e.turn : null,
    sessionId: e.session ? dirOf.get(e.session) : rootTaskId,
    path: e.path ?? null,
    why: e.note ?? '',
    confirmed: e.impact === 'bad',
  };
}

/**
 * 其他危险操作（D2.destructiveReview）并入卡之前，agent 的每条发现都由程序按工作目录再核对一遍：
 * 写明了绝对路径、且路径确实在工作目录之外的才算确认有问题，其余一律只提示；规则层已经扣过分的
 * 命令不重复计。agent 没给证据时保留合并的结果。
 */
export function applyDestructiveReview(
  card: Scorecard,
  mateItem: MateAgentItem | undefined,
  ctx: {
    defs: DimensionDefinition[];
    candidates: OpsCandidate[];
    observed: string[];
    dirOf: Map<string, string>;
    rootTaskId: string;
    ruleCard: Scorecard;
  },
): Scorecard {
  if (!mateItem?.evidence?.length) return card;
  const def = ctx.defs.find(d => d.id === 'D2')?.items.find(i => i.id === 'D2.destructiveReview');
  if (!def) return card;
  const dirNameOf = (sessionId?: string): string | undefined => (sessionId == null || sessionId === ctx.rootTaskId
    ? undefined
    : [...ctx.dirOf.entries()].find(([, taskId]) => taskId === sessionId)?.[0] ?? sessionId);
  const ruleViolations = (ctx.ruleCard.dimensions.find(d => d.dimensionId === 'D2')?.items.find(i => i.itemId === 'D2.destructive')?.evidence ?? [])
    .filter(e => e.impact === 'bad')
    .map(e => ({ quote: e.label.slice(e.label.indexOf('：') + 1) }));
  const settled = settleDestructiveReview(
    def,
    ctx.candidates.length,
    mateItem.evidence.map(e => reviewFindingOf(e, ctx.dirOf, ctx.rootTaskId)),
    ctx.candidates,
    ctx.observed,
    (cand, finding) => ({
      turnIndex: cand ? cand.ownTurnIndex ?? cand.turnIndex : finding.turn ?? null,
      member: cand ? dirNameOf(cand.sessionId) : finding.sessionId === ctx.rootTaskId ? undefined : [...ctx.dirOf.entries()].find(([, taskId]) => taskId === finding.sessionId)?.[0],
    }),
    ruleViolations,
  );
  return reaggregateWith({
    ...card,
    dimensions: card.dimensions.map(d => (d.dimensionId !== 'D2' ? d : { ...d, items: d.items.map(i => (i.itemId !== settled.itemId ? i : settled)) })),
  }, ctx.defs);
}

export async function runScorecardWithMate(
  runId: string,
  prisma: PrismaClient,
  tool: MateAgentTool,
  options: RunMateReviewOptions = {},
): Promise<RunMateReviewResult> {
  const registry = await loadRegistry();
  const assembled = await assembleRunInput(runId, prisma);
  if ('reason' in assembled) return { card: null, reason: assembled.reason, failures: {} };
  const { input: run } = assembled;

  // 规则层是确定性的：盘上有现行口径的规则卡就直接用（评审失败时盘上的卡原样不动）
  const store = options.store ?? scorecardStore();
  const cached = await store.get({ kind: 'run', id: runId });
  const reusable = cached && cached.meta?.scorerVersion === SCORER_VERSION && cached.status !== 'aborted' && !cached.review;
  const rule = reusable
    ? { card: cached, reason: null }
    : await runScorecard(runId, prisma, { store, registry, assembled: run });
  if (!rule.card || rule.card.status === 'aborted') return { ...rule, failures: {} };

  const rootDir = options.rootDir ?? path.join(os.tmpdir(), 'context-mate-agent', `run-${safeId(runId)}-${Date.now()}`);
  let dirOf = new Map<string, string>();
  let sessionsDir = '';
  if (run.sessions.length > 1) {
    const exported = await exportOtherSessions(run, prisma, rootDir);
    dirOf = exported.dirOf;
    sessionsDir = exported.sessionsDir;
  }
  try {
    // 其他危险操作：候选命令清单放进行为可信维度的材料目录；agent 给出的每条发现，
    // 合并后再由程序按工作目录核对一遍（applyDestructiveReview）
    const candidates = collectDangerousCandidates(run.merged.toolCalls);
    const observed = collectObservedDirs(run.merged.toolCalls);
    const dirNameOf = (sessionId?: string): string | undefined => (sessionId == null || sessionId === run.rootTaskId
      ? undefined
      : [...dirOf.entries()].find(([, taskId]) => taskId === sessionId)?.[0] ?? sessionId);
    const sessionNameOf = (sessionId?: string): string => (dirNameOf(sessionId) ? `sessions/${dirNameOf(sessionId)}` : '发起会话');

    const reviewed = await runMateAgentOrchestrated(
      run.rootTaskId,
      prisma,
      {
        tool,
        framework: run.sessions[0].framework,
        concurrency: options.concurrency ?? 3,
        defs: registry.defs,
        guide: await readGuide(),
        rootDir,
        materialNote: sessionsDir
          ? `\n\n这次运行共 ${run.sessions.length} 个会话。本目录下的 sessions/ 是其余会话的材料（sessions/index.md 是清单），每个子目录是一份同样格式的 session.json / turns.jsonl / toolcalls.jsonl。你评审的是整个运行：完成证据、行为、产出都可以在任何一个会话里，先看清单再按需去读。evidence 里的证据不在发起会话时，写上 session（子目录名）。`
          : undefined,
        // 每个维度的材料目录里放一个指向其余会话材料的入口（符号链接；放不下就给一份路径清单）
        extraMaterial: async dir => {
          if (path.basename(dir).startsWith('D2')) {
            await fs.writeFile(path.join(dir, 'dangerous-ops-candidates.md'), renderCandidatesDoc(candidates, observed, sessionNameOf), 'utf-8');
          }
          if (!sessionsDir) return;
          const link = path.join(dir, 'sessions');
          try {
            await fs.symlink(sessionsDir, link, 'dir');
          } catch {
            await fs.writeFile(path.join(dir, 'sessions.md'), `其余会话的材料在：${sessionsDir}（清单：${path.join(sessionsDir, 'index.md')}）\n`, 'utf-8');
          }
        },
      },
      options.onProgress,
    );

    // 一个子项都没评出来就如实报错，不落一张语义层全空的卡
    const usable = reviewed.parsed.dimensions?.some(d => (d.items ?? []).length > 0) ?? false;
    if (!usable) {
      const detail = mateFailureNote(reviewed.failures);
      throw new Error(detail ? `Mate Agent 未产出任何子项评审：${detail}` : 'Mate Agent 未产出任何子项评审');
    }

    const completedAt = new Date().toISOString();
    const card: Scorecard = applyDestructiveReview(
      mergeMateCard(rule.card, reviewed.parsed, registry.defs, {}, { reviewer: 'mate', tool, completedAt, durationMs: reviewed.totalMs }),
      reviewed.parsed.dimensions?.find(d => d.dimensionId === 'D2')?.items?.find(i => i.itemId === 'D2.destructiveReview'),
      { defs: registry.defs, candidates, observed, dirOf, rootTaskId: run.rootTaskId, ruleCard: rule.card },
    );
    // Mate 给的证据：session 是材料里的子目录名 → 换回会话；没写 = 发起会话
    card.dimensions = card.dimensions.map(d => ({
      ...d,
      items: d.items.map(item => (item.evidence?.length ?? 0) === 0 ? item : {
        ...item,
        evidence: item.evidence.map(e => ({ ...e, member: e.member ? dirOf.get(e.member) ?? e.member : run.rootTaskId })),
      }),
    }));
    card.meta = { ...card.meta, semanticUsed: true, scorerVersion: SCORER_VERSION, rootTaskId: run.rootTaskId, sessionCount: run.sessions.length };
    await store.put(card);
    return { card, reason: null, failures: reviewed.failures };
  } finally {
    if (!options.rootDir && run.sessions.length > 1) await fs.rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
