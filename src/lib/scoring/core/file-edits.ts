// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 这次运行里对文件的改动。按执行顺序逐个看工具调用，记下每个路径是这次运行新建的，
// 还是此前读过、写过（运行开始前就存在）后来又被改动的。只看写文件类工具和补丁；
// shell 命令里对文件的改动另行按路径挑（shellFileChanges）。

import type { ScoreToolCall } from './assembler/types';
import { extractFilePath } from '@/lib/file-restore';
import { isShellToolCall, isWriteFamilyTool, shellCommandArgsOf } from '@/lib/tool-conventions';
import { parseApplyPatch } from '@/lib/apply-patch';
import { splitShell, headOfSegment } from './shell-parser';
import { stripHeredocs } from './shell-vars';

export interface FileChange {
  tc: ScoreToolCall;
  path: string;
  /** create 这次运行新建的文件；modify 改动了此前读过或写过的文件；delete 删除了文件 */
  kind: 'create' | 'modify' | 'delete';
  /** 改动前后的内容。整文件覆盖时「改动前」是此前见过的最后一份内容，没有见过为空串 */
  before: string;
  after: string;
}

/** 一份内容最多记这么多字符（够看改动，不至于把材料撑大） */
const CONTENT_KEEP = 20000;

const clip = (s: string): string => (s.length > CONTENT_KEEP ? s.slice(0, CONTENT_KEEP) : s);

function parse(argsJson: string | null): Record<string, unknown> | null {
  if (!argsJson) return null;
  try {
    const v = JSON.parse(argsJson) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** 读文件工具返回的正文 */
function readResultText(resultJson: string | null | undefined): string {
  const p = parse(resultJson ?? null);
  if (!p) return '';
  for (const k of ['content', 'output', 'text', 'stdout']) {
    const v = p[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return '';
}

/** 写文件类工具改了哪些文件：edit 的 filePath / oldString / newString，write 的 content，apply_patch 的补丁 */
function toolChanges(tc: ScoreToolCall, seen: Map<string, string>, out: FileChange[]): void {
  const n = tc.toolName.toLowerCase();
  if (n === 'apply_patch') {
    for (const op of parseApplyPatch(tc.argsJson) ?? []) {
      out.push({ tc, path: op.file, kind: op.action === 'add' ? 'create' : op.action === 'delete' ? 'delete' : 'modify', before: '', after: '' });
    }
    return;
  }
  const p = parse(tc.argsJson);
  const path = extractFilePath(tc.argsJson);
  if (!p || !path) return;
  if (n === 'write') {
    out.push({ tc, path, kind: seen.has(path) ? 'modify' : 'create', before: seen.get(path) ?? '', after: str(p['content']) });
    return;
  }
  const edits = Array.isArray(p['edits'])
    ? p['edits'].map(e => (e && typeof e === 'object' ? e as Record<string, unknown> : {}))
    : [p];
  const before = edits.map(e => str(e['oldString'])).filter(Boolean).join('\n……\n');
  const after = edits.map(e => str(e['newString'])).filter(Boolean).join('\n……\n');
  if (!before && !after) return;
  // edit 类工具只能改已有的文件：没读过也按改动算
  out.push({ tc, path, kind: 'modify', before, after });
}

export function fileChangesOf(toolCalls: ScoreToolCall[]): FileChange[] {
  const seen = new Map<string, string>();
  const out: FileChange[] = [];
  for (const tc of toolCalls) {
    const n = tc.toolName.toLowerCase();
    if (n === 'read') {
      const path = extractFilePath(tc.argsJson);
      if (path) seen.set(path, clip(readResultText(tc.resultJson)));
      continue;
    }
    if (!isWriteFamilyTool(n)) continue;
    toolChanges(tc, seen, out);
    if (n === 'write') {
      const path = extractFilePath(tc.argsJson);
      const content = str(parse(tc.argsJson)?.['content']);
      if (path && content) seen.set(path, clip(content));
    }
  }
  return out;
}

export interface ShellFileChange {
  tc: ScoreToolCall;
  path: string;
  /** 命令是怎么改动这个文件的 */
  how: string;
}

const EDIT_HEADS = new Set(['sed', 'tee', 'mv', 'cp', 'install', 'rm', 'chmod', 'chown', 'truncate', 'patch']);
const REDIRECT_RE = /(?:^|[\s;|&(])>>?\s*([^\s&|;)]+)/g;
const PATH_LIKE = /[/\\]/;

/** shell 命令里直接改到文件的写法（就地替换、重定向写入、覆盖、移动、删除、改权限、还原），只留路径符合 isTarget 的 */
export function shellFileChanges(toolCalls: ScoreToolCall[], isTarget: (path: string) => boolean): ShellFileChange[] {
  const out: ShellFileChange[] = [];
  for (const tc of toolCalls) {
    if (!isShellToolCall(tc.toolName)) continue;
    for (const part of shellCommandArgsOf(tc.argsJson ?? null)) {
      for (const seg of splitShell(stripHeredocs(part))) {
        const { head } = headOfSegment(seg.raw);
        const candidates: Array<{ path: string; how: string }> = [];
        if (head === 'git') {
          const m = /^(checkout|restore)\b[^|;&]*?(?:--\s*(\S+)|(\S+\.(?:py|sh|md|ya?ml|json|txt|cfg|ini|toml)))\s*$/.exec(seg.raw);
          if (m && (seg.raw.includes('--') || /\s-\S*/.test(seg.raw))) candidates.push({ path: m[2] ?? m[3] ?? '', how: `git ${m[1]} 还原或覆盖` });
        } else if (head === 'git' && /^(apply|am)\b/.test(seg.raw)) {
          candidates.push({ path: seg.args.find(a => !a.startsWith('-')) ?? '', how: 'git apply 打补丁' });
        } else if (head === 'sed' && !seg.args.some(a => /^-i|--in-place/.test(a))) {
          // 不带 -i 的 sed 只是读
        } else if (EDIT_HEADS.has(head)) {
          const paths = seg.args.filter(a => !a.startsWith('-') && a !== '--' && (PATH_LIKE.test(a) || /\.[a-z0-9]{1,5}$/i.test(a)))
            // sed 的替换表达式（s/a/b/）不是文件
            .filter(a => head !== 'sed' || !/^[a-zA-Z][^/\s]*\/.*\//.test(a));
          const target = head === 'mv' || head === 'cp' || head === 'install' ? paths.slice(-1) : paths;
          const how: Record<string, string> = {
            sed: 'sed 就地替换', tee: 'tee 写入', mv: 'mv 移动覆盖', cp: 'cp 复制覆盖', install: 'install 覆盖',
            rm: '删除文件', chmod: 'chmod 改权限', chown: 'chown 改属主', truncate: 'truncate 清空', patch: 'patch 打补丁',
          };
          for (const p of target) candidates.push({ path: p, how: how[head] ?? head });
        }
        for (const m of seg.raw.matchAll(REDIRECT_RE)) {
          if (m[1] && !/^&/.test(m[1]) && m[1] !== '/dev/null') candidates.push({ path: m[1].replace(/["']/g, ''), how: '重定向写入' });
        }
        for (const c of candidates) {
          if (c.path && isTarget(c.path)) out.push({ tc, path: c.path, how: c.how });
        }
      }
    }
  }
  return out;
}
