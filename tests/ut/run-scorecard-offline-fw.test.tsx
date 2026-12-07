// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// RunScorecard 离线宿主回归：离线档案里 scorecard 按导出时解析的那一行归档
// （键无 query）。solo run 即便带了 framework，离线取卡也不能拼 ?framework=——
// 否则运行时带 query 的键对不上无 query 的档案键，Score tab 进「评分卡取不到」。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act, createElement } from 'react';
import { RunScorecard } from '@/components/scoring/RunScorecard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT ?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/run/host-caps', () => ({ useRunHostCaps: () => ({ offline: true }) }));
vi.mock('@/lib/run/data-epoch', () => ({ useRunDataEpoch: () => 1 }));

const fetchCalls: string[] = [];
vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input.toString();
  fetchCalls.push(`${init?.method ?? 'GET'} ${url}`);
  if (url.includes('/scorecard/mate-agent')) return { ok: true, status: 200, json: async () => ({ tools: ['opencode'] }) };
  return { ok: true, status: 200, json: async () => ({ scorecard: null, reason: 'no-sessions' }) };
}));

afterEach(() => {
  document.body.innerHTML = '';
  fetchCalls.length = 0;
});

describe('RunScorecard 离线宿主：framework 消歧参数不拼进取卡 URL', () => {
  it('solo run 带 framework：离线取卡走无 query 的 scorecard 档案键', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(createElement(RunScorecard, {
          runId: 'solo:dual',
          members: [{ taskId: 'dual', displayName: '主控' }],
          framework: 'opencode-proxy',
          onEvidence: vi.fn(),
        }));
      });
      await act(async () => { await new Promise(r => setTimeout(r, 0)); });
      const cardFetch = fetchCalls.find(u => u.startsWith('GET ') && u.includes('/scorecard') && !u.includes('/mate-agent'));
      expect(cardFetch).toBe('GET /api/observe/run/solo%3Adual/scorecard');
      expect(fetchCalls.some(u => u.includes('?framework='))).toBe(false);
    } finally {
      act(() => root.unmount());
      document.body.innerHTML = '';
    }
  });
});