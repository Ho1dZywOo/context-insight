// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS OF A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom
// 同会话双行（原生记录 + cpx 抓取记录，同 taskId 不同 framework）从入口到取数的 IT。
// 会话的身份 = taskId + framework，书写形式是 solo run id（solo:<taskId>:<framework>，
// 旧写法 solo:<taskId> 只认 taskId）。从界面入口逐段验证：
//   ① 资产列表两行各渲染一条，链接各指向自己那一行；
//   ② 「对比」按钮生成的地址里两个会话各带自己的 framework，对比页按地址取到的
//      是各自的行；
//   ③ 按链接里的 run id 解析出的作用域成员是各自的 framework 行，run 详情端点
//      返回的也是那一行；只写 taskId 的旧写法仍能解析，双行时取默认行并说明是默认选的；
//   ④ AI 工作流分析带 framework 时分析的是指定的那一行。

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { NextRequest } from 'next/server';
import { AssetList } from '@/components/collection/AssetList';
import ComparePage from '@/app/compare/page';
import { prisma } from '@/lib/db';
import { resolveRunScope } from '@/lib/run/observe/scope';
import { parseSoloRunId, soloRunHref, soloRunIdOf } from '@/lib/run/identity';
import { GET as runDetailGET } from '@/app/api/observe/run/[runId]/route';
import { GET as runMemberDetailGET } from '@/app/api/observe/run/[runId]/member-detail/route';
import { GET as runMemberTurnsGET } from '@/app/api/observe/run/[runId]/member-turns/route';
import { POST as analyzeWorkflowPOST } from '@/app/api/ai/analyze-workflow/route';
import type { SessionAssetItem } from '@/lib/collection/types';

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const pushed: string[] = []
let compareQuery = ''
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: (url: string) => { pushed.push(url) }, replace: () => {}, back: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(compareQuery),
  usePathname: () => '/',
}))

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-solo-run-framework-'))
const ORIG_HOME = process.env.CONTEXT_INSIGHT_HOME
const MODEL = 'volc-gateway/glm-4.7'

const DUAL = 'srf-dual-ses'
const SINGLE = 'srf-single-ses'
// taskId 本身带冒号、斜杠和中文：旧写法 solo:<taskId> 原样可用
const ODD = 'srf:odd/中文'
const ALL_SIDS = [DUAL, SINGLE, ODD]

const itemOf = (taskId: string, framework: string, query: string): SessionAssetItem => ({
  kind: 'session', key: `session:${taskId}:${framework}`, sessionId: `${taskId}#${framework}`,
  taskId, query, framework, version: framework.endsWith('-proxy') ? '1.0.0-proxy' : null,
  startTime: '2026-10-13T06:00:00Z', importedAt: '2026-10-13T07:00:00Z', endTime: '2026-10-13T06:05:00Z',
  totalTokens: 100, totalCost: 0, totalLatencyMs: 300000, totalToolCallCount: 0, totalSkillLoadCount: 0,
  totalSubagentCount: 0, model: MODEL, user: null, sourcePath: null,
})

beforeAll(async () => {
  process.env.CONTEXT_INSIGHT_HOME = tmpHome
  await prisma.session.deleteMany({ where: { taskId: { in: ALL_SIDS } } })
  const base = { model: MODEL, totalTokens: 100, startTime: new Date('2026-10-13T06:00:00Z'), endTime: new Date('2026-10-13T06:05:00Z') }
  await prisma.session.createMany({
    data: [
      { taskId: DUAL, framework: 'opencode', label: 'srf 双行原生', query: 'srf 双行原生', ...base },
      { taskId: DUAL, framework: 'opencode-proxy', label: 'srf 双行抓取', query: 'srf 双行抓取', ...base },
      { taskId: SINGLE, framework: 'opencode', label: 'srf 单行会话', ...base },
      { taskId: ODD, framework: 'opencode', label: 'srf 特殊字符 taskId', ...base },
    ],
  })
  const rowId = async (taskId: string, framework: string) =>
    (await prisma.session.findFirstOrThrow({ where: { taskId, framework }, select: { id: true } })).id
  const turn = (sessionId: string, content: string) => ({
    sessionId, turnIndex: 0, role: 'assistant', content, createdAt_ts: new Date('2026-10-13T06:00:10Z'),
    contextWindowPct: 40, model: MODEL, totalTokens: 100, latencyMs: 800,
  })
  await prisma.turn.createMany({
    data: [
      turn(await rowId(DUAL, 'opencode'), 'srf-dual-native-0'),
      turn(await rowId(DUAL, 'opencode-proxy'), 'srf-dual-proxy-0'),
      turn(await rowId(SINGLE, 'opencode'), 'srf-single-0'),
      turn(await rowId(ODD, 'opencode'), 'srf-odd-0'),
    ],
  })
})

afterAll(async () => {
  await prisma.session.deleteMany({ where: { taskId: { in: ALL_SIDS } } })
  await prisma.$disconnect()
  if (ORIG_HOME === undefined) delete process.env.CONTEXT_INSIGHT_HOME
  else process.env.CONTEXT_INSIGHT_HOME = ORIG_HOME
  fs.rmSync(tmpHome, { recursive: true, force: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  pushed.length = 0
})

/** 渲染资产列表（两行同 taskId）并返回每行的链接地址 */
async function renderDualRows(): Promise<{ hrefs: string[]; root: Root; container: HTMLElement }> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const items = [itemOf(DUAL, 'opencode', 'srf 双行原生'), itemOf(DUAL, 'opencode-proxy', 'srf 双行抓取')]
  await act(async () => {
    root.render(createElement(AssetList, { items, total: 2, page: 1, pageSize: 20 }))
  })
  const hrefs = [...container.querySelectorAll('[data-asset-row] a[href^="/run/"]')].map(a => (a as HTMLAnchorElement).getAttribute('href')!)
  return { hrefs, root, container }
}

/** 链接地址 → run id（页面路由把动态段解码后交给工作台） */
const runIdOfHref = (href: string): string => decodeURIComponent(href.slice('/run/'.length))

/** 对比页的取数走真实 run 端点处理器：按请求地址分派，其余端点给空结果 */
function stubCompareFetch(): string[] {
  const calls: string[] = []
  const dispatched = async (url: URL): Promise<Response> => {
    const seg = url.pathname.split('/').filter(Boolean)
    const runId = decodeURIComponent(seg[3])
    const req = new NextRequest(url.toString())
    const ctx = { params: Promise.resolve({ runId }) }
    if (url.pathname.endsWith('/member-detail')) return runMemberDetailGET(req, ctx)
    if (url.pathname.endsWith('/member-turns')) return runMemberTurnsGET(req, ctx)
    if (url.pathname.endsWith('/tool-stats')) return new Response(JSON.stringify({ tools: [] }), { status: 200 })
    return new Response('{}', { status: 200 })
  }
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, 'http://localhost')
    calls.push(url.toString())
    return dispatched(url)
  })
  return calls
}

describe('同会话双行：资产列表每一行指向自己那一行', () => {
  it('两行都渲染，链接各带自己的 framework（solo:<taskId>:<framework>）', async () => {
    const { hrefs, root } = await renderDualRows()
    expect(hrefs).toHaveLength(2)
    expect(hrefs).toEqual([
      soloRunHref(DUAL, 'opencode'),
      soloRunHref(DUAL, 'opencode-proxy'),
    ])
    expect(hrefs[0]).toBe('/run/solo:srf-dual-ses:opencode')
    expect(hrefs[1]).toBe('/run/solo:srf-dual-ses:opencode-proxy')
    root.unmount()
  })

  it('每行链接里的 run id 解析出的作用域成员是各自的 framework 行（缓存互不覆盖）', async () => {
    const { hrefs, root } = await renderDualRows()
    const [native, captured] = hrefs.map(runIdOfHref).map(id => parseSoloRunId(id)!)
    expect(native).toEqual({ taskId: DUAL, framework: 'opencode' })
    expect(captured).toEqual({ taskId: DUAL, framework: 'opencode-proxy' })

    const nativeScope = (await resolveRunScope(runIdOfHref(hrefs[0]), prisma))!
    const capturedScope = (await resolveRunScope(runIdOfHref(hrefs[1]), prisma))!
    expect(nativeScope.members).toHaveLength(1)
    expect(capturedScope.members).toHaveLength(1)
    expect(nativeScope.members[0].framework).toBe('opencode')
    expect(capturedScope.members[0].framework).toBe('opencode-proxy')
    expect(nativeScope.members[0].rowId).not.toBe(capturedScope.members[0].rowId)
    expect(nativeScope.sessionSelection).toEqual({ pinned: true, candidates: ['opencode'] })
    expect(capturedScope.sessionSelection).toEqual({ pinned: true, candidates: ['opencode-proxy'] })
    root.unmount()
  })

  it('run 详情端点按链接里的 run id 返回对应的行', async () => {
    const { hrefs, root } = await renderDualRows()
    const detail = async (href: string) => {
      const runId = runIdOfHref(href)
      const res = await runDetailGET(new NextRequest(`http://localhost/api/observe/run/${encodeURIComponent(runId)}`), { params: Promise.resolve({ runId }) })
      expect(res.status).toBe(200)
      return res.json()
    }
    const native = await detail(hrefs[0])
    const captured = await detail(hrefs[1])
    expect(native.run.kind).toBe('solo')
    expect(native.members).toEqual([expect.objectContaining({ taskId: DUAL, framework: 'opencode', label: 'srf 双行原生' })])
    expect(captured.members).toEqual([expect.objectContaining({ taskId: DUAL, framework: 'opencode-proxy', label: 'srf 双行抓取' })])
    expect(captured.sessionSelection).toEqual({ pinned: true, candidates: ['opencode-proxy'] })
    root.unmount()
  })
})

describe('同会话双行：只写 taskId 的旧写法仍然可用', () => {
  it('只有一行时旧写法解析到那一行，并标明不是默认选的', async () => {
    const scope = (await resolveRunScope(soloRunIdOf(SINGLE), prisma))!
    expect(scope.members[0].framework).toBe('opencode')
    expect(scope.sessionSelection).toEqual({ pinned: true, candidates: ['opencode'] })
    expect(soloRunIdOf(SINGLE)).toBe(`solo:${SINGLE}`)
  })

  it('双行时旧写法按默认规则取原生行，结果里说明是默认选的、另一行是什么', async () => {
    const scope = (await resolveRunScope(`solo:${DUAL}`, prisma))!
    expect(scope.members[0].framework).toBe('opencode')
    expect(scope.sessionSelection).toEqual({ pinned: false, candidates: ['opencode', 'opencode-proxy'] })
    const res = await runDetailGET(new NextRequest(`http://localhost/api/observe/run/${encodeURIComponent(`solo:${DUAL}`)}`), { params: Promise.resolve({ runId: `solo:${DUAL}` }) })
    const body = await res.json()
    expect(body.run.name).toBe('srf 双行原生')
    expect(body.sessionSelection).toEqual({ pinned: false, candidates: ['opencode', 'opencode-proxy'] })
  })

  it('taskId 里的冒号、斜杠、中文：旧写法照常解析，写明 framework 时按最后一个冒号切分', async () => {
    // 旧写法里 taskId 自带冒号：纯字面解析会切开，解析入口在精确查找查无此行时
    // 把整段当 taskId 再找一次——结果仍是这个会话
    expect(parseSoloRunId(`solo:${ODD}`)).toEqual({ taskId: 'srf', framework: 'odd/中文' })
    const legacy = (await resolveRunScope(`solo:${ODD}`, prisma))!
    expect(legacy.members[0].taskId).toBe(ODD)
    expect(legacy.sessionSelection?.pinned).toBe(true)

    const qualified = soloRunIdOf(ODD, 'opencode-proxy')
    expect(parseSoloRunId(qualified)).toEqual({ taskId: ODD, framework: 'opencode-proxy' })
    // 库里没有这一行：精确查找查无此行就是不存在，不会悄悄换成别的行
    expect(await resolveRunScope(qualified, prisma)).toBeNull()
  })

  it('写错了 framework 不会退回默认行', async () => {
    expect(await resolveRunScope(soloRunIdOf(DUAL, 'codex'), prisma)).toBeNull()
  })
})

describe('同会话双行：对比', () => {
  it('勾选两行后「对比」生成的地址里两个会话各带自己的 framework', async () => {
    const { container, root } = await renderDualRows()
    const checks = [...container.querySelectorAll('[data-asset-check]')] as HTMLButtonElement[]
    await act(async () => { checks[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await act(async () => { checks[1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    const compare = [...container.querySelectorAll('[data-selection-bar] button')].find(b => b.textContent?.includes('对比')) as HTMLButtonElement
    await act(async () => { compare.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    expect(pushed).toHaveLength(1)
    const url = new URL(pushed[0], 'http://localhost')
    expect(url.pathname).toBe('/compare')
    expect(url.searchParams.get('sessions')).toBe(`${soloRunIdOf(DUAL, 'opencode')},${soloRunIdOf(DUAL, 'opencode-proxy')}`)
    root.unmount()
  })

  it('对比页按地址取数：两边各是自己那一行（原生 / 抓取），轮次也不串', async () => {
    const calls = stubCompareFetch()
    compareQuery = `sessions=${encodeURIComponent(soloRunIdOf(DUAL, 'opencode'))},${encodeURIComponent(soloRunIdOf(DUAL, 'opencode-proxy'))}`
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => { root.render(createElement(ComparePage)) })
    // 真实处理器要查库：等取数落地（最多 5 秒）
    const settle = async (done: () => boolean) => {
      for (let i = 0; i < 250 && !done(); i++) {
        await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      }
    }
    await settle(() => !!container.textContent?.includes('srf 双行'))

    const text = container.textContent ?? ''
    // 徽标带框架名，抓取行另外标明——同一个 taskId 的两行在对比页上分得开
    expect(text).toContain('A: srf 双行原生 · OpenCode')
    expect(text).toContain('B: srf 双行抓取 · OpenCode 抓取记录')
    expect(calls.some(c => c.includes(`/api/observe/run/${encodeURIComponent(soloRunIdOf(DUAL, 'opencode'))}/member-detail`))).toBe(true)
    expect(calls.some(c => c.includes(`/api/observe/run/${encodeURIComponent(soloRunIdOf(DUAL, 'opencode-proxy'))}/member-detail`))).toBe(true)
    // 切到逐轮对比：两边的轮次端点也各带自己的 run id
    const turnsTab = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('Turn-by-Turn')) as HTMLButtonElement | undefined
    expect(turnsTab).toBeTruthy()
    await act(async () => { turnsTab!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
    await settle(() => calls.filter(c => c.includes('/member-turns')).length >= 2)
    expect(calls.filter(c => c.includes('/member-turns')).map(c => decodeURIComponent(c.split('/api/observe/run/')[1].split('/')[0])).sort())
      .toEqual([soloRunIdOf(DUAL, 'opencode'), soloRunIdOf(DUAL, 'opencode-proxy')].sort())
    root.unmount()
  })
})

describe('同会话双行：AI 工作流分析', () => {
  const provider = { baseUrl: 'http://ai.local/v1', apiKey: 'k', model: 'm' }

  /** 分析接口直接调用；模型调用用替身，记下送去分析的轮次摘要 */
  async function analyze(body: Record<string, unknown>): Promise<{ prompt: string; status: number }> {
    let prompt = ''
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      prompt = String(JSON.parse(String(init.body)).messages[1].content)
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ phases: [{ phaseIndex: 1, phaseName: 'p', turnRanges: [{ startTurnIndex: 0, endTurnIndex: 0 }] }] }) } }] }), { status: 200 })
    })
    const res = await analyzeWorkflowPOST(new NextRequest('http://localhost/api/ai/analyze-workflow', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
    return { prompt, status: res.status }
  }

  it('带 framework：分析的是指定的抓取那一行', async () => {
    const { prompt, status } = await analyze({ taskId: DUAL, framework: 'opencode-proxy', provider })
    expect(status).toBe(200)
    expect(prompt).toContain('srf-dual-proxy-0')
    expect(prompt).not.toContain('srf-dual-native-0')
  })

  it('带 framework 指向原生行时不混入抓取行的轮次', async () => {
    const { prompt } = await analyze({ taskId: DUAL, framework: 'opencode', provider })
    expect(prompt).toContain('srf-dual-native-0')
    expect(prompt).not.toContain('srf-dual-proxy-0')
  })

  it('不带 framework：按默认规则分析原生行（与工作台只写 taskId 时看到的是同一行）', async () => {
    const { prompt } = await analyze({ taskId: DUAL, provider })
    expect(prompt).toContain('srf-dual-native-0')
    expect(prompt).not.toContain('srf-dual-proxy-0')
  })
})
