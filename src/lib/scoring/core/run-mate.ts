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
import { scorecardStore, type ScorecardStore } from './store';
import type { Scorecard } from './types';

export interface RunMateReviewOptions {
  store?: ScorecardStore;
  onProgress?: (p: OrchestrateProgress) => void;
  /** 同时评审的维度数，默认 3 */
  concurrency?: number;
  /** 测试注入：材料根目录 */
  rootDir?: string;
  /** 单会话 run：同一个 taskId 有两行（捕获 / 原生）时限定评哪一行 */
  framework?: string;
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

export async function runScorecardWithMate(
  runId: string,
  prisma: PrismaClient,
  tool: MateAgentTool,
  options: RunMateReviewOptions = {},
): Promise<RunMateReviewResult> {
  const registry = await loadRegistry();
  const assembled = await assembleRunInput(runId, prisma, undefined, options.framework);
  if ('reason' in assembled) return { card: null, reason: assembled.reason, failures: {} };
  const { input: run } = assembled;

  // 规则层是确定性的：盘上有现行口径的规则卡就直接用（评审失败时盘上的卡原样不动）
  const store = options.store ?? scorecardStore();
  const cached = await store.get({ kind: 'run', id: runId });
  const reusable = cached && cached.meta?.scorerVersion === SCORER_VERSION && cached.status !== 'aborted' && !cached.review
    && (options.framework == null || cached.meta?.framework == null || cached.meta?.framework === options.framework);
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
    const card: Scorecard = mergeMateCard(rule.card, reviewed.parsed, registry.defs, {}, { reviewer: 'mate', tool, completedAt, durationMs: reviewed.totalMs });
    // Mate 给的证据：session 是材料里的子目录名 → 换回会话；没写 = 发起会话
    card.dimensions = card.dimensions.map(d => ({
      ...d,
      items: d.items.map(item => (item.evidence?.length ?? 0) === 0 ? item : {
        ...item,
        evidence: item.evidence.map(e => ({ ...e, member: e.member ? dirOf.get(e.member) ?? e.member : run.rootTaskId })),
      }),
    }));
    card.meta = { ...card.meta, semanticUsed: true, scorerVersion: SCORER_VERSION, rootTaskId: run.rootTaskId, sessionCount: run.sessions.length, framework: run.sessions[0].framework };
    await store.put(card);
    return { card, reason: null, failures: reviewed.failures };
  } finally {
    // rootDir 本次自建（未注入）时清理，与会话数无关：单会话（solo）评审同样由
    // exportMaterial 建出 run-<id>-<ts>/<safeId(taskId)>/ 两层目录，不删会逐步累积
    if (!options.rootDir) await fs.rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
