// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// 并发导入同一会话的服务层 IT。
// 现场：导入向导 4 路并发、自动导入撞上手工导入——两个请求都查不到既有会话行、
// 都去建行，后到的撞 (taskId, framework) 唯一索引，整个请求 500「Unique
// constraint failed」，而先到的其实已经导成功了。
// 修复后：建行撞上并发冲突时重新查一次既有行、改走合并（至多一次），结果与
// 串行导入两次完全一致：一行会话、轮次不重复，后到的请求 imported:false。
//
// 确定性：两个导入的「查既有行」用闸门对齐——都查完（都为空）之前谁也不许去建行，
// 这样每次运行都必然走到「都去建行」的竞争，不靠调度碰运气。

import { describe, it, expect, afterAll, afterEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '../setup';
import { importSession } from '@/lib/ingest/data-service';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-concurrent-import-'));
const SID = 'concurrent-import-it';
const CAPTURE = path.join(TMP, `${SID}.jsonl`);

const LINES = [
  JSON.stringify({ type: 'user', timestamp: '2026-10-20T03:00:00.000Z', message: { role: 'user', content: 'concurrent import q' } }),
  JSON.stringify({ type: 'assistant', timestamp: '2026-10-20T03:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'a1' }], model: 'claude-sonnet-4-5', usage: { input_tokens: 10, output_tokens: 5 } } }),
  JSON.stringify({ type: 'user', timestamp: '2026-10-20T03:00:03.000Z', message: { role: 'user', content: 'concurrent import q2' } }),
  JSON.stringify({ type: 'assistant', timestamp: '2026-10-20T03:00:05.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'a2' }], model: 'claude-sonnet-4-5', usage: { input_tokens: 10, output_tokens: 5 } } }),
].join('\n') + '\n';

/** 前两次 session.findMany（两个导入各自的「查既有行」）互相等齐后再放行；
 *  之后的查询（冲突后的重查）直接透传。 */
function gatedClient(client: PrismaClient, arrivals: number): PrismaClient {
  let pending = 0;
  let release: (() => void) | null = null;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const sessionDelegate = new Proxy(client.session, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop !== 'findMany' || typeof value !== 'function') return value;
      return async (...args: Parameters<typeof target.findMany>) => {
        if (pending < arrivals && ++pending === arrivals) release!();
        if (pending <= arrivals) await barrier;
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'session') return sessionDelegate;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

afterEach(async () => {
  await prisma.session.deleteMany({ where: { taskId: SID } }).catch(() => { /* 清理尽力 */ });
});
afterAll(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('importSession — 同一会话并发导入', () => {
  it('两个导入同时建行：后到的改走合并，不报错；结果与串行导入两次一致', async () => {
    fs.writeFileSync(CAPTURE, LINES);
    const client = gatedClient(prisma as unknown as PrismaClient, 2);

    const [a, b] = await Promise.all([
      importSession(CAPTURE, SID, client, CAPTURE, 'claude-jsonl'),
      importSession(CAPTURE, SID, client, CAPTURE, 'claude-jsonl'),
    ]);
    expect([a.imported, b.imported].sort()).toEqual([false, true]);
    expect(a.sessionId).toBe(b.sessionId);

    const rows = await prisma.session.findMany({ where: { taskId: SID } });
    expect(rows).toHaveLength(1);
    // 轮次不重复：合并路径按位次键去重，而不是把同一批轮次再插一遍
    expect(await prisma.turn.count({ where: { sessionId: rows[0].id } })).toBe(4);
    expect(rows[0].query).toBe('concurrent import q');
  });
});
