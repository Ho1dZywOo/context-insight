// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// 「清单不静默截断」组件 IT：① Turns 搜索过滤面的工具胶囊——命中轮用到的
// 工具全量给出（原先只留调用最多的 12 个，其余工具没法筛），面板默认露前
// 12 个、点「还有 N 个」展开；② 对账报告的指令组——判定失败的成员收起时
// 只露前两个 + 余数，展开后全部列出。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TurnHitsPanel, useTurnsHitsFilter } from '@/components/run/RunTurnsSearch';
import { AuditReportPanel } from '@/components/run/audit/AuditReportPanel';
import { RunOfflineHostCapsProvider } from '@/lib/run/host-caps';
import * as SkillAuditJob from '@/lib/skill-audit-job';
import type { TurnSearchItem } from '@/lib/observe/collectors/search';
import type { AuditFinding } from '@/lib/sift-audit-types';

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function render(node: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root!.render(node) })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}

const item = (i: number, toolNames: string[]): TurnSearchItem => ({
  turnId: `t${i}`, turnIndex: i, role: 'assistant', agentName: null, isSubagent: false,
  subagentName: null, subagentSessionId: null, contentSummary: `轮次 ${i}`, matchContext: 'x',
  matchField: 'content', createdAt: '2026-10-01T00:00:00Z', hasDispatchBridge: false, toolNames,
})

const chips = () => [...document.querySelectorAll('[data-hit-filter]')] as HTMLElement[]
const chipLabels = () => chips().map(c => c.getAttribute('data-hit-filter'))
/** 工具行的胶囊（排除来源行的「全部 N」与展开钮） */
const toolChipLabels = () => chipLabels().filter(l => l != null && !/^全部 /.test(l) && l !== '收起' && !/^还有 \d+ 个$/.test(l))

describe('Turns 搜索过滤面：工具胶囊全量给出', () => {
  it('useTurnsHitsFilter：命中轮用到 15 种工具时 toolOptions 有 15 项（按命中数降序）', async () => {
    const tools = Array.from({ length: 15 }, (_, i) => `tool${String.fromCharCode(97 + i)}`)
    const items = tools.map((t, i) => item(i, tools.slice(0, i + 1)))
    let got: Array<{ key: string; label: string; count: number }> = []
    function Probe() {
      const { toolOptions } = useTurnsHitsFilter(items, new Set())
      got = toolOptions
      return null
    }
    await render(createElement(Probe))
    expect(got).toHaveLength(15)
    expect(got[0]).toEqual({ key: 'tool:toola', label: 'toola', count: 15 })
    expect(got[14]).toEqual({ key: 'tool:toolo', label: 'toolo', count: 1 })
  })

  it('TurnHitsPanel：默认露 12 个 + 「还有 N 个」，点开展开全部、再点收起', async () => {
    const tools = Array.from({ length: 15 }, (_, i) => `tool${String(i)}`)
    const items = tools.map((t, i) => item(i, [t]))
    const toolOptions = tools.map(t => ({ key: `tool:${t}`, label: t, count: 1 }))
    await render(createElement(TurnHitsPanel, {
      state: { keyword: 'x', loading: false, items, total: items.length },
      hits: items, activeIdx: 0, selectedTurnId: null, visited: new Set<string>(),
      onSelect: () => {}, onExit: () => {},
      filter: { srcs: [], tools: [], thinking: false }, onToggle: () => {}, onReset: () => {},
      anyActive: false, sourceOptions: [], thinkingOption: null, toolOptions,
    }))

    // 前 12 个工具 + 「还有 3 个」
    expect(toolChipLabels()).toHaveLength(12)
    expect(chipLabels()).toContain('还有 3 个')
    expect(chipLabels().some(l => l?.startsWith('tool12'))).toBe(false)

    const expand = chips().find(c => c.getAttribute('data-hit-filter') === '还有 3 个')!
    await act(async () => { expand.click() })
    expect(toolChipLabels()).toHaveLength(15)
    expect(chipLabels()).toContain('tool14 1')
    expect(chipLabels()).toContain('收起')

    const collapse = chips().find(c => c.getAttribute('data-hit-filter') === '收起')!
    await act(async () => { collapse.click() })
    expect(toolChipLabels()).toHaveLength(12)
  })

  it('TurnHitsPanel：已选中但排在前 12 之外的工具不收起（选了什么要看得见）', async () => {
    const tools = Array.from({ length: 15 }, (_, i) => `tool${String(i)}`)
    const items = tools.map((t, i) => item(i, [t]))
    const toolOptions = tools.map(t => ({ key: `tool:${t}`, label: t, count: 1 }))
    await render(createElement(TurnHitsPanel, {
      state: { keyword: 'x', loading: false, items, total: items.length },
      hits: [items[14]], activeIdx: 0, selectedTurnId: null, visited: new Set<string>(),
      onSelect: () => {}, onExit: () => {},
      filter: { srcs: [], tools: ['tool14'], thinking: false }, onToggle: () => {}, onReset: () => {},
      anyActive: true, sourceOptions: [], thinkingOption: null, toolOptions,
    }))
    const labels = chipLabels()
    expect(labels).toContain('tool14 1')
    // 收起的只剩未选中的 2 个
    expect(labels).toContain('还有 2 个')
  })

  it('工具不超过 12 个：全部直接显示，没有展开钮', async () => {
    const tools = ['a', 'b']
    const items = tools.map((t, i) => item(i, [t]))
    const toolOptions = tools.map(t => ({ key: `tool:${t}`, label: t, count: 1 }))
    await render(createElement(TurnHitsPanel, {
      state: { keyword: 'x', loading: false, items, total: items.length },
      hits: items, activeIdx: 0, selectedTurnId: null, visited: new Set<string>(),
      onSelect: () => {}, onExit: () => {},
      filter: { srcs: [], tools: [], thinking: false }, onToggle: () => {}, onReset: () => {},
      anyActive: false, sourceOptions: [], thinkingOption: null, toolOptions,
    }))
    expect(toolChipLabels()).toEqual(['a 1', 'b 1'])
    expect(chipLabels().some(l => l?.startsWith('还有'))).toBe(false)
  })
})

describe('对账报告指令组：判定失败的成员', () => {
  const members = ['m-a', 'm-b', 'm-c', 'm-d', 'm-e']
  const finding = (transcript: string, verdict: AuditFinding['verdict']): AuditFinding => ({
    instruction_text: '不得覆盖上游已有算子', headline: '不得覆盖上游已有算子', source: 'CONSTRAINT',
    verdict, method: 'LLM', category: 'prohibition', evidence: 'e', transcript, seq: 1,
  })
  const result = {
    skill_name: 'demo', transcripts: members.map(m => `${m}.json`),
    summary: { total: members.length, pass: 1, fail: 4, na: 0 },
    findings: [
      finding('m-a.json', 'FAIL'), finding('m-b.json', 'FAIL'), finding('m-c.json', 'FAIL'),
      finding('m-d.json', 'FAIL'), finding('m-e.json', 'PASS'),
    ],
    _members: Object.fromEntries(members.map(m => [`${m}.json`, { taskId: m, label: m, framework: null }])),
  }

  it('收起时只露前两个 + 「+N」，展开后全部列出', async () => {
    vi.spyOn(SkillAuditJob, 'getSkillAuditSnapshot').mockReturnValue({
      running: false, error: null, result, progress: null, percent: 100, startedAt: 0, lastProgressAt: 0,
    })
    await render(createElement(
      RunOfflineHostCapsProvider, null,
      createElement(AuditReportPanel, { runId: 'solo:m-a:opencode', kind: 'root', name: 'm-a', title: '对账', members, onClose: () => {} }),
    ))

    const groupButton = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('不得覆盖上游已有算子')) as HTMLElement
    expect(groupButton).toBeTruthy()
    const failChips = () => [...groupButton.querySelectorAll('span')].filter(s => s.getAttribute('title')?.startsWith('该成员判定失败'))
    expect(failChips().map(s => s.textContent)).toEqual(['m-a', 'm-b'])
    expect(groupButton.textContent).toContain('+2')

    await act(async () => { groupButton.click() })
    expect(failChips().map(s => s.textContent)).toEqual(['m-a', 'm-b', 'm-c', 'm-d'])
    expect(groupButton.textContent).not.toContain('+')
  })
})
