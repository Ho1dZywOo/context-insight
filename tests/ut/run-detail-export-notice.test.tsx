// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// Run 详情页「导出结果提示」与「数据不完整提示」IT：真实 fixture（mini-bundle）
// → 真实 view-model → mock fetch → 页面级断言。锁三件事：
// ① 导出时用户在另存为对话框点取消：不提示成功、不报错、导出钮解禁；
// ② Overview / Perf 的轮次超过单页上限：页面如实提示只统计了前一段；
// ③ 导入警告条默认收起，点开看全部。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, Suspense, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import fs from 'node:fs';
import path from 'node:path';
import RunDetailPage from '@/app/run/[runId]/page';
import { RunPerfTab } from '@/components/run/RunPerfTab';
import { resetRunOverviewPrefetchCache, TURNS_PAGE_CAP, turnsTruncatedNotice, turnsTotalOf } from '@/lib/run/overview-data';
import { parseAndIndex } from '@/lib/run/reader';
import { buildViewModel } from '@/lib/run/view-model';
import { toast } from 'sonner';
import * as NoticeHud from '@/components/NoticeHud';

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: () => {} }),
  usePathname: () => '/run/minidemo01',
  useSearchParams: () => new URLSearchParams(''),
}))

const fixture = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, './data/run/mini-bundle/workflow.json'), 'utf-8'),
) as unknown;
const index = parseAndIndex(fixture);
const viewModel = buildViewModel(index);
const importMeta = {
  importedAt: '2026-10-15T10:00:00+08:00',
  sourceDir: '/bundle/mini',
  manifestFile: 'workflow.json',
  exportDataComplete: true,
  sessions: { total: 3, imported: 3, existing: 0, missingFile: 0, failed: 0 },
  failures: [],
  warnings: [],
};
function responseBody(warnings: string[] = []) {
  return {
    run: {
      runId: 'minidemo01',
      name: index.manifest.name ?? null,
      status: viewModel.status,
      exportDataComplete: viewModel.exportDataComplete,
      startedAt: viewModel.startedAt,
      finishedAt: viewModel.finishedAt,
      import: importMeta,
    },
    viewModel: { ...viewModel, warnings },
    memberStats: null,
    totalErrors: 0,
    members: [],
  }
}

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetRunOverviewPrefetchCache()
  delete (window as unknown as Record<string, unknown>).showSaveFilePicker
})

/** 页面通用 fetch 替身：run 详情给 responseBody，面板端点给空列表，其余按 handler */
function pageFetch(opts: { warnings?: string[]; turnsTotal?: number; handler?: (url: string) => Response | undefined } = {}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const custom = opts.handler?.(url)
    if (custom) return custom
    if (url.endsWith('/turns?page=1&pageSize=1')) {
      return { ok: true, json: async () => ({ items: [], total: opts.turnsTotal ?? 0 }) } as unknown as Response
    }
    if (/\/turns\?/.test(url)) {
      // 单页上限内能取到的轮次 = min(total, cap)
      const total = opts.turnsTotal ?? 0
      const items = Array.from({ length: Math.min(total, TURNS_PAGE_CAP) }, (_, i) => ({ turnId: `t${i}`, toolCalls: [] }))
      return { ok: true, json: async () => ({ items, total }) } as unknown as Response
    }
    if (/\/(executions|skills|bridges|tool-stats|file-reads|run-audit|skill-audit)/.test(url)) {
      return { ok: true, json: async () => ({ items: [], skills: [], files: [], summary: {} }) } as unknown as Response
    }
    if (url === '/export-view.js') return { ok: true, text: async () => '// bundle' } as unknown as Response
    return { ok: true, json: async () => responseBody(opts.warnings) } as unknown as Response
  })
}

async function renderPage() {
  try { window.history.replaceState(null, '', '/run/minidemo01') } catch { /* 受限宿主 */ }
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(Suspense, { fallback: null }, createElement(RunDetailPage, { params: Promise.resolve({ runId: 'minidemo01' }) })),
    )
  })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
}

async function openExportMenu(): Promise<void> {
  const trigger = document.querySelector('button[title="导出"]') as HTMLButtonElement
  await act(async () => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      trigger.dispatchEvent(type.startsWith('pointer')
        ? new PointerEvent(type, { bubbles: true, button: 0, pointerType: 'mouse' })
        : new MouseEvent(type, { bubbles: true, button: 0 }))
    }
    await new Promise(r => setTimeout(r, 0))
  })
}

const exportItem = (id: string): HTMLElement => document.querySelector(`[data-run-export="${id}"]`) as HTMLElement
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

describe('Run 详情页导出：取消另存为', () => {
  it('SQLite 导出：对话框取消 → 不提示成功、不报错、不回落锚点，导出钮解禁', async () => {
    const toastSuccess = vi.spyOn(toast, 'success').mockImplementation(() => '')
    const notifyErrorSpy = vi.spyOn(NoticeHud, 'notifyError')
    const notifyNoticeSpy = vi.spyOn(NoticeHud, 'notifyNotice')
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const exportFetch = pageFetch({
      handler: url => url.endsWith('/export-db')
        ? { ok: true, headers: { get: () => 'attachment; filename="context_session_run_mini-bundle.db"' }, arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Response
        : undefined,
    })
    vi.stubGlobal('fetch', exportFetch)
    let cancelled = false
    ;(window as unknown as Record<string, unknown>).showSaveFilePicker = async () => {
      if (cancelled) throw new DOMException('The user aborted a request.', 'AbortError')
      return { createWritable: async () => ({}) }
    }

    await renderPage()
    await openExportMenu()
    const button = document.querySelector('button[title="导出"]') as HTMLButtonElement
    cancelled = true
    await act(async () => { exportItem('sqlite').click() })
    await settle()

    expect(exportFetch.mock.calls.map(c => String(c[0]))).toContain('/api/observe/run/minidemo01/export-db')
    expect(anchorClick).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(notifyErrorSpy).not.toHaveBeenCalled()
    // 取消也不是警示
    expect(notifyNoticeSpy).not.toHaveBeenCalled()
    expect(button.disabled).toBe(false)

    // 对照：确认另存为 → 照常提示成功（菜单条目点击后关闭，重新打开）
    cancelled = false
    await openExportMenu()
    await act(async () => { exportItem('sqlite').click() })
    await settle()
    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(toastSuccess.mock.calls[0][0]).toBe('SQLite exported')
  })

  it('离线 HTML 导出：对话框取消 → 不提示成功、不报错', async () => {
    const toastSuccess = vi.spyOn(toast, 'success').mockImplementation(() => '')
    const notifyErrorSpy = vi.spyOn(NoticeHud, 'notifyError')
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.stubGlobal('fetch', pageFetch())
    ;(window as unknown as Record<string, unknown>).showSaveFilePicker = async () => {
      throw new DOMException('The user aborted a request.', 'AbortError')
    }

    await renderPage()
    await openExportMenu()
    await act(async () => { exportItem('html').click() })
    await settle()

    expect(anchorClick).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(notifyErrorSpy).not.toHaveBeenCalled()
  })
})

describe('Run 详情页：轮次超过单页上限时如实提示', () => {
  it('Overview：turns 总数大于单页上限 → 警示横幅写明只统计了前多少轮；未超限不出声', async () => {
    const notifyNoticeSpy = vi.spyOn(NoticeHud, 'notifyNotice')
    const total = TURNS_PAGE_CAP + 500
    vi.stubGlobal('fetch', pageFetch({ turnsTotal: total }))

    await renderPage()
    await settle()

    const calls = notifyNoticeSpy.mock.calls.map(c => c[0]).filter(n => n.title === '轮次未全部统计')
    expect(calls).toHaveLength(1)
    expect(calls[0].tone).toBe('warning')
    expect(calls[0].description).toBe(turnsTruncatedNotice('Overview', TURNS_PAGE_CAP, total))
    expect(calls[0].description).toContain('20,000')
    expect(calls[0].description).toContain('20,500')
  })

  it('Overview：轮次取全 → 没有截断提示', async () => {
    const notifyNoticeSpy = vi.spyOn(NoticeHud, 'notifyNotice')
    vi.stubGlobal('fetch', pageFetch({ turnsTotal: 7 }))

    await renderPage()
    await settle()

    expect(notifyNoticeSpy.mock.calls.map(c => c[0]).filter(n => n.title === '轮次未全部统计')).toHaveLength(0)
  })

  it('Perf 全景：总数超限 → 警示横幅；未超限不出声', async () => {
    const notifyNoticeSpy = vi.spyOn(NoticeHud, 'notifyNotice')
    const total = TURNS_PAGE_CAP + 1
    vi.stubGlobal('fetch', pageFetch({ turnsTotal: total }))
    const container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(createElement(RunPerfTab, { runId: 'minidemo01', onOpenTurn: () => {} }))
    })
    await settle()

    const calls = notifyNoticeSpy.mock.calls.map(c => c[0]).filter(n => n.title === '轮次未全部统计')
    expect(calls).toHaveLength(1)
    expect(calls[0].description).toBe(turnsTruncatedNotice('Perf 全景', TURNS_PAGE_CAP, total))
  })
})

describe('Run 详情页：导入警告条', () => {
  it('超过 5 条时默认只显示 5 条 + 「还有 N 条警告」，点开看全部，再点收起', async () => {
    const warnings = Array.from({ length: 8 }, (_, i) => `警告 ${i + 1}`)
    vi.stubGlobal('fetch', pageFetch({ warnings }))

    await renderPage()
    const box = document.querySelector('[data-run-import-warnings]') as HTMLElement
    expect(box).toBeTruthy()
    expect(box.textContent).toContain('警告 5')
    expect(box.textContent).not.toContain('警告 6')
    const toggle = document.querySelector('[data-run-import-warnings-toggle]') as HTMLElement
    expect(toggle.textContent).toBe('还有 3 条警告')

    await act(async () => { toggle.click() })
    expect(box.textContent).toContain('警告 8')
    expect(toggle.textContent).toBe('收起')

    await act(async () => { toggle.click() })
    expect(box.textContent).not.toContain('警告 8')
  })

  it('不超过 5 条时全部显示，没有展开钮', async () => {
    vi.stubGlobal('fetch', pageFetch({ warnings: ['a', 'b'] }))
    await renderPage()
    const box = document.querySelector('[data-run-import-warnings]') as HTMLElement
    expect(box.textContent).toContain('a')
    expect(box.textContent).toContain('b')
    expect(document.querySelector('[data-run-import-warnings-toggle]')).toBeNull()
  })
})

describe('轮次总数读取（turnsTotalOf）', () => {
  it('total 是有限数字时采用；缺失 / 非法时按已取到的条数算，不凭空报截断', () => {
    expect(turnsTotalOf({ total: 25000, items: [] }, 3)).toBe(25000)
    expect(turnsTotalOf({ items: [] }, 3)).toBe(3)
    expect(turnsTotalOf({ total: 'x' }, 3)).toBe(3)
    expect(turnsTotalOf(null, 3)).toBe(3)
  })
})
