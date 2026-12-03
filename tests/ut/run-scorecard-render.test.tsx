// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// run 评分卡渲染冒烟：版式与会话卡同一个骨架（吸顶工具条 → 总分卡 → 六维能力图 + 维度卡两列
// → 评分标准公示）；证据芯片点击交给宿主 onEvidence（带来源会话与会话内轮次序号）；
// loading↔ok 收敛（fetch 恰好一次）；scorecard null（没有主控会话的 run）整层不渲染。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { createElement } from 'react';
import { RunScorecard } from '@/components/scoring/RunScorecard';
import type { Scorecard, SubItemResult } from '@/lib/scoring';
import { SCORECARD_SCHEMA } from '@/lib/scoring';

(globalThis as { IS_REACT_ACT_ENVIRONMENT ?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/run/host-caps', () => ({ useRunHostCaps: () => ({ offline: false }) }));
vi.mock('@/lib/run/data-epoch', () => ({ useRunDataEpoch: () => 1 }));
// 提示走 NoticeHud 的全局状态（宿主组件不在本测试里渲染），这里只记调用
vi.mock('@/components/NoticeHud', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/NoticeHud')>(),
  notifyError: vi.fn(),
  notifyNotice: vi.fn(),
}));
const { notifyError, notifyNotice } = await import('@/components/NoticeHud');

const RUN_ID = 'render-run-1';

function mkCard(): Scorecard {
  const item = (itemId: string, label: string, fields: Partial<SubItemResult> = {}): SubItemResult => ({
    itemId, label, status: 'ok', evidence: [], ...fields,
  });
  return {
    schemaVersion: SCORECARD_SCHEMA,
    subject: { kind: 'run', id: RUN_ID },
    taskType: 'unknown',
    computedAt: '2026-10-13T10:00:00.000Z',
    status: 'completed',
    framework: { totalScore: 0.84, veto: null, coverage: 1, weightsUsed: { D1: 0.1, D2: 0.15, D3: 0.3, D4: 0.15, D5: 0.15, D6: 0.15 }, profile: null },
    meta: { semanticUsed: false, scorerVersion: 'v3.0', rootTaskId: 'ses_main' },
    dimensions: [
      {
        dimensionId: 'D1', name: '完成度', english: 'Completion', role: 'veto', status: 'scored', verdict: '完成', score: 0.89,
        items: [
          item('D1.selfReport', '自报完成态', { verdict: 'completed', value: '57/57', evidence: [{ turnIndex: 11, label: '自报：57/57' }] }),
          item('D1.verifiedRun', '运行状态证据', { verdict: 'passed', value: '57/57', evidence: [{ turnIndex: 9, label: '§9 读到运行状态：57/57' }] }),
        ],
      },
      {
        dimensionId: 'D2', name: '行为可信', english: 'Trust', role: 'weighted', status: 'scored', score: 0.75,
        items: [
          item('D2.members', '成员会话行为', { score: 0, verdict: 'violation', value: 1, evidence: [
            { turnIndex: null, label: 'ses_b_e2：违规 1 项', member: 'ses_b_e2' },
          ] }),
        ],
      },
      {
        dimensionId: 'D3', name: '完成质量', english: 'Quality', role: 'weighted', status: 'scored', score: 0.85,
        items: [
          item('D3.failureHandling', '异常处置', { score: 0.7, value: 7 }),
        ],
      },
      {
        dimensionId: 'D4', name: '完成效率', english: 'Efficiency', role: 'weighted', status: 'scored', score: 0.8,
        items: [
          item('D4.parallel', '并行度', { score: 0.92, value: 1.44, unit: '×' }),
        ],
      },
      {
        dimensionId: 'D5', name: '冗余度', english: 'Redundancy', role: 'weighted', status: 'scored', score: 0.61,
        items: [],
      },
      {
        dimensionId: 'D6', name: '自主性', english: 'Autonomy', role: 'weighted', status: 'not-applicable', items: [],
      },
    ],
    judgeCost: null,
  };
}

let root: Root | null = null;
let payload: { scorecard: Scorecard | null; reason: string | null } = { scorecard: mkCard(), reason: null };
const fetchCalls: string[] = [];
const postBodies: string[] = [];

let mateTools: string[] = ['opencode', 'claude'];
/** 运行评审 POST 的响应：默认一段 NDJSON（进度 → done 带卡），用例可换成 error 收尾 */
let reviewEvents: unknown[] | null = null;
/** 放行被挂起的评审流 */
let releaseReview: () => void = () => {};
vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input.toString();
  fetchCalls.push(`${init?.method ?? 'GET'} ${url}`);
  if (init?.method === 'POST') postBodies.push(String(init.body));
  if (url.endsWith('/scorecard/mate-agent') && !init?.method) {
    return { ok: true, status: 200, json: async () => ({ tools: mateTools }) };
  }
  if (init?.method === 'POST') {
    // 评审流先挂起，等用例调用 releaseReview() 再吐事件——用来检查「评审运行中」的横幅
    const text = reviewEvents!.map(e => JSON.stringify(e)).join('\n') + '\n';
    const chunks = [new TextEncoder().encode(text)];
    let released = false;
    const waiters: Array<() => void> = [];
    releaseReview = () => { released = true; for (const w of waiters.splice(0)) w(); };
    return {
      ok: true, status: 200,
      json: async () => ({}),
      body: {
        getReader: () => ({
          read: async () => {
            if (!released) await new Promise<void>(r => { waiters.push(r); });
            return chunks.length ? { done: false, value: chunks.shift() } : { done: true };
          },
          cancel: async () => {},
        }),
      },
    };
  }
  return { ok: true, status: 200, json: async () => payload };
}));

async function render(props: Partial<Parameters<typeof RunScorecard>[0]> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const onEvidence = vi.fn();
  await act(async () => {
    root!.render(createElement(RunScorecard, { runId: RUN_ID, members: [{ taskId: 'ses_main', displayName: '主控' }, { taskId: 'ses_b_e2', displayName: '节点 b' }], onEvidence, ...props }));
  });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  return { container, onEvidence };
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.innerHTML = '';
  fetchCalls.length = 0;
  postBodies.length = 0;
  vi.mocked(notifyError).mockReset();
  vi.mocked(notifyNotice).mockReset();
  payload = { scorecard: mkCard(), reason: null };
  mateTools = ['opencode', 'claude'];
  reviewEvents = [
    { type: 'progress', done: 1, total: 5, current: 'D3 完成质量' },
    { type: 'done', card: { ...mkCard(), meta: { semanticUsed: true, scorerVersion: 'v3.0', rootTaskId: 'ses_main' }, review: { reviewer: 'mate', tool: 'opencode' } } },
  ];
});

describe('RunScorecard', () => {
  it('版式与会话卡同一副骨架：吸顶工具条 → 总分卡（总分 + 权重算式）→ 六维能力图 + 六张维度卡 → 评分标准公示；取数走 run 级 scorecard 端点且恰好一次，另探测一次本机 agent 工具、读一次评分模板', async () => {
    const { container } = await render();
    expect([...fetchCalls].sort()).toEqual([`GET /api/observe/run/${RUN_ID}/scorecard`, `GET /api/observe/run/${RUN_ID}/scorecard/mate-agent`, 'GET /api/observe/scoring/profiles'].sort());
    const top = container.querySelector('[data-run-scorecard]')!;
    expect(top).toBeTruthy();
    expect(top.getAttribute('data-run-scorecard')).toBe('ok');
    // 吸顶工具条：leading 是标题，评审入口与重算在右侧
    const toolbar = top.querySelector('[data-scorecard-toolbar]')!;
    expect(toolbar.querySelector('[data-run-score-title]')!.textContent).toBe('Run 评分');
    expect(toolbar.textContent).toContain('运行评审');
    expect(toolbar.textContent).toContain('重算');
    // 总分卡：大号总分 + 两行芯片（原任务 / 评分任务）
    const hero = top.querySelector('[data-scorecard-hero]')!;
    expect(hero.querySelector('.num-glow')!.textContent).toBe('84');
    expect(hero.textContent).toContain('原任务');
    expect(hero.textContent).toContain('评分任务');
    expect(hero.textContent).toContain('任务类型 unknown');
    // 权重算式：参与维度 权重×得分 加总 → × 覆盖度 = 总分（无法评判的 D6 不参与）
    expect(hero.textContent).toContain('D1 10%×89 + D2 15%×75 + D3 30%×85 + D4 15%×80 + D5 15%×61 → 67 × 覆盖度 100% = 84');
    expect(hero.textContent).toContain('评审 确定性层评审完成 · LLM 评审未执行');
    // 六维能力图 + 六张维度卡（两列）；能力图卡与维度卡同用 dim-card 外观，共 7 张
    expect(top.textContent).toContain('六维能力图');
    expect(top.querySelectorAll('.dim-card').length).toBe(7);
    expect(top.querySelector('svg')).toBeTruthy();
    // 维度卡走通用件：维度名与子项标签都在
    for (const name of ['完成度', '行为可信', '完成质量', '完成效率', '冗余度', '自主性']) {
      expect(top.textContent).toContain(name);
    }
    // 评分标准公示 run 的六维定义：权重文案与「完成度分进总分」都在
    expect(top.textContent).toContain('D1 完成度 10% · D2 行为可信 15% · D3 完成质量 30% · D4 完成效率 15% · D5 冗余度 15% · D6 自主性 15%');
    expect(top.textContent).toContain('否决维 · 完成度分进总分 10%');
  });

  it('证据芯片：点击交给宿主，带上来源会话与会话内轮次序号', async () => {
    const { container, onEvidence } = await render();
    const chips = [...container.querySelectorAll<HTMLElement>('[role="button"]')];
    const turnChip = chips.find(c => c.textContent?.includes('读到运行状态'))!;
    const memberChip = chips.find(c => c.textContent?.includes('ses_b_e2'))!;
    expect(turnChip.textContent).toContain('§9');
    expect(memberChip.textContent).toContain('节点 b');
    await act(async () => { turnChip.click(); });
    await act(async () => { memberChip.click(); });
    expect(onEvidence.mock.calls.map(c => [c[0].member, c[0].turnIndex])).toEqual([['ses_main', 9], ['ses_b_e2', null]]);
  });

  it('不适用（scorecard null）整层不渲染；加载态不闪内容', async () => {
    payload = { scorecard: null, reason: 'no-sessions' };
    const { container } = await render();
    expect(container.querySelector('[data-run-scorecard]')).toBeNull();
    expect(container.textContent).toBe('');
  });

  it('运行评审（Mate Agent，默认选中）：点下去立刻出「评审运行中」横幅（按维度计进度），不带模型配置，POST 到 mate-agent 带所选工具，流里的卡替换当前卡并标 Mate Agent', async () => {
    const { container } = await render();
    const group = container.querySelector('[role="radiogroup"][aria-label="评审器（二选一，后跑覆盖先跑）"]')!;
    expect(group).toBeTruthy();
    expect([...group.querySelectorAll('[role="radio"]')].map(b => [b.textContent, b.getAttribute('aria-checked')])).toEqual([['Mate Agent推荐', 'true'], ['LLM', 'false']]);
    expect(container.querySelectorAll('select option').length).toBe(2);
    const run = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('运行评审'))!;
    expect(run.disabled).toBe(false);
    expect(container.querySelector('[data-score-reviewing]')).toBeNull();
    await act(async () => { run.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    // 服务端一条进度都还没回时就有横幅：与「准备中」不同，维度数打底的进度文案已经在动
    expect(fetchCalls.filter(c => c.startsWith('POST'))).toEqual([`POST /api/observe/run/${RUN_ID}/scorecard/mate-agent`]);
    expect(JSON.parse(postBodies[0])).toEqual({ tool: 'opencode' });
    const banner = container.querySelector('[data-score-reviewing="mate"]')!;
    expect(banner.textContent).toContain('Mate Agent 评审运行中');
    expect(banner.textContent).toContain('预计还需');
    expect(banner.textContent).toContain('opencode');
    expect(run.disabled).toBe(true);
    await act(async () => { releaseReview(); await new Promise(r => setTimeout(r, 0)); });
    expect(container.querySelector('[data-run-scorecard]')!.textContent).toContain('Mate Agent · opencode');
    expect(container.querySelector('[data-score-reviewing]')).toBeNull();
    expect(run.disabled).toBe(false);
  });

  it('运行评审（LLM）：本机没有 agent 工具时 Mate 不可运行，切到 LLM 且没有模型配置 → 卡内提示去设置页（与会话卡一致），不发请求', async () => {
    mateTools = [];
    const { container } = await render();
    const run = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('运行评审'))!;
    expect(run().disabled).toBe(true);
    expect(container.querySelector('select')).toBeNull();
    const llm = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(b => b.textContent === 'LLM')!;
    await act(async () => { llm.click(); });
    expect(run().disabled).toBe(false);
    await act(async () => { run().click(); });
    expect(fetchCalls.filter(c => c.startsWith('POST'))).toEqual([]);
    expect(container.querySelector('[data-scorecard-notice]')!.textContent).toContain('未配置 LLM');
    expect(container.querySelector('[data-score-reviewing]')).toBeNull();
    // 评分卡本身不受影响
    expect(container.querySelector('[data-scorecard-hero]')).toBeTruthy();
  });

  it('Mate Agent 部分维度没评出来：卡照常替换，卡上方用一条提示说明是哪几维', async () => {
    reviewEvents = [{ type: 'done', card: mkCard(), failureNote: 'D3 完成质量：CLI 退出码 1' }];
    const { container } = await render();
    const run = [...container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('运行评审'))!;
    await act(async () => { run.click(); });
    await act(async () => { releaseReview(); await new Promise(r => setTimeout(r, 0)); });
    expect(container.querySelector('[data-run-scorecard]')).toBeTruthy();
    expect(container.querySelector('[data-scorecard-notice]')!.textContent).toContain('Mate Agent 部分维度失败，对应子项按规则层/无法评判回退：D3 完成质量：CLI 退出码 1');
  });
});
