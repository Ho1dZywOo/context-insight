// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the LICENSE in the root of the software repository for
// the full text of the License.

// @vitest-environment happy-dom

// 加载性能：首页 Errors 指标卡与会话详情里的失败数、规则分按会话缓存。
// 锁三件事（页面层 + 接口层）：
// ① 会话没有改动时，再次打开首页、再次请求会话详情不再读取工具调用；
// ② 缓存的结果与现算一致（数字不因缓存而变）；
// ③ 会话行更新后（导入、刷新会话的最后一步）缓存失效，数字跟着变。

import { describe, it, expect, afterEach, afterAll, beforeAll, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { NextRequest } from 'next/server';
import Home from '@/app/page';
import { NoticeHudHost, dismissAllNotices } from '@/components/NoticeHud';
import { GET as runDetailGET } from '@/app/api/observe/run/[runId]/route';
import { prisma } from '@/lib/db';
import { resetSessionErrorCountCache } from '@/lib/collection/session-error-count';
import { resetSessionScoreCache } from '@/lib/run/session-score';
import { soloRunIdOf } from '@/lib/run/identity';

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/',
}))

const SID = 'lc-cache-ses-a';

beforeAll(async () => {
  countToolCallReads()
  resetSessionErrorCountCache(prisma)
  resetSessionScoreCache(prisma)
  await prisma.session.deleteMany({ where: { taskId: SID } })
  const session = await prisma.session.create({
    data: {
      taskId: SID, framework: 'opencode', label: '缓存测试会话', model: 'volc-gateway/glm-4.7',
      totalTokens: 300, startTime: new Date('2026-10-13T02:00:00Z'), endTime: new Date('2026-10-13T02:10:00Z'),
    },
  })
  const turn = await prisma.turn.create({
    data: { sessionId: session.id, turnIndex: 0, role: 'assistant', content: 'lc-turn-0' },
  })
  await prisma.toolCall.createMany({
    data: [0, 1].map(i => ({ turnId: turn.id, toolCallId: `lc-tc-${i}`, toolName: 'Bash', state: 'error' })),
  })
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  act(() => { dismissAllNotices() })
})

afterAll(async () => {
  resetSessionErrorCountCache(prisma)
  resetSessionScoreCache(prisma)
  await prisma.session.deleteMany({ where: { taskId: SID } })
})

let root: Root | null = null

/** 渲染首页，等到 Errors 一格算出来为止，返回指标卡上的五个数值 */
async function renderHome(): Promise<string[]> {
  const tree = await Home({ searchParams: Promise.resolve({}) })
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root!.render(createElement('div', null, tree, createElement(NoticeHudHost))) })
  const read = () => [...document.querySelectorAll('[data-metric-strip] p.text-2xl')].map(el => el.textContent ?? '')
  for (let i = 0; i < 100 && read().length < 5; i++) {
    await act(async () => { await new Promise(r => setTimeout(r, 10)) })
  }
  return read()
}

const detail = () =>
  runDetailGET(new NextRequest(`http://localhost/api/observe/run/${soloRunIdOf(SID)}`), {
    params: Promise.resolve({ runId: soloRunIdOf(SID) }),
  }) as Promise<Response>

/** 工具调用表被读取的次数（失败数的扫描与判断、规则分的取数都走这里）。
 *  只在本文件里数：直接在数据库客户端的代理对象上替换方法，还原之后这个方法
 *  会失效，所以整个文件只装一次、不还原（每个测试文件各是一个进程）。 */
let toolCallReads = 0
function countToolCallReads(): void {
  const delegate = prisma.toolCall as unknown as { findMany: (args: never) => unknown }
  const original = delegate.findMany
  Object.defineProperty(prisma.toolCall, 'findMany', {
    configurable: true,
    value: (args: never) => {
      toolCallReads += 1
      return original.call(prisma.toolCall, args)
    },
  })
}
const toolCallReadsSoFar = (): number => toolCallReads

describe('加载性能：失败数与规则分按会话缓存', () => {
  it('会话详情：第一次读取工具调用现算，会话没改动时再请求不再读取', async () => {
    const first = await (await detail()).json()
    expect(first.totalErrors).toBe(2)
    expect(toolCallReadsSoFar()).toBeGreaterThan(0)
    expect(first.memberStats).not.toBeNull()

    const before = toolCallReadsSoFar()
    const second = await (await detail()).json()
    expect(toolCallReadsSoFar()).toBe(before)
    expect(second.totalErrors).toBe(2)
    expect(second.memberStats).toEqual(first.memberStats)
  })

  it('首页：Errors 一格先出占位、再补上数值，会话没改动时再次打开不再读取工具调用', async () => {
    // 失败数可能已被上一个用例里的会话详情算过（详情与首页共用一份缓存），
    // 所以这里只看：再次打开首页时不再读取工具调用
    const values = await renderHome()
    expect(values).toHaveLength(5)
    expect(parseInt(values[4]!, 10)).toBeGreaterThanOrEqual(2)

    const before = toolCallReadsSoFar()
    act(() => root?.unmount())
    root = null
    document.body.innerHTML = ''
    const again = await renderHome()
    expect(toolCallReadsSoFar()).toBe(before)
    expect(again[4]).toBe(values[4])
  })

  it('会话行更新后缓存失效：新增的失败调用出现在会话详情和首页上', async () => {
    expect((await (await detail()).json()).totalErrors).toBe(2)
    const session = await prisma.session.findFirstOrThrow({ where: { taskId: SID } })
    const turn = await prisma.turn.findFirstOrThrow({ where: { sessionId: session.id } })
    await prisma.toolCall.create({ data: { turnId: turn.id, toolCallId: 'lc-tc-2', toolName: 'Bash', state: 'error' } })
    // 导入、刷新会话的最后一步都是更新会话行（重算汇总），缓存据此判断会话变过
    await prisma.session.update({ where: { id: session.id }, data: { totalToolCallCount: 3 } })

    const detailBody = await (await detail()).json()
    expect(detailBody.totalErrors).toBe(3)
    expect(toolCallReadsSoFar()).toBeGreaterThan(0)

    const values = await renderHome()
    expect(parseInt(values[4]!, 10)).toBe(3)
  })
})
