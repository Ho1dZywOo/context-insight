// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

// 修改代码的判定（D1.verifiedRun 验证证据 与 D3.testResults 测试结果 共用）。
// 验证要针对最终的代码，所以要先找到「最后一次修改代码」在哪，只看它之后的验证。
// 算作修改代码的：
//   用写工具（Write / Edit / apply_patch）改工作目录里的源码、配置、构建文件、测试数据；
//   在 shell 命令里直接改代码文件（sed -i、内联脚本以写模式打开代码文件、复制覆盖）。
// 不算的：
//   文档（.md / .txt 等）——测试通过后补文档是收尾，不该让之前的验证作废；
//   工作流自己的状态记录（.workflow 目录）——任务状态、验收结论是记录，不是被验证的对象；
//   工作目录以外的文件——会话结束后另起的杂事（导出会话、写监控脚本）不属于这次开发。
// 工作目录取不到时（数据源没有记录会话目录），工作目录这一条不判，只按文件类型判。

import type { ScoreToolCall } from './assembler/types';
import { extractFilePath } from '@/lib/file-restore';
import { commandOf } from './test-parser';
import { isShellToolCall, isWriteFamilyTool } from '@/lib/tool-conventions';

/** 纯文档：不参与构建和测试 */
const DOC_FILE_RE = /\.(md|markdown|txt|rst|adoc)$/i;
const DOC_NAME_RE = /(^|[/\\])(CHANGELOG[^/\\]*|LICENSE[^/\\]*|NOTICE|README)$/i;
/** 记录而不是被验证的对象：工作流的状态记录（任务状态、验收结论）、留存的证据副本 */
const RECORD_DIR_RE = /(^|[/\\])\.workflow[/\\]|(^|[/\\])evidences?[/\\]/i;

/** 源码、脚本、构建文件的后缀 */
const SOURCE_EXT = 'cpp|cc|cxx|c|h|hpp|hh|py|sh|bash|ya?ml|cmake|java|go|rs|ts|tsx|js|mjs|kt|swift';
/** 命令里带这些后缀的路径 */
const SOURCE_PATH_RE = new RegExp('(^|[/\\s\'"=])((?:[A-Za-z]:)?[^\\s\'"=]*\\.(?:' + SOURCE_EXT + '))(?=$|[/\\s\'"`;|&)])', 'gi');

/** 路径在不在给定目录里 */
export function insideAny(path: string, dirs: readonly string[]): boolean {
  if (!path.startsWith('/') && !/^[A-Za-z]:[/\\]/.test(path)) return true;
  return dirs.some(d => {
    const root = d.replace(/[/\\]+$/, '');
    return path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`);
  });
}

/**
 * 写工具的这次调用是不是在改代码。
 * workDirs 是这次运行的工作目录（各会话目录的并集）；为空数组表示取不到，不按位置判。
 */
export function isCodeWrite(toolName: string, argsJson: string | null, workDirs: readonly string[] = []): boolean {
  if (!isWriteFamilyTool(toolName)) return false;
  const p = extractFilePath(argsJson);
  if (p == null || DOC_FILE_RE.test(p) || DOC_NAME_RE.test(p) || RECORD_DIR_RE.test(p)) return false;
  return workDirs.length === 0 || insideAny(p, workDirs);
}

/** 这个路径是不是工作目录里、不属于记录的代码文件 */
function isEditableSource(path: string, workDirs: readonly string[]): boolean {
  if (RECORD_DIR_RE.test(path)) return false;
  return workDirs.length === 0 || insideAny(path, workDirs);
}

/** 命令里写着的、落在工作目录里的源码文件路径 */
function sourcePathsOf(text: string, workDirs: readonly string[]): string[] {
  return [...text.matchAll(SOURCE_PATH_RE)].map(m => m[2]).filter(p => isEditableSource(p, workDirs));
}

/** 解释器后面直接跟代码：python3 - <<'PY' …、python3 -c "…"、node -e "…" */
const INLINE_SCRIPT_RE = /\b(?:python[0-9.]*|node|perl|ruby)\s+(?:-\w+\s+)*-(?=[\s'"`]|$)|\b(?:python[0-9.]*|node|perl|ruby)\s+(?:-\w+\s+)*-[ce](?=\s)/;
/** 以写模式打开文件：open(目标, 'w' / 'a')、目标.write_text(…)；第 1 组是打开的那个文件，第 2、3 组是 write_text 前面的对象 */
const SCRIPT_WRITE_RE = /open\(\s*([^,()\n]{0,300})\s*,\s*['"][wa]b?\+?['"]|(\b[\w.]+(?:\([^()\n]{0,200}\))?)\s*\.\s*write_(?:text|bytes)\(/g;

/**
 * 内联脚本有没有改工作目录里的代码文件：以写模式打开的那个文件得是代码文件——
 * 直接写着路径（open('op/a.cpp', 'w')），或者路径先赋给了变量（p='op/a.cpp'; open(p, 'w')）。
 * 脚本里只是别处提到了代码文件、实际写的是别的文件（比如报告），不算。
 */
function scriptWritesSource(command: string, workDirs: readonly string[]): boolean {
  const assigned = new Map<string, string>();
  for (const m of command.matchAll(/\b(\w+)\s*=\s*(['"])([^'"\n]+)\2/g)) assigned.set(m[1], m[3]);
  const isSource = (p: string): boolean => new RegExp(`\\.(?:${SOURCE_EXT})$`, 'i').test(p) && isEditableSource(p, workDirs);
  for (const m of command.matchAll(SCRIPT_WRITE_RE)) {
    const target = m[3] ?? m[2] ?? m[1];
    const literal = /^(['"])([^'"\n]+)\1$/.exec(target.trim());
    if (literal && isSource(literal[2])) return true;
    const built = /^(?:\w+\()?(['"])([^'"\n]+)\1\)?$/.exec(target.trim());
    if (built && isSource(built[2])) return true;
    const variable = /^\w+$/.exec(target.trim());
    if (variable && assigned.has(variable[0]) && isSource(assigned.get(variable[0])!)) return true;
  }
  return false;
}

/** sed -i 到这条命令结束（或下一个分隔符）之间的部分 */
const SED_INPLACE_RE = /\bsed\s+(?:-\S+\s+)*-[a-zA-Z]*i[a-zA-Z]*\s+([^\n]*?)(?=$|[;&|)\n])/;
/** 在命令位置出现的 cp / mv，目标是一个源码文件（引号里、脚本正文里的同名单词不算）；第 1 组是目标 */
const COPY_OVER_RE = new RegExp('(?:^|[;&|(]\\s*|\\n\\s*)(?:cp|mv)\\s+(?:-\\S+\\s+)*(?:\'[^\'\\n]*\'|"[^"\\n]*"|\\S+)\\s+((?:\'[^\'\\n]*|"[^"\\n]*|)[^\\s\'"]*\\.(?:' + SOURCE_EXT + ')\'?\"?)(?=$|[\\s;|&)])', 'i');

/**
 * shell 命令里有没有直接改工作目录里的代码文件。只认写得清楚的几种写法：
 * sed -i 改代码文件；复制、移动覆盖到代码文件；内联脚本里写着源码文件的路径并以写模式打开文件。
 * 认不全（比如路径是拼出来的），所以它只用来把验证窗口往后推，不用来证明「没有改代码」。
 */
export function shellEditsCode(command: string, workDirs: readonly string[] = []): boolean {
  if (!command) return false;
  const copy = command.match(COPY_OVER_RE);
  // 目标是用变量拼出来的（"$P/x.py"）时看不出是哪个文件，不认
  if (copy && !copy[1].includes('$') && isEditableSource(copy[1].replace(/^['"]|['"]$/g, ''), workDirs)) return true;
  const sed = command.match(SED_INPLACE_RE);
  if (sed && sourcePathsOf(sed[1], workDirs).length > 0) return true;
  return INLINE_SCRIPT_RE.test(command) && scriptWritesSource(command, workDirs);
}

/** 这次工具调用是不是在改代码（写工具的写入，或 shell 命令里直接改代码文件） */
export function isCodeChange(tc: ScoreToolCall, workDirs: readonly string[] = []): boolean {
  if (isWriteFamilyTool(tc.toolName)) return isCodeWrite(tc.toolName, tc.argsJson, workDirs);
  if (!isShellToolCall(tc.toolName)) return false;
  return shellEditsCode(commandOf(tc.argsJson), workDirs);
}

/** 最后一次修改代码的 seq（没有改过代码时为 -1） */
export function lastCodeChangeSeq(toolCalls: ScoreToolCall[], workDirs: readonly string[] = []): number {
  let seq = -1;
  for (const tc of toolCalls) if (tc.seq > seq && isCodeChange(tc, workDirs)) seq = tc.seq;
  return seq;
}
