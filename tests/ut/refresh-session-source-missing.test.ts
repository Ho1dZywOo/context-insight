// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// 增量刷新时源文件已不在盘上的 API 级 IT。
// 现场：refresh-session 对着一条 sourcePath 已失效的会话行刷新，适配器读回
// 空列表，路由照样回 200「增量刷新完成，更新 0 轮」——用户以为会话是最新
// 的，其实是源早没了（捕获件被清、导出件被移、换了机器）。
// 修复后：刷新前先判定源在不在（session-files.missingSessionSource——有会话级
// 原件的源看该会话主文件，opencode 共享库看库文件），不在就 404 +
// reason:source-missing，报错里带原路径。源在时行为不变。

import { describe, it, expect, afterAll, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../setup';
import { exportSession } from '@/lib/ingest/export-service';
import { POST as importFile } from '@/app/api/ingest/import-file/route';
import { POST as refreshSession } from '@/app/api/ingest/refresh-session/route';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-refresh-missing-'));
const CLAUDE_LINES = [
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'refresh missing q' }] }, timestamp: '2026-09-05T05:00:00.000Z' }),
  JSON.stringify({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: 'test-model', usage: { input_tokens: 8, output_tokens: 2 } }, timestamp: '2026-09-05T05:00:04.000Z' }),
].join('\n') + '\n';

function postJson(url: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function refresh(taskId: string) {
  const res = await refreshSession(postJson('/api/ingest/refresh-session', { taskId }));
  return { status: res.status, data: await res.json() };
}

/** 最小 opencode 库：一张 session 行 + 两条消息 */
function writeOpencodeDb(file: string, sessionId: string): void {
  const db = new Database(file);
  db.exec('CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, version TEXT, directory TEXT, summary_additions INTEGER, summary_deletions INTEGER, summary_files INTEGER)');
  db.exec('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT, time_created INTEGER, time_updated INTEGER)');
  db.exec('CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)');
  db.prepare('INSERT INTO session VALUES (?, NULL, NULL, NULL, NULL, NULL, NULL)').run(sessionId);
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run('msg_0', sessionId, JSON.stringify({ role: 'user', time: { created: 1000, completed: 2000 } }), 1000, 1000);
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run('part_0', 'msg_0', sessionId, 1000, 1000, JSON.stringify({ type: 'text', text: 'hello opencode' }));
  db.close();
}

const TASK_IDS = ['rmiss-claude-file', 'rmiss-claude-dir', 'rmiss-opencode', 'rmiss-export'];

afterEach(async () => {
  for (const taskId of TASK_IDS) {
    await prisma.session.deleteMany({ where: { taskId } }).catch(() => { /* 清理尽力 */ });
  }
});

afterAll(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('POST /api/ingest/refresh-session — 源文件已不在', () => {
  it('claude 单文件导入的会话：捕获件被删后刷新 → 404 source-missing，报原路径（此前 200「更新 0 轮」）', async () => {
    const file = path.join(TMP, 'rmiss-claude-file.jsonl');
    fs.writeFileSync(file, CLAUDE_LINES);
    const imp = await importFile(postJson('/api/ingest/import-file', { source: 'claude-jsonl', sessionId: 'rmiss-claude-file', filePath: file }));
    expect(imp.status).toBe(200);
    // 源在：刷新照常 200
    expect((await refresh('rmiss-claude-file')).status).toBe(200);

    fs.rmSync(file);
    const r = await refresh('rmiss-claude-file');
    expect(r.status).toBe(404);
    expect(r.data.reason).toBe('source-missing');
    expect(r.data.sourcePath).toBe(file);
    expect(r.data.error).toContain(file);
  });

  it('claude 目录形态的 sourcePath：目录还在、该会话的文件没了 → 404 source-missing', async () => {
    // 行直接落库（历史上按目录导入的行 sourcePath 是 sessions 根目录）
    const dir = path.join(TMP, 'claude-projects');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'rmiss-claude-dir.jsonl');
    fs.writeFileSync(file, CLAUDE_LINES);
    await prisma.session.create({
      data: { taskId: 'rmiss-claude-dir', framework: 'claude-code', sourcePath: dir, startTime: new Date('2026-09-05T05:00:00.000Z') },
    });
    // （目录形态 sourcePath 的刷新在源码其他环节另有问题，此处只锁「文件没了」的判定）

    fs.rmSync(file);
    expect(fs.existsSync(dir)).toBe(true);
    const r = await refresh('rmiss-claude-dir');
    expect(r.status).toBe(404);
    expect(r.data.reason).toBe('source-missing');
  });

  it('opencode 共享库：库文件被移走后刷新 → 404 source-missing', async () => {
    const dbFile = path.join(TMP, 'opencode.db');
    writeOpencodeDb(dbFile, 'rmiss-opencode');
    const imp = await importFile(postJson('/api/ingest/import-file', { source: 'opencode-db', sessionId: 'rmiss-opencode', filePath: dbFile }));
    expect(imp.status).toBe(200);
    expect((await refresh('rmiss-opencode')).status).toBe(200);

    fs.rmSync(dbFile);
    const r = await refresh('rmiss-opencode');
    expect(r.status).toBe(404);
    expect(r.data.reason).toBe('source-missing');
    expect(r.data.error).toContain(dbFile);
  });

  it('insight 导出件导入的会话：导出件被删后刷新 → 404 source-missing（不按 framework 误路由）', async () => {
    const seed = await prisma.session.create({
      data: { taskId: 'rmiss-export', framework: 'opencode', query: 'export seed', startTime: new Date('2026-10-01T10:00:00.000Z') },
    });
    await prisma.turn.create({ data: { sessionId: seed.id, turnIndex: 0, role: 'user', content: 'export seed turn' } });
    const artifact = path.join(TMP, 'context_session_rmiss-export.db');
    await exportSession('rmiss-export', artifact, prisma);
    await prisma.session.delete({ where: { id: seed.id } });

    const imp = await importFile(postJson('/api/ingest/import-file', { source: 'context-insight', sessionId: 'rmiss-export', filePath: artifact }));
    expect(imp.status).toBe(200);
    expect((await refresh('rmiss-export')).status).toBe(200);

    fs.rmSync(artifact);
    const r = await refresh('rmiss-export');
    expect(r.status).toBe(404);
    expect(r.data.reason).toBe('source-missing');
  });
});
