// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.


// 发布冒烟用的「工具链」：一个 Node + 一个 npm。
//
// 为什么要成套：npm 自己也声明 engines（npm 12.2.3 要求 node ^22.22.2 || ^24.15.0 || >=26），
// 而发布流水线跑在包声明的最低支持 Node 上（22.14）。要用 npm 12 真装一遍，就得给它配一个
// 它支持的 Node；直接用旧 Node 强跑 npm 12 测出来的不是任何真实用户会遇到的形态。
//
// 选 Node 的规则：从 nodejs.org 的发布索引里挑满足 npm engines 的最新一个，优先与宿主 Node
// 同一大版本（流水线是 22 就拿 22 线最新的，用户群最接近），同线没有才看其他大版本。
// 下载后核对官方 SHASUMS256.txt，再解包。

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import semver from 'semver'

/** nodejs.org 下载源；可用 NVM_NODEJS_ORG_MIRROR 换镜像（与 nvm 同名变量）。 */
export const NODE_DIST = (process.env.NVM_NODEJS_ORG_MIRROR || 'https://nodejs.org/dist').replace(/\/+$/, '')

const DIST_PLATFORMS = {
  'linux-x64': 'linux-x64',
  'linux-arm64': 'linux-arm64',
  'darwin-x64': 'darwin-x64',
  'darwin-arm64': 'darwin-arm64',
}

/** 当前平台在 nodejs.org 上的名字。 */
export function distPlatform(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`
  const name = DIST_PLATFORMS[key]
  if (!name) throw new Error(`no official Node build for ${key} (release smoke supports ${Object.keys(DIST_PLATFORMS).join(', ')})`)
  return name
}

/** 宿主 Node 能不能满足某个范围。 */
export function nodeSatisfies(range, version = process.version) {
  return semver.satisfies(version, range, { includePrerelease: true })
}

/**
 * 从发布索引里挑一个 Node。索引是 nodejs.org 的 index.json（每项含 version / lts / files）。
 * 返回顺序：宿主同大版本的最新一个 → 其他里最新的一个；没有返回 null。
 */
export function pickNodeRelease(range, { index, platform = distPlatform(), hostVersion = process.version }) {
  const usable = index
    .filter((release) => semver.valid(release.version) && !semver.prerelease(release.version))
    .filter((release) => Array.isArray(release.files) && release.files.includes(platform))
    .filter((release) => semver.satisfies(release.version, range, { includePrerelease: true }))
    .sort((a, b) => semver.rcompare(a.version, b.version))
  const hostMajor = semver.major(hostVersion)
  return usable.find((release) => semver.major(release.version) === hostMajor) ?? usable[0] ?? null
}

/** 按官方 SHASUMS256.txt 核对一个下载文件；不符时抛错并给出两边的值。 */
export function verifySha256(tarball, shasumsText, filename) {
  const line = shasumsText.split('\n').find((entry) => entry.trim().endsWith(` ${filename}`))
  const expected = line?.trim().split(/\s+/)[0]
  if (!expected) throw new Error(`${filename} is not listed in SHASUMS256.txt`)
  const actual = createHash('sha256').update(tarball).digest('hex')
  if (actual !== expected) throw new Error(`sha256 mismatch for ${filename}: expected ${expected}, got ${actual}`)
  return actual
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`download failed: ${url} → HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/**
 * 下载并解包一份官方 Node 到 dir，返回其 bin 目录（里面有 node）。
 * 校验通过才解包；解包用的 tarball 随即删除。
 */
export async function provisionNode(release, dir, { platform = distPlatform(), dist = NODE_DIST } = {}) {
  const filename = `node-${release.version}-${platform}.tar.gz`
  const base = `${dist}/${release.version}`
  const [tarball, shasums] = await Promise.all([download(`${base}/${filename}`), download(`${base}/SHASUMS256.txt`).then((b) => b.toString('utf8'))])
  verifySha256(tarball, shasums, filename)
  fs.mkdirSync(dir, { recursive: true })
  const tarballPath = path.join(dir, filename)
  fs.writeFileSync(tarballPath, tarball)
  try {
    const extracted = spawnSync('tar', ['-xzf', tarballPath, '-C', dir], { encoding: 'utf8' })
    if (extracted.error || extracted.status !== 0) {
      throw new Error(`extracting ${filename} failed: ${extracted.error?.message ?? extracted.stderr}`)
    }
  } finally {
    fs.rmSync(tarballPath, { force: true })
  }
  const bin = path.join(dir, `node-${release.version}-${platform}`, 'bin')
  if (!fs.existsSync(path.join(bin, 'node'))) throw new Error(`${filename} extracted but ${path.join(bin, 'node')} is missing`)
  return bin
}

/** 问 registry：某个大版本的 npm 最新是几、它要什么 Node。 */
export function npmRequirement(major, env) {
  const view = (args) => spawnSync('npm', ['view', ...args], { encoding: 'utf8', env, timeout: 120_000 }).stdout?.trim()
  // `npm view npm@12 version` 列出这个大版本下的所有版本，不是只有最新一个
  const listed = view([`npm@${major}`, 'version', '--json'])
  const versions = listed ? JSON.parse(listed) : []
  const version = [versions].flat().sort(semver.rcompare)[0]
  if (!version || !version.startsWith(`${major}.`)) throw new Error(`cannot resolve the latest npm@${major} from the registry (got ${JSON.stringify(listed)})`)
  const engines = view([`npm@${version}`, 'engines.node', '--json'])
  const parsed = engines ? JSON.parse(engines) : '*'
  const nodeRange = Array.isArray(parsed) ? parsed[0] : parsed
  return { version, nodeRange: typeof nodeRange === 'string' ? nodeRange : '*' }
}

/**
 * 给某个大版本的 npm 配一套工具链，装在 temp 下。
 * 返回 { npmBin, env }：npmBin 是这个 npm 的可执行文件；env 是跑「安装 + 启动」时应使用的环境
 * （PATH 前面依次是配好的 Node、这个 npm——于是包里的 #!/usr/bin/env node 启动器也用同一个 Node）。
 */
export async function provisionToolchain(major, temp, baseEnv) {
  const prefix = path.join(temp, `npm-${major}`)
  fs.mkdirSync(prefix, { recursive: true })
  const { version, nodeRange } = npmRequirement(major, baseEnv)

  let nodeBin = null
  if (!nodeSatisfies(nodeRange)) {
    const release = pickNodeRelease(nodeRange, { index: JSON.parse((await download(`${NODE_DIST}/index.json`)).toString('utf8')) })
    if (!release) throw new Error(`no Node release on ${NODE_DIST} satisfies "${nodeRange}" (required by npm ${version}) for ${distPlatform()}`)
    nodeBin = await provisionNode(release, path.join(temp, 'node'))
  }
  const env = { ...baseEnv, PATH: nodeBin ? `${nodeBin}${path.delimiter}${baseEnv.PATH ?? ''}` : baseEnv.PATH }

  const installEnv = { ...env, npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false', npm_config_registry: 'https://registry.npmjs.org/' }
  const installed = spawnSync('npm', ['install', '--prefix', prefix, '--no-audit', '--no-fund', '--no-package-lock', '--no-save', '--prefer-offline', `npm@${major}`], { encoding: 'utf8', env: installEnv, timeout: 300_000 })
  if (installed.error || installed.status !== 0) {
    throw new Error(`installing npm@${major} failed with exit ${installed.status}\n${installed.stderr}${installed.stdout}`.trim())
  }
  const npmBin = path.join(prefix, 'node_modules', '.bin', process.platform === 'win32' ? 'npm.cmd' : 'npm')
  if (!fs.existsSync(npmBin)) throw new Error(`npm@${major} was installed but ${npmBin} is missing`)

  const toolchainEnv = { ...env, PATH: `${path.dirname(npmBin)}${path.delimiter}${env.PATH ?? ''}` }
  const seen = spawnSync(npmBin, ['--version'], { encoding: 'utf8', env: toolchainEnv, timeout: 60_000 }).stdout?.trim()
  if (seen !== version) throw new Error(`npm@${major} resolved to ${version} but ${npmBin} reports ${JSON.stringify(seen)}`)
  const nodeVersion = spawnSync('node', ['--version'], { encoding: 'utf8', env: toolchainEnv, timeout: 60_000 }).stdout?.trim()
  const why = nodeBin ? ` (host node ${process.version} does not satisfy "${nodeRange}")` : ''
  return { npmBin, env: toolchainEnv, npmVersion: version, nodeVersion, note: `provisioned npm ${version} on node ${nodeVersion}${why}` }
}
