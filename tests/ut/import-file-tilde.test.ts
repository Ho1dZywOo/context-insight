// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// 导入向导手输 `~/...` 路径的 API 级 IT。
// 现场：ImportDialog 把输入框里的路径原样发给 /import-file/sessions（列会话）和
// /import-file（导入），这两个路由不展开 `~`——只有 browse-directory 自己展开。
// 于是 `~/.context-insight/proxy/x.jsonl` 被当成服务进程工作目录下名为 `~` 的
// 目录：列会话返回空、导入报 404 file-not-found，而文件明明在盘上。
// 修复后三个路由都经 import-paths.resolveImportPath 取路径。这里把 HOME 指到
// 临时目录（expandHome 读 os.homedir()，Linux 上取 HOME 环境变量），不碰真实家目录。

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../setup';
import { POST as importFile } from '@/app/api/ingest/import-file/route';
import { POST as listImportable } from '@/app/api/ingest/import-file/sessions/route';

const SID = 'tilde-path-it-001';
const savedHome = process.env.HOME;
let fakeHome: string;
let captureAbs: string;

function postJson(url: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeAll(() => {
  fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-tilde-home-'));
  process.env.HOME = fakeHome;
  const dir = path.join(fakeHome, 'captures', SID);
  fs.mkdirSync(dir, { recursive: true });
  captureAbs = path.join(dir, `${SID}.jsonl`);
  fs.writeFileSync(captureAbs, [
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'tilde path import q' }] }, timestamp: '2026-09-05T05:00:00.000Z' }),
    JSON.stringify({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: 'test-model', usage: { input_tokens: 8, output_tokens: 2 } }, timestamp: '2026-09-05T05:00:04.000Z' }),
  ].join('\n') + '\n');
});

afterAll(async () => {
  if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
  fs.rmSync(fakeHome, { recursive: true, force: true });
});

afterEach(async () => {
  await prisma.session.deleteMany({ where: { taskId: SID } }).catch(() => { /* 清理尽力 */ });
});

describe('POST /api/ingest/import-file(/sessions) — `~` 路径按主目录展开', () => {
  it('`~/...` 列得出会话（此前 `~` 被当作字面目录名，列表恒空）', async () => {
    const res = await listImportable(postJson('/api/ingest/import-file/sessions', {
      source: 'claude-jsonl',
      filePath: `~/captures/${SID}`,
    }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.sessions.map((s: { id: string }) => s.id)).toContain(SID);
  });

  it('`~/...` 导得进会话，落库 sourcePath 是展开后的绝对路径（此前后者 404 file-not-found）', async () => {
    const res = await importFile(postJson('/api/ingest/import-file', {
      source: 'claude-jsonl',
      sessionId: SID,
      filePath: `~/captures/${SID}/${SID}.jsonl`,
    }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.imported).toBe(true);

    const row = await prisma.session.findFirst({ where: { taskId: SID } });
    expect(row).not.toBeNull();
    expect(row!.sourcePath).toBe(captureAbs);
    expect(await prisma.turn.count({ where: { sessionId: row!.id } })).toBeGreaterThan(0);
  });

  it('`~` 下不存在的文件 → 404 file-not-found，报错里是展开后的真实路径', async () => {
    const res = await importFile(postJson('/api/ingest/import-file', {
      source: 'claude-jsonl',
      sessionId: 'tilde-path-it-missing',
      filePath: '~/captures/definitely-missing.jsonl',
    }));
    expect(res.status).toBe(404);
    const data = await res.json();
    expect(data.reason).toBe('file-not-found');
    expect(data.error).toContain(path.join(fakeHome, 'captures/definitely-missing.jsonl'));
  });
});
