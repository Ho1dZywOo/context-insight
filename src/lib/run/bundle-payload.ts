// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// bundle 会话载荷识别：sessions/ 目录布局 → 会话正文文件 → 源类型（sourceType）。
//
// 布局沿用 lake 双记录约定（sessionFolderOf/parseSessionFolder 语义）：一个会话
// 一个目录 <sid>.native/（容错无后缀目录），目录内 <sid>.<ext> 是该会话的正文。
// 载荷格式不限 jsonl——按文件形态分两族，每族几种落盘形态：
//   - jsonl 族：<sid>.jsonl | .jsonl.gz | .jsonl.7z（claude/codex/dsh 原生记录）
//   - sqlite 族：<sid>.db | .sqlite | .sqlite3（opencode 单会话切片库、
//     context-insight 导出件等单会话 SQLite）
//
// 源类型不在这里写死：每族只给一个缺省声明（jsonl → claude-jsonl 布局，
// sqlite → opencode-db），再经 registry.resolveSource 按文件内容纠偏——族内
// 兄弟源认领优先（如 context_session_*.db 落到 context-insight 容器源、
// rollout-*.jsonl 落到 codex），全都认不出才信任缺省值。bundle 导入由此与
// 单会话导入共用同一格式轴单点：新源接入只需在 registry 注册适配器，
// 本模块不感知具体框架。

import fs from 'node:fs';
import path from 'node:path';
import { resolveSource, getSource } from '@/lib/ingest/adapters/registry';

/** 会话目录后缀（lake 双记录布局的捕获位标记） */
const NATIVE_SUFFIX = '.native';

export type BundlePayloadFormat = 'jsonl' | 'sqlite';

/** 同一族的落盘形态，声明序 = 同目录多形态并存时的选取优先级 */
const PAYLOAD_EXTENSIONS: Readonly<Record<BundlePayloadFormat, readonly string[]>> = {
  jsonl: ['.jsonl', '.jsonl.gz', '.jsonl.7z'],
  sqlite: ['.db', '.sqlite', '.sqlite3'],
};

/** 族缺省源类型：只作 resolveSource 的声明值，不是最终判定 */
const DEFAULT_SOURCE_TYPE: Readonly<Record<BundlePayloadFormat, string>> = {
  jsonl: 'claude-jsonl',
  sqlite: 'opencode-db',
};

/** 会话目录内的可导入正文文件（已定位、未定源类型） */
export interface BundlePayloadFile {
  path: string;
  format: BundlePayloadFormat;
}

/** 会话正文 + 解析它所需的源类型（importSession 的 sourceType 实参） */
export interface BundleSessionPayload extends BundlePayloadFile {
  sourceType: string;
  /** 生效导入身份（与 manifest sessionId 对齐）：<sid> 同名文件 = 目录派生 sid；
   *  容错认领的非 sid 命名件从件名解析（context_session_<taskId>.db → taskId） */
  sid: string;
}

export interface BundleSessionEntry {
  sid: string;
  dir: string;
  /** null = 目录里没有可导入的正文文件 */
  payload: BundleSessionPayload | null;
}

function payloadFormatOf(fileName: string): BundlePayloadFormat | null {
  const lower = fileName.toLowerCase();
  for (const format of Object.keys(PAYLOAD_EXTENSIONS) as BundlePayloadFormat[]) {
    if (PAYLOAD_EXTENSIONS[format].some(ext => lower.endsWith(ext))) return format;
  }
  return null;
}

/** sessions/ 下的目录名 → sid（<sid>.native/ 去后缀；无后缀目录整名即 sid） */
export function sessionDirToSid(dirName: string): string {
  return dirName.endsWith(NATIVE_SUFFIX) ? dirName.slice(0, -NATIVE_SUFFIX.length) : dirName;
}

/**
 * 定位会话目录内的正文文件。优先 <sid>.<ext>（lake 布局约定，文件名即会话
 * 身份）；目录内没有同名文件时，容错认领唯一一个可识别形态的文件——导出件
 * 按自身规范命名（context_session_<taskId>.db）而非按 sid 命名的场景。
 * 多个候选且无同名文件 = 身份不明，不认领。只认文件不认子目录——同后缀的
 * 子目录（如 <sid>.db/）会被认领成载荷并在导入时按目录 open 失败。
 */
export function findSessionPayload(dir: string, sid: string): BundlePayloadFile | null {
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const fileNames = new Set<string>();
  for (const dirent of dirents) {
    if (dirent.isFile()) fileNames.add(dirent.name);
  }
  for (const format of Object.keys(PAYLOAD_EXTENSIONS) as BundlePayloadFormat[]) {
    for (const ext of PAYLOAD_EXTENSIONS[format]) {
      const name = `${sid}${ext}`;
      if (fileNames.has(name)) return { path: path.join(dir, name), format };
    }
  }
  const candidates = [...fileNames]
    .filter(name => payloadFormatOf(name) !== null)
    .sort();
  if (candidates.length !== 1) return null;
  const name = candidates[0];
  return { path: path.join(dir, name), format: payloadFormatOf(name)! };
}

/**
 * 正文文件 → 源类型：族缺省声明 + registry 内容纠偏（格式轴单点）。
 * 探测本身异常（不可读/损坏文件）时回落缺省声明，交给适配器给出具体报错。
 */
export function resolvePayloadSource(file: BundlePayloadFile): string {
  const declared = DEFAULT_SOURCE_TYPE[file.format];
  try {
    return resolveSource(declared, file.path).sourceType;
  } catch {
    return declared;
  }
}

export function resolveSessionPayload(dir: string, sid: string): BundleSessionPayload | null {
  const file = findSessionPayload(dir, sid);
  if (!file) return null;
  const sourceType = resolvePayloadSource(file);
  return { ...file, sourceType, sid: effectiveSessionId(file, sid, sourceType) };
}

/** 生效导入身份：<sid>.<ext> 同名文件沿用目录派生 sid；容错认领的非 sid 命名
 *  件（context_session_<taskId>.db 等）身份来自件名——目录名只定位不冒充会话
 *  id。源没有命名推导能力（deriveSessionId）时回落目录派生 sid。 */
function effectiveSessionId(file: BundlePayloadFile, sid: string, sourceType: string): string {
  const base = path.basename(file.path);
  for (const exts of Object.values(PAYLOAD_EXTENSIONS)) {
    for (const ext of exts) {
      if (base === `${sid}${ext}`) return sid;
    }
  }
  return getSource(sourceType)?.deriveSessionId?.(file.path) ?? sid;
}

/** 枚举 sessions/ 下的会话目录（只认目录，文件忽略），按 sid 排序保证导入序稳定 */
export function enumerateBundleSessions(sessionsDir: string): BundleSessionEntry[] {
  const entries: BundleSessionEntry[] = [];
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return entries;
  }
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    const dir = path.join(sessionsDir, dirent.name);
    const dirSid = sessionDirToSid(dirent.name);
    if (dirSid.length === 0) continue;
    const payload = resolveSessionPayload(dir, dirSid);
    // 生效身份 = 载荷 sid（<sid> 命名时等于目录派生值；非 sid 命名件取自件
    // 名），无载荷回落目录派生值——missingFile 定位仍按目录名。
    entries.push({ sid: payload?.sid ?? dirSid, dir, payload });
  }
  return entries.sort((a, b) => a.sid.localeCompare(b.sid));
}
