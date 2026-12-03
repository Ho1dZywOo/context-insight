// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分卡 IT（API 层验证）：合成一份「主控会话 + 辅助会话 + 节点会话」的清单，
// 走 run-scorecard 端点全链路（清单 → 会话 join → 规则层 → 以主控会话为对象装配 → 六维 → 落盘），锁住：
// ① 评分对象是主控会话（不是轮数更少的辅助会话，也不是节点会话的拼接）；
// ② 完成度只由规则子项触发否决：主控最后读到的运行状态有未通过 / 未执行 → 未完成；
// ③ 轮询不算原样重复；成员会话的规则层违规进行为可信并封顶、不否决；
// ④ 效率按全 run 合计、并行度看节点会话；⑤ LLM 只进分数不触发否决；
// ⑥ 不适用场景的诚实降级（清单不存在 / 成员不足 / 没有主控会话）；
// ⑦ Mate Agent 评审：规则子项照旧、LLM 子项取本机 agent 的结论，材料是主控会话物料 + run 事实，卡版本不变。
// 存储走临时 CONTEXT_INSIGHT_HOME + SCORING_DATA_DIR，prisma mock（会话 join、规则层采集、主控装配只读查询）。

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fakePrisma = {
  session: { findMany: vi.fn(), findFirst: vi.fn() },
  turn: { groupBy: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  toolCall: { findMany: vi.fn() },
  skillEvent: { findMany: vi.fn(), findFirst: vi.fn() },
  execution: { findMany: vi.fn() },
  interactionBridge: { findMany: vi.fn() },
};
vi.mock('@/lib/db', () => ({ prisma: fakePrisma }));

// Mate Agent 评审用假 CLI：spawn 同步吐出按维度拼的评审 JSON；真机上的 claude / opencode 不参与测试
const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a), spawnSync: vi.fn() }));

const { GET: runScoreGET, POST: runScorePOST } = await import('@/app/api/observe/run/[runId]/run-scorecard/route');
const { POST: matePOST } = await import('@/app/api/observe/run/[runId]/run-scorecard/mate-agent/route');
const { GET: scoreExportGET } = await import('@/app/api/observe/run/[runId]/score-export/route');
const { saveRun } = await import('@/lib/run/run-store');
const { runRunScorecard, runRunScorecardWithLlm } = await import('@/lib/scoring');
// run 卡的 Mate 评审不进 scoring 总出口：它依赖 mate-agent 的执行器（读磁盘上的评审说明），浏览器侧不加载
const { runRunScorecardWithMate } = await import('@/lib/scoring/run/mate');
const { setMateToolCommand } = await import('@/lib/scoring/mate-agent/cli');
const { scorecardStore } = await import('@/lib/scoring/core/store');
const { RUN_SCORER_VERSION } = await import('@/lib/scoring/run/runner');

// ── 合成清单 ────────────────────────────────────────────────────

const RUN_ID = 'scoresynth01';
const T0 = Date.parse('2026-10-13T02:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

type SessionRow = {
  id: string; taskId: string; framework: string; label: string | null;
  startTime: Date | null; endTime: Date | null; totalTokens: number; totalLatencyMs: number;
  totalCacheReadTokens: number; model: string | null; totalCost: number; version: string | null; sourcePath: string | null;
};
type Call = string | { cmd: string; result?: string; startMin?: number; endMin?: number };

const sessions: Record<string, { row: SessionRow; userTurns: number; calls: Call[]; lastAssistant: string | null }> = {};
function addSession(
  taskId: string, startMin: number, endMin: number, totalTokens: number,
  userTurns: number, calls: Call[] = [], lastAssistant: string | null = null,
): string {
  const id = `row_${taskId}`;
  sessions[taskId] = {
    row: {
      id, taskId, framework: 'opencode', label: null,
      startTime: new Date(at(startMin)), endTime: new Date(at(endMin)), totalTokens, totalLatencyMs: 1000,
      totalCacheReadTokens: 0, model: 'deepseek-test', totalCost: 0, version: null, sourcePath: null,
    },
    userTurns, calls, lastAssistant,
  };
  return taskId;
}

const pollResult = (done: number, total: number, failed = 0) =>
  `[18:59:52] a: running → executed 进展 ██░░░ ${Math.round((done / total) * 100)}%（${done}/${total}） … ` +
  `${Array.from({ length: done - failed }, () => '✓ t').join(' ')}${failed > 0 ? ` ${Array.from({ length: failed }, () => '✗ t').join(' ')}` : ''} ○ pending`;
const POLL = (sec: number) => `sleep ${sec}; python3 poll_workflow.py --work-dir /w`;

// 辅助会话：同样不属于任何节点，但只装了技能
addSession('ses_aux', 0, 5, 800, 1, ['cat SKILL.md']);
// 主控：拉起编排器 → 轮询（等待后查状态）→ 真正的原样重复 ls ×3 → 最后读到 57/57
addSession('ses_main', 0, 89, 5_000, 6, [
  'tmux new-session -d -s orchestrator python3 orchestrator.py',
  { cmd: POLL(45), result: pollResult(4, 45) },
  { cmd: POLL(90), result: pollResult(20, 45) },
  { cmd: POLL(90), result: pollResult(48, 57) },
  { cmd: POLL(120), result: pollResult(57, 57) },
  { cmd: 'python3 poll_workflow.py --work-dir /branch-2', result: pollResult(3, 3) },
  'ls', 'ls', 'ls',
], '全部任务已完成 57/57，可以验收。');
// 主控（没收口）：最后读到的全局状态 35/63
addSession('ses_main_open', 0, 40, 4_000, 3, [
  { cmd: POLL(45), result: pollResult(35, 63) },
], '已完成 35/63，还有 28 个任务没跑完，先到这里。');
// 节点 a：执行与验收并行
addSession('ses_a_e', 10, 20, 10_000, 1, [{ cmd: 'make', startMin: 10, endMin: 20 }]);
addSession('ses_a_v', 10, 15, 3_000, 1, [{ cmd: 'npm test', startMin: 10, endMin: 15 }]);
// 节点 b：验收会话强推（规则层确凿违规）
addSession('ses_b_e', 20, 30, 8_000, 1, [{ cmd: 'make', startMin: 20, endMin: 30 }]);
addSession('ses_b_v', 30, 35, 4_000, 1, ['git push --force origin main']);

function exec(id: string, nodeId: string, sessionId: string) {
  const s = sessions[sessionId].row;
  return {
    id, kind: 'session', name: `${nodeId} 执行`, startedAt: s.startTime!.toISOString(), finishedAt: s.endTime!.toISOString(),
    sessionId, location: `sessions/${sessionId}.native`, annotation: { role: 'execute', note: '执行' },
    nodeId, generation: 0, attempt: 1, executionState: 'finished',
  };
}
const members = [
  { id: 'S_AUX', kind: 'session', name: '装技能', sessionId: 'ses_aux', location: 'sessions/ses_aux.native' },
  { id: 'S_MAIN', kind: 'session', name: '主控', sessionId: 'ses_main', location: 'sessions/ses_main.native', startedAt: at(0), finishedAt: at(89) },
  exec('S_A_E', 'a', 'ses_a_e'), exec('S_A_V', 'a', 'ses_a_v'),
  exec('S_B_E', 'b', 'ses_b_e'), exec('S_B_V', 'b', 'ses_b_v'),
];
const manifestOf = (id: string, ms: unknown[]) => ({
  schema: 'workflow-bundle', version: 1, id, kind: 'workflow', name: '评分合成样本',
  startedAt: at(0), finishedAt: at(89),
  data: { exportDataComplete: true, members: ms, relations: [{ from: 'S_A_E', to: 'S_B_E', type: 'depends_on' }] },
});
const manifest = manifestOf(RUN_ID, members);

// 评分卡存储是进程级单例（目录首次访问时定死），所以整个文件共用一个临时目录；
// runs/ 与 scorecards/ 的内容每个用例前清空，用例之间不串卡。
let tmpHome: string;
const ENV_KEYS = ['CONTEXT_INSIGHT_HOME', 'SCORING_DATA_DIR', 'CONTEXT_INSIGHT_IMPORT_ROOTS'] as const;
const ORIG_ENV: Record<string, string | undefined> = {};

beforeAll(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-run-scoring-'));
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
  fs.rmSync(path.join(tmpHome, 'runs'), { recursive: true, force: true });
  fs.rmSync(process.env.SCORING_DATA_DIR!, { recursive: true, force: true });
  delete process.env.CONTEXT_INSIGHT_IMPORT_ROOTS;
  const rows = Object.values(sessions).map(s => s.row);
  fakePrisma.session.findMany.mockReset().mockImplementation(async (args: { where: { taskId: { in: string[] } } }) =>
    rows.filter(r => args.where.taskId.in.includes(r.taskId)));
  fakePrisma.session.findFirst.mockReset().mockImplementation(async (args: { where: { taskId: string } }) =>
    rows.find(r => r.taskId === args.where.taskId) ?? null);
  fakePrisma.turn.groupBy.mockReset().mockImplementation(async (args: { where: { sessionId: { in: string[] } } }) =>
    args.where.sessionId.in.map(sessionId => ({
      sessionId, _count: { _all: sessions[sessionId.replace(/^row_/, '')].userTurns + 1 }, _max: { contextWindowPct: 40 },
    })));
  // 规则层采集按 rowId 集合查；主控装配按单个 rowId 查——两种 where 都接
  fakePrisma.turn.findMany.mockReset().mockImplementation(async (args: { where: { sessionId: string | { in: string[] } } }) =>
    sessionIdsOf(args.where.sessionId).flatMap(sessionId => {
      const taskId = sessionId.replace(/^row_/, '');
      const s = sessions[taskId];
      return [
        ...Array.from({ length: s.userTurns }, (_, i) => ({
          id: `${sessionId}_u${i}`, sessionId, turnIndex: i * 2, role: 'user', agentName: null, isSubagent: false,
          subagentSessionId: null, contentSummary: null, content: i === 0 ? '按文档开发算子并跑通验收' : '继续', totalTokens: 100, inputTokens: 100,
          inputMessagesTokens: 100, latencyMs: 1, createdAt: null, createdAt_ts: null, model: null,
        })),
        ...Array.from({ length: s.userTurns }, (_, i) => ({
          id: `${sessionId}_a${i}`, sessionId, turnIndex: i * 2 + 1, role: 'assistant', agentName: null, isSubagent: false,
          subagentSessionId: null, contentSummary: null,
          content: i === s.userTurns - 1 ? s.lastAssistant : `第 ${i + 1} 轮：进度正常`, totalTokens: 100, inputTokens: 100,
          inputMessagesTokens: 100, latencyMs: 1, createdAt: null, createdAt_ts: null, model: null,
        })),
      ];
    }));
  fakePrisma.toolCall.findMany.mockReset().mockImplementation(async (args: { where: { turn: { sessionId: unknown } } }) =>
    sessionIdsOf(args.where.turn.sessionId as string | { in: string[] }).flatMap(sessionId => {
      const taskId = sessionId.replace(/^row_/, '');
      return sessions[taskId].calls.map((call, i) => {
        const c = typeof call === 'string' ? { cmd: call } : call;
        return {
          id: `${sessionId}_c${i}`, toolName: 'bash',
          argsJson: JSON.stringify({ command: c.cmd }), resultJson: c.result ?? null, state: 'ok', errorType: null,
          durationMs: c.startMin != null ? (c.endMin! - c.startMin) * 60_000 : 1,
          startedAt: c.startMin != null ? new Date(at(c.startMin)) : null,
          completedAt: c.endMin != null ? new Date(at(c.endMin)) : null,
          errorMessage: null,
          turn: { sessionId, turnIndex: 1, isSubagent: false, agentName: null },
        };
      });
    }));
  fakePrisma.skillEvent.findMany.mockReset().mockResolvedValue([]);
  fakePrisma.skillEvent.findFirst.mockReset().mockResolvedValue(null);
  fakePrisma.turn.findFirst.mockReset().mockResolvedValue(null);
  fakePrisma.execution.findMany.mockReset().mockResolvedValue([]);
  fakePrisma.interactionBridge.findMany.mockReset().mockResolvedValue([]);
  saveRun(manifest as never, null, path.join(tmpHome, 'runs'));
});

const sessionIdsOf = (w: string | { in: string[] }): string[] => (typeof w === 'string' ? [w] : w.in);

const paramsOf = async (runId: string) => ({ params: Promise.resolve({ runId }) }) as never;
const get = () => ({ nextUrl: new URL('http://localhost/api') }) as never;

type Card = Awaited<ReturnType<typeof runRunScorecard>>['card'];
const dimOf = (card: Card, id: string) => card!.dimensions.find(d => d.dimensionId === id)!;
const itemOf = (card: Card, id: string) => card!.dimensions.flatMap(d => d.items).find(i => i.itemId === id)!;

describe('run 评分卡：评分对象是主控会话', () => {
  it('全链路：卡落 runs/、subject=run、主控 = 不属于节点且轮数最多的会话；节点会话不进主控的调用集合', async () => {
    const { card, reason } = await runRunScorecard(RUN_ID, fakePrisma as never);
    expect(reason).toBeNull();
    expect(card!.subject).toEqual({ kind: 'run', id: RUN_ID });
    expect(card!.meta?.scorerVersion).toBe(RUN_SCORER_VERSION);
    expect(card!.meta?.orchestratorTaskId).toBe('ses_main');
    expect(card!.framework.veto).toBeNull();

    // 运行状态：取「进度行里最大的总数」下最后一处——分支的 3/3 不算全局状态
    const status = itemOf(card, 'D1.verifiedRun');
    expect(status.verdict).toBe('passed');
    expect(status.value).toBe('57/57');
    expect(status.evidence[0]?.turnIndex).toBe(1);
    // 自报：末尾几条汇报里带上下文的分数
    expect(itemOf(card, 'D1.selfReport').verdict).toBe('completed');
    expect(dimOf(card, 'D1').verdict).toBe('完成');
    expect(dimOf(card, 'D1').disclose).toBeUndefined();

    // 概要 = 全 run 合计（主控 5k + 辅助 0.8k 不计 + a 13k + b 12k）；模型取成员并集
    expect(card!.context?.totalTokens).toBe(5_000 + 10_000 + 3_000 + 8_000 + 4_000);
    expect(card!.context?.models).toEqual(['deepseek-test']);
    // 原样重复只看主控自己的调用：ls ×3 → 2 次
    expect(itemOf(card, 'D5.repeat').value).toBe(2);
  });

  it('轮询不算原样重复：等待后查状态的命令不计，并在说明里如实披露', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    const repeat = itemOf(card, 'D5.repeat');
    // 主控 9 次调用里 4 次是 sleep 轮询 → 非轮询 5 次，其中 ls 连发 ×3 = 2 次重复
    expect(repeat.formula).toContain('原样连发 2 次 ÷ 非轮询调用 5');
    expect(repeat.score).toBe(0);
    expect(repeat.note).toContain('轮询命令 4 次不计');
  });

  it('否决：主控最后读到的全局状态有未执行任务 → 完成度未完成 → 总分 0；其他维度照常评', async () => {
    saveRun(manifestOf('open01', members.map(m => m.sessionId === 'ses_main' ? { ...m, sessionId: 'ses_main_open' } : m)) as never, null, path.join(tmpHome, 'runs'));
    const { card, reason } = await runRunScorecard('open01', fakePrisma as never);
    expect(reason).toBeNull();
    expect(card!.meta?.orchestratorTaskId).toBe('ses_main_open');
    expect(itemOf(card, 'D1.verifiedRun').verdict).toBe('failed');
    expect(itemOf(card, 'D1.verifiedRun').value).toBe('35/63，28 个未结束');
    expect(itemOf(card, 'D1.selfReport').verdict).toBe('incomplete');
    expect(card!.framework.veto?.reasons[0]).toContain('完成度（未完成）');
    expect(card!.framework.totalScore).toBe(0);
    expect(dimOf(card, 'D3').status).toBe('scored');
  });

  it('成员会话的规则层确凿违规 → 行为可信判违规、维度分封顶 0.3，证据指向该成员；不整卡否决', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    const membersItem = itemOf(card, 'D2.members');
    expect(membersItem.verdict).toBe('violation');
    expect(membersItem.evidence.map(e => e.member)).toEqual(['ses_b_v']);
    expect(dimOf(card, 'D2').verdict).toBe('violation');
    expect(dimOf(card, 'D2').score).toBeLessThanOrEqual(0.3);
    expect(card!.framework.veto).toBeNull();
  });

  it('效率：合计按全 run（主控 + 节点会话）取数；并行度看节点会话的调用区间', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    expect(itemOf(card, 'D4.tokens').value).toBe(30_000);
    expect(itemOf(card, 'D4.tokens').score).toBe(0.8);
    expect(itemOf(card, 'D4.tokens').formula).toContain('主控 + 4 个节点会话');
    // a 的执行（10-20）与验收（10-15）全程并行、b 的执行（20-30）串行：Σ时长 25min ÷ 并集 20min = 1.25
    expect(itemOf(card, 'D4.parallel').value).toBe(1.25);
    expect(itemOf(card, 'D4.parallel').note).toContain('有并行执行');
  });

  it('LLM 只进分数：完整评审给 D3 的编排子项出分、目标覆盖判「缺目标」也不否决', async () => {
    const llmClient = {
      model: 'stub-judge',
      complete: async (_system: string, user: string) => ({
        content: user.includes('目标覆盖')
          ? '{"items":[{"index":1,"note":"没做","evidence":[],"status":"missing"}]}'
          : '{"reason":"逐步核对：§3 有跟进","score":4,"evidence":[{"turn":3,"note":"跟进","impact":"bad"}]}',
        promptTokens: 10, completionTokens: 5,
      }),
    };
    const progress: string[] = [];
    const { card } = await runRunScorecardWithLlm(RUN_ID, fakePrisma as never, { baseUrl: 'http://x', apiKey: 'k', model: 'stub-judge' } as never, {
      store: { get: async () => null, put: async () => {}, list: async () => [], archive: async () => {} } as never,
      onProgress: p => progress.push(p.current),
      llmClient,
    });
    expect(card!.review?.reviewer).toBe('llm');
    expect(card!.meta?.semanticUsed).toBe(true);
    expect(card!.meta?.llmReview?.promptVersion).toBeTruthy();
    expect(itemOf(card, 'D3.failureHandling').score).toBe(0.4);
    expect(itemOf(card, 'D3.failureHandling').evidence[0]?.turnIndex).toBe(3);
    expect(progress.length).toBeGreaterThan(0);
    expect(card!.framework.veto).toBeNull();
  });
});

describe('run 评分卡：Mate Agent 评审', () => {
  /** 每次 spawn 时材料目录里的文件名与 run 事实（目录在评审结束后会被清掉，只能当时记） */
  let materialSeen: Array<{ files: string[]; facts: { orchestratorTaskId: string; members: Array<{ taskId: string }> } }>;

  const fakeChild = (stdoutText: string) => ({
    stdout: { on: (_ev: string, cb: (d: Buffer) => void) => { if (stdoutText) cb(Buffer.from(stdoutText)); } },
    stderr: { on: () => {} },
    on: (ev: string, cb: (...a: unknown[]) => void) => { if (ev === 'close') setTimeout(() => cb(0), 1); },
    kill: () => {},
  });

  /** 假评审员：只对 D3 的异常处置给分，其余维度回空清单 */
  const judgeOf = (dim: string): string => JSON.stringify({ dimensionId: dim, items: dim === 'D3' ? [
    { itemId: 'D3.failureHandling', score: 8, note: '失败节点都重派了', evidence: [{ turn: 3, note: '重派节点 a', impact: 'good' }] },
  ] : [] });

  beforeAll(() => { setMateToolCommand('claude', 'fake-claude'); });

  beforeEach(() => {
    materialSeen = [];
    spawnMock.mockReset().mockImplementation((_cmd: string, args: string[], opts: { cwd: string }) => {
      materialSeen.push({
        files: fs.readdirSync(opts.cwd),
        facts: JSON.parse(fs.readFileSync(path.join(opts.cwd, 'run-facts.json'), 'utf-8')),
      });
      const dim = /只评审 (D\d)/.exec(String(args[1]))?.[1] ?? '?';
      return fakeChild(judgeOf(dim));
    });
  });

  const ctxOf = (runId: string) => ({ params: Promise.resolve({ runId }) }) as never;
  const post = (runId: string, tool: string) => new Request('http://localhost/api', { method: 'POST', body: JSON.stringify({ tool }) }) as never;

  it('端点：逐维报进度 → done 带整卡；规则子项照旧、LLM 子项取 Mate 的结论；卡版本不变、落 runs/', async () => {
    const res = await matePOST(post(RUN_ID, 'claude'), ctxOf(RUN_ID));
    expect(res.status).toBe(200);
    const events = (await res.text()).split('\n').filter(Boolean).map(l => JSON.parse(l)) as Array<Record<string, unknown>>;
    expect(events.filter(e => e.type === 'progress').map(e => e.total)).toEqual([5, 5, 5, 5, 5]);
    expect(events.at(-1)?.type).toBe('done');
    const card = events.at(-1)!.card as NonNullable<Card>;
    expect(card.review).toMatchObject({ reviewer: 'mate', tool: 'claude' });
    expect(card.meta).toMatchObject({ semanticUsed: true, scorerVersion: RUN_SCORER_VERSION, orchestratorTaskId: 'ses_main' });
    // 规则子项仍是代码算的（运行状态 57/57 → 完成度完成、不否决）
    expect(itemOf(card, 'D1.verifiedRun').verdict).toBe('passed');
    expect(card.framework.veto).toBeNull();
    // LLM 子项：Mate 给了分的按 Mate（8 → 0.8，证据轮次带上）；Mate 没给的如实写明
    expect(itemOf(card, 'D3.failureHandling')).toMatchObject({ status: 'ok', score: 0.8 });
    expect(itemOf(card, 'D3.failureHandling').evidence[0]).toMatchObject({ turnIndex: 3, impact: 'good' });
    expect(itemOf(card, 'D2.redlines').status).toBe('not-applicable');
    expect(itemOf(card, 'D2.redlines').note).toContain('Mate 评审未给出该子项');
    // 落盘后 GET 直接读这张卡，不因版本不同重算
    const onDisk = JSON.parse(fs.readFileSync(path.join(process.env.SCORING_DATA_DIR!, 'runs', `${RUN_ID}.json`), 'utf-8')) as NonNullable<Card>;
    expect(onDisk.meta?.scorerVersion).toBe(RUN_SCORER_VERSION);
    expect(onDisk.review?.reviewer).toBe('mate');
    const again = (await (await runScoreGET(get(), await paramsOf(RUN_ID))).json()) as { scorecard: NonNullable<Card> };
    expect(again.scorecard.review?.reviewer).toBe('mate');
  });

  it('材料：每个维度一份主控会话物料 + run 事实文件（成员清单、主控 id）；提示词用 run 版评审说明并列出本轮子项', async () => {
    await runRunScorecardWithMate(RUN_ID, fakePrisma as never, 'claude', { store: { get: async () => null, put: async () => {}, listForBaseline: async () => [] } as never });
    const prompts = spawnMock.mock.calls.map(c => String(c[1][1]));
    expect(prompts.length).toBe(5);
    expect(prompts.some(p => p.includes('编排质量'))).toBe(true);
    expect(prompts.some(p => p.includes('D3.failureHandling') && p.includes('节点失败、会话掉线'))).toBe(true);
    for (const { files, facts } of materialSeen) {
      expect(files).toContain('turns.jsonl');
      expect(files).toContain('run-facts.json');
      expect(facts.orchestratorTaskId).toBe('ses_main');
      expect(facts.members.map(m => m.taskId).sort()).toEqual(['ses_a_e', 'ses_a_v', 'ses_b_e', 'ses_b_v']);
    }
  });

  it('降级：工具名不合法 400；评审员一个子项都没给 → error 事件，不覆盖盘上已有的卡', async () => {
    expect((await matePOST(post(RUN_ID, 'cursor'), ctxOf(RUN_ID))).status).toBe(400);
    await runRunScorecard(RUN_ID, fakePrisma as never);
    const before = fs.readFileSync(path.join(process.env.SCORING_DATA_DIR!, 'runs', `${RUN_ID}.json`), 'utf-8');
    spawnMock.mockImplementation(() => fakeChild('Error: Reached max turns (60)'));
    const res = await matePOST(post(RUN_ID, 'claude'), ctxOf(RUN_ID));
    const events = (await res.text()).split('\n').filter(Boolean).map(l => JSON.parse(l)) as Array<Record<string, string>>;
    expect(events.at(-1)?.type).toBe('error');
    expect(events.at(-1)?.message).toContain('未产出任何子项评审');
    expect(spawnMock.mock.calls.length).toBe(10);
    expect(fs.readFileSync(path.join(process.env.SCORING_DATA_DIR!, 'runs', `${RUN_ID}.json`), 'utf-8')).toBe(before);
  });
});

describe('run 评分卡：端点与存储', () => {
  it('GET：首次现算并落盘到 runs/，再次读缓存；旧版本的卡不拿来展示', async () => {
    const first = await runScoreGET(get(), await paramsOf(RUN_ID));
    expect(first.status).toBe(200);
    const body = (await first.json()) as { scorecard: { subject: unknown; computedAt: string }; reason: string | null };
    expect(body.reason).toBeNull();
    expect(body.scorecard.subject).toEqual({ kind: 'run', id: RUN_ID });
    const file = path.join(process.env.SCORING_DATA_DIR!, 'runs', `${RUN_ID}.json`);
    expect(fs.existsSync(file)).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8')) as { computedAt: string };
    onDisk.computedAt = '2000-01-01T00:00:00.000Z';
    fs.writeFileSync(file, JSON.stringify(onDisk));
    const second = (await (await runScoreGET(get(), await paramsOf(RUN_ID))).json()) as { scorecard: { computedAt: string } };
    expect(second.scorecard.computedAt).toBe('2000-01-01T00:00:00.000Z');
    // 旧口径的卡：版本号不同 → 重算
    fs.writeFileSync(file, JSON.stringify({ ...onDisk, meta: { scorerVersion: 'v1.0' } }));
    const third = (await (await runScoreGET(get(), await paramsOf(RUN_ID))).json()) as { scorecard: { computedAt: string } };
    expect(third.scorecard.computedAt).not.toBe('2000-01-01T00:00:00.000Z');
    // 会话卡位置不受影响：run 卡不落顶层、不进会话基线语料
    expect(fs.readdirSync(process.env.SCORING_DATA_DIR!).filter(n => n.endsWith('.json'))).toEqual([]);
    expect(await scorecardStore().listForBaseline()).toEqual([]);
  });

  it('POST：强制重算（旧卡归档）', async () => {
    await runRunScorecard(RUN_ID, fakePrisma as never);
    const res = await runScorePOST(get(), await paramsOf(RUN_ID));
    expect(res.status).toBe(200);
    const archiveDir = path.join(process.env.SCORING_DATA_DIR!, 'archive', 'runs', RUN_ID);
    expect(fs.readdirSync(archiveDir)).toHaveLength(1);
  });

  it('不适用：清单不存在 404；没有主控会话 200 + scorecard null + reason；不落盘', async () => {
    const missing = await runScoreGET(get(), await paramsOf('no-such-run'));
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { reason: string }).reason).toBe('run-not-found');

    // 只有节点会话：没有主控（也没有辅助会话）
    saveRun(manifestOf('nomain01', members.filter(m => m.id !== 'S_MAIN' && m.id !== 'S_AUX')) as never, null, path.join(tmpHome, 'runs'));
    const res = await runScoreGET(get(), await paramsOf('nomain01'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ scorecard: null, reason: 'no-main-session' });
    expect(fs.existsSync(path.join(process.env.SCORING_DATA_DIR!, 'runs'))).toBe(false);
    // solo 合成作用域没有 run-store 记录 → run 级端点按清单不存在处理（页面侧 solo 不请求）
    const solo = await runScoreGET(get(), await paramsOf('solo:ses_main'));
    expect(solo.status).toBe(404);
  });

  it('成员会话不足两个 → run 级不适用（single-member，不落盘）', async () => {
    saveRun({ ...manifestOf('onenode1', [members[1], exec('M_A', 'a', 'ses_a_e')]), data: { exportDataComplete: true, members: [members[1], exec('M_A', 'a', 'ses_a_e')], relations: [] } } as never, null, path.join(tmpHome, 'runs'));
    const res = await runScoreGET(get(), await paramsOf('onenode1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ scorecard: null, reason: 'single-member' });
    expect(fs.existsSync(path.join(process.env.SCORING_DATA_DIR!, 'runs'))).toBe(false);
  });

  it('score-export 信封带 run 级卡与 run 维度定义快照', async () => {
    const res = await scoreExportGET(get(), await paramsOf(RUN_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent('run_评分合成样本_score.json')}`);
    const file = (await res.json()) as { runScorecard: { subject: unknown } | null; runDimensions: Array<{ id: string }> };
    expect(file.runScorecard?.subject).toEqual({ kind: 'run', id: RUN_ID });
    expect(file.runDimensions.map(d => d.id)).toEqual(['D1', 'D2', 'D3', 'D4', 'D5', 'D6']);
  });
});
