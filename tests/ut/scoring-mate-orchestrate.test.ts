// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Mate Agent 评审的编排：每个维度一个进程，几个维度同时跑。这里把「评审单个维度」换成
// 可以手动放行的假函数，只看编排本身——同时起了几个、按什么顺序起、结果怎么归位。

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { runDim } = vi.hoisted(() => ({ runDim: vi.fn() }));
vi.mock('../../src/lib/scoring/mate-agent/runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/scoring/mate-agent/runner')>();
  return { ...actual, runMateAgentDimension: (...a: unknown[]) => runDim(...a) };
});

import { runMateAgentOrchestrated, MATE_DIMENSION_CONCURRENCY } from '../../src/lib/scoring/mate-agent/orchestrate';

/** 每次调用返回一个可以手动结束的 Promise；start 顺序和 finish 时刻都由测试控制 */
function gatedRun() {
  const pending = new Map<string, { resolve: (v: { items: [] }) => void; reject: (e: Error) => void }>();
  runDim.mockImplementation((_t: string, _p: unknown, dim: string) => new Promise((resolve, reject) => {
    pending.set(dim, { resolve, reject });
  }));
  return pending;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('runMateAgentOrchestrated 同时评审的维度数', () => {
  beforeEach(() => { runDim.mockReset(); });

  it('不指定时，内置五个维度一起启动', async () => {
    const pending = gatedRun();
    const p = runMateAgentOrchestrated('t1', null as never, { tool: 'claude' });
    await flush();
    expect(runDim.mock.calls.map((c) => c[2])).toEqual(['D3', 'D1', 'D2', 'D5', 'D6']);
    expect(MATE_DIMENSION_CONCURRENCY).toBe(5);

    for (const dim of ['D3', 'D1', 'D2', 'D5', 'D6']) pending.get(dim)!.resolve({ items: [] });
    const r = await p;
    expect(Object.keys(r.failures)).toEqual([]);
    expect(r.parsed.dimensions!.map((d) => d.dimensionId)).toEqual(['D3', 'D1', 'D2', 'D5', 'D6']);
  });

  it('指定了更小的数：前面的维度结束后才开始下一个', async () => {
    const pending = gatedRun();
    const progress: string[] = [];
    const p = runMateAgentOrchestrated('t2', null as never, { tool: 'claude', concurrency: 2 }, (x) => progress.push(x.current));
    await flush();
    expect(runDim.mock.calls.map((c) => c[2])).toEqual(['D3', 'D1']);

    pending.get('D3')!.resolve({ items: [] });
    await flush();
    expect(runDim.mock.calls.map((c) => c[2])).toEqual(['D3', 'D1', 'D2']);

    pending.get('D1')!.resolve({ items: [] });
    pending.get('D2')!.resolve({ items: [] });
    await flush();
    expect(runDim.mock.calls.map((c) => c[2])).toEqual(['D3', 'D1', 'D2', 'D5', 'D6']);

    pending.get('D5')!.resolve({ items: [] });
    pending.get('D6')!.resolve({ items: [] });
    const r = await p;
    expect(progress.length).toBe(5);
    expect(progress.at(-1)).toBe('D6 自主性');
    expect(r.failures).toEqual({});
  });

  it('某个维度抛错：只记这个维度的失败，其余维度照常', async () => {
    const pending = gatedRun();
    const p = runMateAgentOrchestrated('t3', null as never, { tool: 'claude' });
    await flush();
    pending.get('D1')!.reject(new Error('进程启动失败'));
    for (const dim of ['D3', 'D2', 'D5', 'D6']) pending.get(dim)!.resolve({ items: [] });
    const r = await p;
    expect(r.failures).toEqual({ D1: '进程启动失败' });
    expect(r.parsed.dimensions!.find((d) => d.dimensionId === 'D1')!.items).toEqual([]);
  });
});
