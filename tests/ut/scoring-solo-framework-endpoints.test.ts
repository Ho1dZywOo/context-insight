// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// solo run 双行（同 taskId 原生 + -proxy 捕获）的 run 级评分端点 framework 消歧回归：
// 评分端点（GET/POST scorecard）与评审入口（semantic / mate-agent）解析 solo 成员时必须把
// framework 一路传到 sessionRefsByTaskIds——否则捕获行会话在 Score 页评到的是原生行。

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TASK_ID = 'dual';

type Row = {
  id: string; taskId: string; framework: string; version: string | null; model: string | null;
  sourcePath: string | null; startTime: Date | null; endTime: Date | null; totalTokens: number;
  totalCost: number; totalLatencyMs: number; totalCacheReadTokens: number; label: string | null;
};

const ROWS: Row[] = [
  { id: 'row_native', taskId: TASK_ID, framework: 'opencode', version: null, model: 'native-model', sourcePath: null, startTime: new Date('2026-01-01T00:00:00Z'), endTime: new Date('2026-01-01T00:01:00Z'), totalTokens: 1000, totalCost: 0, totalLatencyMs: 1000, totalCacheReadTokens: 0, label: null },
  { id: 'row_proxy', taskId: TASK_ID, framework: 'opencode-proxy', version: null, model: 'proxy-model', sourcePath: null, startTime: new Date('2026-01-01T00:00:00Z'), endTime: new Date('2026-01-01T00:01:00Z'), totalTokens: 2000, totalCost: 0, totalLatencyMs: 1000, totalCacheReadTokens: 0, label: null },
];

const turnsOf = (row: Row) => [
  { id: `${row.id}_u0`, sessionId: row.id, turnIndex: 0, role: 'user', agentName: null, isSubagent: false, subagentSessionId: null, contentSummary: null, content: '开发算子并跑通验收', totalTokens: 10, inputTokens: 10, inputMessagesTokens: 10, latencyMs: 1, createdAt: null, createdAt_ts: null, model: row.model },
  { id: `${row.id}_a0`, sessionId: row.id, turnIndex: 1, role: 'assistant', agentName: null, isSubagent: false, subagentSessionId: null, contentSummary: null, content: '进度正常', totalTokens: 10, inputTokens: 10, inputMessagesTokens: 10, latencyMs: 1, createdAt: null, createdAt_ts: null, model: row.model },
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

// Mate Agent 评审用假 CLI（同 run-scoring.test.ts）：spawn 同步吐评审 JSON，不触本机 claude/opencode
const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a), spawnSync: vi.fn() }));

const handlers = await import('@/lib/observe/run-handlers/scorecard');
const { GET: runScoreGET, POST: runScorePOST } = handlers;
const { runScorecardWithLlm, SCORER_VERSION } = await import('@/lib/scoring');
const { runScorecardWithMate } = await import('@/lib/scoring/core/run-mate');
const { setMateToolCommand } = await import('@/lib/scoring/mate-agent/cli');

let tmpDir: string;
let scoreDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-solo-endpoints-'));
  scoreDir = path.join(tmpDir, 'scorecards');
  setMateToolCommand('claude', 'fake-claude');

  fakePrisma.session.findMany.mockImplementation(async (args: { where: { taskId: { in: string[] }; framework?: string } }) =>
    ROWS.filter(r => args.where.taskId.in.includes(r.taskId) && (args.where.framework == null || r.framework === args.where.framework)));
  fakePrisma.session.findFirst.mockImplementation(async (args: { where: { taskId: string; framework?: string } }) =>
    ROWS.find(r => r.taskId === args.where.taskId && (args.where.framework == null || r.framework === args.where.framework)) ?? null);
  fakePrisma.turn.groupBy.mockImplementation(async (args: { where: { sessionId: { in: string[] } } }) =>
    args.where.sessionId.in.map(sessionId => {
      const row = ROWS.find(r => r.id === sessionId)!;
      return { sessionId, _count: { _all: turnsOf(row).length }, _max: { contextWindowPct: 40 } };
    }));
  fakePrisma.turn.findMany.mockImplementation(async (args: { where: { sessionId: string } }) =>
    turnsOf(ROWS.find(r => r.id === args.where.sessionId) ?? ROWS[0]));
  fakePrisma.toolCall.findMany.mockResolvedValue([]);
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

const paramsOf = async (runId: string) => ({ params: Promise.resolve({ runId }) }) as never;
const get = (framework?: string) => ({ nextUrl: new URL(`http://localhost/api${framework ? `?framework=${encodeURIComponent(framework)}` : ''}`) }) as never;

type Card = { meta?: { framework?: string }; context?: { models: string[] } };

/** 原生/捕获两行各现算：本测试只关心 framework 有没有一路传到装配，比对卡上 meta.framework 与 models */
const expectProxy = (card: Card | null) => {
  expect(card?.meta?.framework).toBe('opencode-proxy');
  expect(card?.context?.models).toContain('proxy-model');
  expect(card?.context?.models).not.toContain('native-model');
};

describe('solo 双行 run 级评分端点：framework 消歧', () => {
  it('GET /scorecard?framework=opencode-proxy 评捕获行', async () => {
    const res = await runScoreGET(get('opencode-proxy'), await paramsOf(`solo:${TASK_ID}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scorecard: Card | null };
    expectProxy(body.scorecard);
  });

  it('POST /scorecard?framework=opencode-proxy 重算捕获行', async () => {
    const res = await runScorePOST(get('opencode-proxy'), await paramsOf(`solo:${TASK_ID}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scorecard: Card | null };
    expectProxy(body.scorecard);
  });

  it('LLM 评审（semantic 底层 runScorecardWithLlm）framework 传到装配', async () => {
    const llmClient = {
      model: 'stub-judge',
      complete: async (_system: string, _user: string) => ({
        content: '{"reason":"逐步核对：无","score":4,"evidence":[]}',
        promptTokens: 10, completionTokens: 5,
      }),
    };
    const { card } = await runScorecardWithLlm(`solo:${TASK_ID}`, fakePrisma as never, { baseUrl: 'http://x', apiKey: 'k', model: 'stub-judge' } as never, {
      llmClient,
      framework: 'opencode-proxy',
      store: { get: async () => null, put: async () => {}, list: async () => [], listForBaseline: async () => [], archive: async () => {} } as never,
    });
    expect(card?.meta?.scorerVersion).toBe(SCORER_VERSION);
    expectProxy(card);
  });

  it('Mate 评审（mate-agent 底层 runScorecardWithMate）framework 传到装配', async () => {
    const judge = JSON.stringify({ dimensionId: 'D3', items: [{ itemId: 'D3.correctness', score: 8, note: 'ok', evidence: [] }] });
    spawnMock.mockReset().mockImplementation((_cmd: string, _args: string[], _opts: { cwd: string }) => ({
      stdout: { on: (_ev: string, cb: (d: Buffer) => void) => cb(Buffer.from(judge)) },
      stderr: { on: () => {} },
      on: (ev: string, cb: (...a: unknown[]) => void) => { if (ev === 'close') setTimeout(() => cb(0), 1); },
      kill: () => {},
    }));
    const { card } = await runScorecardWithMate(`solo:${TASK_ID}`, fakePrisma as never, 'claude', {
      framework: 'opencode-proxy',
      rootDir: path.join(tmpDir, 'mate-material'),
      store: { get: async () => null, put: async () => {}, list: async () => [], listForBaseline: async () => [], archive: async () => {} } as never,
    });
    expectProxy(card);
  });
});
