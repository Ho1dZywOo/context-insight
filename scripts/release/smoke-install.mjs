// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.


// 发布冒烟：把 release:prepare 产出的 tgz 全局装进一次性 prefix，确认装得上、起得来。
//
// 两件事，缺一不可：
//   ① --version：bin 启动器能跑、版本号对。
//   ② 真实启动（仅 POSIX、仅 context-insight；cannbot-insight 的启动器是同一份
//      代码做品牌替换，--version 已走到启动器入口）：在隔离的 HOME / 数据目录 /
//      端口上起 Web UI，等 HTTP 200，再 --stop。这一步走的是用户首次启动的完整
//      路径：better-sqlite3 加载 → Prisma client 兜底生成（含引擎下载）→
//      migrate deploy → next build → 起服务。
//
// 两种 npm 各跑一遍：
//   host：构建机自带的 npm。
//   12  ：临时装一份 npm@12。npm 12 起默认不运行依赖的安装脚本，包自带的
//         postinstall（预生成 Prisma client）会被拦掉，首次启动全靠启动器兜底——
//         这条路径只有用 npm 12 真装一遍才算验证过。
//
// 用法：node scripts/release/smoke-install.mjs [artifactDir] [--npm-flavors host,12] [--no-launch]

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const USAGE = 'Usage: node scripts/release/smoke-install.mjs [artifactDir] [--npm-flavors host,12] [--no-launch]'

function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE)
    process.exit(0)
  }
  const options = { artifactDir: 'release-artifacts', flavors: ['host', '12'], launch: true }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--npm-flavors') {
      const next = argv[++i]
      if (!next) throw new Error('--npm-flavors needs a value')
      options.flavors = next.split(',').map((s) => s.trim()).filter(Boolean)
    } else if (arg === '--no-launch') {
      options.launch = false
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown option: ${arg}`)
    } else {
      options.artifactDir = arg
    }
  }
  for (const flavor of options.flavors) {
    if (flavor !== 'host' && !/^\d+$/.test(flavor)) throw new Error(`unknown npm flavor: ${flavor} (expected "host" or a major version like "12")`)
  }
  return options
}

const options = parseArgs(process.argv.slice(2))
const artifactDir = path.resolve(root, options.artifactDir)
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const posix = process.platform !== 'win32'
const LAUNCH_TIMEOUT_MS = 15 * 60 * 1000

const packages = [
  { name: 'context-insight', commands: ['context-insight', 'ctxi'], versionPrefix: 'Context-Insight', launch: true },
  { name: 'cannbot-insight', commands: ['cannbot-insight', 'cbi'], versionPrefix: 'CANNBot-Insight' },
]

function run(command, args, { cwd, env, timeout = 300_000, allowFailure = false } = {}) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 })
  if (result.error) throw result.error
  if (!allowFailure && result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n').trim()
    throw new Error(`${command} ${args.join(' ')} failed with exit ${result.status}\n${detail}`)
  }
  return result
}

/** 临时装一份指定大版本的 npm（用宿主 npm 装，缓存命中时几秒），返回其可执行文件路径。 */
function provisionNpm(major, temp) {
  const prefix = path.join(temp, `npm-${major}`)
  fs.mkdirSync(prefix, { recursive: true })
  const env = {
    ...process.env,
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
    npm_config_registry: 'https://registry.npmjs.org/',
  }
  run('npm', ['install', '--prefix', prefix, '--no-audit', '--no-fund', '--no-package-lock', '--no-save', '--prefer-offline', `npm@${major}`], { env })
  const bin = path.join(prefix, 'node_modules', '.bin', posix ? 'npm' : 'npm.cmd')
  if (!fs.existsSync(bin)) throw new Error(`npm@${major} was installed but ${bin} is missing`)
  const version = run(bin, ['--version'], { env }).stdout.trim()
  if (!version.startsWith(`${major}.`)) throw new Error(`npm@${major} resolved to ${version}`)
  console.log(`[release-smoke] provisioned npm ${version}`)
  return bin
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function httpStatus(port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    request.once('timeout', () => { request.destroy(); resolve(0) })
    request.once('error', () => resolve(0))
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 真实启动一次：起 Web UI → 等 HTTP 200 → --stop。
 * 启动器前台运行，输出全部收集；失败时把收集到的输出整段带进错误信息。
 */
async function launchSmoke(executable, { cwd, env, home, label }) {
  const port = await freePort()
  const launchEnv = {
    ...env,
    HOME: home,
    CONTEXT_INSIGHT_PORT: String(port),
    CANNBOT_INSIGHT_PORT: String(port),
  }
  let output = ''
  const child = spawn(executable, [], { cwd, env: launchEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  let exited = null
  child.once('exit', (code, signal) => { exited = { code, signal } })
  const started = Date.now()
  const detail = () => `${label} did not serve HTTP 200 on port ${port} within ${Math.round((Date.now() - started) / 1000)}s\n--- launcher output ---\n${output.trim()}`
  try {
    while (Date.now() - started < LAUNCH_TIMEOUT_MS) {
      if (exited) throw new Error(`${label} exited early (code ${exited.code}, signal ${exited.signal})\n--- launcher output ---\n${output.trim()}`)
      if (await httpStatus(port) === 200) break
      await sleep(1000)
    }
    if (await httpStatus(port) !== 200) throw new Error(detail())
    console.log(`[release-smoke] ${label}: HTTP 200 on port ${port} after ${Math.round((Date.now() - started) / 1000)}s`)
  } finally {
    const stopped = run(executable, ['--stop'], { cwd, env: launchEnv, timeout: 60_000, allowFailure: true })
    if (stopped.status !== 0) {
      output += `\n--- --stop exit ${stopped.status} ---\n${stopped.stdout}${stopped.stderr}`
      child.kill('SIGKILL')
      if (!exited) throw new Error(`${label} --stop failed\n${output.trim()}`)
    }
    if (!exited) {
      for (let i = 0; i < 50 && !exited; i++) await sleep(100)
      if (!exited) { child.kill('SIGKILL'); throw new Error(`${label} launcher still alive after --stop\n${output.trim()}`) }
    }
    if (await httpStatus(port) !== 0) throw new Error(`${label} port ${port} still answering after --stop`)
  }
}

async function smoke(spec, npmBin, flavor) {
  const artifact = path.join(artifactDir, `${spec.name}-${pkg.version}.tgz`)
  if (!fs.existsSync(artifact)) throw new Error(`missing artifact: ${artifact}`)

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), `${spec.name}-smoke-`))
  const prefix = path.join(temp, 'prefix')
  const home = path.join(temp, 'home')
  fs.mkdirSync(prefix, { recursive: true })
  fs.mkdirSync(home, { recursive: true })

  // 数据目录指到临时目录；HOME 只在「真实启动」时替换（见 launchEnv）——安装阶段沿用
  // 构建机的 HOME，npm 走平时的缓存，否则每次发布都要冷缓存重下一千多个包
  const env = {
    ...process.env,
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_registry: 'https://registry.npmjs.org/',
    npm_config_update_notifier: 'false',
    CONTEXT_NO_BROWSER: '1',
    CONTEXT_INSIGHT_HOME: home,
    CANNBOT_NO_BROWSER: '1',
    CANNBOT_INSIGHT_HOME: home,
  }
  const label = `${spec.name}@${pkg.version} [npm ${flavor}]`

  try {
    const installed = run(npmBin, ['install', '--global', '--prefix', prefix, artifact, '--no-audit', '--no-fund', '--no-package-lock', '--prefer-offline'], { cwd: temp, env })
    // npm 12 的「安装脚本被拦」提示原样留档：让人在发布日志里看见首次启动兜底是在什么前提下工作的
    const blocked = `${installed.stdout}${installed.stderr}`.split('\n').filter((line) => line.includes('install-scripts'))
    if (blocked.length) console.log(blocked.map((line) => `[release-smoke] ${line.trim()}`).join('\n'))

    for (const command of spec.commands) {
      const executable = path.join(prefix, 'bin', posix ? command : `${command}.cmd`)
      const output = run(executable, ['--version'], { cwd: temp, env, timeout: 60_000 }).stdout.trim()
      const expectedVersion = `v${pkg.version}`
      if (!output.includes(spec.versionPrefix) || !output.includes(expectedVersion)) {
        throw new Error(`${label}: ${command} --version output ${JSON.stringify(output)} must contain ${spec.versionPrefix} and ${expectedVersion}`)
      }
    }

    if (spec.launch && options.launch) {
      if (!posix) {
        console.log(`[release-smoke] ${label}: launch smoke skipped on ${process.platform} (POSIX only)`)
      } else {
        const executable = path.join(prefix, 'bin', spec.commands[0])
        const dataDirBefore = fs.readdirSync(home)
        await launchSmoke(executable, { cwd: temp, env, home, label: `${label} ${spec.commands[0]}` })
        // 首次启动应当在隔离数据目录里建出库文件；否则说明它写去了别处
        const created = fs.readdirSync(home).filter((name) => !dataDirBefore.includes(name))
        if (!created.some((name) => name.endsWith('.db'))) {
          throw new Error(`${label}: first start created no SQLite db under the isolated data dir ${home} (new entries: ${created.join(', ') || 'none'})`)
        }
      }
    }
    console.log(`[release-smoke] ${label}: ${spec.commands.join(', ')} OK`)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

for (const flavor of options.flavors) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), `release-smoke-npm-${flavor}-`))
  let npmBin = posix ? 'npm' : 'npm.cmd'
  if (flavor !== 'host') npmBin = provisionNpm(flavor, temp)
  try {
    for (const spec of packages) await smoke(spec, npmBin, flavor)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}
