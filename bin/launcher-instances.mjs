#!/usr/bin/env node
// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 自家实例的判定与发现——「谁算我这份数据目录的实例」的唯一真相源。
//
// 归属键是数据目录，不是安装目录：一个安装目录可以服务多份数据目录（源码仓里
// start.sh 起的实例、npx 缓存、开发时的多 HOME 隔离），按安装目录认领会误伤
// 别的数据目录的实例。所以一个进程是自家的，当且仅当它是候选 且 至少一条
// 数据目录证明。候选来源：记录里的 next PID、端口属主、服务端自报身份、
// 全表扫描（仅 Linux）按形态推断；前三处在各平台都可用（非 Linux 没有 /proc
// 也成立）。数据目录证明只有三条：
//     data-dir 打开了本数据目录的库文件 / http-identity 服务端自报身份属于
//     本数据目录 / record 本数据目录的实例记录在案且端口吻合
// 工作目录是本包安装目录（install-dir）只是旁证，单独不足以归属。
// 旧版只认单槽位 PID 文件：记录缺失或被覆盖就认不出占端口的自家实例——kill -9
// 后 --stop 停不掉的病根。现在记录只是三条证明之一，候选一律重新验证。
// 证明不了的一律不杀（他人进程的 /proc 天然读不到；同用户别的数据目录的实例
// 没有本数据目录的证明），只如实报告并给出 kill 命令。

import { samePath } from './launcher-context.mjs'
import { fetchIdentity, identityOfHome } from './launcher-identity.mjs'
import { findPortOwnerPid, isAlive, listPids, listeningPorts, readArgs, readCwd, readOpenFiles } from './launcher-proc.mjs'
import { listRecords } from './launcher-records.mjs'

const NEXT_BIN = /(^|\/)next(\/dist\/bin\/next|\.js)?$/

const EVIDENCE_LABEL = {
  'data-dir': '打开了本数据目录的库',
  'http-identity': '自报身份属于本数据目录',
  record: '本数据目录的实例记录在案',
  'install-dir': '工作目录是本包安装目录',
}

/** 进程形态（与归属无关）：next-server / unknown。 */
export function shapeOf(pid) {
  const args = readArgs(pid)
  if (!args || args.length === 0) return 'unknown'
  if (args[0].startsWith('next-server')) return 'next-server'
  if (args.includes('start') && args.some((a) => NEXT_BIN.test(a))) return 'next-server'
  return 'unknown'
}

/**
 * 发现本数据目录的全部自家进程。
 * → {
 *     nextServers: [{ pid, port, evidence, cwd }],        // 每个是一条 next-server
 *     records,                                            // 本数据目录的实例记录
 *     ownPorts: number[],                                 // 自报身份属于本数据目录但定位不到进程的端口
 *   }
 * port 为 null 表示进程当前没在监听。
 */
export async function discoverOwn(ctx) {
  const records = listRecords(ctx)
  const recorded = new Set()
  for (const record of records) {
    if (Number.isInteger(record.next)) recorded.add(record.next)
  }

  // 候选池：存活的 next-server 进程（依据在后面统一验证）。候选来源有记录、
  // 端口属主、服务端自报身份和全表扫描（仅 Linux）——来源只是把候选捞出来，
  // 归属一律看后面的数据目录证明。
  const candidates = new Map()
  const consider = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || isAlive(pid) === false) return
    candidates.set(pid, true)
  }
  // ① 记录里的 next PID
  for (const pid of recorded) consider(pid)
  // ② 全表扫描（仅 Linux）：记录缺失 / 被覆盖也能把候选捞出来
  for (const pid of listPids() ?? []) {
    if (shapeOf(pid) === 'next-server') consider(pid)
  }
  // ③ 端口属主 + 服务端自报身份（跨平台锚点）
  const byHttp = new Set()
  const ownPorts = new Set()
  for (const port of new Set([ctx.basePort, ...records.map((r) => r.port)])) {
    const owner = findPortOwnerPid(port)
    if (owner) consider(owner)
    const identity = await fetchIdentity(port)
    if (!identityOfHome(identity, ctx)) continue
    ownPorts.add(port)
    const pid = owner ?? (Number.isInteger(identity.pid) ? identity.pid : null)
    if (pid != null) { byHttp.add(pid); consider(pid) }
  }

  const nextServers = []
  for (const pid of candidates.keys()) {
    const port = pickPort(listeningPorts(pid))
    const cwd = readCwd(pid)
    const opensDb = opensDatabase(pid, ctx)
    const proof = []
    if (opensDb) proof.push('data-dir')
    if (byHttp.has(pid)) proof.push('http-identity')
    const record = records.find((r) => r.next === pid)
    if (record && port === record.port) proof.push('record')
    if (proof.length === 0) continue
    nextServers.push({ pid, port, cwd, opensDb, evidence: [...proof, ...(samePath(cwd, ctx.pkgDir) ? ['install-dir'] : [])] })
  }
  nextServers.sort((a, b) => (a.port ?? 0) - (b.port ?? 0))

  return { nextServers, records, ownPorts: [...ownPorts] }
}

function opensDatabase(pid, ctx) {
  const files = readOpenFiles(pid)
  if (!files) return false
  for (const file of files) {
    if (samePath(file, ctx.dbPath)) return true
  }
  return false
}

function pickPort(ports) {
  return ports && ports.size > 0 ? Math.min(...ports) : null
}

/** 用户可读的归属证明。 */
export function describeEvidence(evidence) {
  return evidence.map((e) => EVIDENCE_LABEL[e] ?? e).join('、')
}
