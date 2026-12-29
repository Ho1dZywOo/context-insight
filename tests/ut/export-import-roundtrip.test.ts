// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// 导出 SQLite → 再导入的逐字段往返 IT。
// 现场：导出件把 Turn / ToolCall 的全部列都写进去了（输入消息快照、上下文占用、
// 首 token 时延、采样参数、内容块 JSON、工具调用的错误结论与起止时刻），但读回
// 只走 RawInteraction 通道——这些列没有字段可放，重新导入后全部丢失：上下文页
// 没有输入消息、工具出错统计归零、恢复出来的会话与原会话对不上。
// 修复后：容器导出件适配器把逐轮落库事实原样读出（readStoredTurns），data-service
// 在切分后按 turnIndex / toolCallId 盖回；Session.label 在新建与合并两条路径上都
// 取件内声明值。全程经 exportSession → importSession 两条真实管线。

import { describe, it, expect, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../setup';
import { exportSession } from '@/lib/ingest/export-service';
import { importSession, deltaRefreshSession } from '@/lib/ingest/data-service';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-roundtrip-'));
const SID = 'roundtrip-fields-it';
const START = new Date('2026-11-01T10:00:00.000Z');

const SEED_TURNS = [
  {
    turnIndex: 0, role: 'user', content: 'q1', contentJson: JSON.stringify({ blocks: ['q1'] }),
    inputMessagesJson: JSON.stringify([{ role: 'system', text: 'sys' }, { role: 'user', text: 'q1' }]),
    inputMessagesCount: 2, inputMessagesTokens: 1200, contextWindowPct: 3.5, ttftMs: null, temperature: null, maxTokens: null,
  },
  {
    turnIndex: 1, role: 'assistant', content: 'a1', contentJson: JSON.stringify({ text: 'a1' }),
    inputMessagesJson: JSON.stringify([{ role: 'user', text: 'q1' }]), inputMessagesCount: 1, inputMessagesTokens: 800,
    contextWindowPct: 2.25, ttftMs: 420, temperature: 0.7, maxTokens: 8192, model: 'test-model',
  },
];

async function seedOriginal(): Promise<string> {
  const s = await prisma.session.create({
    data: {
      taskId: SID, label: 'roundtrip label', query: 'roundtrip query', framework: 'opencode', version: '1.2.3',
      model: 'test-model', startTime: START, endTime: new Date('2026-11-01T10:05:00.000Z'),
      directory: '/work/dir', parentId: 'parent-ses', summaryAdditions: 11, summaryDeletions: 3, summaryFiles: 2,
      sourcePath: '/original/source.db',
    },
  });
  for (const t of SEED_TURNS) {
    const turn = await prisma.turn.create({
      data: {
        sessionId: s.id, turnIndex: t.turnIndex, role: t.role, content: t.content, contentJson: t.contentJson,
        inputMessagesJson: t.inputMessagesJson, inputMessagesCount: t.inputMessagesCount, inputMessagesTokens: t.inputMessagesTokens,
        contextWindowPct: t.contextWindowPct, ttftMs: t.ttftMs, temperature: t.temperature, maxTokens: t.maxTokens,
        model: t.model ?? null, createdAt_ts: new Date(START.getTime() + t.turnIndex * 60_000),
        completedAt: new Date(START.getTime() + t.turnIndex * 60_000 + 1000),
      },
    });
    if (t.turnIndex === 1) {
      await prisma.toolCall.createMany({
        data: [
          {
            turnId: turn.id, toolCallId: 'rt_ok_suspected', toolName: 'Bash', argsJson: '{"command":"make"}',
            resultJson: 'warning: something looks off', state: 'ok', errorType: 'suspected', errorMessage: '报错迹象：looks off',
            startedAt: new Date(START.getTime() + 60_010), completedAt: new Date(START.getTime() + 60_731), durationMs: 721,
          },
          {
            turnId: turn.id, toolCallId: 'rt_error', toolName: 'Read', argsJson: '{"path":"x"}',
            resultJson: 'No such file', state: 'error', errorType: 'file_missing', errorMessage: 'No such file',
            startedAt: new Date(START.getTime() + 60_800), completedAt: new Date(START.getTime() + 60_842), durationMs: 42,
          },
        ],
      });
    }
  }
  return s.id;
}

const TURN_FACT_COLUMNS = [
  'contentJson', 'inputMessagesJson', 'inputMessagesCount', 'inputMessagesTokens', 'contextWindowPct', 'ttftMs', 'temperature', 'maxTokens',
] as const;

afterEach(async () => {
  await prisma.session.deleteMany({ where: { taskId: SID } }).catch(() => { /* 清理尽力 */ });
});
afterAll(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('导出 → 再导入：逐字段往返', () => {
  it('Turn 的输入快照 / 上下文占用 / ttft / 采样参数 / contentJson 与 ToolCall 的错误结论、起止时刻原样带回', async () => {
    const originalId = await seedOriginal();
    const originalTurns = await prisma.turn.findMany({ where: { sessionId: originalId }, orderBy: { turnIndex: 'asc' } });
    const artifact = path.join(TMP, `context_session_${SID}.db`);
    await exportSession(SID, artifact, prisma);
    await prisma.session.delete({ where: { id: originalId } });

    const res = await importSession(artifact, SID, prisma, artifact, 'context-insight');
    expect(res.imported).toBe(true);

    // Session 行：标签 / 目录 / 父会话 / 摘要计数 / 来源路径都回到行上。query 按
    // 既有决议取件内声明的标题（label → title，与 export-import-identity 锁一致）
    const row = await prisma.session.findUniqueOrThrow({ where: { id: res.sessionId } });
    expect(row).toMatchObject({
      label: 'roundtrip label', query: 'roundtrip label', framework: 'opencode', version: '1.2.3',
      directory: '/work/dir', parentId: 'parent-ses', summaryAdditions: 11, summaryDeletions: 3, summaryFiles: 2,
      sourcePath: artifact,
    });
    expect(row.startTime.toISOString()).toBe(START.toISOString());

    const turns = await prisma.turn.findMany({ where: { sessionId: row.id }, orderBy: { turnIndex: 'asc' } });
    expect(turns).toHaveLength(originalTurns.length);
    for (const [i, t] of turns.entries()) {
      for (const col of TURN_FACT_COLUMNS) {
        expect(t[col], `turn ${i}.${col}`).toEqual(originalTurns[i][col]);
      }
    }

    const calls = await prisma.toolCall.findMany({ where: { turn: { sessionId: row.id } } });
    const byId = new Map(calls.map(c => [c.toolCallId, c]));
    expect(byId.size).toBe(2);
    expect(byId.get('rt_ok_suspected')).toMatchObject({ state: 'ok', errorType: 'suspected', errorMessage: '报错迹象：looks off' });
    expect(byId.get('rt_ok_suspected')!.startedAt!.toISOString()).toBe(new Date(START.getTime() + 60_010).toISOString());
    expect(byId.get('rt_ok_suspected')!.completedAt!.toISOString()).toBe(new Date(START.getTime() + 60_731).toISOString());
    expect(byId.get('rt_ok_suspected')!.durationMs).toBe(721);
    expect(byId.get('rt_error')).toMatchObject({ state: 'error', errorType: 'file_missing', errorMessage: 'No such file', durationMs: 42 });
  });

  it('同一条导出件再导入一次（合并路径）：行上事实不变，轮次不重复', async () => {
    const originalId = await seedOriginal();
    const artifact = path.join(TMP, `context_session_${SID}.db`);
    await exportSession(SID, artifact, prisma);
    await prisma.session.delete({ where: { id: originalId } });
    await importSession(artifact, SID, prisma, artifact, 'context-insight');

    const again = await importSession(artifact, SID, prisma, artifact, 'context-insight');
    expect(again.imported).toBe(false);
    const row = await prisma.session.findUniqueOrThrow({ where: { id: again.sessionId } });
    expect(row).toMatchObject({ label: 'roundtrip label', directory: '/work/dir', parentId: 'parent-ses', summaryAdditions: 11, sourcePath: artifact });
    expect(await prisma.session.count({ where: { taskId: SID } })).toBe(1);
    expect(await prisma.turn.count({ where: { sessionId: row.id } })).toBe(2);
  });

  it('以导出件为源的刷新：这些列不被刷新打回空值', async () => {
    const originalId = await seedOriginal();
    const artifact = path.join(TMP, `context_session_${SID}.db`);
    await exportSession(SID, artifact, prisma);
    await prisma.session.delete({ where: { id: originalId } });
    const res = await importSession(artifact, SID, prisma, artifact, 'context-insight');

    await deltaRefreshSession(SID, prisma);
    const turns = await prisma.turn.findMany({ where: { sessionId: res.sessionId }, orderBy: { turnIndex: 'asc' } });
    expect(turns[0]).toMatchObject({ inputMessagesCount: 2, inputMessagesTokens: 1200, contextWindowPct: 3.5 });
    expect(turns[1]).toMatchObject({ ttftMs: 420, temperature: 0.7, maxTokens: 8192, contextWindowPct: 2.25 });
    expect(JSON.parse(turns[1].inputMessagesJson!)).toEqual([{ role: 'user', text: 'q1' }]);
    const suspected = await prisma.toolCall.findFirst({ where: { toolCallId: 'rt_ok_suspected' } });
    expect(suspected).toMatchObject({ state: 'ok', errorType: 'suspected', errorMessage: '报错迹象：looks off' });
  });
});
