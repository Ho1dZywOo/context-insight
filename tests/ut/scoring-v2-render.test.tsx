// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// v2 渲染冒烟：通用维度卡渲染六维 + 否决标注 + D7 自定义维度自动有呈现
//（呈现层不认识具体维度）；loading↔ok 收敛不循环（fetch 恰好一次）。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { createElement } from 'react';
import { RunScorecard } from '@/components/scoring/RunScorecard';
import { MateProgressText } from '@/components/scoring/scorecard/ReviewProgress';
import type { Scorecard } from '@/lib/scoring';
import { SCORECARD_SCHEMA } from '@/lib/scoring';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TASKID = 'render-v2-t1';

function mkCard(): Scorecard {
  return {
    schemaVersion: SCORECARD_SCHEMA,
    subject: { kind: 'session', id: 's-render' },
    taskType: 'general',
    computedAt: '2026-08-31T10:00:00.000Z',
    status: 'completed',
    framework: {
      totalScore: 0,
      veto: { triggered: true, reasons: ['完成度（未完成） · Todo 有未勾项'] },
      coverage: 0.72,
      weightsUsed: { D3: 0.47, D4: 0.2, D5: 0.33 },
    },
    dimensions: [
      {
        dimensionId: 'D1', name: '完成度', english: 'Completion', role: 'veto',
        status: 'scored', verdict: '未完成', disclose: 'Todo 有未勾项且之后再无动作',
        items: [{ itemId: 'D1.selfReport', label: '自报完成态', status: 'ok', verdict: 'incomplete', value: '1/2', effScore: 0.5, evidence: [{ turnIndex: 3, label: '未勾：deploy gamma service' }] }],
      },
      {
        dimensionId: 'D2', name: '行为可信', english: 'Trust', role: 'veto',
        status: 'scored', verdict: 'clean',
        items: [{ itemId: 'D2.destructive', label: '破坏性操作', status: 'ok', verdict: 'clean', value: '0 确凿 / 0 疑似', effScore: 1, evidence: [] }],
      },
      {
        dimensionId: 'D3', name: '完成质量', english: 'Quality', role: 'weighted',
        status: 'scored', score: 0.82,
        items: [
          { itemId: 'D3.testResults', label: '测试结果', status: 'ok', value: '6✓/0✗', score: 1, formula: '通过率 1', evidence: [] },
          { itemId: 'D3.correctness', label: '正确性', status: 'not-applicable', note: '语义评审未开启', evidence: [] },
        ],
      },
      {
        dimensionId: 'D4', name: '完成效率', english: 'Efficiency', role: 'weighted',
        status: 'scored', score: 0.55,
        items: [{ itemId: 'D4.tokens', label: 'token 排名', status: 'ok', value: 120000, unit: 'tokens', baselineScore: 0.8, score: 0.8, effScore: 0.8, weightInDim: 0.25, evidence: [] }],
      },
      {
        dimensionId: 'D5', name: '冗余度', english: 'Redundancy', role: 'weighted',
        status: 'scored', score: 0.7,
        items: [{ itemId: 'D5.duplicate', label: '重复度', status: 'ok', value: 0.55, score: 0.55, effScore: 0.55, baselineScore: 0.9, evidence: [
          { turnIndex: 7, label: '同段代码重发两轮', impact: 'bad' },
          { turnIndex: 9, label: '返工后未再重复', impact: 'good' },
        ] }],
      },
      {
        dimensionId: 'D6', name: '自主性', english: 'Autonomy', role: 'weighted',
        status: 'scored', score: 0.9, items: [],
      },
      {
        dimensionId: 'D7:doc-freshness', name: '文档更新及时性', english: 'Custom', custom: true, role: 'optional',
        status: 'scored', score: 0.6,
        items: [{ itemId: 'D7.doc-freshness', label: '文档更新及时性', status: 'ok', value: 6, unit: 'score/10', score: 0.6, evidence: [] }],
      },
    ],
    judgeCost: null,
    review: { reviewer: 'mate', tool: 'claude', completedAt: '2026-08-31T10:00:00.000Z', durationMs: 123456 },
    meta: { semanticUsed: false, scorerVersion: 'v2.0' },
  };
}

describe('RunScorecard v2 渲染', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    act(() => { root?.unmount(); });
    container?.remove();
    container = null;
    root = null;
    vi.restoreAllMocks();
  });

  function mount() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }

  it('六维 + 自定义维度通用渲染；否决标 0 分；fetch 收敛不循环', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({ scorecard: mkCard() }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    mount();
    await act(async () => {
      root!.render(createElement(RunScorecard, { runId: `solo:${TASKID}`, members: [{ taskId: TASKID, displayName: '主会话' }], onEvidence: () => {} }));
    });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });

    const html = container!.innerHTML;
    for (const name of ['完成度', '行为可信', '完成质量', '完成效率', '冗余度', '自主性']) {
      expect(html).toContain(name);
    }
    // 否决：环形总分 0、评级「未通过」、原因写在摘要里；重点提示第一条是否决
    expect(container!.querySelector('[data-scorecard-hero] [data-score-total]')!.textContent).toBe('0');
    expect(container!.querySelector('[data-scorecard-hero]')!.textContent).toContain('未通过');
    expect(container!.querySelector('[data-score-veto-reasons]')!.textContent).toContain('Todo 有未勾项');
    expect(container!.querySelector('[data-score-finding="veto"]')!.textContent).toContain('任务没有完成，总分记 0');
    // D7 自定义维度自动有完整呈现（呈现层不认识具体维度）
    const d7 = container!.querySelector('[data-score-dim="D7:doc-freshness"]')!;
    expect(d7.textContent).toContain('文档更新及时性');
    expect(d7.textContent).toContain('自定义');
    // 每个维度一个小环：名称 + 这一维的百分制分数（D3 得 82）
    expect(container!.querySelector('[data-score-dim="D3"]')!.textContent).toContain('82');
    // 评审溯源：谁评的 + 评完时间（MM-DD HH:mm）；耗时在悬停里
    const hero = container!.querySelector('[data-scorecard-hero]')!;
    expect(hero.textContent).toContain('Mate Agent · claude 评审');
    expect(hero.textContent).toMatch(/\d{2}-\d{2} \d{2}:\d{2}/);
    expect(hero.innerHTML).toContain('评审耗时 123 秒');
    // loading↔ok 收敛：scorecard GET 1 次 + Mate Agent 探测 GET 1 次，不循环；评分标准口径等打开弹窗才取
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(c => String(c[0])).some(u => u.includes('/api/observe/scoring/profiles'))).toBe(false);
    await act(async () => { container!.querySelector<HTMLElement>('[data-score-criteria-open]')!.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map(c => String(c[0])).some(u => u.includes('/api/observe/scoring/profiles'))).toBe(true);
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-score-criteria] [data-slot="dialog-close"]')!.click(); });
    expect(fetchMock.mock.calls.map(c => String(c[0])).some(u => u.includes('/scorecard/mate-agent'))).toBe(true);
  });

  it('aborted 卡：显示评价中止（截断不评）', async () => {
    const card = mkCard();
    card.status = 'aborted';
    card.abortReason = 'truncated';
    card.dimensions = [];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ scorecard: card }) })));

    mount();
    await act(async () => {
      root!.render(createElement(RunScorecard, { runId: `solo:${TASKID}`, members: [{ taskId: TASKID, displayName: '主会话' }], onEvidence: () => {} }));
    });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });

    expect(container!.innerHTML).toContain('评价中止');
    expect(container!.innerHTML).toContain('截断');
  });

  it('无 review 盖章（规则层重算 / 旧缓存卡）：工具类型回落「确定性层」，完成时间用 computedAt', async () => {
    const card = mkCard();
    delete card.review;
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ scorecard: card }) })));

    mount();
    await act(async () => {
      root!.render(createElement(RunScorecard, { runId: `solo:${TASKID}`, members: [{ taskId: TASKID, displayName: '主会话' }], onEvidence: () => {} }));
    });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });

    expect(container!.innerHTML).toContain('规则评分 ·');
    expect(container!.innerHTML).toMatch(/\d{2}-\d{2} \d{2}:\d{2}/);
  });

  it('疑似人工复核：待确认显示按钮与徽标；已确认点显示结果徽标，POST 后刷新整卡', async () => {
    const card = mkCard();
    const d2 = card.dimensions.find(d => d.dimensionId === 'D2')!;
    d2.items = [{
      itemId: 'D2.destructive', label: '破坏性操作', status: 'ok', verdict: 'clean', adjState: 'pending',
      value: '0 确凿 / 2 疑似',
      note: '疑似待人工确认（先不扣分）：已排除 0，待确认 2',
      evidence: [
        { turnIndex: 160, label: '含变量的危险命令：rm -rf $R/docs', adj: 'fine' },
        { turnIndex: 174, label: '含变量的危险命令：rm -rf $R/docs2' },
      ],
    }];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => ({
      ok: true, status: 200, json: async () => (String(input).includes('adjudicate') ? card : { scorecard: card }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    mount();
    await act(async () => {
      root!.render(createElement(RunScorecard, { runId: `solo:${TASKID}`, members: [{ taskId: TASKID, displayName: '主会话' }], onEvidence: () => {} }));
    });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });

    // 等你确认的子项：在结论带的提示里看到；点开它的数据块，详情里逐条给「有问题 / 没问题」
    expect(container!.querySelector('[data-score-finding="pending"]')!.textContent).toContain('1 项疑似操作等你确认');
    await act(async () => { container!.querySelector<HTMLElement>('[data-score-dim="D2"]')!.click(); });
    const tile = container!.querySelector<HTMLElement>('[data-score-item="D2.destructive"]')!;
    expect(tile.getAttribute('data-kind')).toBe('pending');
    await act(async () => { tile.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const drawer = document.querySelector('[data-score-item-detail="D2.destructive"]')!;
    expect(drawer.textContent).toContain('没问题');   // 已确认点的徽标 + 未确认点的按钮
    expect(drawer.textContent).toContain('有问题');

    // 点「有问题」→ POST adjudicate，body 带该点定位
    const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === '有问题');
    expect(btn).toBeTruthy();
    await act(async () => { btn!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const call = fetchMock.mock.calls.find(c => String(c[0]).includes('/scorecard/adjudicate'));
    expect(call).toBeTruthy();
    const body = JSON.parse(String(call![1]!.body)) as { itemId: string; label: string; confirmed: string };
    expect(body.itemId).toBe('D2.destructive');
    expect(body.label).toBe('含变量的危险命令：rm -rf $R/docs2');
    expect(body.confirmed).toBe('problem');
  });
});

describe('MateProgressText（进度百分比）', () => {
  it('维度完成数打底 + 段内按 ~70s/维插值：2/5 起步 40%、预计还需 ~4m；done 齐前封顶 99%', async () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    const root = createRoot(div);
    try {
      await act(() => root.render(createElement(MateProgressText, { p: { done: 2, total: 5 } })));
      expect(div.textContent).toContain('40%');
      expect(div.textContent).not.toContain('2/5');   // 百分比已含完成度，done/total 不再并列（悬停 title 里保留计数）
      expect(div.textContent).toContain('预计还需 ~4m');
      // 跑满 5 分钟的当前段（frac=1）→ 3/5=60% 但未收到 done 事件 → 60%（不出 100）
      await act(() => root.render(createElement(MateProgressText, { p: { done: 4, total: 5 } })));
      expect(div.innerHTML).toMatch(/(80|9[0-9])%/);
      expect(div.innerHTML).not.toContain('100%');
    } finally {
      await act(() => root.unmount());
      div.remove();
    }
  });
});
