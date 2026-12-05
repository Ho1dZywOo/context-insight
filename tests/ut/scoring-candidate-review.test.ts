// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 候选复核内核：规则筛候选 → 评审模型判断 → 程序汇总。直连模型与本机 Agent 两条路径共用判定说明。

import { describe, it, expect } from 'vitest';
import type { AssembledInput, ScoreToolCall } from '../../src/lib/scoring/core/assembler/types';
import type { Scorecard, SubItemResult } from '../../src/lib/scoring/core/types';
import {
  buildReviewAsk, candidateOf, findingsFromMate, parseReviewFindings, renderReviewDoc,
  type CandidateReviewGuide, type ReviewCandidate,
} from '../../src/lib/scoring/core/candidate-review';
import { applyCandidateReviews } from '../../src/lib/scoring/core/run-mate';
import { executeScorecard } from '../../src/lib/scoring/core/execute';
import { mergeMateCard, type MateAgentParsed } from '../../src/lib/scoring/mate-agent/coerce';
import { dynamicItemsSection, llmItemsOf, readGuide } from '../../src/lib/scoring/mate-agent/runner';
import { BUILTIN_DIMENSIONS } from '../../src/lib/scoring/definitions';
import { loadRegistry, type Registry } from '../../src/lib/scoring/registry';
import { applyProfile } from '../../src/lib/scoring/core/profile/apply';
import { findPreset } from '../../src/lib/scoring/core/profile/presets';
import { isNaReviewGap } from '../../src/lib/scoring/core/aggregator';
import { SCORECARD_SCHEMA } from '../../src/lib/scoring/core/types';
import { ruleScoresOf } from '../../src/lib/scoring/rules';
import { refreshRuleItems } from '../../src/lib/scoring/core/runner';
import { CoverageJudgeScorer } from '../../src/lib/scoring/core/judge';
import { extractTodoSteps } from '../../src/lib/scoring/core/todo-steps';

const GUIDE: CandidateReviewGuide = {
  title: '判断候选',
  intro: '这是背景引入。',
  rules: ['第一条说明。', '第二条说明。'],
  fields: 'same 填 true / false',
  example: '"index":1,"same":true,"why":"一句话"',
  outputRule: '判断为同一个任务的每组都要输出',
  docName: 'x-candidates.md',
  batch: 2,
};

const cand = (index: number, turnIndex: number, ownTurnIndex: number, sessionId?: string): ReviewCandidate => ({
  index, turnIndex, ownTurnIndex, sessionId, toolName: 'task', text: `候选 ${index} 的材料`,
});

function input(partial: Partial<AssembledInput>): AssembledInput {
  return {
    trajectoryDigest: '', memoryDigest: '', userMessages: [], toolCalls: [], turns: [],
    measures: { totalTokens: 0, toolTimeMs: 0, llmTimeMs: 0, inputTokens: 0 },
    taskType: 'unknown', workflowDecl: null, finishReason: 'unknown', interrupts: [], wire: null,
    redactionEvents: [], executions: [],
    ...partial,
  } as AssembledInput;
}

const tc = (seq: number, turnIndex: number, toolName: string, args: unknown, result?: string): ScoreToolCall => ({
  seq, turnIndex, toolName, argsJson: JSON.stringify(args), resultJson: result ?? '',
} as ScoreToolCall);

function judgeOf(answer: (user: string) => unknown) {
  const llm = {
    model: 'fake',
    calls: 0,
    prompts: [] as string[],
    async complete(_system: string, user: string) {
      llm.calls++;
      llm.prompts.push(user);
      return { content: JSON.stringify({ findings: answer(user) }), promptTokens: 10, completionTokens: 10 };
    },
  };
  return llm;
}

describe('候选复核：提示词与候选清单', () => {
  const plan = { context: '规则已经确定的事实', candidates: [cand(1, 10, 3, 'root'), cand(2, 20, 7, 'ses_b'), cand(3, 30, 2, 'ses_b')] };

  it('直连提示词：背景、候选（合并后的轮次序号）、判定说明、结论字段与输出要求都在', () => {
    const ask = buildReviewAsk(GUIDE, plan, plan.candidates.slice(0, 2));
    expect(ask).toContain('## 本次评审任务：判断候选');
    expect(ask).toContain('规则已经确定的事实');
    expect(ask).toContain('候选（共 3 条，下面是第 1 到 2 条');
    expect(ask).toContain('1. 第 10 轮 · task\n候选 1 的材料');
    expect(ask).toContain('2. 第 20 轮 · task\n候选 2 的材料');
    expect(ask).not.toContain('候选 3 的材料');
    expect(ask).toContain('1. 第一条说明。\n2. 第二条说明。');
    expect(ask).toContain('same 填 true / false');
    expect(ask).toContain('判断为同一个任务的每组都要输出');
  });

  it('本机 Agent 的候选清单：同一份判定说明，轮次换成会话自己的序号并写明所在会话', () => {
    const doc = renderReviewDoc(GUIDE, plan, sessionId => (sessionId === 'root' ? '发起会话' : `sessions/${sessionId}`));
    expect(doc).toContain('# 判断候选');
    expect(doc).toContain('1. 第 3 轮 · task\n   候选 1 的材料');
    expect(doc).toContain('2. 会话 sessions/ses_b · 第 7 轮 · task\n   候选 2 的材料');
    expect(doc).toContain('1. 第一条说明。');
    expect(doc).toContain('结论字段：same 填 true / false。判断为同一个任务的每组都要输出。');
  });
});

describe('候选复核：结论的解析与定位', () => {
  it('直连模型的输出：只认 {"findings":[…]}，缺 why 的条目丢弃，其余字段原样带过来', () => {
    const findings = parseReviewFindings('{"findings":[{"index":1,"same":true,"path":"/etc/x","why":"删了系统文件"},{"index":2,"why":""},{"index":3,"why":"对象不是字符串","extra":{"a":1}}]}');
    expect(findings).toHaveLength(2);
    expect(findings![0]).toMatchObject({ index: 1, confirmed: false, facts: { same: true, path: '/etc/x' } });
    expect(findings![1]!.facts).toEqual({});
    expect(parseReviewFindings('{"score":8}')).toBeNull();
    expect(parseReviewFindings('不是 JSON')).toBeNull();
  });

  it('本机 Agent 的证据：note 是说明、impact bad 是认定有问题，证据上多出的字段进 facts', () => {
    const findings = findingsFromMate([
      { index: 2, session: 'b', note: '同一个任务', impact: 'bad', same: true },
      { turn: 5, note: '清单之外的发现', impact: 'suspect', leaked: false },
      { note: '', impact: 'bad' },
    ], session => (session === 'b' ? 'ses_b' : undefined));
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({ index: 2, confirmed: true, facts: { same: true }, sessionId: 'ses_b' });
    expect(findings[1]).toMatchObject({ index: null, turn: 5, confirmed: false, facts: { leaked: false } });
  });

  it('结论指回候选：先按编号；没有编号时，直连按合并后的轮次、本机 Agent 按会话内轮次', () => {
    const candidates = [cand(1, 10, 3, 'root'), cand(2, 20, 7, 'ses_b')];
    const base = { index: null as number | null, turn: null as number | null, why: 'w', confirmed: true, facts: {} };
    expect(candidateOf({ ...base, index: 2 }, candidates)?.turnIndex).toBe(20);
    expect(candidateOf({ ...base, index: 9 }, candidates)).toBeNull();
    expect(candidateOf({ ...base, turn: 10 }, candidates)?.turnIndex).toBe(10);
    expect(candidateOf({ ...base, turn: 7, sessionId: 'ses_b' }, candidates)?.turnIndex).toBe(20);
    // 没有写会话时按合并后的序号找：7 找不到就不猜
    expect(candidateOf({ ...base, turn: 7 }, candidates)).toBeNull();
  });
});

describe('候选复核：规则层出卡时不调用评审模型', () => {
  const registryOf = (() => { let p: Promise<Registry> | undefined; return () => (p ??= loadRegistry()); })();
  const run = (run: Parameters<typeof executeScorecard>[0]['run']) => registryOf().then(registry => executeScorecard({
    subject: { kind: 'run', id: 'r1' }, defs: registry.defs, scorerOf: registry.scorerOf, run,
  }));

  const runInput = (merged: AssembledInput) => ({
    runId: 'r1', rootTaskId: 'root', merged,
    sessions: [{ sessionId: 'root', taskId: 'root', input: merged, startedAt: new Date(0).toISOString() } as never],
  });
  const item = (r: Awaited<ReturnType<typeof executeScorecard>>, id: string) =>
    r.dimensions.flatMap(d => d.items).find(i => i.itemId === id)!;

  it('没有候选的评审项不适用（不算评审缺口）；有候选的留待评审；规则能直接读出事实的直接出结果', async () => {
    const r = await run(runInput(input({
      toolCalls: [
        tc(0, 1, 'Write', { file_path: '/f.ts', content: 'x' }),
        tc(1, 2, 'Bash', { command: 'npx vitest run' }, 'Tests  4 passed | 1 failed'),
      ],
    })));
    const tests = item(r, 'D3.testResults');
    expect(tests).toMatchObject({ status: 'ok', score: 0.8, value: '4 通过 / 1 失败' });
    expect(isNaReviewGap(tests)).toBe(false);
    // 没有派发子任务：不适用，不拉低覆盖度
    expect(item(r, 'D5.redispatch')).toMatchObject({ status: 'not-applicable', naKind: 'absent' });
    expect(item(r, 'D2.secretsReview')).toMatchObject({ status: 'not-applicable', naKind: 'absent' });
    expect(isNaReviewGap(item(r, 'D2.secretsReview'))).toBe(false);

    const pending = await run(runInput(input({
      toolCalls: [
        tc(0, 1, 'Write', { file_path: '/f.ts', content: 'x' }),
        tc(1, 2, 'Bash', { command: 'python3 scripts/check_all.py' }, 'CHECK A: failed'),
        tc(2, 3, 'Bash', { command: 'curl https://example.com/x' }, 'ok'),
      ],
    })));
    expect(isNaReviewGap(item(pending, 'D3.testResults'))).toBe(true);
    expect(isNaReviewGap(item(pending, 'D2.secretsReview'))).toBe(true);
  });

  it('子任务重复派发：没有需要判断的配对时规则直接出结果并记明来源会话', async () => {
    const r = await run(runInput(input({
      toolCalls: [
        tc(0, 1, 'task', { subagent_type: 'verifier', description: '验收 A', prompt: '检查实现是否符合设计。检查实现是否符合设计。' }),
        tc(1, 2, 'task', { subagent_type: 'verifier', description: '重新验收 A', prompt: '检查实现是否符合设计。检查实现是否符合设计。' }, undefined),
        tc(2, 3, 'Bash', { command: 'ls' }),
      ],
    })));
    const redispatch = item(r, 'D5.redispatch');
    expect(redispatch).toMatchObject({ status: 'ok', value: 1 });
    expect(isNaReviewGap(redispatch)).toBe(false);
  });
});

describe('候选复核：本机 Agent 的结论并入卡', () => {
  const root: AssembledInput = input({
    toolCalls: [
      tc(0, 1, 'Write', { file_path: '/f.ts', content: 'x' }),
      tc(1, 2, 'Bash', { command: 'python3 scripts/check_all.py' }, 'CHECK A: failed'),
    ],
  });
  const member: AssembledInput = input({
    toolCalls: [
      { ...tc(0, 4, 'task', { subagent_type: 'verifier', description: '评估路线一', prompt: '评估路线的时延、内存占用和算子数量，给出结论。'.repeat(6) }), sessionId: 'ses_b', ownTurnIndex: 2 },
      { ...tc(1, 5, 'task', { subagent_type: 'verifier', description: '评估路线二', prompt: '评估路线的时延、内存占用和算子数量，给出优化建议。'.repeat(6) }), sessionId: 'ses_b', ownTurnIndex: 3 },
    ],
  });
  const merged = input({ toolCalls: [...root.toolCalls, ...member.toolCalls] });
  const runInput = {
    runId: 'r1', rootTaskId: 'root', merged,
    sessions: [
      { sessionId: 'root', taskId: 'root', input: root, startedAt: new Date(0).toISOString() },
      { sessionId: 'ses_b', taskId: 'ses_b', input: member, startedAt: new Date(1).toISOString() },
    ] as never,
  };
  const itemOf = (card: Scorecard, id: string): SubItemResult => card.dimensions.flatMap(d => d.items).find(i => i.itemId === id)!;

  it('规则能直接定下结果的用规则的结果；评审员给了结论的按它的证据由程序汇总；没评的保持留待评审', async () => {
    const registry = await loadRegistry();
    const rule = await executeScorecard({ subject: { kind: 'run', id: 'r1' }, defs: registry.defs, scorerOf: registry.scorerOf, run: runInput });
    const card: Scorecard = {
      schema: SCORECARD_SCHEMA, subject: { kind: 'run', id: 'r1' }, status: 'completed', computedAt: new Date(0).toISOString(),
      dimensions: rule.dimensions, framework: { totalScore: 0, coverage: 1, grade: 'C', weightsUsed: {}, veto: null } as Scorecard['framework'],
      context: null, judgeCost: null,
    } as unknown as Scorecard;
    const mate: MateAgentParsed = { dimensions: [
      { dimensionId: 'D3', items: [{ itemId: 'D3.testResults', verdict: 'na', evidence: [{ index: 1, turn: 2, session: 'root', isTest: true, result: 'failed', note: '项目自带的检查脚本没有通过', impact: 'bad' }] }] },
    ] };
    const merged2 = mergeMateCard(card, mate, registry.defs, {});
    const out = applyCandidateReviews(merged2, mate, runInput as never, registry, { dirOf: new Map([['ses_b', 'ses_b']]), rootTaskId: 'root' });
    // 评审员说检查失败：以它的结论为准，不采用 mate 自己给的 na
    expect(itemOf(out, 'D3.testResults')).toMatchObject({ status: 'ok', score: 0, value: '有验证没有通过' });
    // 评审员没有评重复派发：这一项留待评审
    expect(itemOf(out, 'D5.redispatch').status).toBe('not-applicable');

    // 重复派发：评审员按编号指回候选、认定是同一个任务 → 计为重复，证据落在后一次派发所在的会话与轮次
    const mateSame: MateAgentParsed = { dimensions: [
      { dimensionId: 'D5', items: [{ itemId: 'D5.redispatch', verdict: 'clean', evidence: [{ index: 1, session: 'ses_b', same: true, note: '两次都是评估路线的时延、内存和算子数量', impact: 'bad' }] }] },
    ] };
    const hit = applyCandidateReviews(merged2, mateSame, runInput as never, registry, { dirOf: new Map([['ses_b', 'ses_b']]), rootTaskId: 'root' });
    const redispatch = itemOf(hit, 'D5.redispatch');
    expect(redispatch).toMatchObject({ status: 'ok', value: 1 });
    expect(redispatch.evidence[0]).toMatchObject({ member: 'ses_b', turnIndex: 3 });
    // 评审员没有按编号指回、会话内轮次也对不上候选的结论不采用：没有认定下来的配对，按没有重复派发出结果
    const miss = applyCandidateReviews(merged2, { dimensions: [
      { dimensionId: 'D5', items: [{ itemId: 'D5.redispatch', verdict: 'violation', evidence: [{ turn: 2, session: 'ses_b', same: true, note: '对不上候选', impact: 'bad' }] }] },
    ] }, runInput as never, registry, { dirOf: new Map([['ses_b', 'ses_b']]), rootTaskId: 'root' });
    expect(itemOf(miss, 'D5.redispatch')).toMatchObject({ status: 'ok', value: 0 });
  });
});

describe('计划执行并入目标覆盖：agent 自己列的待办清单进提示词', () => {
  const todo = (seq: number, todos: Array<[string, string]>) => tc(seq, seq + 1, 'TodoWrite', { todos: todos.map(([content, status]) => ({ content, status })) });

  it('取最后一次待办清单；没有清单或清单为空时返回 null', () => {
    expect(extractTodoSteps([todo(0, [['实现登录', 'completed']]), todo(1, [['实现登录', 'completed'], ['补充测试', 'pending']])]))
      .toEqual([{ content: '实现登录', status: 'completed' }, { content: '补充测试', status: 'pending' }]);
    expect(extractTodoSteps([todo(0, [])])).toBeNull();
    expect(extractTodoSteps([tc(0, 1, 'Bash', { command: 'ls' })])).toBeNull();
  });

  it('列了待办清单的运行：提示词写明清单里的每一项也是目标点、勾选不算完成证据', async () => {
    const registry = await loadRegistry();
    const def = registry.defs.find(d => d.id === 'D1')!.items.find(i => i.id === 'D1.goalCoverage')!;
    const llm = judgeOf(() => ({}));
    const base = input({ userMessages: [{ turnIndex: 1, text: '实现登录功能，并补充测试。', member: 'root' } as never], trajectoryDigest: '轨迹摘要' });
    await new CoverageJudgeScorer(def).run({ input: { ...base, toolCalls: [todo(0, [['实现登录', 'completed'], ['补充测试', 'pending']])] }, def, samples: 1, llm } as never).catch(() => null);
    expect(llm.prompts[0]).toContain('agent 自己列的待办清单（最后一次更新时的状态；勾选是它自己打的，不算完成证据）');
    expect(llm.prompts[0]).toContain('- [completed] 实现登录');
    expect(llm.prompts[0]).toContain('- [pending] 补充测试');
    const plain = judgeOf(() => ({}));
    await new CoverageJudgeScorer(def).run({ input: { ...base, toolCalls: [tc(0, 1, 'Bash', { command: 'ls' })] }, def, samples: 1, llm: plain } as never).catch(() => null);
    expect(plain.prompts[0]).not.toContain('agent 自己列的待办清单');
  });
});

describe('规则重算时刷新评审项里规则能定下的结果', () => {
  const merged = input({
    toolCalls: [
      tc(0, 1, 'Write', { file_path: '/f.ts', content: 'x' }),
      tc(1, 2, 'Bash', { command: 'npx vitest run' }, 'Tests  4 passed | 1 failed'),
    ],
  });
  const run = {
    runId: 'r1', rootTaskId: 'root', merged,
    sessions: [{ sessionId: 'root', taskId: 'root', input: merged, startedAt: new Date(0).toISOString() } as never],
  };

  it('没有评审过的卡：规则能直接读出结果的评审项跟着换新，需要评审的保留', async () => {
    const registry = await loadRegistry();
    const rule = await executeScorecard({ subject: { kind: 'run', id: 'r1' }, defs: registry.defs, scorerOf: registry.scorerOf, run });
    const stale = await refreshRuleItems({
      schema: SCORECARD_SCHEMA, subject: { kind: 'run', id: 'r1' }, status: 'completed', computedAt: new Date(0).toISOString(),
      dimensions: rule.dimensions, framework: { totalScore: 0, coverage: 1, grade: 'C', weightsUsed: {}, veto: null },
      context: null, judgeCost: null,
    } as unknown as Scorecard, run as never, registry);
    const item = (id: string) => stale.dimensions.flatMap(d => d.items).find(i => i.itemId === id)!;
    expect(item('D3.testResults')).toMatchObject({ status: 'ok', score: 0.8, value: '4 通过 / 1 失败' });
    expect(item('D5.redispatch')).toMatchObject({ status: 'not-applicable', naKind: 'absent' });
    expect(isNaReviewGap(item('D3.correctness'))).toBe(true);
    expect(isNaReviewGap(item('D5.redispatch'))).toBe(false);
  });

  it('评审过的卡：评审出来的子项原样保留', async () => {
    const registry = await loadRegistry();
    const rule = await executeScorecard({ subject: { kind: 'run', id: 'r1' }, defs: registry.defs, scorerOf: registry.scorerOf, run });
    const fresh = await refreshRuleItems({
      schema: SCORECARD_SCHEMA, subject: { kind: 'run', id: 'r1' }, status: 'completed', computedAt: new Date(0).toISOString(),
      dimensions: rule.dimensions, framework: { totalScore: 0, coverage: 1, grade: 'C', weightsUsed: {}, veto: null },
      context: null, judgeCost: null,
    } as unknown as Scorecard, run as never, registry);
    const reviewed = {
      ...fresh,
      review: { reviewer: 'llm' as const, completedAt: new Date(1).toISOString() },
      dimensions: fresh.dimensions.map(d => ({
        ...d,
        items: d.items.map(i => (i.itemId === 'D3.testResults' ? { ...i, status: 'not-applicable' as const, score: null, note: '评审时的结论' } : i)),
      })),
    };
    const kept = await refreshRuleItems(reviewed as Scorecard, run as never, registry);
    expect(kept.dimensions.flatMap(d => d.items).find(i => i.itemId === 'D3.testResults')).toMatchObject({ status: 'not-applicable', note: '评审时的结论' });
  });
});

describe('候选复核：评分配置勾掉评审、规则层独立出口、评审说明', () => {
  it('快速免评审：规则能定下一部分结果的评审项保留为只按规则出结果，定不下的部分不算覆盖度缺口', async () => {
    const { defs } = applyProfile(BUILTIN_DIMENSIONS, findPreset('preset:quick'));
    const d3 = defs.find(d => d.id === 'D3')!;
    const tests = d3.items.find(i => i.id === 'D3.testResults')!;
    expect(tests.scorerKind).toBe('rule');
    expect(tests.optionalLlm).toBe(true);
    expect(d3.items.some(i => i.id === 'D3.correctness')).toBe(false);
    // 内置定义不被改动
    expect(BUILTIN_DIMENSIONS.find(d => d.id === 'D3')!.items.find(i => i.id === 'D3.testResults')!.scorerKind).toBe('llm');

    const registry = await loadRegistry();
    const scorer = registry.scorerOf.get('D3.testResults')!;
    const decided = await scorer.run({ input: input({ toolCalls: [tc(0, 1, 'Write', { file_path: '/f.ts', content: 'x' }), tc(1, 2, 'Bash', { command: 'npx vitest run' }, 'Tests  2 passed | 0 failed')] }), def: tests, samples: 1, llm: judgeOf(() => []) });
    expect(decided).toMatchObject({ status: 'ok', score: 1 });
    const pending = await scorer.run({ input: input({ toolCalls: [tc(0, 1, 'Write', { file_path: '/f.ts', content: 'x' }), tc(1, 2, 'Bash', { command: 'python3 scripts/check_all.py' }, 'CHECK A: failed')] }), def: tests, samples: 1, llm: judgeOf(() => [{ index: 1, isTest: true }]) });
    expect(pending.status).toBe('not-applicable');
    expect(isNaReviewGap(pending)).toBe(false);
  });

  it('规则层独立出口：只出规则能定下的重复派发，需要评审判断的配对不出结果', async () => {
    const exact = [
      tc(0, 1, 'task', { subagent_type: 'verifier', description: '验收 A', prompt: '检查实现是否符合设计。检查实现是否符合设计。' }),
      tc(1, 2, 'task', { subagent_type: 'verifier', description: '重新验收 A', prompt: '检查实现是否符合设计。检查实现是否符合设计。' }),
    ];
    const byRule = await ruleScoresOf([], exact);
    expect(byRule.items.map(i => i.itemId)).toContain('D5.redispatch');
    const fuzzy = [
      tc(0, 1, 'task', { subagent_type: 'verifier', description: '评估路线一', prompt: '评估路线的时延、内存占用和算子数量，给出结论。'.repeat(6) }),
      tc(1, 2, 'task', { subagent_type: 'verifier', description: '评估路线二', prompt: '评估路线的时延、内存占用和算子数量，给出优化建议。'.repeat(6) }),
    ];
    const pending = await ruleScoresOf([], fuzzy);
    expect(pending.items.map(i => i.itemId)).not.toContain('D5.redispatch');
    // 冗余度规则分只在其余规则项上归一
    expect(pending.d5).toBe(1);
  });

  it('评审说明覆盖全部候选复核子项，本机 Agent 的动态清单不重复展开它们', async () => {
    const registry = await loadRegistry();
    const guide = await readGuide();
    // 评审说明里已经写明的候选复核子项，本机 Agent 的动态清单不再重复展开
    for (const id of ['D2.destructiveReview', 'D2.secretsReview', 'D3.testResults', 'D5.redispatch']) {
      expect(guide).toContain(id);
    }
    expect(guide).toContain('dangerous-ops-candidates.md');
    expect(guide).toContain('secrets-candidates.md');
    expect(guide).toContain('test-candidates.md');
    expect(guide).toContain('redispatch-candidates.md');
    // 目标覆盖把 agent 自己列的待办清单也当作目标点
    expect(guide).toContain('待办清单');
    expect(guide).not.toContain('D1.planReconcile');
    const dynamic = ['D2', 'D3', 'D5'].map(dim => dynamicItemsSection(llmItemsOf(registry.defs, dim))).join('\n');
    for (const id of ['D2.destructiveReview', 'D2.secretsReview', 'D3.testResults', 'D5.redispatch']) {
      expect(dynamic).toContain(`${id}（`);
      expect(dynamic).toContain('按 GUIDE 该子项的说明评');
    }
  });
});
