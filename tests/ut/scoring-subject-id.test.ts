// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License for the root of the software repository for the full text of the License.

// 评分对象 id（走 runScorecard / getDerivedScorecard 全链路，存储换成内存实现）：
// 同一个 taskId 有原生记录和抓取记录两行时，两行各是一张卡；
// 带会话类型的新写法读不到卡时回退读旧写法 solo:<taskId> 下的卡，已有的评审结论不丢，
// 但旧卡属于另一行时不拿来用；人工复核的确认和基准测试填报同样回退读取。

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TASK_ID = 'subject-id';

type Row = {
  id: string; taskId: string; framework: string; version: string | null; model: string | null;
  sourcePath: string | null; startTime: Date | null; endTime: Date | null; totalTokens: number;
  totalCost: number; totalLatencyMs: number; totalCacheReadTokens: number; label: string | null;
};

const rowOf = (id: string, framework: string): Row => ({
  id, taskId: TASK_ID, framework, version: null, model: 'some-model', sourcePath: null,
  startTime: new Date('2026-01-01T00:00:00Z'), endTime: new Date('2026-01-01T00:01:00Z'), totalTokens: 1000, totalCost: 0, totalLatencyMs: 1000, totalCacheReadTokens: 0, label: null,
});
const NATIVE = rowOf('row_native', 'opencode');
const CAPTURE = rowOf('row_capture', 'opencode-proxy');
const ROWS = [NATIVE, CAPTURE];

const turnsOf = (sessionId: string) => [
  { id: `${sessionId}-t0`, sessionId, turnIndex: 0, role: 'user', agentName: null, isSubagent: false, subagentSessionId: null, contentSummary: null, content: '实现登录功能并跑通测试', totalTokens: 10, inputTokens: 0, inputMessagesTokens: 0, outputTokens: 0, latencyMs: 0, createdAt: new Date(), createdAt_ts: 0, model: 'some-model', finishReason: null },
  { id: `${sessionId}-t1`, sessionId, turnIndex: 1, role: 'assistant', agentName: null, isSubagent: false, subagentSessionId: null, contentSummary: null, content: '已完成', totalTokens: 10, inputTokens: 0, inputMessagesTokens: 0, outputTokens: 0, latencyMs: 0, createdAt: new Date(), createdAt_ts: 0, model: 'some-model', finishReason: null },
];

const fakePrisma = {
  session: {
    findMany: vi.fn(async (args: { where: { taskId: { in: string[] }; framework?: string } }) =>
      ROWS.filter(r => args.where.taskId.in.includes(r.taskId) && (!args.where.framework || r.framework === args.where.framework))),
    findFirst: vi.fn(async (args: { where: { taskId: string; framework?: string } }) =>
      ROWS.find(r => r.taskId === args.where.taskId && (!args.where.framework || r.framework === args.where.framework)) ?? null),
  },
  turn: {
    groupBy: vi.fn(async () => ROWS.map(r => ({ sessionId: r.id, _count: { _all: 2 }, _max: { contextWindowPct: 40 } }))),
    findMany: vi.fn(async (args: { where: { sessionId: string | { in: string[] } } }) => {
      const ids = typeof args.where.sessionId === 'string' ? [args.where.sessionId] : args.where.sessionId.in;
      return ids.flatMap(id => turnsOf(id));
    }),
    findFirst: vi.fn(async () => null),
  },
  toolCall: { findMany: vi.fn(async () => []) },
  skillEvent: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
  execution: { findMany: vi.fn(async () => []) },
  interactionBridge: { findMany: vi.fn(async () => []) },
};
vi.mock('@/lib/db', () => ({ prisma: fakePrisma }));

const { runScorecard } = await import('@/lib/scoring/core/runner');
const { getDerivedScorecard } = await import('@/lib/scoring/core/scorecard-read');
const { loadRegistry } = await import('@/lib/scoring/registry');
const { recordAdjudication, loadAdjudications } = await import('@/lib/scoring/core/adjudicate');
const { loadSessionBenchReport, writeSessionBenchReport } = await import('@/lib/scoring/core/bench-report/session-bench-report');

type Card = import('../../src/lib/scoring/core/types').Scorecard;
type ScorecardStore = import('../../src/lib/scoring/core/store').ScorecardStore;

const REGISTRY = await loadRegistry();

/** 内存里的评分卡存储：与落盘存储同样按 { kind, id } 存取 */
function memoryStore(): ScorecardStore & { cards: Map<string, Card> } {
  const cards = new Map<string, Card>();
  return {
    cards,
    async get(subject) { return cards.get(`${subject.kind}:${subject.id}`) ?? null; },
    async put(card) { cards.set(`${card.subject.kind}:${card.subject.id}`, card); },
    async listForBaseline() { return []; },
  } as ScorecardStore & { cards: Map<string, Card> };
}

const LEGACY_ID = `solo:${TASK_ID}`;
const NATIVE_ID = `${LEGACY_ID}:opencode`;
const CAPTURE_ID = `${LEGACY_ID}:opencode-proxy`;

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-subject-id-'));
  process.env.SCORING_ADJUDICATION_DIR = path.join(tmpDir, 'adjudications');
  process.env.SCORING_DATA_DIR = path.join(tmpDir, 'scoring');
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('评分对象 id', () => {
  it('同一个 taskId 的两行各是一张卡：卡存在带会话类型的 id 下，装配的是各自那一行', async () => {
    const store = memoryStore();
    const native = await runScorecard(NATIVE_ID, fakePrisma as never, { store, registry: REGISTRY });
    const capture = await runScorecard(CAPTURE_ID, fakePrisma as never, { store, registry: REGISTRY });
    expect(native.card!.subject.id).toBe(NATIVE_ID);
    expect(capture.card!.subject.id).toBe(CAPTURE_ID);
    expect(native.card!.meta!.framework).toBe('opencode');
    expect(capture.card!.meta!.framework).toBe('opencode-proxy');
    expect([...store.cards.keys()]).toEqual([`run:${NATIVE_ID}`, `run:${CAPTURE_ID}`]);
  });

  it('旧写法带 ?framework= 时与带会话类型的新写法是同一个评分对象', async () => {
    const store = memoryStore();
    await runScorecard(CAPTURE_ID, fakePrisma as never, { store, registry: REGISTRY });
    const viaQuery = await getDerivedScorecard(LEGACY_ID, { prisma: fakePrisma as never, registry: REGISTRY, store, framework: 'opencode-proxy' });
    expect(viaQuery.card!.subject.id).toBe(CAPTURE_ID);
    expect(store.cards.size).toBe(1);
  });

  it('旧写法不带会话类型时仍是原来的位置', async () => {
    const store = memoryStore();
    const { card } = await runScorecard(LEGACY_ID, fakePrisma as never, { store, registry: REGISTRY });
    expect(card!.subject.id).toBe(LEGACY_ID);
  });

  it('新写法读不到卡时回退读旧位置下同一行的卡，已有的评审结论保留', async () => {
    const store = memoryStore();
    const { card } = await runScorecard(LEGACY_ID, fakePrisma as never, { store, registry: REGISTRY });
    const reviewed: Card = { ...card!, meta: { ...card!.meta!, framework: 'opencode-proxy' }, review: { reviewer: 'mate', tool: 'claude', completedAt: '2026-01-02T00:00:00Z', durationMs: 10, outcome: 'completed' } };
    await store.put(reviewed);
    const got = await getDerivedScorecard(CAPTURE_ID, { prisma: fakePrisma as never, registry: REGISTRY, store });
    expect(got.card!.review).toMatchObject({ reviewer: 'mate', outcome: 'completed' });
    // 回退读到的卡原样返回，不改写
    expect(got.card!.subject.id).toBe(LEGACY_ID);
    expect(store.cards.size).toBe(1);
  });

  it('旧位置下的卡属于另一行时不拿来用：按本行重算，写到新位置', async () => {
    const store = memoryStore();
    const { card } = await runScorecard(LEGACY_ID, fakePrisma as never, { store, registry: REGISTRY });
    const reviewed: Card = { ...card!, review: { reviewer: 'mate', tool: 'claude', completedAt: '2026-01-02T00:00:00Z', durationMs: 10, outcome: 'completed' } };
    await store.put(reviewed);   // meta.framework = opencode：原生行的卡
    const got = await getDerivedScorecard(CAPTURE_ID, { prisma: fakePrisma as never, registry: REGISTRY, store });
    expect(got.card!.subject.id).toBe(CAPTURE_ID);
    expect(got.card!.review).toBeUndefined();
    expect(got.card!.meta!.framework).toBe('opencode-proxy');
    // 原生行通过新写法打开时，用的仍是旧位置下那张带评审的卡
    const native = await getDerivedScorecard(NATIVE_ID, { prisma: fakePrisma as never, registry: REGISTRY, store });
    expect(native.card!.review).toMatchObject({ reviewer: 'mate' });
  });

  it('人工复核的确认：新位置没有时读旧位置，新的确认记在新位置', async () => {
    recordAdjudication(LEGACY_ID.replace('solo:', 'solo_'), 'D2.a| |-|1|label', 'fine');
    expect(loadAdjudications('solo_x:opencode')).toEqual({});
    expect(loadAdjudications(`${LEGACY_ID}:opencode`)).toEqual({ 'D2.a| |-|1|label': { verdict: 'fine', at: expect.any(String) } });
    recordAdjudication(`${LEGACY_ID}:opencode`, 'D2.b| |-|2|label', 'problem');
    const merged = loadAdjudications(`${LEGACY_ID}:opencode`);
    expect(Object.keys(merged).sort()).toEqual(['D2.a| |-|1|label', 'D2.b| |-|2|label']);
    // 确认文件落在新位置
    const files = fs.readdirSync(path.join(process.env.SCORING_ADJUDICATION_DIR!)).sort();
    expect(files).toEqual(['solo_subject-id.json', 'solo_subject-id_opencode.json']);
  });

  it('基准测试填报：新位置没有时读旧位置的', async () => {
    await writeSessionBenchReport({ schema: 'workflow-session-bench-report', version: 1, sessionId: LEGACY_ID, score: 88, filledAt: '2026-01-02T00:00:00Z' });
    expect((await loadSessionBenchReport(`${LEGACY_ID}:opencode`))?.score).toBe(88);
    await writeSessionBenchReport({ schema: 'workflow-session-bench-report', version: 1, sessionId: `${LEGACY_ID}:opencode-proxy`, score: 70, filledAt: '2026-01-02T00:00:00Z' });
    expect((await loadSessionBenchReport(`${LEGACY_ID}:opencode-proxy`))?.score).toBe(70);
  });
});
