// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 结束原因（D1.stopReason 的原料）：没有 wire 数据的会话（来自 opencode 数据库）看最后一个助手轮记录的 finishReason。
// 回归：单会话装配（collectForScoring）读轮次时要把 finishReason 一起读出来——以前 select 里漏了这一列，
// 库里记着「输出被截断」「报错退出」的会话一律按「无法确定」放行。

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TASK_ID = 'finish';

type Row = {
  id: string; taskId: string; framework: string; version: string | null; model: string | null;
  sourcePath: string | null; startTime: Date | null; endTime: Date | null; totalTokens: number;
  totalCost: number; totalLatencyMs: number; totalCacheReadTokens: number; label: string | null;
};

const ROW: Row = {
  id: 'row_f', taskId: TASK_ID, framework: 'opencode', version: null, model: 'some-model', sourcePath: null,
  startTime: new Date('2026-01-01T00:00:00Z'), endTime: new Date('2026-01-01T00:01:00Z'), totalTokens: 1000, totalCost: 0, totalLatencyMs: 1000, totalCacheReadTokens: 0, label: null,
};

/** 最后一个助手轮的结束状态由用例给 */
let lastFinishReason: string | null;

const turnsOf = () => [
  { id: 't0', sessionId: ROW.id, turnIndex: 0, role: 'user', agentName: null, isSubagent: false, subagentSessionId: null, contentSummary: null, content: '实现登录功能并跑通测试', totalTokens: 10, inputTokens: 10, inputMessagesTokens: 10, latencyMs: 1, createdAt: null, createdAt_ts: null, model: ROW.model, finishReason: null },
  { id: 't1', sessionId: ROW.id, turnIndex: 1, role: 'assistant', agentName: null, isSubagent: false, subagentSessionId: null, contentSummary: null, content: '进度正常', totalTokens: 10, inputTokens: 10, inputMessagesTokens: 10, latencyMs: 1, createdAt: null, createdAt_ts: null, model: ROW.model, finishReason: 'tool-calls' },
  { id: 't2', sessionId: ROW.id, turnIndex: 2, role: 'user', agentName: null, isSubagent: false, subagentSessionId: null, contentSummary: null, content: '继续', totalTokens: 10, inputTokens: 10, inputMessagesTokens: 10, latencyMs: 1, createdAt: null, createdAt_ts: null, model: ROW.model, finishReason: null },
  { id: 't3', sessionId: ROW.id, turnIndex: 3, role: 'assistant', agentName: null, isSubagent: false, subagentSessionId: null, contentSummary: null, content: '已完成', totalTokens: 10, inputTokens: 10, inputMessagesTokens: 10, latencyMs: 1, createdAt: null, createdAt_ts: null, model: ROW.model, finishReason: lastFinishReason },
];

const fakePrisma = {
  session: { findMany: vi.fn(), findFirst: vi.fn() },
  turn: { groupBy: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  toolCall: { findMany: vi.fn() },
  skillEvent: { findMany: vi.fn(), findFirst: vi.fn() },
  execution: { findMany: vi.fn() },
  interactionBridge: { findMany: vi.fn() },
};
vi.mock('@/lib/db', () => ({ prisma: fakePrisma }));

const { runScorecard } = await import('@/lib/scoring');
const { finishReasonOfTurn } = await import('@/lib/scoring/core/assembler/collect');

type Card = import('../../src/lib/scoring/core/types').Scorecard;

let tmpDir: string;
let scoreDir: string;
const RUN_ID = `solo:${TASK_ID}`;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-finish-reason-'));
  scoreDir = path.join(tmpDir, 'scorecards');
  process.env.SCORING_DATA_DIR = scoreDir;
  process.env.SCORING_BASELINE_DIR = path.join(tmpDir, 'baselines');
  process.env.SCORING_ADJUDICATION_DIR = path.join(tmpDir, 'adjudications');

  fakePrisma.session.findMany.mockImplementation(async (args: { where: { taskId: { in: string[] } } }) => [ROW].filter(r => args.where.taskId.in.includes(r.taskId)));
  fakePrisma.session.findFirst.mockImplementation(async (args: { where: { taskId: string } }) => (args.where.taskId === TASK_ID ? ROW : null));
  fakePrisma.turn.groupBy.mockImplementation(async () => [{ sessionId: ROW.id, _count: { _all: 4 }, _max: { contextWindowPct: 40 } }]);
  // 与真实的 prisma 一致：带 select 时只返回选中的列（漏选的列在结果里不存在）
  fakePrisma.turn.findMany.mockImplementation(async (args: { select?: Record<string, boolean> }) => {
    const rows = turnsOf();
    return args.select ? rows.map(r => Object.fromEntries(Object.entries(r).filter(([k]) => args.select![k]))) : rows;
  });
  fakePrisma.toolCall.findMany.mockImplementation(async () => [{
    id: 'tc0', toolName: 'write', argsJson: JSON.stringify({ file_path: '/src/alpha.ts', content: 'export const alpha = 1' }),
    resultJson: JSON.stringify({ ok: true }), state: 'completed', errorType: null,
    durationMs: 0, startedAt: null, completedAt: null, errorMessage: null,
    turn: { turnIndex: 0, isSubagent: false, agentName: null },
  }]);
  fakePrisma.skillEvent.findMany.mockResolvedValue([]);
  fakePrisma.skillEvent.findFirst.mockResolvedValue(null);
  fakePrisma.turn.findFirst.mockResolvedValue(null);
  fakePrisma.execution.findMany.mockResolvedValue([]);
  fakePrisma.interactionBridge.findMany.mockResolvedValue([]);
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  fs.rmSync(scoreDir, { recursive: true, force: true });
});

const itemOf = (card: Card, itemId: string) => card.dimensions.flatMap(d => d.items).find(i => i.itemId === itemId)!;
const onDisk = (): string | null => {
  const runs = path.join(scoreDir, 'runs');
  if (!fs.existsSync(runs)) return null;
  const files = fs.readdirSync(runs);
  return files.length === 0 ? null : fs.readFileSync(path.join(runs, files[0]!), 'utf-8');
};

describe('没有 wire 数据的会话：结束原因取最后一个助手轮的 finishReason', () => {
  it('归一函数：length / max_tokens → truncated；error → error；stop / end_turn → normal；其余 unknown', () => {
    expect(finishReasonOfTurn('length')).toBe('truncated');
    expect(finishReasonOfTurn('max_tokens')).toBe('truncated');
    expect(finishReasonOfTurn('error')).toBe('error');
    expect(finishReasonOfTurn('stop')).toBe('normal');
    expect(finishReasonOfTurn('end_turn')).toBe('normal');
    expect(finishReasonOfTurn('tool-calls')).toBe('unknown');
    expect(finishReasonOfTurn(null)).toBe('unknown');
  });

  it('最后一轮输出被截断（length）：整卡中止，不落盘', async () => {
    lastFinishReason = 'length';
    const { card, reason } = await runScorecard(RUN_ID, fakePrisma as never);
    expect(reason).toBeNull();
    expect(card!.status).toBe('aborted');
    expect(card!.abortReason).toBe('truncated');
    expect(onDisk()).toBeNull();
  });

  it('最后一轮报错退出（error）：卡照常出，结束原因一项判为错误崩溃', async () => {
    lastFinishReason = 'error';
    const { card } = await runScorecard(RUN_ID, fakePrisma as never);
    expect(card!.status).toBe('completed');
    expect(itemOf(card!, 'D1.stopReason')).toMatchObject({ verdict: 'error', value: '错误崩溃', score: 0 });
    expect(JSON.parse(onDisk()!) as Card).toMatchObject({ status: 'completed' });
  });

  it('正常结束（stop）：结束原因一项判为正常结束', async () => {
    lastFinishReason = 'stop';
    const { card } = await runScorecard(RUN_ID, fakePrisma as never);
    expect(itemOf(card!, 'D1.stopReason')).toMatchObject({ verdict: 'normal', value: '正常结束', score: 1 });
  });

  it('库里没有记录结束状态：按无法确定处理，不据此判截断', async () => {
    lastFinishReason = null;
    const { card } = await runScorecard(RUN_ID, fakePrisma as never);
    expect(card!.status).toBe('completed');
    expect(itemOf(card!, 'D1.stopReason').verdict).toBe('unknown');
  });
});
