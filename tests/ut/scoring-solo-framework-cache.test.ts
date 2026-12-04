// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// solo run 双行（同 taskId 原生 + -proxy 捕获）的评分卡缓存消歧回归：`solo:<taskId>` 缓存键
// 与 framework 无关，两行共用一个缓存位。卡 meta 记装配用的 framework，读缓存时不匹配即按本行
// 重算——否则先现算的那行的卡会被另一行直接命中（快照贴错行）。

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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

const { getDerivedScorecard } = await import('@/lib/scoring');
const { FileScorecardStore } = await import('@/lib/scoring/core/store');

let tmpDir: string;
let store: InstanceType<typeof FileScorecardStore>;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-solo-cache-'));
  store = new FileScorecardStore(path.join(tmpDir, 'scorecards'));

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

describe('solo 双行评分卡缓存：framework 不匹配即重算本行', () => {
  it('原生行与捕获行各自现算、互不覆盖；读缓存时 framework 不符不借用别行卡', async () => {
    const native = await getDerivedScorecard(`solo:${TASK_ID}`, { prisma: fakePrisma as never, store, framework: 'opencode' });
    expect(native.card?.meta?.framework).toBe('opencode');
    expect(native.card?.context?.models).toContain('native-model');

    // 换 framework 取同一 solo:<taskId>：缓存键相同但 meta.framework 不符 → 必须按捕获行重算
    const proxy = await getDerivedScorecard(`solo:${TASK_ID}`, { prisma: fakePrisma as never, store, framework: 'opencode-proxy' });
    expect(proxy.card?.meta?.framework).toBe('opencode-proxy');
    expect(proxy.card?.context?.models).toContain('proxy-model');
    expect(proxy.card?.context?.models).not.toContain('native-model');

    // 再取原生行：缓存里现在是捕获行的卡，framework 不符 → 又按原生行重算（不得回错误的卡）
    const nativeAgain = await getDerivedScorecard(`solo:${TASK_ID}`, { prisma: fakePrisma as never, store, framework: 'opencode' });
    expect(nativeAgain.card?.meta?.framework).toBe('opencode');
    expect(nativeAgain.card?.context?.models).toContain('native-model');
  });
});
