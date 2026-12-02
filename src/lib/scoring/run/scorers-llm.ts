// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分器里会调 LLM 的两个子项（角色②的 run 版）：
//   D1.escape 漏放——纯 LLM：候选是判了通过、证据薄弱的会话验收，LLM 对照验收项读报告；
//     没有 LLM 时不评（不计覆盖度）；
//   D1.deviationClosure 偏差闭环——规则 + LLM：规则先按关键词找验收报告里的回应，没找到
//     的交 LLM 逐条复核；没有 LLM 时就是规则结论。
// 两个子项都只出分数和披露，不产生任何判定（verdict）——完成度的否决只看节点收口
// （D1.terminal），LLM 的结论进不了否决规则（registry.assertLlmCannotVeto）。

import { Scorer, errorResult, evNode, okResult, round2, type ScorerContext } from '../core/scorer';
import type { SubItemResult } from '../core/types';
import type { ScoreItemSchema } from '../core/schema';
import type { NodeFacts, RunAssembledInput } from './types';
import { deviationCandidates, escapeCandidates, type DeviationCandidate } from './llm-candidates';
import { materialFingerprint } from './llm-cache';
import {
  DEVIATION_SYSTEM, ESCAPE_SYSTEM, RUN_LLM_CALL_CONCURRENCY, RUN_LLM_PROMPT_VERSION, RUN_LLM_SAMPLES,
  deviationUserMessage, escapeUserMessage, mapLimit, parseDeviationOutput, parseEscapeOutput, sampleMajority,
} from './llm-judge';

/** 每个子项里同时复核的候选数（每个候选 3 次采样） */
const CANDIDATE_CONCURRENCY = Math.max(1, Math.ceil(RUN_LLM_CALL_CONCURRENCY / RUN_LLM_SAMPLES));
const metaOf = (def: ScoreItemSchema) => ({ dimensionId: def.dimension, itemId: def.id, itemName: def.name });
const nodeRef = (n: NodeFacts) => ({ key: n.key, nodeId: n.nodeId, generation: n.generation });
const nameOf = (n: NodeFacts) => n.nodeId;

export class EscapeJudgeScorer extends Scorer<RunAssembledInput> {
  readonly id = 'D1.escape';
  readonly needs = ['latest', 'texts'] as const;

  async run(ctx: ScorerContext<RunAssembledInput>): Promise<SubItemResult> {
    const { input, def } = ctx;
    const llm = ctx.llm;
    const candidates = escapeCandidates(input);
    if (candidates.length === 0) return okResult(def, { score: 1, value: 0, formula: '没有证据薄弱的通过验收' });
    if (!llm) return errorResult(def, '没有 LLM 客户端');

    const judged = await mapLimit(candidates, CANDIDATE_CONCURRENCY, async (c, i) => {
      ctx.progress?.(`${nameOf(c.node)}（${i + 1}/${candidates.length}）`);
      const material = { acceptance: c.acceptance, report: c.report, commands: c.commands };
      try {
        const r = await sampleMajority(llm, ESCAPE_SYSTEM, escapeUserMessage(material), metaOf(def),
          content => parseEscapeOutput(content, c.report), (a, b) => a.verdict === b.verdict);
        return { ...r, material: materialFingerprint(llm.model, RUN_LLM_PROMPT_VERSION, ESCAPE_SYSTEM, escapeUserMessage(material)) };
      } catch {
        ctx.progress?.(`${nameOf(c.node)}：LLM 调用失败`);
        return null;
      }
    });

    const escaped = candidates.flatMap((c, i) => (judged[i]?.value?.verdict === 'escaped' ? [{ c, j: judged[i]!.value }] : []));
    const failed = candidates.filter((_, i) => judged[i] == null);
    if (failed.length === candidates.length) return errorResult(def, '全部候选的 LLM 调用都失败');
    const undecided = candidates.length - escaped.length - failed.length;
    return okResult(def, {
      cases: candidates.map((c, i) => ({ key: c.key, outcome: judged[i]?.value?.verdict ?? 'failed', material: judged[i]?.material ?? '' })),
      score: round2(1 - escaped.length / candidates.length),
      value: escaped.length,
      formula: `${candidates.length} 个证据薄弱的通过验收，LLM 判漏放 ${escaped.length} 个、判不了 ${undecided} 个、调用失败 ${failed.length} 个（判不了与失败的不计为漏放）`,
      evidence: [
        ...escaped.map(({ c, j }) => ({
          ...evNode(nodeRef(c.node), `${nameOf(c.node)}：漏放——${j.missing[0] ?? '验收项未核对'}`, c.attempt.ordinal),
          ...(j.quotes[0] ? { quote: j.quotes[0].slice(0, 200) } : {}),
        })),
        ...failed.map(c => evNode(nodeRef(c.node), `${nameOf(c.node)}：LLM 复核失败，未计入漏放`, c.attempt.ordinal)),
      ],
    });
  }
}

export class DeviationClosureScorer extends Scorer<RunAssembledInput> {
  readonly id = 'D1.deviationClosure';
  readonly needs = ['latest', 'texts'] as const;

  async run(ctx: ScorerContext<RunAssembledInput>): Promise<SubItemResult> {
    const { input, def } = ctx;
    const llm = ctx.llm;
    const reported = input.latest.filter(n => n.attempts.some(a => (a.exec?.footprint?.deviations ?? 0) > 0));
    if (reported.length === 0) return okResult(def, { score: 1, value: 0, formula: '没有执行方自报偏差的节点' });

    // 规则：验收报告里出现偏差 / 风险类字眼就算回应
    const ruleAddressed = new Set(reported.filter(n => n.attempts.some(a => a.verify?.footprint?.deviationAddressed === true)));

    if (!llm) {
      const open = reported.filter(n => !ruleAddressed.has(n));
      return okResult(def, {
        score: round2(ruleAddressed.size / reported.length),
        value: open.length,
        formula: `${reported.length} 个节点自报了偏差，验收报告提到偏差的 ${ruleAddressed.size} 个（规则判断）`,
        evidence: open.slice(0, 12).map(n => evNode(nodeRef(n), `${n.nodeId}：自报偏差，验收报告没有提到`)),
      });
    }

    // LLM：只复核规则没找到回应的尝试
    const candidates: DeviationCandidate[] = deviationCandidates(input);
    const reviewed = await mapLimit(candidates, CANDIDATE_CONCURRENCY, async (c, i) => {
      ctx.progress?.(`${nameOf(c.node)}（${i + 1}/${candidates.length}）`);
      try {
        const r = await sampleMajority(llm, DEVIATION_SYSTEM, deviationUserMessage(c), metaOf(def),
          content => parseDeviationOutput(content, c.report, c.deviations.length), (a, b) => a.every((x, k) => x === b[k]));
        return { ...r, material: materialFingerprint(llm.model, RUN_LLM_PROMPT_VERSION, DEVIATION_SYSTEM, deviationUserMessage(c)) };
      } catch {
        return null;
      }
    });
    if (candidates.length > 0 && reviewed.every(r => r == null)) return errorResult(def, '全部候选的 LLM 调用都失败');

    // 一次尝试算闭环：它的每一条自报偏差都被验收报告裁决（判不了的按没裁决）
    const closedAttempt = new Set(candidates.filter((_, i) => reviewed[i]?.value?.every(Boolean) === true).map(c => c.key));
    const attemptClosed = (n: NodeFacts) => n.attempts.some(a => closedAttempt.has(`${n.key}#${a.ordinal}`));
    const closed = reported.filter(n => ruleAddressed.has(n) || attemptClosed(n));
    const open = reported.filter(n => !closed.includes(n));
    const unresolved = candidates.reduce((s, c, i) => s + (reviewed[i]?.value ?? c.deviations.map(() => false)).filter(x => !x).length, 0);
    const llmOnly = closed.filter(n => !ruleAddressed.has(n)).length;
    return okResult(def, {
      cases: candidates.map((c, i) => ({
        key: c.key,
        outcome: (reviewed[i]?.value ?? []).map(x => (x ? '1' : '0')).join('') || 'failed',
        material: reviewed[i]?.material ?? '',
      })),
      score: round2(closed.length / reported.length),
      value: open.length,
      formula: `${reported.length} 个节点自报了偏差，验收裁决了的 ${closed.length} 个（规则按关键词找到 ${ruleAddressed.size} 个，LLM 复核 ${candidates.length} 次尝试后再认定 ${llmOnly} 个；${unresolved} 条偏差没人裁决）`,
      evidence: open.slice(0, 12).map(n => evNode(nodeRef(n), `${n.nodeId}：自报的偏差没有全部被裁决`)),
    });
  }
}
