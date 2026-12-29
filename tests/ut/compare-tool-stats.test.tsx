// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// 对比页 Overview 工具表 IT：工具调用成败来自两边各自的 tool-stats 端点（与 Perf
// 工具耗时卡同一采集器、同一判定口径），页面加载即取，不等 Turn-by-Turn。
// 锁三件事：① 请求形状（两个 solo run 的 tool-stats 各一次）；② 成功数 = 调用 −
// 失败 − 疑似失败；③ tool-stats 取不到时表格降级为空，不影响详情。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import ComparePage from '@/app/compare/page';
import { CompareToolTable } from '@/components/compare/CompareToolTable';

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const searchState = vi.hoisted(() => ({ current: '' }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: () => {} }),
  usePathname: () => '/compare',
  useSearchParams: () => new URLSearchParams(searchState.current),
}))

const A = 'solo:task-a:claude-code'
const B = 'solo:task-b:claude-code'

function memberDetail(taskId: string) {
  return {
    taskId,
    framework: 'claude-code',
    query: `${taskId} 查询`,
    model: 'm',
    totalTokens: 10, totalInputTokens: 5, totalOutputTokens: 5, totalReasoningTokens: 0,
    totalCacheReadTokens: 0, totalCacheWriteTokens: 0, totalCost: 0, totalLatencyMs: 1,
    startTime: '2026-10-01T00:00:00.000Z', endTime: '2026-10-01T00:01:00.000Z',
    totalLlmCallCount: 1, totalToolCallCount: 3, totalSubagentCount: 0, totalSkillLoadCount: 0,
    skills: [],
  }
}

function toolStats(tools: Array<{ toolName: string; calls: number; errors: number; suspected: number }>) {
  return {
    tools: tools.map(t => ({
      ...t, totalMs: 0, timedCalls: 0, untimedCalls: t.calls, wireDerived: 0,
      minMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0, avgMs: 0, isDispatch: false, isSkillRelated: false, errorTypes: [],
    })),
    matrix: {}, members: [], meta: { totalCalls: 0, totalToolMs: 0, timedCalls: 0, untimedCalls: 0, wireDerivedCalls: 0, dispatchMs: 0 },
  }
}

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function renderCompare() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(ComparePage))
  })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}

function fetchStub(opts: { statsOk?: boolean } = {}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const run = url.includes(encodeURIComponent(A)) ? A : B
    const taskId = run === A ? 'task-a' : 'task-b'
    const json = async () => {
      if (url.endsWith('/member-detail')) return memberDetail(taskId)
      if (url.endsWith('/tool-stats')) {
        return run === A
          ? toolStats([{ toolName: 'bash', calls: 10, errors: 2, suspected: 1 }, { toolName: 'read', calls: 4, errors: 0, suspected: 0 }])
          : toolStats([{ toolName: 'bash', calls: 8, errors: 0, suspected: 2 }, { toolName: 'edit', calls: 3, errors: 3, suspected: 0 }])
      }
      return { items: [] }
    }
    if (url.endsWith('/tool-stats') && opts.statsOk === false) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as unknown as Response
    return { ok: true, json } as unknown as Response
  })
}

/** 工具表按工具名取行，返回五个单元格的文本 */
function rowOf(toolName: string): string[] {
  const rows = [...document.querySelectorAll('table tr')] as HTMLElement[]
  const row = rows.find(r => r.textContent?.startsWith(toolName)) as HTMLElement
  return [...row.querySelectorAll('td')].map(td => td.textContent ?? '')
}

describe('对比页 Overview：工具调用成败取自 tool-stats', () => {
  it('页面加载即请求两边的 tool-stats（不等 Turn-by-Turn），成功数 = 调用 − 失败 − 疑似', async () => {
    const f = fetchStub()
    vi.stubGlobal('fetch', f)
    searchState.current = `sessions=${encodeURIComponent(A)},${encodeURIComponent(B)}`

    await renderCompare()

    const statsCalls = f.mock.calls.map(c => String(c[0])).filter(u => u.endsWith('/tool-stats'))
    expect(statsCalls).toEqual([
      `/api/observe/run/${encodeURIComponent(A)}/tool-stats`,
      `/api/observe/run/${encodeURIComponent(B)}/tool-stats`,
    ])
    // 未切 Turn-by-Turn：没有取轮次
    expect(f.mock.calls.map(c => String(c[0])).some(u => u.includes('member-turns'))).toBe(false)

    // A 的 bash：10 次调用，2 次失败，1 次疑似 → 成功 7 = 70%
    expect(rowOf('bash')).toEqual(['bash', '10', '70%', '8', '75%', '-2'])
    // B 的 bash：8 次，0 失败，2 疑似 → 成功 6 = 75%
    expect(rowOf('edit')).toEqual(['edit', '0', '—', '3', '0%', '+3'])
    expect(rowOf('read')).toEqual(['read', '4', '100%', '0', '—', '-4'])
  })

  it('tool-stats 取不到：工具表降级为空态，详情照常渲染', async () => {
    vi.stubGlobal('fetch', fetchStub({ statsOk: false }))
    searchState.current = `sessions=${encodeURIComponent(A)},${encodeURIComponent(B)}`

    await renderCompare()

    const body = document.body.textContent ?? ''
    expect(body).toContain('task-a 查询')
    expect(body).toContain('No tool call data available.')
  })
})

describe('CompareToolTable：疑似失败的说明', () => {
  it('成功单元格悬停说明疑似次数；没有疑似时给成功数 / 调用数', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(createElement(CompareToolTable, {
        toolStatsA: { bash: { count: 10, successCount: 7, suspected: 1 } },
        toolStatsB: { bash: { count: 4, successCount: 4, suspected: 0 } },
      }))
    })
    const cells = [...document.querySelectorAll('table tr td')].filter(td => td.textContent?.endsWith('%')) as HTMLElement[]
    expect(cells[0].title).toBe('1 次输出有报错迹象、未确认失败（不计入成功）')
    expect(cells[1].title).toBe('4 / 4')
  })
})
