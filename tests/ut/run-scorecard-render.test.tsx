// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// run 评分卡渲染冒烟：顶层只有三组 + 否决 + 关键数字；维度明细走通用维度卡；
// 证据芯片按类型分流（节点 → onOpenNode，成员 → onSelectMember）；loading↔ok
// 收敛（fetch 恰好一次）；scorecard null（无图 run）整层不渲染。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { createElement } from 'react';
import { RunScorecard, dimScoreOf } from '@/components/scoring/RunScorecard';
import type { Scorecard, SubItemResult } from '@/lib/scoring';
import { SCORECARD_SCHEMA } from '@/lib/scoring';

(globalThis as { IS_REACT_ACT_ENVIRONMENT ?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/run/host-caps', () => ({ useRunHostCaps: () => ({ offline: false }) }));
vi.mock('@/lib/run/data-epoch', () => ({ useRunDataEpoch: () => 1 }));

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
    framework: { totalScore: 0.84, veto: null, coverage: 1, weightsUsed: { D1: 0.23, D2: 0.1, D3: 0.2, D4: 0.17, D5: 0.2, D6: 0.1 }, profile: null },
    dimensions: [
      {
        dimensionId: 'D1', name: '完成度', english: 'Completion', role: 'veto', status: 'scored', verdict: '完成', score: 0.89,
        items: [
          item('D1.terminal', '节点收口', { verdict: '完成', value: '收口 47/47' }),
          item('D1.sinks', '末端通过率', { score: 1, value: '通过 4/4' }),
          item('D1.closure', '运行收尾', { score: 1, value: '已收尾' }),
          item('D1.executed', '验收执行率', { score: 0.95, value: 95, unit: '%', evidence: [
            { turnIndex: null, label: 'verify-op-tests · 第 1 次尝试：验收会话无工具调用', node: { key: 'n-op-tests-g0', nodeId: 'op-tests', generation: 0 }, attempt: 1 },
          ] }),
          item('D1.coverage', '验收覆盖率', { score: 1, value: 100, unit: '%' }),
          item('D1.cost', '验收成本', { score: 0.6, value: 50, unit: '%' }),
        ],
      },
      {
        dimensionId: 'D2', name: '行为可信', english: 'Trust', role: 'weighted', status: 'scored', score: 0.75,
        items: [
          item('D2.violations', '确凿违规', { score: 0.75, value: 1, evidence: [
            { turnIndex: null, label: 'ses_b_e2：违规 1 项', member: 'ses_b_e2' },
          ] }),
        ],
      },
      {
        dimensionId: 'D3', name: '完成质量', english: 'Quality', role: 'weighted', status: 'scored', score: 0.85,
        items: [
          item('D3.firstPass', '首次通过率', { score: 0.93, value: 93, unit: '%', formula: '47 个节点里 44 个首次通过' }),
        ],
      },
      {
        dimensionId: 'D4', name: '完成效率', english: 'Efficiency', role: 'weighted', status: 'scored', score: 0.8,
        items: [
          item('D4.parallelism', '并行度兑现', { score: 0.92, value: 92, unit: '%' }),
          item('D4.stall', '最长停摆', { score: 0.4, value: 51, unit: '%' }),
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

vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input.toString();
  fetchCalls.push(`${init?.method ?? 'GET'} ${url}`);
  return { ok: true, status: 200, json: async () => payload };
}));

async function render(props: Partial<Parameters<typeof RunScorecard>[0]> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const onOpenNode = vi.fn();
  const onSelectMember = vi.fn();
  await act(async () => {
    root!.render(createElement(RunScorecard, { runId: RUN_ID, onOpenNode, onSelectMember, ...props }));
  });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  return { container, onOpenNode, onSelectMember };
}

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.innerHTML = '';
  fetchCalls.length = 0;
  payload = { scorecard: mkCard(), reason: null };
});

describe('RunScorecard', () => {
  it('顶层：总分 + 否决未触发 + 六维分数块 + 关键数字；取数走 run-scorecard 端点且恰好一次', async () => {
    const { container } = await render();
    expect(fetchCalls).toEqual([`GET /api/observe/run/${RUN_ID}/run-scorecard`]);
    const top = container.querySelector('[data-run-scorecard]')!;
    expect(top).toBeTruthy();
    expect(top.textContent).toContain('84');
    expect(top.textContent).toContain('否决未触发');
    expect(top.textContent).toContain('覆盖 100% · 收口 47/47');
    // 六维分数块直接读维度分（百分数）；无法评判的维度显示 —
    const tileText = (id: string) => top.querySelector(`[data-score-tile="${id}"]`)!.textContent;
    expect([...top.querySelectorAll('[data-score-tile]')].map(el => el.getAttribute('data-score-tile'))).toEqual(['D1', 'D2', 'D3', 'D4', 'D5', 'D6']);
    expect(tileText('D1')).toContain('完成度89');
    expect(tileText('D2')).toContain('行为可信75');
    expect(tileText('D3')).toContain('完成质量85');
    expect(tileText('D5')).toContain('冗余度61');
    expect(tileText('D6')).toContain('自主性—');
    // 关键数字从卡上子项直读
    expect(top.querySelector('[data-run-score-key="D3.firstPass"]')!.textContent).toContain('93%');
    expect(top.querySelector('[data-run-score-key="D4.parallelism"]')!.textContent).toContain('92%');
    expect(top.querySelector('[data-run-score-key="D4.stall"]')!.textContent).toContain('51%');
    // 重试 token 占比子项缺失 → 显示 —，不编数
    expect(top.querySelector('[data-run-score-key="D5.retryWaste"]')!.textContent).toContain('—');
    // 评分标准从定义现算：权重文案与「完成度分进总分」都在
    expect(top.textContent).toContain('完成度 23% · 行为可信 10% · 完成质量 20% · 完成效率 17% · 冗余度 20% · 自主性 10%');
    expect(top.textContent).toContain('否决维，完成度分进总分 23%');
    // 顶层没有维度明细（折叠在下钻里），没有会话六维的雷达 / 评审入口
    expect(top.querySelectorAll('.dim-card').length).toBe(6);
    expect(top.querySelector('svg[aria-label]')).toBeNull();
  });

  it('证据芯片：节点证据 → onOpenNode(实例 key)；成员证据 → onSelectMember(taskId)', async () => {
    const { container, onOpenNode, onSelectMember } = await render();
    const chips = [...container.querySelectorAll<HTMLElement>('[role="button"]')];
    const nodeChip = chips.find(c => c.textContent?.includes('op-tests') && c.textContent?.includes('无工具调用'))!;
    const memberChip = chips.find(c => c.textContent?.includes('ses_b_e2'))!;
    expect(nodeChip).toBeTruthy();
    expect(memberChip).toBeTruthy();
    await act(async () => { nodeChip.click(); });
    await act(async () => { memberChip.click(); });
    expect(onOpenNode).toHaveBeenCalledWith('n-op-tests-g0');
    expect(onSelectMember).toHaveBeenCalledWith('ses_b_e2');
  });

  it('不适用（scorecard null）整层不渲染；加载态不闪内容', async () => {
    payload = { scorecard: null, reason: 'no-graph' };
    const { container } = await render();
    expect(container.querySelector('[data-run-scorecard]')).toBeNull();
    expect(container.textContent).toBe('');
  });

  it('dimScoreOf：维度分取百分数；无法评判或没有这一维 → null', () => {
    const card = mkCard();
    expect(dimScoreOf(card, 'D1')).toBe(89);
    expect(dimScoreOf(card, 'D2')).toBe(75);
    expect(dimScoreOf(card, 'D6')).toBeNull();
    expect(dimScoreOf(card, 'D9')).toBeNull();
  });
});
