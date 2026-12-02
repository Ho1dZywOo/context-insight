// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 卡 LLM 评审 IT（runner 全链路 + 判定层）：合成一次运行，走 runRunScorecard /
// runRunScorecardWithLlm，锁住：
// ① 规则评审不评漏放、也不因此打折；偏差闭环按规则结论出分；
// ② 完整评审：规则没找到回应的偏差，LLM 认定验收报告裁决了 → 节点闭环；
//    证据薄弱的通过验收，LLM 判漏放 → 计入 D1.escape，但不触发否决；
// ③ 三次采样取多数，引用对不上原文的采样作废；
// ④ 同一份材料第二次评审全部命中缓存，且结论不翻转；
// ⑤ 否决维的规则不得引用「规则 + LLM」子项；
// ⑥ 金标集结构完整；完整评审端点缺模型配置时直接 400。

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import type { DimensionDefinition } from '@/lib/scoring/core/schema';
import path from 'node:path';

const fakePrisma = {
  session: { findMany: vi.fn() },
  turn: { groupBy: vi.fn(), findMany: vi.fn() },
  toolCall: { findMany: vi.fn() },
};
vi.mock('@/lib/db', () => ({ prisma: fakePrisma }));

const { runRunScorecard, runRunScorecardWithLlm } = await import('@/lib/scoring');
const { saveRun } = await import('@/lib/run/run-store');
const { assertLlmCannotVeto, loadRunRegistry } = await import('@/lib/scoring/run/registry');
const { RUN_DIMENSIONS } = await import('@/lib/scoring/run/definitions');
const { escapeCandidates, deviationCandidates, checkCommandsOf } = await import('@/lib/scoring/run/llm-candidates');
const { parseEscapeOutput, parseDeviationOutput, sampleMajority, escapeUserMessage } = await import('@/lib/scoring/run/llm-judge');
const { assembleRunInput } = await import('@/lib/scoring/run/assemble');
const { buildViewModel } = await import('@/lib/run/view-model');
const { readRun } = await import('@/lib/run/run-store');
const { attachSessionRefs, joinSessionRefs } = await import('@/lib/run/session-link');
const { attachSessionScores } = await import('@/lib/run/session-score');
const { loadGoldenCases } = await import('@/lib/scoring/run/llm-golden');
const semantic = await import('@/lib/observe/run-handlers/run-scorecard-semantic');

const RUN_ID = 'llmreview01';
const T0 = Date.parse('2026-11-20T02:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

type Call = { toolName: string; args: Record<string, unknown> };
type Synth = {
  row: {
    id: string; taskId: string; framework: string; label: string | null;
    startTime: Date | null; endTime: Date | null; totalTokens: number; totalLatencyMs: number;
    totalCacheReadTokens: number; model: string | null; totalCost: number; version: string | null; sourcePath: string | null;
  };
  prompt: string | null;
  assistant: string | null;
  calls: Call[];
};
const sessions: Record<string, Synth> = {};

const EXEC_PROMPT = '"$WORK_DIR=/work $USER_PROMPT=/work/.workflow/user_prompt.md\n## 任务描述\nBuild the operator package\n禁止事项：Do not modify golden.py.';
const VERIFY_PROMPT = [
  '"$WORK_DIR=/work $USER_PROMPT=/work/.workflow/user_prompt.md',
  'Goal: - Verify the operator package. Acceptance: - $WORK_DIR/op/build/libop.so exists. - nm -D $WORK_DIR/op/build/libop.so lists aclnn_add.',
  'Out-of-Scope: - Do not modify anything. Report your verdict by running verdict_pass.py',
].join('\n');
const DEVIATION_REPORT = '## Deviations\n- Built with -j8 instead of the default parallelism because the machine has 8 cores.\n\nAll files delivered.';
// 验收报告裁决了上面的偏差，但全文没有「偏差 / 风险」字眼
const ADJUDICATING_REPORT = 'libop.so exists and exports aclnn_add. On the -j8 build flag chosen by the executor: I rebuilt with the default parallelism and got the same binary hash, so the flag is accepted. pass';
const WEAK_REPORT = 'PASS — `libop.so` exists with `aclnn_add` exported.';

function addSession(taskId: string, startMin: number, endMin: number, tokens: number, prompt: string | null, assistant: string | null, calls: Call[]): string {
  sessions[taskId] = {
    row: {
      id: `row_${taskId}`, taskId, framework: 'opencode', label: null,
      startTime: new Date(at(startMin)), endTime: new Date(at(endMin)), totalTokens: tokens, totalLatencyMs: 1000,
      totalCacheReadTokens: 0, model: 'deepseek-test', totalCost: 0, version: null, sourcePath: null,
    },
    prompt, assistant, calls,
  };
  return taskId;
}

const bash = (command: string): Call => ({ toolName: 'bash', args: { command } });

// build：执行方自报偏差，验收报告裁决了（不用关键词）→ 规则说没回应，LLM 应认定闭环
addSession('ses_build_e', 0, 10, 10_000, EXEC_PROMPT, DEVIATION_REPORT, [bash('cd /work/op && ./build.sh -j8')]);
addSession('ses_build_v', 10, 12, 3_000, VERIFY_PROMPT, ADJUDICATING_REPORT, [
  bash('test -f /work/op/build/libop.so'), bash('nm -D /work/op/build/libop.so | grep aclnn_add'), bash('python3 verdict_pass.py --work-dir /work'),
]);
// check：执行方没自报偏差；验收只跑了一条核对命令 → 证据薄弱的漏放候选
addSession('ses_check_e', 12, 20, 5_000, EXEC_PROMPT, 'done', [bash('ls /work/op/build')]);
addSession('ses_check_v', 20, 22, 2_000, VERIFY_PROMPT, WEAK_REPORT, [bash('ls /work/op/build'), bash('python3 verdict_pass.py --work-dir /work')]);
addSession('ses_main', 0, 30, 1_000, null, null, []);

const passed = { type: 'agent', status: 'passed', reason: 'all met' };
const member = (id: string, nodeId: string, attempt: number, role: 'execute' | 'verify', sid: string, result: 'succeeded' | 'failed', verification?: { type: string; status: string; reason: string | null }) => ({
  id, kind: 'session', name: `${nodeId} ${role}`, startedAt: sessions[sid].row.startTime!.toISOString(), finishedAt: sessions[sid].row.endTime!.toISOString(),
  sessionId: sid, location: `sessions/${sid}.native`, annotation: { role, note: role },
  nodeId, generation: 0, attempt, executionState: 'finished',
  ...(role === 'execute' ? { attemptResult: result } : {}), ...(verification ? { verification } : {}),
});
const members = [
  { id: 'S_MAIN', kind: 'session', name: '主控', sessionId: 'ses_main', location: 'sessions/ses_main.native', startedAt: at(0), finishedAt: at(30) },
  member('S_BUILD_E', 'build', 1, 'execute', 'ses_build_e', 'succeeded'), member('S_BUILD_V', 'build', 1, 'verify', 'ses_build_v', 'succeeded', passed),
  member('S_CHECK_E', 'check', 1, 'execute', 'ses_check_e', 'succeeded'), member('S_CHECK_V', 'check', 1, 'verify', 'ses_check_v', 'succeeded', passed),
];
const manifest = {
  schema: 'workflow-bundle', version: 1, id: RUN_ID, kind: 'workflow', name: 'LLM 评审合成样本',
  startedAt: at(0), finishedAt: at(30),
  data: {
    exportDataComplete: true, members,
    relations: [
      { from: 'S_BUILD_E', to: 'S_BUILD_V', type: 'depends_on' },
      { from: 'S_BUILD_V', to: 'S_CHECK_E', type: 'depends_on' },
      { from: 'S_CHECK_E', to: 'S_CHECK_V', type: 'depends_on' },
    ],
  },
};

let tmpHome: string;
const ENV_KEYS = ['CONTEXT_INSIGHT_HOME', 'SCORING_DATA_DIR'] as const;
const ORIG_ENV: Record<string, string | undefined> = {};

beforeAll(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-run-llm-'));
  for (const k of ENV_KEYS) ORIG_ENV[k] = process.env[k];
  process.env.CONTEXT_INSIGHT_HOME = tmpHome;
  process.env.SCORING_DATA_DIR = path.join(tmpHome, 'scorecards');
});
afterAll(() => {
  for (const [k, v] of Object.entries(ORIG_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

beforeEach(() => {
  const rows = Object.values(sessions).map(s => s.row);
  fakePrisma.session.findMany.mockReset().mockImplementation(async (args: { where: { taskId: { in: string[] } } }) =>
    rows.filter(r => args.where.taskId.in.includes(r.taskId)));
  fakePrisma.turn.groupBy.mockReset().mockImplementation(async (args: { where: { sessionId: { in: string[] } } }) =>
    args.where.sessionId.in.map(sessionId => ({ sessionId, _count: { _all: 2 }, _max: { contextWindowPct: 40 } })));
  fakePrisma.turn.findMany.mockReset().mockImplementation(async (args: { where: { sessionId: { in: string[] } } }) =>
    args.where.sessionId.in.flatMap(sessionId => {
      const s = sessions[sessionId.replace(/^row_/, '')]!;
      return [
        {
          id: `${sessionId}_u`, sessionId, turnIndex: 0, role: 'user', agentName: null, isSubagent: false,
          subagentSessionId: null, contentSummary: null, content: s.prompt, totalTokens: 100, inputTokens: 100,
          inputMessagesTokens: 100, latencyMs: 1, createdAt: null, createdAt_ts: null, model: null,
        },
        {
          id: `${sessionId}_a`, sessionId, turnIndex: 1, role: 'assistant', agentName: null, isSubagent: false,
          subagentSessionId: null, contentSummary: null, content: s.assistant, totalTokens: 100, inputTokens: 100,
          inputMessagesTokens: 100, latencyMs: 1, createdAt: null, createdAt_ts: null, model: null,
        },
      ];
    }));
  fakePrisma.toolCall.findMany.mockReset().mockImplementation(async (args: { where: { turn: { sessionId: { in: string[] } } } }) =>
    args.where.turn.sessionId.in.flatMap(sessionId => {
      const s = sessions[sessionId.replace(/^row_/, '')]!;
      return s.calls.map((c, i) => ({
        id: `${sessionId}_c${i}`, toolName: c.toolName, argsJson: JSON.stringify(c.args), resultJson: null, state: 'ok', errorType: null,
        durationMs: 1, startedAt: null, completedAt: null, errorMessage: null,
        turn: { sessionId, turnIndex: 1, isSubagent: false, agentName: null },
      }));
    }));
  fs.rmSync(path.join(tmpHome, 'runs'), { recursive: true, force: true });
  fs.rmSync(process.env.SCORING_DATA_DIR!, { recursive: true, force: true });
  saveRun(manifest as never, null, path.join(tmpHome, 'runs'));
});

type Card = NonNullable<Awaited<ReturnType<typeof runRunScorecard>>['card']>;
const itemOf = (card: Card, id: string) => card!.dimensions.flatMap(d => d.items).find(i => i.itemId === id)!;

/** 按提示词内容分流的假模型：偏差复核 → 认定已裁决并引用原文；漏放 → 判漏放并引用原文 */
function scriptedLlm() {
  const calls: string[] = [];
  return {
    calls,
    model: 'fake-judge',
    async complete(_system: string, user: string) {
      calls.push(user);
      // 漏放的引用取自这份材料自己的报告（引用对不上原文的采样会作废）
      const reportHead = (user.split('## 验收方的报告\n\n')[1] ?? '').slice(0, 30);
      const content = user.includes('执行方自报的偏差')
        ? JSON.stringify({ results: [{ id: 1, addressed: true, quote: 'I rebuilt with the default parallelism and got the same binary hash, so the flag is accepted.' }] })
        : JSON.stringify({ verdict: 'escaped', missing: [{ item: 'nm -D $WORK_DIR/op/build/libop.so lists aclnn_add', why: '报告没有给出符号检查的结果' }], quotes: [reportHead] });
      return { content, promptTokens: 10, completionTokens: 5 };
    },
  };
}

const assembledInput = async () => {
  const stored = readRun(RUN_ID)!;
  const vm = buildViewModel(stored.index);
  const lookup = await joinSessionRefs(stored.index, fakePrisma as never);
  const texts = await attachSessionScores(lookup, fakePrisma as never);
  attachSessionRefs(vm, lookup);
  return assembleRunInput(vm, stored.index, lookup, texts)!;
};

describe('run 卡 LLM 评审：候选与判定层', () => {
  it('漏放候选 = 判了通过、除登记结论外不超过 3 条核对命令的会话验收；偏差候选 = 规则没找到回应的尝试', async () => {
    const input = await assembledInput();
    const esc = escapeCandidates(input);
    // build 的验收跑了 2 条核对命令、check 的跑了 1 条，都在薄弱线以内
    expect(esc.map(c => c.node.nodeId)).toEqual(['build', 'check']);
    expect(esc[0]!.acceptance).toMatch(/^Goal:/);
    expect(esc[0]!.acceptance).not.toContain('Out-of-Scope');
    expect(checkCommandsOf(esc[1]!.commands)).toEqual(['ls /work/op/build']);
    const dev = deviationCandidates(input);
    expect(dev.map(c => c.node.nodeId)).toEqual(['build']);
    expect(dev[0]!.deviations[0]).toContain('-j8');
    expect(dev[0]!.report).toBe(ADJUDICATING_REPORT);
  });

  it('输出校验：不利结论必须引用报告原文，引用对不上的采样作废', () => {
    const good = parseEscapeOutput(JSON.stringify({ verdict: 'escaped', missing: [{ item: 'a', why: 'b' }], quotes: ['exists with `aclnn_add` exported'] }), WEAK_REPORT);
    expect(good?.verdict).toBe('escaped');
    expect(parseEscapeOutput(JSON.stringify({ verdict: 'escaped', missing: [{ item: 'a' }], quotes: ['this sentence is not in the report'] }), WEAK_REPORT)).toBeNull();
    expect(parseEscapeOutput(JSON.stringify({ verdict: 'escaped' }), WEAK_REPORT)).toBeNull();
    expect(parseEscapeOutput(JSON.stringify({ verdict: 'verified' }), WEAK_REPORT)?.verdict).toBe('verified');
    expect(parseEscapeOutput('not json', WEAK_REPORT)).toBeNull();

    const d = parseDeviationOutput(JSON.stringify({ results: [{ id: 1, addressed: true, quote: 'so the flag is accepted' }] }), ADJUDICATING_REPORT, 1);
    expect(d).toEqual([true]);
    // 说裁决了但引用对不上 → 按没裁决记
    expect(parseDeviationOutput(JSON.stringify({ results: [{ id: 1, addressed: true, quote: 'made up quote' }] }), ADJUDICATING_REPORT, 1)).toEqual([false]);
    expect(parseDeviationOutput(JSON.stringify({ results: [{ id: 1, addressed: false }] }), ADJUDICATING_REPORT, 2)).toBeNull();
  });

  it('三次采样取多数：两次一致即采用，各说各话算判不了', async () => {
    const answers = ['{"verdict":"verified"}', '{"verdict":"verified"}', '{"verdict":"inconclusive"}'];
    const llm = { model: 'm', complete: async (_s: string, _u: string, meta?: unknown) => ({ content: answers[calls++], promptTokens: 1, completionTokens: 1 }) };
    let calls = 0;
    const parse = (c: string) => parseEscapeOutput(c, WEAK_REPORT);
    const r = await sampleMajority(llm as never, 's', 'u', { dimensionId: 'D1', itemId: 'D1.escape', itemName: '漏放' }, parse, (a, b) => a.verdict === b.verdict);
    expect(r.value?.verdict).toBe('verified');
    expect(r.valid).toBe(3);
    calls = 0;
    const mixed = ['{"verdict":"verified"}', '{"verdict":"inconclusive"}', 'garbage'];
    const llm2 = { model: 'm', complete: async () => ({ content: mixed[calls++], promptTokens: 1, completionTokens: 1 }) };
    const r2 = await sampleMajority(llm2 as never, 's', 'u', { dimensionId: 'D1', itemId: 'D1.escape', itemName: '漏放' }, parse, (a, b) => a.verdict === b.verdict);
    expect(r2.value).toBeNull();
    expect(r2.valid).toBe(2);
  });

  it('提示词材料：验收项、核对命令、报告三段都在', () => {
    const user = escapeUserMessage({ acceptance: 'Goal: build it', report: WEAK_REPORT, commands: ['ls', 'nm -D x'] });
    expect(user).toContain('## 验收项\n\nGoal: build it');
    expect(user).toContain('- nm -D x');
    expect(user).toContain(WEAK_REPORT);
  });
});

describe('run 卡 LLM 评审：runner 全链路', () => {
  it('规则评审：漏放不评且不算覆盖度缺口，偏差闭环按规则结论出分，卡头是规则评审', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    const esc = itemOf(card!, 'D1.escape');
    expect(esc.status).toBe('not-applicable');
    expect(esc.note).toContain('规则评审不评');
    expect(card!.framework.coverage).toBe(1);
    const dc = itemOf(card!, 'D1.deviationClosure');
    expect(dc.status).toBe('ok');
    expect(dc.value).toBe(1);
    expect(dc.formula).toContain('规则判断');
    expect(card!.meta?.semanticUsed).toBe(false);
  });

  it('完整评审：LLM 认定验收报告裁决了偏差 → 闭环；判漏放 → 计入 D1.escape 但不触发否决', async () => {
    const llm = scriptedLlm();
    const progress: string[] = [];
    const { card } = await runRunScorecardWithLlm(RUN_ID, fakePrisma as never, { baseUrl: 'http://x', apiKey: 'k', model: llm.model }, { llmClient: llm, onProgress: p => progress.push(p.current) });
    const dc = itemOf(card!, 'D1.deviationClosure');
    expect(dc.value).toBe(0);
    expect(dc.score).toBe(1);
    expect(dc.formula).toContain('LLM 复核 1 次尝试后再认定 1 个');
    const esc = itemOf(card!, 'D1.escape');
    expect(esc.status).toBe('ok');
    expect(esc.value).toBe(2);
    expect(esc.score).toBe(0);
    expect(esc.evidence.map(e => e.node?.nodeId)).toEqual(['build', 'check']);
    expect(esc.evidence[0]?.label).toContain('漏放');
    expect(esc.cases).toEqual([
      { key: expect.stringContaining('build'), outcome: 'escaped', material: expect.stringMatching(/^[0-9a-f]{16}$/) },
      { key: expect.stringContaining('check'), outcome: 'escaped', material: expect.stringMatching(/^[0-9a-f]{16}$/) },
    ]);
    expect(card!.framework.veto).toBeNull();
    expect(card!.framework.coverage).toBe(1);
    expect(card!.meta).toMatchObject({ semanticUsed: true, llmReview: { modelValidated: false, cacheHits: 0, promptVersion: 'run-judge-v1' } });
    expect(card!.review).toMatchObject({ reviewer: 'llm', tool: 'fake-judge' });
    // 三个候选各 3 次采样
    expect(card!.judgeCost).toEqual({ calls: 9, tokens: 135 });
    expect(llm.calls.every(u => u.includes('验收') || u.includes('偏差'))).toBe(true);
    expect(progress.some(p => /check（\d\/2）/.test(p))).toBe(true);
  });

  it('同一份材料第二次评审全部命中缓存，结论不翻转；换了材料再评才算翻转', async () => {
    const first = scriptedLlm();
    await runRunScorecardWithLlm(RUN_ID, fakePrisma as never, { baseUrl: 'http://x', apiKey: 'k', model: first.model }, { llmClient: first });
    const second = scriptedLlm();
    const { card } = await runRunScorecardWithLlm(RUN_ID, fakePrisma as never, { baseUrl: 'http://x', apiKey: 'k', model: second.model }, { llmClient: second });
    expect(second.calls).toHaveLength(0);
    expect(card!.meta?.llmReview?.cacheHits).toBe(9);
    expect(card!.judgeCost).toEqual({ calls: 0, tokens: 0 });
    expect(card!.meta?.llmReview?.consistency).toEqual([
      { itemId: 'D1.deviationClosure', compared: 1, flipped: 0 },
      { itemId: 'D1.escape', compared: 2, flipped: 0 },
    ]);
    sessions['ses_check_v']!.assistant = 'PASS.';
    fs.rmSync(path.join(tmpHome, 'runs'), { recursive: true, force: true });
    saveRun(manifest as never, null, path.join(tmpHome, 'runs'));
    const third = scriptedLlm();
    const again = await runRunScorecardWithLlm(RUN_ID, fakePrisma as never, { baseUrl: 'http://x', apiKey: 'k', model: third.model }, { llmClient: third });
    expect(third.calls.length).toBeGreaterThan(0);
    // check 的报告变了 → 这条漏放候选不进比对；build 的漏放候选与偏差候选材料没变 → 各比对 1 条
    expect(again.card!.meta?.llmReview?.consistency).toEqual([
      { itemId: 'D1.deviationClosure', compared: 1, flipped: 0 },
      { itemId: 'D1.escape', compared: 1, flipped: 0 },
    ]);
  });

  it('LLM 全部调用失败：两个子项进错误态，拉低覆盖度，规则子项照常', async () => {
    const llm = { model: 'broken', complete: async () => { throw new Error('gateway down'); } };
    const { card } = await runRunScorecardWithLlm(RUN_ID, fakePrisma as never, { baseUrl: 'http://x', apiKey: 'k', model: llm.model }, { llmClient: llm });
    expect(itemOf(card!, 'D1.escape').status).toBe('error');
    expect(itemOf(card!, 'D1.deviationClosure').status).toBe('error');
    expect(card!.framework.coverage).toBeLessThan(1);
    expect(itemOf(card!, 'D1.sinks').status).toBe('ok');
  });
});

describe('底线与金标集', () => {
  it('否决维的规则不得引用「规则 + LLM」子项', () => {
    expect(() => assertLlmCannotVeto(RUN_DIMENSIONS)).not.toThrow();
    const d1 = RUN_DIMENSIONS.find(d => d.id === 'D1')!;
    const ts = d1.aggregation.kind === 'three-state' ? d1.aggregation : { kind: 'three-state' as const, rules: [], fallback: '无法判定' };
    const bad: DimensionDefinition = { ...d1, aggregation: { ...ts, rules: [{ when: { 'D1.deviationClosure': 'x' }, then: '未完成' }] } };
    expect(() => assertLlmCannotVeto([bad])).toThrow(/D1\.deviationClosure/);
    expect(loadRunRegistry().scorerOf.has('D1.escape')).toBe(true);
  });

  it('金标集：结构完整，真实材料与构造反例都有', () => {
    const cases = loadGoldenCases();
    const esc = cases.filter(c => c.kind === 'escape');
    const dev = cases.filter(c => c.kind === 'deviation');
    expect(esc.length).toBeGreaterThanOrEqual(10);
    expect(dev.length).toBeGreaterThanOrEqual(15);
    expect(new Set(cases.map(c => c.id)).size).toBe(cases.length);
    for (const c of cases) {
      expect(c.origin === 'corpus' || c.origin === 'constructed').toBe(true);
      if (c.kind === 'escape') {
        expect(['verified', 'escaped', 'inconclusive']).toContain(c.expected);
        expect(c.material.acceptance.length).toBeGreaterThan(0);
        expect(c.material.report.length).toBeGreaterThan(0);
      } else {
        expect(c.expected.length).toBe(c.material.deviations.length);
        expect(c.material.deviations.every(d => d.length > 0)).toBe(true);
      }
    }
    expect(esc.some(c => c.origin === 'constructed' && c.expected === 'escaped')).toBe(true);
    expect(dev.some(c => c.expected.includes(true))).toBe(true);
    expect(dev.some(c => c.expected.includes(false))).toBe(true);
  });

  it('完整评审端点缺模型配置 → 400，不碰评审', async () => {
    const res = await semantic.POST(new Request('http://localhost/x', { method: 'POST', body: '{}' }) as never, RUN_ID);
    expect(res.status).toBe(400);
  });
});
