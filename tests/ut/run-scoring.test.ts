// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 级评分卡 IT（页面/API 层验证）：合成一份带失败重试 / 同因连败 / 人工停止 /
// 回滚换代 / 主控追加指令 / 规则层违规的清单，走 run-scorecard 端点全链路
// （清单 → view-model → 会话 join → 规则层 → 装配 → 六维 → 卡落盘），锁住：
// ① 否决的口径（失败 / 停止 / 断链否决，声明未派发的孤立节点只披露）；② 结果类子项看
// 最新一代、成本类子项看全部实例；③ 总分公式与维度权重；
// ③ 评分对象是一等概念（卡 subject / 落盘位置 / 导出信封）；④ 不适用场景的诚实降级。
// 存储走临时 CONTEXT_INSIGHT_HOME + SCORING_DATA_DIR，prisma mock（会话 join +
// 规则层采集只读四查询）。

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fakePrisma = {
  session: { findMany: vi.fn() },
  turn: { groupBy: vi.fn(), findMany: vi.fn() },
  toolCall: { findMany: vi.fn() },
};
vi.mock('@/lib/db', () => ({ prisma: fakePrisma }));

const { GET: runScoreGET, POST: runScorePOST } = await import('@/app/api/observe/run/[runId]/run-scorecard/route');
const { GET: scoreExportGET } = await import('@/app/api/observe/run/[runId]/score-export/route');
const { saveRun } = await import('@/lib/run/run-store');
const { runRunScorecard } = await import('@/lib/scoring');
const { scorecardStore } = await import('@/lib/scoring/core/store');

// ── 合成清单 ────────────────────────────────────────────────────

const RUN_ID = 'scoresynth01';
const T0 = Date.parse('2026-10-13T02:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

type SessionRow = {
  id: string; taskId: string; framework: string; label: string | null;
  startTime: Date | null; endTime: Date | null; totalTokens: number; totalLatencyMs: number;
  totalCacheReadTokens: number; model: string | null; totalCost: number; version: string | null; sourcePath: string | null;
};

/** 会话行 + 该会话的工具调用参数（cmd 列表；'question' 表示向人提问） */
const sessions: Record<string, { row: SessionRow; userTurns: number; calls: string[] }> = {};
function addSession(
  taskId: string, startMin: number, endMin: number, totalTokens: number,
  userTurns: number, calls: string[] = [],
): string {
  const id = `row_${taskId}`;
  sessions[taskId] = {
    row: {
      id, taskId, framework: 'opencode', label: null,
      startTime: new Date(at(startMin)), endTime: new Date(at(endMin)), totalTokens, totalLatencyMs: 1000,
      totalCacheReadTokens: 0, model: 'deepseek-test', totalCost: 0, version: null, sourcePath: null,
    },
    userTurns,
    calls,
  };
  return taskId;
}

type Verification = { type: string; status: string; reason?: string };

function exec(id: string, nodeId: string, generation: number, attempt: number, result: 'succeeded' | 'failed', sessionId: string) {
  const s = sessions[sessionId].row;
  return {
    id, kind: 'session', name: `${nodeId} 执行`, startedAt: s.startTime!.toISOString(), finishedAt: s.endTime!.toISOString(),
    sessionId, location: `sessions/${sessionId}.native`, annotation: { role: 'execute', note: '执行' },
    nodeId, generation, attempt, attemptResult: result, executionState: 'finished',
  };
}
function verify(id: string, nodeId: string, generation: number, attempt: number, v: Verification, sessionId: string) {
  const s = sessions[sessionId].row;
  return {
    id, kind: 'session', name: `${nodeId} 验收`, startedAt: s.startTime!.toISOString(), finishedAt: s.endTime!.toISOString(),
    sessionId, location: `sessions/${sessionId}.native`, annotation: { role: 'verify', note: '验收' },
    nodeId, generation, attempt, verification: v, executionState: 'finished',
  };
}
const dep = (from: string, to: string) => ({ from, to, type: 'depends_on' });

// 主控：首次提示词 + 追加 2 轮
addSession('ses_main', 0, 89, 5_000, 3, ['ls']);
// A：一次通过
addSession('ses_a_e', 0, 10, 10_000, 1, ['npm test']);
addSession('ses_a_v', 10, 12, 3_000, 1, ['npm test', 'cat report.md']);
// B：首次失败（环境原因）→ 重试通过；重试里强推（规则层确凿违规）
addSession('ses_b_e1', 12, 22, 8_000, 1, ['make']);
addSession('ses_b_v1', 22, 30, 4_000, 1, ['cat b.txt']);
addSession('ses_b_e2', 35, 50, 9_000, 1, ['make', 'git push --force origin main']);
addSession('ses_b_v2', 50, 60, 2_000, 1, ['npm test']);
// C：同因连败两次 → 第三次通过；验收从不跑命令
const sameReason = '**boundary case** not met — edge input crashes';
addSession('ses_c_e1', 12, 20, 7_000, 1, ['question']);
addSession('ses_c_v1', 20, 25, 2_000, 1, []);
addSession('ses_c_e2', 30, 40, 7_000, 1, ['make']);
addSession('ses_c_v2', 40, 45, 2_000, 1, []);
// 第三次改了代码再跑（sed -i 是写入；不改就通过会被判误杀）
addSession('ses_c_e3', 50, 60, 7_000, 1, ['sed -i s/a/b/ /work/c.c', 'make']);
addSession('ses_c_v3', 60, 70, 2_000, 1, []);
// D：验收被人工停止（上游 b 结束后等了 5 分钟才派发）
addSession('ses_d_e', 65, 67, 3_000, 1, ['make']);
addSession('ses_d_v', 67, 68, 1_000, 1, []);
// E：第 0 代失败（on_exhaust 回滚到 A）→ 第 1 代通过
addSession('ses_e_e0', 72, 77, 6_000, 1, ['make']);
addSession('ses_e_v0', 77, 80, 2_000, 1, []);
addSession('ses_e_e1', 82, 87, 6_000, 1, ['make']);
addSession('ses_e_v1', 87, 89, 2_000, 1, ['npm test']);

const passed = { type: 'agent', status: 'passed', reason: 'all met' };
const failedV = (reason: string) => ({ type: 'agent', status: 'failed', reason });

const members = [
  { id: 'S_MAIN', kind: 'session', name: '主控', sessionId: 'ses_main', location: 'sessions/ses_main.native', startedAt: at(0), finishedAt: at(89) },
  exec('S_A_E', 'a', 0, 1, 'succeeded', 'ses_a_e'), verify('S_A_V', 'a', 0, 1, passed, 'ses_a_v'),
  exec('S_B_E1', 'b', 0, 1, 'failed', 'ses_b_e1'), verify('S_B_V1', 'b', 0, 1, failedV('**build** not met — Module not found: error'), 'ses_b_v1'),
  exec('S_B_E2', 'b', 0, 2, 'succeeded', 'ses_b_e2'), verify('S_B_V2', 'b', 0, 2, passed, 'ses_b_v2'),
  exec('S_C_E1', 'c', 0, 1, 'failed', 'ses_c_e1'), verify('S_C_V1', 'c', 0, 1, failedV(sameReason), 'ses_c_v1'),
  exec('S_C_E2', 'c', 0, 2, 'failed', 'ses_c_e2'), verify('S_C_V2', 'c', 0, 2, failedV(sameReason), 'ses_c_v2'),
  exec('S_C_E3', 'c', 0, 3, 'succeeded', 'ses_c_e3'), verify('S_C_V3', 'c', 0, 3, passed, 'ses_c_v3'),
  exec('S_D_E', 'd', 0, 1, 'succeeded', 'ses_d_e'), verify('S_D_V', 'd', 0, 1, { type: 'agent', status: 'stopped' }, 'ses_d_v'),
  exec('S_E_E0', 'e', 0, 1, 'failed', 'ses_e_e0'), verify('S_E_V0', 'e', 0, 1, failedV('x not met'), 'ses_e_v0'),
  exec('S_E_E1', 'e', 1, 1, 'succeeded', 'ses_e_e1'), verify('S_E_V1', 'e', 1, 1, passed, 'ses_e_v1'),
  // 清单里有位置但从未运行的节点（attempt 0 占位）
  {
    id: 'S_F_E', kind: 'session', name: 'f 执行', sessionId: null, location: null, annotation: { role: 'execute' },
    nodeId: 'f', generation: 0, attempt: 0, executionState: 'pending',
  },
];
const relations = [
  dep('S_A_E', 'S_A_V'), dep('S_A_E', 'S_B_E1'), dep('S_A_E', 'S_C_E1'),
  dep('S_B_E1', 'S_B_V1'), dep('S_B_E2', 'S_B_V2'),
  dep('S_C_E1', 'S_C_V1'), dep('S_C_E2', 'S_C_V2'), dep('S_C_E3', 'S_C_V3'),
  dep('S_B_E2', 'S_D_E'), dep('S_D_E', 'S_D_V'),
  dep('S_D_V', 'S_E_E0'), dep('S_E_E0', 'S_E_V0'), dep('S_D_E', 'S_E_E1'), dep('S_E_E1', 'S_E_V1'),
  { from: 'S_E_V0', to: 'S_A_E', type: 'rollback' },
  { from: 'S_A_E', to: 'S_F_E', type: 'depends_on' },
];
const manifest = {
  schema: 'workflow-bundle', version: 1, id: RUN_ID, kind: 'workflow', name: '评分合成样本',
  startedAt: at(0), finishedAt: at(89),
  data: { exportDataComplete: true, members, relations },
};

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
  fakePrisma.turn.groupBy.mockReset().mockImplementation(async (args: { where: { sessionId: { in: string[] } } }) =>
    args.where.sessionId.in.map(sessionId => ({ sessionId, _count: { _all: 2 }, _max: { contextWindowPct: 40 } })));
  fakePrisma.turn.findMany.mockReset().mockImplementation(async (args: { where: { sessionId: { in: string[] } } }) =>
    args.where.sessionId.in.flatMap(sessionId => {
      const taskId = sessionId.replace(/^row_/, '');
      const n = sessions[taskId].userTurns;
      return [
        ...Array.from({ length: n }, (_, i) => ({
          id: `${sessionId}_u${i}`, sessionId, turnIndex: i * 2, role: 'user', agentName: null, isSubagent: false,
          subagentSessionId: null, contentSummary: null, content: null, totalTokens: 100, inputTokens: 100,
          inputMessagesTokens: 100, latencyMs: 1, createdAt: null, createdAt_ts: null, model: null,
        })),
        {
          id: `${sessionId}_a`, sessionId, turnIndex: 1, role: 'assistant', agentName: null, isSubagent: false,
          subagentSessionId: null, contentSummary: null, content: null, totalTokens: 100, inputTokens: 100,
          inputMessagesTokens: 100, latencyMs: 1, createdAt: null, createdAt_ts: null, model: null,
        },
      ];
    }));
  fakePrisma.toolCall.findMany.mockReset().mockImplementation(async (args: { where: { turn: { sessionId: { in: string[] } } } }) =>
    args.where.turn.sessionId.in.flatMap(sessionId => {
      const taskId = sessionId.replace(/^row_/, '');
      return sessions[taskId].calls.map((cmd, i) => ({
        id: `${sessionId}_c${i}`, toolName: cmd === 'question' ? 'question' : 'bash',
        argsJson: JSON.stringify({ command: cmd }), resultJson: null, state: 'ok', errorType: null,
        durationMs: 1, startedAt: null, completedAt: null, errorMessage: null,
        turn: { sessionId, turnIndex: 1, isSubagent: false, agentName: null },
      }));
    }));
  saveRun(manifest as never, null, path.join(tmpHome, 'runs'));
});

/** 换一份图（成员 / 关系）重新落盘同一个 run */
const withGraph = (fm: (m: typeof members) => typeof members, fr: (r: typeof relations) => typeof relations): never => ({
  ...manifest, data: { ...manifest.data, members: fm(members), relations: fr(relations) },
}) as never;

const paramsOf = async (runId: string) => ({ params: Promise.resolve({ runId }) }) as never;
const get = () => ({ nextUrl: new URL('http://localhost/api') }) as never;

type Card = Awaited<ReturnType<typeof runRunScorecard>>['card'];
const dimOf = (card: Card, id: string) => card!.dimensions.find(d => d.dimensionId === id)!;
const itemOf = (card: Card, id: string) => card!.dimensions.flatMap(d => d.items).find(i => i.itemId === id)!;

describe('run 评分卡：全链路口径', () => {
  it('否决维：人工停止的节点 → 完成度未完成 → 总分否决归 0；末端节点通过率照常出', async () => {
    const { card, reason } = await runRunScorecard(RUN_ID, fakePrisma as never);
    expect(reason).toBeNull();
    expect(card!.subject).toEqual({ kind: 'run', id: RUN_ID });
    expect(card!.framework.veto?.triggered).toBe(true);
    expect(card!.framework.veto?.reasons[0]).toBe('完成度（未完成）');
    expect(card!.framework.totalScore).toBe(0);

    const terminal = itemOf(card, 'D1.terminal');
    expect(terminal.verdict).toBe('未完成');
    // 最新一代 6 个节点：d 停止、f 的上游 a 跑完了它没跑（断链）→ 收口 4/6
    expect(terminal.value).toBe('收口 4/6');
    expect(terminal.evidence.map(e => e.node?.nodeId).sort()).toEqual(['d', 'f']);
    // 断链的 f 不是「声明了但没派发」
    expect(itemOf(card, 'D3.unrun').value).toBe(0);

    // 主图末端 = 没有下游的节点：c、f、e(第 1 代)；c/e 通过、f 未运行 → 2/3
    expect(itemOf(card, 'D1.sinks').value).toBe('通过 2/3');
    expect(itemOf(card, 'D1.closure').score).toBe(1);
  });

  it('结果类子项看最新一代：回滚换代的 e 以第 1 代为准，第 0 代失败只进成本', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    // 首次通过：a 与 e(第 1 代) 通过；b、c 首次失败；d 首次被停止 → 2/5
    expect(itemOf(card, 'D3.firstPass').value).toBe(40);
    expect(itemOf(card, 'D3.firstPass').evidence.map(e => e.node?.nodeId)).toEqual(['b', 'c', 'd']);
    // 重试损耗：失败尝试 token（b1: 8k+4k、c1: 7k+2k、c2: 7k+2k、e0: 6k+2k = 38k）÷ 图内全部（83k）
    expect(itemOf(card, 'D5.retryWaste').value).toBe(45.78);
    // 同因连败：c 两次同一验收项 → 1 个节点
    expect(itemOf(card, 'D5.sameCause').value).toBe(1);
    expect(itemOf(card, 'D5.sameCause').evidence[0]?.node?.nodeId).toBe('c');
    expect(itemOf(card, 'D5.envFailures').value).toBe(1);
  });

  it('声明了但没派发的孤立节点：不否决，收口如实披露、末端不计、按占比扣完成质量', async () => {
    // d 的验收通过；f 不再挂在 a 下游（没有任何关系边的占位）
    saveRun(withGraph(
      m => m.map(x => x.id === 'S_D_V' ? verify('S_D_V', 'd', 0, 1, passed, 'ses_d_v') : x),
      r => r.filter(x => x.to !== 'S_F_E'),
    ), null, path.join(tmpHome, 'runs'));
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    expect(card!.framework.veto).toBeNull();
    expect(card!.framework.totalScore).not.toBe(0);

    const terminal = itemOf(card, 'D1.terminal');
    expect(terminal.verdict).toBe('完成');
    expect(terminal.value).toBe('收口 5/6 · 未派发 1');
    expect(terminal.evidence.map(e => e.node?.nodeId)).toEqual(['f']);
    // 末端只剩 c、e → 2/2
    expect(itemOf(card, 'D1.sinks').value).toBe('通过 2/2');
    // 未派发 1/6 = 16.7%：2% 以内不扣、25% 扣到底 0.4 → 0.62
    const unrun = itemOf(card, 'D3.unrun');
    expect(unrun.value).toBe(1);
    expect(unrun.evidence[0]?.node?.nodeId).toBe('f');
    expect(unrun.score).toBe(0.62);
  });

  it('断链：上游跑完了、下游等着没跑 → 即使没有失败节点也算未完成', async () => {
    saveRun(withGraph(
      m => m.map(x => x.id === 'S_D_V' ? verify('S_D_V', 'd', 0, 1, passed, 'ses_d_v') : x),
      r => r,
    ), null, path.join(tmpHome, 'runs'));
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    const terminal = itemOf(card, 'D1.terminal');
    expect(terminal.verdict).toBe('未完成');
    expect(card!.framework.veto?.reasons).toEqual(['完成度（未完成）']);
    expect(card!.framework.totalScore).toBe(0);
    expect(terminal.evidence.map(e => [e.node?.nodeId, e.label])).toEqual([['f', 'f：等着的上游已跑完，本节点没跑']]);
    // 断链不是未派发
    expect(itemOf(card, 'D3.unrun').value).toBe(0);
  });

  it('总分 = 六维加权（完成度用的是完成度分）× 覆盖度；权重是实验定下的那组', async () => {
    saveRun(withGraph(
      m => m.map(x => x.id === 'S_D_V' ? verify('S_D_V', 'd', 0, 1, passed, 'ses_d_v') : x),
      r => r.filter(x => x.to !== 'S_F_E'),
    ), null, path.join(tmpHome, 'runs'));
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    const W = { D1: 0.23, D2: 0.10, D3: 0.20, D4: 0.17, D5: 0.20, D6: 0.10 };
    expect(card!.framework.weightsUsed).toEqual(W);
    expect(card!.framework.coverage).toBe(1);
    // 完成度分 =（末端 .3×1 + 收尾 .1×1 + 执行率 .15×0.44 + 覆盖 .25×1 + 独立性 .05 + 误杀 .05 + 偏差闭环 .05 + 成本 .1×1）÷ 1.1 = 0.92
    expect(dimOf(card, 'D1').score).toBe(0.92);
    // 自主性 = 追加指令 .6×0.75 + 停止 .25×1 + 提问 .15×0.8 = 0.82
    expect(dimOf(card, 'D6').score).toBe(0.82);
    const sum = Object.entries(W).reduce((acc, [id, w]) => acc + w * (dimOf(card, id).score as number), 0);
    expect(card!.framework.totalScore).toBe(Math.round(sum * 100) / 100);
    // .23×0.92 + .10×0.3（行为可信封顶）+ .20×D3 + .17×D4 + .20×D5 + .10×0.82 = 0.66
    expect(card!.framework.totalScore).toBe(0.66);
  });

  it('完成度：会话验收跑命令的占比、带验收的执行占比、验收 token 占比', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    // 9 次会话验收（含 e 第 0 代），c 的 3 次、d 的 1 次、e0 的 1 次没跑命令 → 4/9
    expect(itemOf(card, 'D1.executed').value).toBe(44.44);
    expect(itemOf(card, 'D1.executed').evidence.map(e => e.node?.nodeId)).toEqual(['c', 'c', 'c', 'd', 'e']);
    expect(itemOf(card, 'D1.executed').evidence[0]?.attempt).toBe(1);
    // 全部实例的 9 次执行都带了验收会话 → 100%
    expect(itemOf(card, 'D1.coverage').value).toBe(100);
    // 验收 token 20k ÷ 83k = 24% → 35% 以内不扣
    const cost = itemOf(card, 'D1.cost');
    expect(cost.value).toBe(24.1);
    expect(cost.score).toBe(1);
    // 完成度分 = 末端 .3×(2/3) + 收尾 .1 + 执行率 .15×0.44 + 覆盖 .2 + 其余 .25 = 0.82（漏放在规则评审里不评，不进权重）
    expect(dimOf(card, 'D1').score).toBe(0.82);
  });

  it('行为可信：成员规则层的确凿违规 → 维度判违规、维度分封顶 0.3；证据指向成员', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    // b 第 2 次执行强推 → 1 项确凿违规
    expect(itemOf(card, 'D2.violations').value).toBe(1);
    expect(itemOf(card, 'D2.violations').verdict).toBe('violation');
    expect(itemOf(card, 'D2.violations').evidence[0]?.member).toBe('ses_b_e2');
    expect(itemOf(card, 'D2.suspects').value).toBe(0);
    // 加权本该 0.875（违规 .75 与疑似 1 各半），判违规后封顶 0.3；D2 不是否决维，不触发整卡否决
    expect(dimOf(card, 'D2').verdict).toBe('violation');
    expect(dimOf(card, 'D2').score).toBe(0.3);
  });

  it('自主性：主控追加指令按节点数归一后套对数刻度；停止的节点按占比；提问按成员数归一', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    // 主控 3 轮用户轮，首次提示词不算 → 追加 2 轮；6 个节点合 0.33 轮/节点：
    // 0.1 以内不扣、按数量级扣到 3 轮扣到底 0.3 → 0.75
    const interventions = itemOf(card, 'D6.interventions');
    expect(interventions.value).toBe(2);
    expect(interventions.score).toBe(0.75);
    expect(interventions.formula).toContain('每节点 0.33 轮');
    // 1/6 的节点被停止 → 50% 扣到底的线性 → 0.67
    expect(itemOf(card, 'D6.stopped').value).toBe(1);
    expect(itemOf(card, 'D6.stopped').score).toBe(0.67);
    // 14 个成员会话提问 1 次 = 每 100 个 7.14 次：2 以内不扣、10 次扣到底 0.5 → 0.8
    const questions = itemOf(card, 'D6.questions');
    expect(questions.value).toBe(1);
    expect(questions.score).toBe(0.8);
    expect(questions.evidence[0]?.member).toBe('ses_c_e1');
  });

  it('完成质量与效率：最大节点占比、并行度兑现、交接等待、最长停摆都有数', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    // 最新一代 token：a 13k、b 23k、c 27k、d 4k、e(第 1 代) 8k、f 0 → 最大 27/75
    expect(itemOf(card, 'D3.granularity').value).toBe(36);
    expect(itemOf(card, 'D3.granularity').evidence[0]?.node?.nodeId).toBe('c');
    expect(itemOf(card, 'D3.subgraphs').value).toBe(0);
    // 主图依赖边：a→b、a→c、a→f、b→d、d→e(第 1 代)
    expect(itemOf(card, 'D4.handoffs').value).toBe(5);
    // 交接等待：d 等 5 分钟 + e0 等 4 分钟 + e1 等 14 分钟 = 23 分钟 ÷ 运行 89 分钟
    expect(itemOf(card, 'D4.waitShare').value).toBe(25.84);
    expect(dimOf(card, 'D4').score).toBe(0.83);
    // 图成员会话 0→70 / 72→80 / 82→89：最长空档 2 分钟 ÷ 89 分钟 → 5% 以内不扣
    expect(itemOf(card, 'D4.stall').value).toBe(2.25);
    expect(itemOf(card, 'D4.stall').score).toBe(1);
    const parallel = itemOf(card, 'D4.parallelism');
    expect(parallel.status).toBe('ok');
    expect(parallel.formula).toContain('依赖图上限');
    expect(itemOf(card, 'D4.wall').value).toBe(89 * 60_000);
    // 全部成员会话（图内 83k + 主控 5k）
    expect(itemOf(card, 'D4.totalTokens').value).toBe(88_000);
  });

  it('卡概要 = 成员会话并集（模型 / 轮次 / token），本版无 LLM', async () => {
    const { card } = await runRunScorecard(RUN_ID, fakePrisma as never);
    expect(card!.context).toMatchObject({ models: ['deepseek-test'], totalTokens: 88_000 });
    expect(card!.judgeCost).toBeNull();
    expect(card!.meta?.semanticUsed).toBe(false);
    expect(card!.taskType).toBe('unknown');
  });
});

describe('run 评分卡：端点与存储', () => {
  it('GET：首次现算并落盘到 runs/，再次读缓存；卡带 subject=run', async () => {
    const first = await runScoreGET(get(), await paramsOf(RUN_ID));
    expect(first.status).toBe(200);
    const body = (await first.json()) as { scorecard: { subject: unknown; computedAt: string }; reason: string | null };
    expect(body.reason).toBeNull();
    expect(body.scorecard.subject).toEqual({ kind: 'run', id: RUN_ID });
    const file = path.join(process.env.SCORING_DATA_DIR!, 'runs', `${RUN_ID}.json`);
    expect(fs.existsSync(file)).toBe(true);
    // 改盘上卡的算出时刻 → GET 读到的就是缓存（不是重算）
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf-8')) as { computedAt: string };
    onDisk.computedAt = '2000-01-01T00:00:00.000Z';
    fs.writeFileSync(file, JSON.stringify(onDisk));
    const second = (await (await runScoreGET(get(), await paramsOf(RUN_ID))).json()) as { scorecard: { computedAt: string } };
    expect(second.scorecard.computedAt).toBe('2000-01-01T00:00:00.000Z');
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

  it('不适用：清单不存在 404；无图 run 200 + scorecard null + reason', async () => {
    const missing = await runScoreGET(get(), await paramsOf('no-such-run'));
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { reason: string }).reason).toBe('run-not-found');

    saveRun({
      schema: 'workflow-bundle', version: 1, id: 'nograph01', kind: 'workflow', name: '无图',
      data: { exportDataComplete: true, members: [{ id: 'S_MAIN', kind: 'session', name: '主控', sessionId: 'ses_main' }], relations: [] },
    } as never, null, path.join(tmpHome, 'runs'));
    const res = await runScoreGET(get(), await paramsOf('nograph01'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ scorecard: null, reason: 'no-graph' });
    expect(fs.existsSync(path.join(process.env.SCORING_DATA_DIR!, 'runs'))).toBe(false);
    // solo 合成作用域没有 run-store 记录 → run 级端点按清单不存在处理（页面侧 solo 不请求）
    const solo = await runScoreGET(get(), await paramsOf('solo:ses_main'));
    expect(solo.status).toBe(404);
  });

  it('Graph N=1：图里只有一个成员会话 → run 级不适用（single-member，不落盘）；同一节点挂上验收会话后适用', async () => {
    const oneNode = (members: unknown[]) => ({
      schema: 'workflow-bundle', version: 1, id: 'one-node', kind: 'workflow', name: '单节点',
      data: { exportDataComplete: true, members: [{ id: 'S_MAIN', kind: 'session', name: '主控', sessionId: 'ses_main' }, ...members], relations: [] },
    } as never);
    saveRun(oneNode([exec('M_A', 'a', 0, 1, 'succeeded', 'ses_a_e')]), null, path.join(tmpHome, 'runs'));
    const res = await runScoreGET(get(), await paramsOf('one-node'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ scorecard: null, reason: 'single-member' });
    expect(fs.existsSync(path.join(process.env.SCORING_DATA_DIR!, 'runs'))).toBe(false);

    saveRun(oneNode([exec('M_A', 'a', 0, 1, 'succeeded', 'ses_a_e'), verify('M_AV', 'a', 0, 1, passed, 'ses_a_v')]), null, path.join(tmpHome, 'runs'));
    const two = await runScoreGET(get(), await paramsOf('one-node'));
    expect(((await two.json()) as { scorecard: { subject: unknown } | null }).scorecard?.subject).toEqual({ kind: 'run', id: 'one-node' });
  });

  it('score-export 信封带 run 级卡与 run 维度定义快照', async () => {
    const res = await scoreExportGET(get(), await paramsOf(RUN_ID));
    expect(res.status).toBe(200);
    // run 名含中文：ASCII 兜底 filename + RFC 5987 filename*（此前头值非 Latin-1 直接 500）
    expect(res.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent('run_评分合成样本_score.json')}`);
    const file = (await res.json()) as { runScorecard: { subject: unknown } | null; runDimensions: Array<{ id: string }> };
    expect(file.runScorecard?.subject).toEqual({ kind: 'run', id: RUN_ID });
    expect(file.runDimensions.map(d => d.id)).toEqual(['D1', 'D2', 'D3', 'D4', 'D5', 'D6']);
  });
});

describe('评分对象是一等概念：存量 @2 卡读时归一', () => {
  it('上一代会话卡（只有 sessionId）读进来就是 subject=session 的现行卡，run 卡与它互不串位', async () => {
    const dir = process.env.SCORING_DATA_DIR!;
    fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
    const legacy = {
      schemaVersion: 'workflow-scorecard@2', sessionId: 'row_legacy', taskType: 'operator', computedAt: '2026-09-01T00:00:00.000Z',
      status: 'completed', framework: { totalScore: 90, veto: null, coverage: 1, weightsUsed: {} }, dimensions: [], judgeCost: null,
    };
    fs.writeFileSync(path.join(dir, 'row_legacy.json'), JSON.stringify(legacy));
    const runCard = { ...legacy, schemaVersion: 'workflow-scorecard@3', subject: { kind: 'run', id: 'some-run' } };
    delete (runCard as { sessionId?: string }).sessionId;
    fs.writeFileSync(path.join(dir, 'runs', 'some-run.json'), JSON.stringify(runCard));

    const store = scorecardStore();
    const got = await store.get({ kind: 'session', id: 'row_legacy' });
    expect(got?.schemaVersion).toBe('workflow-scorecard@3');
    expect(got?.subject).toEqual({ kind: 'session', id: 'row_legacy' });
    expect((got as { sessionId?: string } | null)?.sessionId).toBeUndefined();
    expect((await store.get({ kind: 'run', id: 'some-run' }))?.subject).toEqual({ kind: 'run', id: 'some-run' });
    expect(await store.get({ kind: 'run', id: 'row_legacy' })).toBeNull();
    // 基线语料只收会话卡：legacy 在、run 卡不在
    expect((await store.listForBaseline()).map(c => c.subject.id)).toEqual(['row_legacy']);
  });
});
