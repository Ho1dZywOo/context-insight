// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT OF MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// 回归 IT（review ③ P1-2）：Mate 评审是 5-6 分钟的 NDJSON 长窗口，运行期间
// 「评分配置」入口未随 busy 禁用——保存 profile 触发 fetchCard(true) 抢占
// busy（运行横幅消失、按钮解禁），评审 done 事件随后用旧 profile 的卡覆盖
// 客户端与落盘结果。修复后：busy 期间配置入口禁用；期间零 scorecard POST。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { createElement } from 'react';
import { RunScorecard } from '@/components/scoring/RunScorecard';
import type { Scorecard } from '@/lib/scoring';
import { SCORECARD_SCHEMA } from '@/lib/scoring';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TASKID = 'busy-guard-t1';

function mkCard(): Scorecard {
  return {
    schemaVersion: SCORECARD_SCHEMA,
    subject: { kind: 'session', id: 's-busy' },
    taskType: 'general',
    computedAt: '2026-10-05T10:00:00.000Z',
    status: 'completed',
    framework: { totalScore: 0.6, veto: null, coverage: 1, weightsUsed: { D3: 1 } },
    dimensions: [
      { dimensionId: 'D3', name: '完成质量', english: 'Quality', role: 'weighted', status: 'scored', score: 0.6, items: [] },
    ],
    judgeCost: null,
  };
}

describe('RunScorecard 评审运行中的配置入口门控（入口在「更多」菜单里）', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    act(() => { root?.unmount(); });
    container?.remove();
    container = null;
    root = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function mount() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }

  const findBtn = (label: string): HTMLButtonElement | null => {
    for (const btn of container!.querySelectorAll('button')) {
      if (btn.textContent?.trim().includes(label)) return btn as HTMLButtonElement;
    }
    return null;
  };

  /** 「评分配置」收在「更多」菜单里：先点开菜单再看这一项的禁用态 */
  async function openMore(): Promise<void> {
    if (container!.querySelector('[role="menu"]')) return;
    await act(async () => { findBtn('更多')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  }

  async function flush(ticks = 8): Promise<void> {
    for (let i = 0; i < ticks; i++) {
      await act(async () => { await new Promise(r => setTimeout(r, 20)) });
    }
  }

  it('Mate 评审运行中：评分配置按钮禁用、零 scorecard 重算 POST；流收尾后恢复', async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const scorecardPosts: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/scorecard/mate-agent') && init?.method === 'POST') {
        // 挂起的评审流：一条 progress 后不 close——模拟长评审窗口
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            streamController = c;
            c.enqueue(new TextEncoder().encode('{"type":"progress","done":1,"total":5,"current":"评分中"}\n'));
          },
        });
        return { ok: true, status: 200, body } as unknown as Response;
      }
      if (url.includes('/scorecard/mate-agent')) {
        return { ok: true, status: 200, json: async () => ({ tools: ['opencode'] }) } as unknown as Response;
      }
      if (url.includes('/scorecard')) {
        if (init?.method === 'POST') scorecardPosts.push(url);
        return { ok: true, status: 200, json: async () => ({ scorecard: mkCard() }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    mount();
    await act(async () => {
      root!.render(createElement(RunScorecard, { runId: `solo:${TASKID}`, members: [{ taskId: TASKID, displayName: '主会话' }], onEvidence: () => {} }));
    });
    await flush();

    // 评审前：配置入口可用，无重算 POST
    await openMore();
    expect(findBtn('评分配置')?.disabled).toBe(false);

    // 启动 Mate 评审（挂起流）→ busy='mate'
    const runBtn = findBtn('运行评审');
    expect(runBtn, '运行评审按钮未找到').toBeTruthy();
    await act(async () => { runBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true })) });
    await flush();

    // ① 配置入口随 busy 禁用（修复前无 disabled）
    await openMore();
    expect(findBtn('评分配置')?.disabled, '评审运行中评分配置应禁用').toBe(true);
    expect(findBtn('运行评审')?.disabled).toBe(true);
    // ② 运行期间零 scorecard 重算 POST（修复前 onChanged→fetchCard(true) 会发）
    expect(scorecardPosts).toHaveLength(0);

    // ③ 流收尾（评审结束）→ busy 回落，配置入口恢复
    streamController!.close();
    await flush();
    await openMore();
    expect(findBtn('评分配置')?.disabled, '评审结束后评分配置应恢复可用').toBe(false);
  }, 30_000);

  it('评审流报错：已有的规则评分卡照常展示，只在上方说明评审没跑成；不进「评分失败」错误态', async () => {
    const reason = 'Mate Agent 未产出任何子项评审（模型服务的额度已用完（provider.quota）：Free usage limit reached）';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/scorecard/mate-agent') && init?.method === 'POST') {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: 'error', message: reason })}\n`));
            c.close();
          },
        });
        return { ok: true, status: 200, body } as unknown as Response;
      }
      if (url.includes('/scorecard/mate-agent')) {
        return { ok: true, status: 200, json: async () => ({ tools: ['opencode'] }) } as unknown as Response;
      }
      if (url.includes('/scorecard')) {
        return { ok: true, status: 200, json: async () => ({ scorecard: mkCard() }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    mount();
    await act(async () => {
      root!.render(createElement(RunScorecard, { runId: `solo:${TASKID}`, members: [{ taskId: TASKID, displayName: '主会话' }], onEvidence: () => {} }));
    });
    await flush();
    expect(container!.querySelector('[data-score-total]')!.textContent).toBe('60');

    await act(async () => { findBtn('运行评审')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) });
    await flush();

    expect(container!.querySelector('[data-run-scorecard]')!.getAttribute('data-run-scorecard')).toBe('ok');
    expect(container!.querySelector('[data-score-total]')!.textContent).toBe('60');
    const banner = container!.querySelector('[data-scorecard-review-failure]')!;
    expect(banner.textContent).toContain('评审没有跑成');
    expect(banner.textContent).toContain('额度已用完');
    expect(container!.textContent).not.toContain('评分失败');
  }, 30_000);
});
