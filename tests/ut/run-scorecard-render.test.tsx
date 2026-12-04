// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// run 评分卡渲染冒烟：版式 = 工具条 → 结论带（刻度环里的总分和评级 + 一句话结论 + 几条提示 + 六个维度小环）
// → 选中那一维的逐项数据块（默认第一维）→ 点数据块从右侧滑出这一项的详情；「评分怎么算的」是弹窗；
// 证据芯片在详情里，点击交给宿主 onEvidence（带来源会话与会话内轮次序号）；
// loading↔ok 收敛（fetch 不循环）；scorecard null 整层不渲染。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { createElement } from 'react';
import type { ScoreGraph } from '@/lib/run/score-graph';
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
          item('D3.testResults', '测试结果', { score: 0.7, value: '6✓/1✗' }),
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
  it('版式：工具条（评审入口 + 更多）→ 结论带（刻度环 + 一句话结论 + 提示 + 六个维度小环）→ 逐项数据块 → 子项详情抽屉 → 评分标准弹窗；取数走 run 级 scorecard 端点且恰好一次，另探测一次本机 agent 工具、读一次评分模板', async () => {
    const { container } = await render();
    // 评分标准（口径）只在打开「评分怎么算的」弹窗时才取
    expect([...fetchCalls].sort()).toEqual([`GET /api/observe/run/${RUN_ID}/scorecard`, `GET /api/observe/run/${RUN_ID}/scorecard/mate-agent`].sort());
    const top = container.querySelector('[data-run-scorecard]')!;
    expect(top.getAttribute('data-run-scorecard')).toBe('ok');
    // 工具条：标题在左，评审入口与「更多」在右（重算 / 基准测试填报 / 评分上传 / 设为基线 / 评分配置收在更多里）
    const toolbar = top.querySelector('[data-scorecard-toolbar]')!;
    expect(toolbar.querySelector('[data-run-score-title]')!.textContent).toBe('评分');
    expect(toolbar.textContent).toContain('运行评审');
    expect(toolbar.textContent).not.toContain('重算');
    const more = toolbar.querySelector<HTMLButtonElement>('[data-score-more-trigger]')!;
    await act(async () => { more.click(); });
    const menu = top.querySelector('[role="menu"]')!;
    // 任务类型未识别、也不是单会话的 run：基准测试填报 / 评分上传 / 设为基线不出现
    expect([...menu.querySelectorAll('[role="menuitem"]')].map(b => b.textContent)).toEqual(['重算', '评分配置']);
    await act(async () => { more.click(); });
    expect(top.querySelector('[role="menu"]')).toBeNull();
    // 结论区：刻度环里总分写 84、评级一句话、折算说明（满覆盖只说加权分）、评审方式；运行的基本数字在 Overview，这里不放
    const hero = top.querySelector('[data-scorecard-hero]')!;
    expect(hero.querySelector('[data-score-total]')!.textContent).toBe('84');
    expect(hero.textContent).toContain('良好');
    expect(hero.textContent).toContain('各维度加权 84 分');
    expect(hero.textContent).not.toContain('折算');
    expect(hero.textContent).toContain('规则评分 ·');
    expect(hero.textContent).not.toContain('token');
    // 重点提示：按「让总分少了几分」从大到小排（D5 5.8 分 > D3 4.5 分 > D2 3.8 分 > D4 3.0 分；D1 1.1 分不足 0.5 不列）
    const findings = [...top.querySelectorAll('[data-score-finding]')].map(f => [f.getAttribute('data-score-finding'), f.textContent]);
    expect(findings.map(f => f[0])).toEqual(['loss:D5', 'loss:D3', 'loss:D2', 'loss:D4']);
    // D5 没有可归因的子项：直说这一维的分数
    expect(findings[0][1]).toContain('「冗余度」只得了 61 分');
    expect(findings[0][1]).toContain('让总分少得 5.8 分');
    expect(findings[1][1]).toContain('测试结果：6✓/1✗');
    expect(findings[1][1]).toContain('−4.5');
    expect(findings[2][1]).toContain('−3.8');
    expect(findings[3][1]).toContain('并行度 1.44×');
    // 六个维度小环按卡上的固定顺序排（D1 → D6），不随分数换位置；
    // 每个小环是维度名 + 这一维自己的百分制分数（D3 得 85）；没有分数的维度写「—」
    const dims = [...top.querySelectorAll('[data-score-dim]')];
    expect(dims.map(d => d.getAttribute('data-score-dim'))).toEqual(['D1', 'D2', 'D3', 'D4', 'D5', 'D6']);
    expect(dims[2].textContent).toContain('85');
    expect(dims[5].textContent).toContain('—');
    // 逐项数据块一次只显示一维，默认是第一维；小环上它标为选中
    const shown = () => [...top.querySelectorAll<HTMLElement>('[data-score-detail]')].map(x => x.dataset.scoreDetail);
    expect(shown()).toEqual(['D1']);
    expect(dims[0].getAttribute('aria-pressed')).toBe('true');
    // 每一项一个数据块：只有名称和分数（或待评审 / 无法评判），解释不占版面
    await act(async () => { top.querySelector<HTMLElement>('[data-score-dim="D3"]')!.click(); });
    expect(shown()).toEqual(['D3']);
    const tile = container.querySelector<HTMLElement>('[data-score-item="D3.testResults"]')!;
    expect(tile.textContent).toContain('70');
    expect(tile.textContent).not.toContain('D3.testResults');
    expect(tile.textContent).not.toContain('改完代码后跑的测试');
    // 点数据块：右侧滑出这一项的详情，里面才说看的是什么
    await act(async () => { tile.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const drawer = document.querySelector('[data-score-item-detail="D3.testResults"]')!;
    expect(drawer.textContent).toContain('改完代码后跑的测试');
    await act(async () => { drawer.querySelector<HTMLElement>('[data-score-item-close]')!.click(); });
    expect(document.querySelector('[data-score-item-detail]')).toBeNull();
    // 「评分怎么算的」是弹窗：权重算式在弹窗里
    expect(document.querySelector('[data-score-criteria]')).toBeNull();
    await act(async () => { top.querySelector<HTMLElement>('[data-score-criteria-open]')!.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(fetchCalls).toContain('GET /api/observe/scoring/profiles');
    const criteria = document.querySelector('[data-score-criteria]')!;
    expect(criteria.textContent).toContain('D1 10%×89 + D2 15%×75 + D3 30%×85 + D4 15%×80 + D5 15%×61 → 67 × 覆盖度 100% = 84');
    expect(criteria.textContent).toContain('D1 完成度 10% · D2 行为可信 15% · D3 完成质量 30% · D4 完成效率 15% · D5 冗余度 15% · D6 自主性 15%');
    await act(async () => { criteria.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.click(); });
    expect(document.querySelector('[data-score-criteria]')).toBeNull();
  });

  it('默认分不算失分来源：整维只有默认分的维度不进重点提示，行上标「默认分」', async () => {
    payload = { scorecard: { ...mkCard(), dimensions: mkCard().dimensions.map(d => d.dimensionId === 'D3' ? {
      ...d, score: 0.9,
      items: [{ itemId: 'D3.benchScore', label: '基准测试评分', status: 'ok', evidence: [], value: 8, unit: 'score/10', score: 0.8, formula: '未填报 基准测试结果，按默认 80 计（与基线相当档）' }],
    } : d) }, reason: null };
    const { container } = await render();
    const top = container.querySelector('[data-run-scorecard]')!;
    expect(top.querySelector('[data-score-finding="loss:D3"]')).toBeNull();
    expect(top.querySelector('[data-score-dim="D3"]')!.textContent).not.toContain('扣');
    await act(async () => { top.querySelector<HTMLElement>('[data-score-dim="D3"]')!.click(); });
    const row = top.querySelector('[data-score-item="D3.benchScore"]')!;
    expect(row.textContent).toContain('默认分');
    expect(row.textContent).not.toContain('少得');
  });

  it('点一个维度小环，逐项数据块换成那一维；重点提示直接打开对应那一项的详情', async () => {
    const { container } = await render();
    const top = container.querySelector('[data-run-scorecard]')!;
    const shown = () => [...top.querySelectorAll<HTMLElement>('[data-score-detail]')].map(x => x.dataset.scoreDetail);
    expect(shown()).toEqual(['D1']);
    await act(async () => { top.querySelector<HTMLElement>('[data-score-dim="D3"]')!.click(); });
    expect(shown()).toEqual(['D3']);
    expect(top.querySelector('[data-score-dim="D3"]')!.getAttribute('aria-pressed')).toBe('true');
    // 重点提示 → 换到 D2，并直接打开「成员会话行为」的详情
    await act(async () => { top.querySelector<HTMLElement>('[data-score-finding="loss:D2"]')!.click(); });
    expect(shown()).toEqual(['D2']);
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    const drawer = document.querySelector('[data-score-item-detail="D2.members"]')!;
    expect(drawer).toBeTruthy();
    expect(drawer.textContent).toContain('违规 1 项');
  });

  it('证据芯片：点开子项后点击交给宿主，带上来源会话与会话内轮次序号', async () => {
    const { container, onEvidence } = await render();
    const clickChip = async (dim: string, id: string, text: string) => {
      act(() => { container.querySelector<HTMLElement>(`[data-score-dim="${dim}"]`)!.click(); });
      const tile = container.querySelector<HTMLElement>(`[data-score-item="${id}"]`)!;
      expect(tile, `${id} 数据块`).toBeTruthy();
      await act(async () => { tile.click(); });
      await act(async () => { await new Promise(r => setTimeout(r, 20)); });
      const chip = [...document.querySelectorAll<HTMLElement>('[data-score-item-detail] [role="button"]')].find(c => c.textContent?.includes(text))!;
      expect(chip, `${text} 芯片`).toBeTruthy();
      await act(async () => { chip.click(); });
      return chip;
    };
    const turnChip = await clickChip('D1', 'D1.verifiedRun', '读到运行状态');
    const memberChip = await clickChip('D2', 'D2.members', '违规 1 项');
    expect(turnChip.textContent).toContain('第 9 轮');
    expect(memberChip.textContent).toContain('节点 b');
    expect(onEvidence.mock.calls.map(c => [c[0].member, c[0].turnIndex])).toEqual([['ses_main', 9], ['ses_b_e2', null]]);
  });

  const DAG: ScoreGraph = {
    nodes: [
      { key: 'n-a-g0', label: '节点 a', generation: 0, status: 'passed', parentKey: null, sessions: [{ taskId: 'ses_main', role: 'execute' }] },
      { key: 'n-b-g0', label: '节点 b', generation: 0, status: 'passed', parentKey: null, sessions: [{ taskId: 'ses_b_e2', role: 'verify' }] },
    ],
    edges: [{ from: 'n-a-g0', to: 'n-b-g0', generated: false }],
  };

  it('问题落在哪些节点：run 的 DAG 画成分层的卡片，有证据的会话所属的节点被框出来并标条数，点它打开那一项的详情', async () => {
    const base = mkCard();
    payload = {
      scorecard: {
        ...base,
        meta: { semanticUsed: false, scorerVersion: 'v3.0', rootTaskId: 'ses_root' },
        dimensions: base.dimensions.map(d => d.dimensionId !== 'D1' ? d : {
          ...d,
          items: d.items.map(it => it.itemId !== 'D1.verifiedRun' ? it : {
            ...it,
            evidence: [
              { turnIndex: 9, label: 'a', member: 'ses_main' },
              { turnIndex: 9, label: 'b', member: 'ses_main' },
              { turnIndex: 20, label: 'c', member: 'ses_b_e2' },
              { turnIndex: 30, label: '确认没问题', member: 'ses_b_e2', adj: 'fine' as const },
              { turnIndex: 31, label: '不知道来源', member: 'ses_x' },
              { turnIndex: 32, label: '发起会话', member: 'ses_root' },
            ],
          }),
        }),
      },
      reason: null,
    };
    const { container } = await render({ graph: DAG });
    const top = container.querySelector('[data-run-scorecard]')!;
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    const dag = top.querySelector<HTMLElement>('[data-score-dag]')!;
    expect(dag).toBeTruthy();
    // 发起会话单独一格；两个节点各一格
    expect([...dag.querySelectorAll('[data-score-node]')].map(n => n.getAttribute('data-score-node'))).toEqual(['root', 'n-a-g0', 'n-b-g0']);
    expect(dag.textContent).toContain('2 个节点 · 3 个有证据');
    // 同一会话同一轮的两条证据各算一条；确认没问题的不算；不知道来源的摆不上
    expect(dag.querySelector('[data-score-node="n-a-g0"]')!.getAttribute('data-problem')).toBe('2');
    expect(dag.querySelector('[data-score-node="n-b-g0"]')!.getAttribute('data-problem')).toBe('1');
    expect(dag.querySelector('[data-score-node="root"]')!.getAttribute('data-problem')).toBe('1');
    expect(dag.querySelector('[data-score-node="root"]')!.textContent).toContain('发起会话');
    // 图下面按条数从多到少列出有问题的节点，写明是执行还是验收
    const chips = [...dag.querySelectorAll<HTMLElement>('[data-score-dag-chip]')];
    expect(chips.map(c => c.getAttribute('data-score-dag-chip'))).toEqual(['n-a-g0', 'root', 'n-b-g0']);
    expect(chips[0].textContent).toContain('节点 a');
    expect(chips[0].textContent).toContain('执行');
    expect(chips[0].textContent).toContain('2 处');
    expect(chips[1].textContent).toContain('发起会话');
    expect(chips[2].textContent).toContain('验收');
    // 点一个被框住的节点 → 打开这个会话证据最多的那一项的详情
    await act(async () => { dag.querySelector<HTMLElement>('[data-score-node="n-a-g0"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(document.querySelector('[data-score-item-detail="D1.verifiedRun"]')).toBeTruthy();
    act(() => document.querySelector<HTMLElement>('[data-score-item-close]')!.click());
  });

  it('宿主不给 DAG 时不画 DAG 图；没有依赖边的节点也各占一张卡片', async () => {
    const { container } = await render();
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(container.querySelector('[data-score-dag]')).toBeNull();

    payload = { scorecard: mkCard(), reason: null };
    const second = document.createElement('div');
    document.body.appendChild(second);
    const root2 = createRoot(second);
    await act(async () => {
      root2.render(createElement(RunScorecard, {
        runId: RUN_ID, members: [{ taskId: 'ses_main', displayName: '主控' }],
        graph: { nodes: [{ ...DAG.nodes[1], sessions: [] }], edges: [] },
        onEvidence: vi.fn(),
      }));
    });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    // 这张卡的发起会话是 ses_main：它单独一格，没有证据不被框
    const cells = [...second.querySelectorAll('[data-score-node]')];
    expect(cells.map(c => c.getAttribute('data-score-node'))).toEqual(['root', 'n-b-g0']);
    expect(cells.every(c => !c.hasAttribute('data-problem'))).toBe(true);
    expect(second.querySelector('[data-score-dag-legend]')).toBeNull();
    act(() => root2.unmount());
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
    expect(container.querySelector('[data-run-scorecard]')!.textContent).toContain('Mate Agent · opencode 评审');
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
