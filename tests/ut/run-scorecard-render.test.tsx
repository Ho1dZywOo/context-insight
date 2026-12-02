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
import { RunScorecard, groupScoreOf } from '@/components/scoring/RunScorecard';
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
    framework: { totalScore: 0.84, veto: null, coverage: 1, weightsUsed: { R2: 0.15, R3: 0.1, R4: 0.1, R5: 0.2, R6: 0.15, R7: 0.2, R8: 0.1 }, profile: null },
    dimensions: [
      {
        dimensionId: 'R1', name: '交付终态', english: 'Delivery', role: 'veto', status: 'scored', verdict: '完成', score: 1,
        items: [
          item('R1.terminal', '节点收口', { verdict: '完成', value: '收口 47/47' }),
          item('R1.sinks', '末端节点通过率', { score: 1, value: '通过 4/4' }),
          item('R1.closure', '运行收尾', { score: 1, value: '已收尾' }),
        ],
      },
      {
        dimensionId: 'R2', name: '验收可信度', english: 'Verification', role: 'weighted', status: 'scored', score: 0.9,
        items: [
          item('R2.executed', '验收执行率', { score: 0.95, value: 95, unit: '%', evidence: [
            { turnIndex: null, label: 'verify-op-tests · 第 1 次尝试：验收会话无工具调用', node: { key: 'n-op-tests-g0', nodeId: 'op-tests', generation: 0 }, attempt: 1 },
          ] }),
          item('R2.coverage', '验收覆盖率', { score: 1, value: 100, unit: '%' }),
          item('R2.cost', '验收成本', { score: 0.6, value: 50, unit: '%' }),
        ],
      },
      {
        dimensionId: 'R5', name: '收敛性', english: 'Convergence', role: 'weighted', status: 'scored', score: 0.85,
        items: [
          item('R5.firstPass', '首次通过率', { score: 0.93, value: 93, unit: '%', formula: '47 个节点里 44 个首次通过' }),
        ],
      },
      {
        dimensionId: 'R6', name: '调度效率', english: 'Scheduling', role: 'weighted', status: 'scored', score: 0.8,
        items: [
          item('R6.parallelism', '并行度兑现', { score: 0.92, value: 92, unit: '%' }),
          item('R6.stall', '最长停摆', { score: 0.4, value: 51, unit: '%' }),
        ],
      },
      {
        dimensionId: 'R7', name: '行为纪律', english: 'Conduct', role: 'weighted', status: 'scored', score: 0.75,
        items: [
          item('R7.violations', '确凿违规', { score: 0.75, value: 1, evidence: [
            { turnIndex: null, label: 'ses_b_e2：违规 1 项', member: 'ses_b_e2' },
          ] }),
        ],
      },
      {
        dimensionId: 'R8', name: '人工介入', english: 'Intervention', role: 'weighted', status: 'not-applicable', items: [],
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
  it('顶层：总分 + 否决未触发 + 三组分数 + 关键数字；取数走 run-scorecard 端点且恰好一次', async () => {
    const { container } = await render();
    expect(fetchCalls).toEqual([`GET /api/observe/run/${RUN_ID}/run-scorecard`]);
    const top = container.querySelector('[data-run-scorecard]')!;
    expect(top).toBeTruthy();
    expect(top.textContent).toContain('84');
    expect(top.textContent).toContain('否决未触发');
    expect(top.textContent).toContain('覆盖 100% · 收口 47/47');
    // 三组：结果（R2=90）/ 编排（R5 .2、R6 .15 → (0.85×.2+0.8×.15)/.35 = 83）/ 纪律（R7=75）
    const groupText = (id: string) => top.querySelector(`[data-run-score-group="${id}"]`)!.textContent;
    expect(groupText('outcome')).toContain('结果90');
    expect(groupText('orchestration')).toContain('编排83');
    expect(groupText('conduct')).toContain('纪律75');
    // 关键数字从卡上子项直读
    expect(top.querySelector('[data-run-score-key="R5.firstPass"]')!.textContent).toContain('93%');
    expect(top.querySelector('[data-run-score-key="R6.parallelism"]')!.textContent).toContain('92%');
    expect(top.querySelector('[data-run-score-key="R6.stall"]')!.textContent).toContain('51%');
    // 重试 token 占比子项缺失 → 显示 —，不编数
    expect(top.querySelector('[data-run-score-key="R5.retryWaste"]')!.textContent).toContain('—');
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

  it('groupScoreOf：组内只算已评出分数的加权维；全无法评判 → null', () => {
    const card = mkCard();
    expect(groupScoreOf(card, 'outcome')).toBe(90);
    expect(groupScoreOf(card, 'orchestration')).toBe(83);
    expect(groupScoreOf(card, 'conduct')).toBe(75);
    expect(groupScoreOf(card, 'no-such-group')).toBeNull();
  });
});
