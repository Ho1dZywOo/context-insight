// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Mate 评审 CLI 的调用契约（runner 只管「评什么」，本文件只管「怎么把进程
// 正确拉起来」）。原则：不按版本号猜参数——问 CLI 自己。opencode 1.x 的 run
// 有 --dir，2.0.3 去掉，之后时有时无，按版本号分支永远慢一步；`run --help`
// 的 flag 表是 CLI 自己声明的，才是准的。
//
// 工作目录三重对齐：cwd / $PWD / --dir（声明了才传）。opencode run 解析工作
// 区用的是 $PWD 环境变量而不是进程 cwd（上游 #56386，v1 / v2 都复现），而
// Node 的 spawn(cwd) 只改 OS 工作目录、不改 $PWD——只设 cwd 的话 opencode 会把
// insight 服务自己的目录当工作区。

import { spawnSync } from 'node:child_process';

export type MateAgentTool = 'claude' | 'opencode';

export const MATE_AGENT_TOOLS: readonly MateAgentTool[] = ['claude', 'opencode'];

/** 拉起一个评审进程的完整规格（runner 直接交给 spawn） */
export interface MateSpawnSpec {
  cmd: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/** `--help` 输出 → 长 flag 名集合。两种版式都认：
     `--dir  Directory to run in`（1.x）/ `--continue, -c  Continue the last session`（2.x cliffy） */
export function parseLongFlags(help: string): Set<string> {
  const flags = new Set<string>();
  for (const line of help.split('\n')) {
    const m = /^\s+--([a-zA-Z][\w-]*)/.exec(line);
    if (m) flags.add(m[1]);
  }
  return flags;
}

/** 进程拿不到机器可读输出 / 无人值守跑不了时，评审没有意义：启动前就判掉，不让五个维度各失败两回 */
export interface ToolReadiness {
  ok: boolean;
  /** 不 ok 时的原因（直接给用户看） */
  reason?: string;
}

const OPENCODE_RUN_ESSENTIALS: Array<{ flag: string; why: string }> = [
  { flag: 'format', why: '没有 --format（机器可读的事件流），读不回评审结果' },
  { flag: 'auto', why: '没有 --auto（自动放行权限），无人值守时没人回答权限询问' },
];

// ── 探测（进程级缓存）──────────────────────────────────────────

interface OpenCodeRunCaps {
  /** null = 探测失败（CLI 不在 / 起不来 / 超时）：按最保守口径组参数 */
  flags: Set<string> | null;
  /** 探测失败时的原因 */
  error: string | null;
}

let openCodeCapsCache: OpenCodeRunCaps | null = null;
const PROBE_TIMEOUT_MS = 15_000;

/** 每个工具对应的可执行文件：探测与拉起必须同源——探测的是 A、拉起的是 B，探测结果就没有意义。
    缺省就是 PATH 上的同名命令；测试用 setMateToolCommand 指到假 CLI（顺带清缓存） */
const toolCommands: Record<MateAgentTool, string> = { claude: 'claude', opencode: 'opencode' };

/** 装了哪些 CLI 的探测结果（进程级缓存） */
let installedCache: MateAgentTool[] | null = null;

export function probeOpenCodeRun(): OpenCodeRunCaps {
  if (openCodeCapsCache) return openCodeCapsCache;
  let caps: OpenCodeRunCaps;
  try {
    const cp = spawnSync(toolCommands.opencode, ['run', '--help'], { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, env: { ...process.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const text = `${cp.stdout ?? ''}\n${cp.stderr ?? ''}`;
    if (cp.error) {
      caps = { flags: null, error: `探测失败：${cp.error.message}` };
    } else if (!text.includes('--')) {
      caps = { flags: null, error: `探测失败：退出码 ${cp.status}，没有 flag 表` };
    } else {
      // --help 的退出码各版本不一（0 / 1），有 flag 表就算探测成功
      caps = { flags: parseLongFlags(text), error: null };
    }
  } catch (e) {
    caps = { flags: null, error: `探测失败：${e instanceof Error ? e.message : String(e)}` };
  }
  // 失败不缓存：用户装好 CLI 后下一次点击就能用，不必重启服务
  if (caps.flags) openCodeCapsCache = caps;
  return caps;
}

/** 测试钩子：把某个工具指到别的可执行文件，并清掉两处缓存 */
export function setMateToolCommand(tool: MateAgentTool, cmd: string): void {
  toolCommands[tool] = cmd;
  openCodeCapsCache = null;
  installedCache = null;
}

/** 探测本机装了哪些 mate agent CLI（供页面选择器列出；进程级缓存——每次开评分卡都会问） */
export function detectMateAgentTools(): MateAgentTool[] {
  if (installedCache) return installedCache;
  const found: MateAgentTool[] = [];
  for (const t of MATE_AGENT_TOOLS) {
    const cp = spawnSync('sh', ['-c', `command -v ${toolCommands[t]}`], { env: { ...process.env, NO_COLOR: '1' }, shell: false });
    if (cp.status === 0 && cp.stdout.toString().trim()) found.push(t);
  }
  installedCache = found;
  return found;
}

/** 拉起评审前的就绪检查：opencode 的必需 flag 以 CLI 自己的声明为准 */
export function mateToolReadiness(tool: MateAgentTool): ToolReadiness {
  if (tool === 'claude') return { ok: true };
  const caps = probeOpenCodeRun();
  if (!caps.flags) return { ok: false, reason: `opencode 版本探测不到（${caps.error}），请确认 \`opencode run --help\` 能正常输出` };
  for (const { flag, why } of OPENCODE_RUN_ESSENTIALS) {
    if (!caps.flags.has(flag)) return { ok: false, reason: `本机 opencode 的 run 不支持评审所需参数：${why}` };
  }
  return { ok: true };
}

/** 评审进程的参数：只传 CLI 声明过（或两个版本都有）的 flag */
export function mateSpawnSpec(tool: MateAgentTool, prompt: string, dir: string, helpFlags: Set<string> | null = null): MateSpawnSpec {
  const env = { ...process.env, NO_COLOR: '1', PWD: dir };
  if (tool === 'claude') {
    return { cmd: toolCommands.claude, args: ['-p', prompt, '--output-format', 'text', '--allowedTools', 'Read,Grep,Glob,Task', '--max-turns', '60'], cwd: dir, env };
  }
  // --dir 只在 CLI 声明了才传：cwd 与 $PWD 已对齐，不传也能跑；传了不被认则整个进程起不来
  const args = ['run', '--auto', '--format', 'json'];
  if (helpFlags?.has('dir')) args.push('--dir', dir);
  args.push(prompt);
  return { cmd: toolCommands.opencode, args, cwd: dir, env };
}

/** CLI 没跑起来就死了（没到调模型那一步）的判定：给了启动参数它不认 → 打帮助 / 报 Unrecognized flag。
    这种失败重试也是一样，调用方据此跳过重试并把原因说清 */
export function cliRejectionOf(out: { exitCode: number | null; stdout: string; stderr: string }): string | null {
  if (out.exitCode === 0 || out.exitCode === null) return null;
  const text = `${out.stdout}\n${out.stderr}`;
  const unrecognized = /Unrecognized flag[^\n]*|unknown option[^\n]*|unknown flag[^\n]*/i.exec(text);
  if (unrecognized) return `CLI 不认启动参数：${unrecognized[0].trim()}`;
  if (/^\s*USAGE\s*$/m.test(out.stdout) || /^\s*USAGE:/m.test(out.stdout)) return 'CLI 打印了帮助而没有运行：不认某个启动参数';
  return null;
}

/** 失败原因的人话：CLI 拒绝参数 > 非零退出码（带 stderr 首行） > 没有可解析输出 */
export function mateFailureReason(out: { exitCode: number | null; stdout: string; stderr: string; parsed: boolean }): string | null {
  if (out.parsed) return null;
  const rejected = cliRejectionOf(out);
  if (rejected) return rejected;
  if (out.exitCode !== 0 && out.exitCode !== null) {
    const firstLine = (out.stderr.trim() || out.stdout.trim()).split('\n')[0]?.trim() || '';
    return `CLI 退出码 ${out.exitCode}${firstLine ? `：${firstLine.slice(0, 200)}` : ''}`;
  }
  return '输出里没有可直接解析的 JSON 对象';
}
