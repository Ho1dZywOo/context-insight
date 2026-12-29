// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS OF A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

// CLI 的会话身份 = taskId + framework（同 taskId 可能有原生 / 抓取两行）：ctxi session /
// export / export-md / analyze 带 --framework 时，请求地址里的 solo run id 写明 framework
// （solo:<taskId>:<framework>），服务端据此精确取行；不带时仍是旧写法 solo:<taskId>。
// 从命令入口驱动（Commander 解析参数 → 真实 client 拼 URL），只替换网络层。

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { sessionCommand } from '@/cli/commands/session';
import { exportCommand } from '@/cli/commands/export';
import { exportMdCommand } from '@/cli/commands/export-md';
import { analyzeCommand } from '@/cli/commands/analyze';

const SERVER = 'http://localhost:21025';
const requests: Array<{ url: string; method: string; body: unknown }> = [];
const logs: string[] = [];
vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); });
vi.spyOn(console, 'error').mockImplementation(() => {});

const DETAIL = {
  sessionId: 'row-1', taskId: 'dual-1', label: null, query: 'q', framework: 'opencode-proxy', startTime: '2026-06-14T10:30:00Z',
  endTime: '2026-06-14T10:45:00Z', totalTokens: 1, totalInputTokens: 1, totalOutputTokens: 1, totalReasoningTokens: 0,
  totalCacheReadTokens: 0, totalCacheWriteTokens: 0, totalCost: 0, totalLatencyMs: 1000, totalToolCallCount: 0,
  totalLlmCallCount: 0, totalSkillLoadCount: 0, totalSubagentCount: 0, model: 'm', user: null, sourcePath: null, agents: [], skills: [],
};
const STATS = { taskId: 'dual-1', startTime: DETAIL.startTime, endTime: DETAIL.endTime, totalTokens: 1, totalInputTokens: 1, totalOutputTokens: 1,
  totalReasoningTokens: 0, totalCacheReadTokens: 0, totalCacheWriteTokens: 0, totalCost: 0, totalLatencyMs: 1000, totalToolCallCount: 0,
  totalSkillLoadCount: 0, totalSubagentCount: 0, totalLlmCallCount: 0 };

/** 网络层替身：按请求路径给最小可用的应答，并记下每个请求 */
function stubFetch(opts: { selection?: { pinned: boolean; candidates: string[] } } = {}) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    requests.push({ url: url.toString(), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (url.pathname === '/api/observe/stats') return json(STATS);
    if (url.pathname.endsWith('/member-detail')) return json(DETAIL);
    if (url.pathname.endsWith('/member-turns')) return json({ items: [], total: 0 });
    if (/\/api\/observe\/run\/[^/]+$/.test(url.pathname)) return json({ run: { runId: 'x', kind: 'solo', name: null, status: 'passed', exportDataComplete: true, startedAt: null, finishedAt: null, import: null }, viewModel: {}, sessionSelection: opts.selection ?? { pinned: true, candidates: ['opencode-proxy'] } });
    if (url.pathname === '/api/ai/analyze-workflow') return json({ result: { phases: [], summary: { totalSteps: 0, totalCheckpoints: 0, totalActiveTimeMs: 0, totalWaitTimeMs: 0, activeTimePct: 0 } } });
    if (url.pathname.endsWith('/export-md')) return new Response('# md', { status: 200 });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  });
}

/** 仿 ctxi 主程序：全局 --server / --timeout + 一个子命令 */
async function run(command: Command, args: string[]): Promise<void> {
  const root = new Command('ctxi').option('--server <url>', '').option('--timeout <ms>', '');
  root.addCommand(command);
  await root.parseAsync(['--server', SERVER, '--timeout', '5000', ...args], { from: 'user' });
}

beforeEach(() => {
  requests.length = 0;
  logs.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ctxi session --framework', () => {
  it('带 --framework：详情与统计都按 taskId + framework 取抓取那一行', async () => {
    stubFetch();
    await run(sessionCommand(), ['session', 'dual-1', '--framework', 'opencode-proxy', '--json']);
    const detail = requests.find(r => r.url.includes('/member-detail'))!;
    const stats = requests.find(r => r.url.includes('/api/observe/stats'))!;
    expect(detail.url).toBe(`${SERVER}/api/observe/run/solo%3Adual-1%3Aopencode-proxy/member-detail`);
    expect(stats.url).toContain('taskId=dual-1');
    expect(stats.url).toContain('framework=opencode-proxy');
    // 指定了行就不再追问服务端是怎么选的
    expect(requests.some(r => /\/api\/observe\/run\/[^/]+$/.test(new URL(r.url).pathname))).toBe(false);
    const json = JSON.parse(logs[0]);
    expect(json.framework).toBe('opencode-proxy');
    expect(json.defaulted).toBe(false);
  });

  it('不带 --framework：仍是旧写法 solo:<taskId>；同 taskId 多行时输出里说明显示的是默认选中的行', async () => {
    stubFetch({ selection: { pinned: false, candidates: ['opencode', 'opencode-proxy'] } });
    await run(sessionCommand(), ['session', 'dual-1']);
    expect(requests.find(r => r.url.includes('/member-detail'))!.url).toBe(`${SERVER}/api/observe/run/solo%3Adual-1/member-detail`);
    const out = logs.join('\n');
    expect(out).toContain('Framework');
    expect(out).toContain('opencode-proxy');
    expect(out).toContain('有 2 条记录（opencode, opencode-proxy）');
    expect(out).toContain('--framework');
  });

  it('不带 --framework 时 --json 输出带 defaulted 与候选 framework', async () => {
    stubFetch({ selection: { pinned: false, candidates: ['opencode', 'opencode-proxy'] } });
    await run(sessionCommand(), ['session', 'dual-1', '--json']);
    const json = JSON.parse(logs[0]);
    expect(json.defaulted).toBe(true);
    expect(json.candidates).toEqual(['opencode', 'opencode-proxy']);
  });
});

describe('ctxi export / export-md --framework', () => {
  it('export --framework：导出 db 的端点地址写明 framework', async () => {
    stubFetch();
    const out = path.join(os.tmpdir(), `ctxi-solo-fw-${Date.now()}.db`);
    await run(exportCommand(), ['export', '--session', 'dual-1', '--framework', 'opencode-proxy', '--output', out, '--json']);
    expect(requests[0].url).toBe(`${SERVER}/api/observe/run/solo%3Adual-1%3Aopencode-proxy/export-db`);
    expect(JSON.parse(logs[0]).framework).toBe('opencode-proxy');
    fs.rmSync(out, { force: true });
  });

  it('export --archive --framework：原始文件归档同样写明 framework；不带时是旧写法', async () => {
    stubFetch();
    const out = path.join(os.tmpdir(), `ctxi-solo-fw-${Date.now()}.zip`);
    await run(exportCommand(), ['export', '--session', 'dual-1', '--framework', 'opencode-proxy', '--archive', '--output', out, '--json']);
    expect(requests[0].url).toBe(`${SERVER}/api/observe/run/solo%3Adual-1%3Aopencode-proxy/export-archive`);
    fs.rmSync(out, { force: true });

    requests.length = 0;
    const out2 = path.join(os.tmpdir(), `ctxi-solo-fw-${Date.now()}.zip`);
    await run(exportCommand(), ['export', '--session', 'dual-1', '--archive', '--output', out2, '--json']);
    expect(requests[0].url).toBe(`${SERVER}/api/observe/run/solo%3Adual-1/export-archive`);
    fs.rmSync(out2, { force: true });
  });

  it('export-md --framework：framework 进 run id（导出端点不认 query 里的 framework，旧写法等于没传）', async () => {
    stubFetch();
    const out = path.join(os.tmpdir(), `ctxi-solo-fw-${Date.now()}.md`);
    await run(exportMdCommand(), ['export-md', '--session', 'dual-1', '--framework', 'opencode-proxy', '--output', out, '--json']);
    expect(requests[0].url).toContain('/api/observe/run/solo%3Adual-1%3Aopencode-proxy/export-md');
    expect(requests[0].url).not.toContain('framework=');
    expect(fs.readFileSync(out, 'utf-8')).toBe('# md');
    fs.rmSync(out, { force: true });
  });
});

describe('ctxi analyze --framework', () => {
  it('请求体带 framework，服务端据此分析指定的那一行', async () => {
    stubFetch();
    await run(analyzeCommand(), ['analyze', 'dual-1', '--framework', 'opencode-proxy', '--base-url', 'http://ai/v1', '--api-key', 'k', '--json']);
    const req = requests.find(r => r.url.includes('/api/ai/analyze-workflow'))!;
    expect(req.method).toBe('POST');
    expect(req.body).toMatchObject({ taskId: 'dual-1', framework: 'opencode-proxy' });
  });

  it('不带 --framework 时请求体没有 framework 字段', async () => {
    stubFetch();
    await run(analyzeCommand(), ['analyze', 'dual-1', '--base-url', 'http://ai/v1', '--api-key', 'k', '--json']);
    expect(requests.find(r => r.url.includes('/api/ai/analyze-workflow'))!.body).not.toHaveProperty('framework');
  });
});
