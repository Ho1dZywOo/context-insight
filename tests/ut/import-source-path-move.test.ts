// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// 重导入换位置后 sourcePath / label 跟着更新的服务层 IT。
// 现场：会话首次从 A 导入；文件挪到 B（或从另一个目录导出件重导入）再导入，
// 走合并路径——合并只更新聚合，不更新 sourcePath / label / directory。于是行上
// 仍记着 A：刷新按 A 找源，A 没了就报「源文件已不存在」（或旧位置文件还在时
// 刷的是旧文件），标题也停在第一次导入的推导值。
// 修复后：新建与合并共用同一份会话行事实（sessionFacts），合并同样写入这一次
// 的来源路径与标签；directory / parentId / summary* 只在源有会话级声明时写。

import { describe, it, expect, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../setup';
import { importSession, deltaRefreshSession } from '@/lib/ingest/data-service';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-source-move-'));
const SID = 'source-move-it';

const userLine = (text: string, ts: string) =>
  JSON.stringify({ type: 'user', timestamp: ts, message: { role: 'user', content: text } });
const assistantLine = (text: string, ts: string) =>
  JSON.stringify({ type: 'assistant', timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text }], model: 'claude-sonnet-4-5', usage: { input_tokens: 10, output_tokens: 5 } } });

function writeCapture(file: string, extraLines: string[] = []): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    userLine('source move first question', '2026-10-20T03:00:00.000Z'),
    assistantLine('first answer', '2026-10-20T03:00:02.000Z'),
    ...extraLines,
  ].join('\n') + '\n');
}

afterEach(async () => {
  await prisma.session.deleteMany({ where: { taskId: SID } }).catch(() => { /* 清理尽力 */ });
});
afterAll(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('importSession — 合并路径同样更新会话行的来源事实', () => {
  it('claude 捕获件换目录重导入：sourcePath 指向新位置，刷新读的是新文件', async () => {
    const fileA = path.join(TMP, 'dir-a', `${SID}.jsonl`);
    writeCapture(fileA);
    expect((await importSession(fileA, SID, prisma, fileA, 'claude-jsonl')).imported).toBe(true);
    const first = await prisma.session.findFirstOrThrow({ where: { taskId: SID } });
    expect(first.sourcePath).toBe(fileA);

    // 挪到 dir-b 并追加一轮后重导入（同一会话 → 合并）
    const fileB = path.join(TMP, 'dir-b', `${SID}.jsonl`);
    writeCapture(fileB, [userLine('source move second question', '2026-10-20T03:05:00.000Z'), assistantLine('second answer', '2026-10-20T03:05:02.000Z')]);
    const merged = await importSession(fileB, SID, prisma, fileB, 'claude-jsonl');
    expect(merged.imported).toBe(false);
    expect(merged.sessionId).toBe(first.id);

    const row = await prisma.session.findUniqueOrThrow({ where: { id: first.id } });
    expect(row.sourcePath).toBe(fileB);
    expect(await prisma.turn.count({ where: { sessionId: first.id } })).toBe(4);

    // 旧位置删掉：刷新按行上的新路径找源，照常成功并读到最新内容
    fs.rmSync(fileA);
    const r = await deltaRefreshSession(SID, prisma);
    expect(r.fullRebuild ?? false).toBe(false);
    expect(await prisma.turn.count({ where: { sessionId: first.id } })).toBe(4);
  });

  it('旧位置文件还在时，刷新也只读新位置（不会被旧文件把内容刷回去）', async () => {
    const fileA = path.join(TMP, 'still-there', `${SID}.jsonl`);
    writeCapture(fileA);
    await importSession(fileA, SID, prisma, fileA, 'claude-jsonl');

    const fileB = path.join(TMP, 'moved-to', `${SID}.jsonl`);
    writeCapture(fileB, [userLine('only in b', '2026-10-20T03:06:00.000Z'), assistantLine('b answer', '2026-10-20T03:06:02.000Z')]);
    await importSession(fileB, SID, prisma, fileB, 'claude-jsonl');

    // A 仍在本目录；刷新若按 A 读会判定「源回缩」走全量替换把轮数刷回 2
    expect(fs.existsSync(fileA)).toBe(true);
    await deltaRefreshSession(SID, prisma);
    const row = await prisma.session.findFirstOrThrow({ where: { taskId: SID } });
    expect(row.sourcePath).toBe(fileB);
    expect(await prisma.turn.count({ where: { sessionId: row.id } })).toBe(4);
  });
});
