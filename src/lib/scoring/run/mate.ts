// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 卡的 Mate Agent 评审，做法与会话卡一致：规则层子项由代码直算，LLM 子项交给本机的
// claude / opencode 读材料来判，两部分合并成同一张卡、落在同一位置。
// 材料是主控会话的原始数据加一份 run 事实（成员清单、合计）；评审说明用 run 自己的版本。

import fs from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { executeScorecard } from '../core/execute';
import { scorecardStore, type ScorecardStore } from '../core/store';
import { mergeMateCard } from '../mate-agent/coerce';
import { DIM_NAMES, readRunGuide, type MateAgentTool } from '../mate-agent/runner';
import { runMateAgentOrchestrated } from '../mate-agent/orchestrate';
import { loadRunRegistry } from './registry';
import { assembleForScoring, cardOf, type RunLlmProgress, type RunRunScorecardResult } from './runner';
import type { RunAssembledInput, RunFacts } from './types';

export interface RunMateReviewOptions {
  store?: ScorecardStore;
  onProgress?: RunLlmProgress;
  /** 同时评审的维度数，默认 3 */
  concurrency?: number;
}

export interface RunMateReviewResult extends RunRunScorecardResult {
  /** 评审失败的维度及原因；失败的维度里 LLM 子项保持「无法评判」 */
  failures: Record<string, string>;
}

/** run 事实文件：成员会话各自的情况与全 run 合计，给评审员看这次 run 的全貌 */
async function writeRunFacts(runId: string, facts: RunFacts, dir: string): Promise<void> {
  const body = {
    runId,
    name: facts.name,
    orchestratorTaskId: facts.orchestratorTaskId,
    members: facts.members.map(m => ({
      taskId: m.taskId,
      nodeId: m.nodeId,
      name: m.name,
      turns: m.turns,
      totalTokens: m.totalTokens,
      toolCalls: m.toolCalls,
      ruleViolations: m.violations,
      ruleSuspects: m.suspects,
    })),
    totals: facts.totals,
  };
  await fs.writeFile(path.join(dir, 'run-facts.json'), JSON.stringify(body, null, 2), 'utf-8');
}

/** 失败明细的一句话：维度名：原因；没有失败返回空串 */
export function mateFailureNote(failures: Record<string, string>): string {
  return Object.entries(failures).map(([k, v]) => `${DIM_NAMES[k] ?? k}：${v}`).join('；');
}

export async function runRunScorecardWithMate(
  runId: string,
  prisma: PrismaClient,
  tool: MateAgentTool,
  options: RunMateReviewOptions = {},
): Promise<RunMateReviewResult> {
  const assembled = await assembleForScoring(runId, prisma);
  if ('reason' in assembled) return { card: null, reason: assembled.reason, failures: {} };
  const { input, lookup } = assembled.got;
  const registry = loadRunRegistry();

  const executed = await executeScorecard<RunAssembledInput>({
    subject: { kind: 'run', id: runId }, defs: registry.defs, scorerOf: registry.scorerOf, input,
  });
  const ruleCard = cardOf(runId, input, lookup, executed, registry.defs);

  const reviewed = await runMateAgentOrchestrated(
    input.run.orchestratorTaskId,
    prisma,
    {
      tool,
      framework: lookup.get(input.run.orchestratorTaskId)?.framework,
      concurrency: options.concurrency ?? 3,
      defs: registry.defs,
      guide: await readRunGuide(),
      extraMaterial: dir => writeRunFacts(runId, input.run, dir),
    },
    options.onProgress,
  );

  // 一个子项都没评出来就如实报错，不落一张语义层全空的卡
  const usable = reviewed.parsed.dimensions?.some(d => (d.items ?? []).length > 0) ?? false;
  if (!usable) {
    const detail = mateFailureNote(reviewed.failures);
    throw new Error(`Mate Agent 未产出任何子项评审${detail ? `（${detail}）` : ''}`);
  }

  const completedAt = new Date().toISOString();
  const card = mergeMateCard(ruleCard, reviewed.parsed, registry.defs, {},
    { reviewer: 'mate', tool, completedAt, durationMs: reviewed.totalMs });
  // 评分口径仍是 run 卡的当前版本，否则页面会把这张卡当成旧版本的缓存重算
  card.meta = { ...ruleCard.meta!, semanticUsed: true };
  await (options.store ?? scorecardStore()).put(card);
  return { card, reason: null, failures: reviewed.failures };
}
