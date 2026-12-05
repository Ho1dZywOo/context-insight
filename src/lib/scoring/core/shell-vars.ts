// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// 同一条命令里的变量赋值与目录切换：W=/path; rm -rf $W/op 这种写法，
// 按出现顺序记下赋值，就能把 $W 还原成实际路径再判断删的是什么。
// 还原不了的（$() 反引号、没赋值的变量）如实返回「还原不了」，调用方按疑似处理。

import type { ShellSegment } from './shell-parser';

const ASSIGN_RE = /^(?:export\s+)?([A-Za-z_]\w*)=([\s\S]*)$/;
const VAR_RE = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g;

export interface ExpandedText {
  text: string;
  /** false = 有还原不了的变量或命令替换，text 是原文 */
  ok: boolean;
}

export function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || p === '~' || p.startsWith('~/');
}

/** 去掉结尾的斜杠与 /*，统一成目录写法 */
export function normalizeDir(p: string): string {
  if (p === '/' || p === '~') return p;
  return p.replace(/\/(\*)?$/, '').replace(/\/+$/, '');
}

/** 相对路径接到 base 后面并化简 . 与 ..；base 未知时返回 null */
export function resolveAgainst(base: string | null, p: string): string | null {
  if (isAbsolutePath(p)) return normalizeDir(p);
  if (base == null) return null;
  if (p === '~') return '~';
  const parts = base.split('/').filter(Boolean);
  for (const piece of p.split('/')) {
    if (piece === '' || piece === '.') continue;
    if (piece === '..') parts.pop();
    else parts.push(piece);
  }
  return '/' + parts.join('/');
}

export class ShellVars {
  private readonly values = new Map<string, string>();
  private cwd: string | null = null;

  private readonly parent: ShellVars | null;

  /** 外层作用域：bash -c "脚本" 里的脚本可以用到外面赋过的变量 */
  constructor(parent: ShellVars | null = null) {
    this.parent = parent;
  }

  private lookup(name: string): string | undefined {
    if (name === 'PWD' && this.cwd != null) return this.cwd;
    return this.values.get(name) ?? this.parent?.lookup(name);
  }

  /** 记下这一段里的赋值或目录切换（按出现顺序调用） */
  learn(seg: ShellSegment): void {
    const assign = ASSIGN_RE.exec(seg.raw);
    if (assign) {
      const value = this.valueOf(assign[2]);
      if (value != null) this.values.set(assign[1], value);
      return;
    }
    if (seg.command === 'cd' && seg.args.length > 0 && !seg.args[0].startsWith('-')) {
      const target = this.expandToken(seg.args[0]);
      if (target != null) this.cwd = resolveAgainst(this.currentDir(), target);
    }
  }

  /** 到这一段为止的当前目录（没见过 cd 时为 null） */
  currentDir(): string | null {
    return this.cwd ?? this.parent?.currentDir() ?? null;
  }

  /** 赋值右边的值：去掉引号、展开其中的变量；不是路径或还原不了时返回 null */
  private valueOf(raw: string): string | null {
    let v = raw.trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    // mktemp 建的是临时目录，默认在 /tmp 下
    if (/^\$\(\s*mktemp\b/.test(v)) return '/tmp/mktemp';
    // 含命令替换（$() 或反引号）：结果无法预先知道
    if (v === '' || /\$\(|`/.test(v)) return null;
    const expanded = this.expandToken(v);
    if (expanded == null) return null;
    const looksLikePath = isAbsolutePath(expanded) || expanded.startsWith('./') || expanded.includes('/');
    return looksLikePath ? expanded : null;
  }

  /** 展开一个写法里的 $VAR / ${VAR}；出现不认识的变量返回 null */
  expandToken(token: string): string | null {
    if (/\$\(|`/.test(token)) return null;
    let ok = true;
    const out = token.replace(VAR_RE, (_m, braced: string | undefined, plain: string | undefined) => {
      const value = this.lookup(braced ?? plain ?? '');
      if (value == null) {
        ok = false;
        return '';
      }
      return value;
    });
    return ok ? out : null;
  }

  /** 整段命令展开：有还原不了的内容时 ok 为 false */
  expandText(raw: string): ExpandedText {
    if (/\$\(|`/.test(raw)) return { text: raw, ok: false };
    let ok = true;
    const text = raw.replace(VAR_RE, (_m, braced: string | undefined, plain: string | undefined) => {
      const value = this.lookup(braced ?? plain ?? '');
      if (value == null) {
        ok = false;
        return _m;
      }
      return value;
    });
    return { text, ok };
  }

  /** 用在展开结果里的变量名与值，写进判定依据 */
  describe(): string[] {
    return [...this.values].map(([k, v]) => `${k}=${v}`);
  }

  /** 赋过的值里是绝对路径的 */
  assignedPaths(): string[] {
    return [...this.values.values()].filter(v => v.startsWith('/'));
  }
}

/** 去掉引号里的内容：grep、echo 的参数里出现 rm -rf 不算执行了删除 */
export function stripQuoted(raw: string): string {
  return raw.replace(/"[^"]*"|'[^']*'/g, '""');
}

/** 去掉 here-document 的正文（cat > x.sh <<'EOF' … EOF）：那是写进文件的内容，不是在执行的命令 */
export function stripHeredocs(command: string): string {
  return command.replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2(?=\s*(?:$|[;\n)&]))/gm, '');
}

/** bash -c "脚本"（含 setsid / nohup / env 这类前缀）里的脚本文本；不是这种写法返回 null */
export function scriptOf(seg: ShellSegment): string | null {
  const m = /\b(?:bash|sh|zsh)\s+(?:-[A-Za-z]+\s+)*-([A-Za-z]*c[A-Za-z]*)\s+(['"])([\s\S]*)\2\s*$/.exec(seg.raw);
  return m ? m[3] : null;
}
