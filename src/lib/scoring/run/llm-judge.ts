// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 卡 LLM 评审的判定层：固定的提示词、输出校验、多次采样取多数。
// 三条硬规矩：
//   1. 提示词带版本号（RUN_LLM_PROMPT_VERSION）：改提示词必须升版本，缓存与金标集
//      验证记录都按版本区分，旧版本的结论不会冒充新版本的；
//   2. 不利结论必须有原文依据：判「漏放」或判「已裁决」都要逐字引用报告，引用对不上
//      原文的那次采样作废——不让模型凭印象定罪，也不让它凭印象开脱；
//   3. 三次采样取多数，没有多数算「判不了」：判不了的漏放候选不计为漏放（披露出来），
//      判不了的偏差按规则的结论（没人裁决）算。

import type { LlmClient, JudgeCallMeta } from '../core/assembler/types';
import { parseJudgeJson } from '../core/llm';
import { clip } from './llm-candidates';

export const RUN_LLM_PROMPT_VERSION = 'run-judge-v1';
export const RUN_LLM_SAMPLES = 3;
/** 单个子项里同时发出的 LLM 请求数上限（每个候选 3 次采样，候选之间也要限流） */
export const RUN_LLM_CALL_CONCURRENCY = 6;

export type EscapeVerdict = 'verified' | 'escaped' | 'inconclusive';
export interface EscapeJudgement { verdict: EscapeVerdict; missing: string[]; quotes: string[] }
export interface EscapeMaterial { acceptance: string; report: string; commands: string[] }

export const ESCAPE_SYSTEM = `你在审计一次自动化运行的验收环节。每个节点由执行方交付产物，再由验收方按验收项检查并给出通过或失败。你的任务是判断：一次判了「通过」的验收，是否真的逐条核对了验收项。

判定标准：
- verified：验收项里的每一条，验收方的报告或执行过的命令里都有对应的核对——写出了具体事实（文件、数值、命令结果），或跑了能直接验证该条的命令。
- escaped：至少一条验收项没有对应的核对——报告没提这条、只说「全部满足」而没有具体事实、报告自己承认没有检查或假定成立、或报告的事实与验收项矛盾。
- inconclusive：材料不足以判断（比如验收项本身读不出可核对的内容）。

注意：
- 验收方的报告往往很短，只要每条验收项都有具体事实就是 verified；不要因为报告没有粘贴命令输出就判 escaped。
- 只依据给出的材料，不要推测验收方可能做了什么。
- 判 escaped 时必须在 quotes 里逐字引用报告原文，并在 missing 里指出哪条验收项没被核对。

只输出一个 JSON 对象，不要输出其他内容：
{"verdict":"verified|escaped|inconclusive","missing":[{"item":"验收项原文片段","why":"报告里没有对应的核对"}],"quotes":["报告原文逐字引用"]}`;

export const DEVIATION_SYSTEM = `你在审计一次自动化运行的验收环节。执行方在报告里自报了偏差或风险（下面逐条列出，每条有编号）。验收方随后做了验收并写了报告。请逐条判断：验收方的报告有没有对这条偏差作出裁决。

算「已裁决」（addressed=true）：报告明确接受了这条偏差、拒绝了它、要求修正、或说明了它为什么不影响验收结论。
不算（addressed=false）：报告完全没提到这条偏差；或只是泛泛地说「有风险」「见执行方报告」，没有针对这条偏差说话。

注意：
- 报告不一定用「偏差」这个词，只要内容明显是针对这条偏差说的，就算裁决。
- 只依据给出的材料，不推测。判 addressed=true 时必须在 quote 里逐字引用报告原文作为依据。

只输出一个 JSON 对象，不要输出其他内容：
{"results":[{"id":1,"addressed":true,"quote":"报告原文逐字引用"}]}`;

export function escapeUserMessage(m: EscapeMaterial): string {
  const commands = m.commands.length === 0
    ? '（没有记录到命令）'
    : m.commands.map(c => `- ${clip(c.replace(/\s+/g, ' ').trim(), 300)}`).join('\n');
  return `## 验收项\n\n${m.acceptance}\n\n## 验收方执行过的命令\n\n${commands}\n\n## 验收方的报告\n\n${m.report}`;
}

export function deviationUserMessage(m: { deviations: string[]; report: string }): string {
  const list = m.deviations.map((d, i) => `${i + 1}. ${d}`).join('\n\n');
  return `## 执行方自报的偏差\n\n${list}\n\n## 验收方的报告\n\n${m.report}`;
}

// ── 输出校验 ───────────────────────────────────────────────

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** 引用是否真在报告原文里（空白差异不算） */
export function isVerbatim(quote: unknown, report: string): quote is string {
  return typeof quote === 'string' && quote.trim().length >= 8 && squash(report).includes(squash(quote));
}

const stringList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : []);

/** 解析失败或引用对不上 → null（这次采样作废） */
export function parseEscapeOutput(content: string, report: string): EscapeJudgement | null {
  const parsed = parseJudgeJson(content);
  if (!parsed) return null;
  const verdict = parsed['verdict'];
  if (verdict !== 'verified' && verdict !== 'escaped' && verdict !== 'inconclusive') return null;
  const quotes = stringList(parsed['quotes']).filter(q => isVerbatim(q, report));
  const missing = Array.isArray(parsed['missing'])
    ? parsed['missing'].map(m => (m && typeof m === 'object' ? squash(String((m as Record<string, unknown>)['item'] ?? '')) : '')).filter(s => s.length > 0)
    : [];
  if (verdict === 'escaped' && (quotes.length === 0 || missing.length === 0)) return null;
  return { verdict, missing, quotes };
}

/** 每条偏差一个布尔（true = 报告裁决了）；任何一条读不出来整体作废 */
export function parseDeviationOutput(content: string, report: string, count: number): boolean[] | null {
  const parsed = parseJudgeJson(content);
  if (!parsed || !Array.isArray(parsed['results'])) return null;
  const out: Array<boolean | undefined> = new Array(count).fill(undefined);
  for (const r of parsed['results']) {
    if (!r || typeof r !== 'object') continue;
    const id = Number((r as Record<string, unknown>)['id']);
    const addressed = (r as Record<string, unknown>)['addressed'];
    if (!Number.isInteger(id) || id < 1 || id > count || typeof addressed !== 'boolean') continue;
    const idx = id - 1;
    // 「已裁决」要有原文依据：引用对不上就按「没裁决」记（与规则的结论一致，不替执行方开脱）
    out[idx] = addressed ? isVerbatim((r as Record<string, unknown>)['quote'], report) : false;

  }
  return out.some(x => x === undefined) ? null : (out as boolean[]);
}

// ── 多次采样取多数 ─────────────────────────────────────────

export interface SampleResult<T> {
  /** null = 没有多数（或有效采样不足） */
  value: T | null;
  /** 有效采样数（解析成功且引用对得上） */
  valid: number;
}

/** 三次采样并行；同值出现达到多数即采用 */
export async function sampleMajority<T>(
  llm: LlmClient,
  system: string,
  user: string,
  meta: JudgeCallMeta,
  parse: (content: string) => T | null,
  same: (a: T, b: T) => boolean,
): Promise<SampleResult<T>> {
  const samples = await Promise.all(Array.from({ length: RUN_LLM_SAMPLES }, () => llm.complete(system, user, meta)));
  const valid = samples.map(s => parse(s.content)).filter((x): x is T => x != null);
  const need = Math.floor(RUN_LLM_SAMPLES / 2) + 1;
  for (const v of valid) {
    if (valid.filter(x => same(x, v)).length >= need) return { value: v, valid: valid.length };
  }
  return { value: null, valid: valid.length };
}

/** 限流并行：fn 抛错的条目照常抛出，由子项评分器决定整项成败 */
export async function mapLimit<A, B>(items: A[], limit: number, fn: (a: A, i: number) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}
