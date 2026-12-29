#!/usr/bin/env node
// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 启动器端口工具（bin/launcher-*.mjs 与 tests/ut/launcher-ports.test.ts 共用）。
// next 固定绑 BASE_PORT、不漂移：早期 BASE_PORT 被占时 next 会滚到相邻端口，
// 与固定钉在 BASE_PORT+1 的进程撞车 EADDRINUSE（客户实测 21026）。现在端口
// 被占由启动器报出占用者并退出，不自动换端口。

export { findPortOwnerPid } from './launcher-proc.mjs'

/** 端口在 127.0.0.1 上是否空闲（真实 bind 探测，非启发）。 */
export function isTcpFree(port) {
  return new Promise((resolve) => {
    import('node:net').then((net) => {
      const s = net.createServer()
      s.once('error', () => resolve(false))
      s.once('listening', () => { s.close(() => resolve(true)) })
      s.listen(port, '127.0.0.1')
    })
  })
}

/** 端口上是否有 HTTP 服务健康应答（Node >= 20 内置 fetch，无 curl 依赖）。 */
export async function isHttpHealthy(port, path = '/health', timeoutMs = 1500) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { signal: ac.signal })
    return r.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}
