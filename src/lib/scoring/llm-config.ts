// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0.
// Please refer to the License for details on how to use this software in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root directory of the software repository for the full text of the License.

// 评审模型配置的查找（给不经过浏览器的调用方用：命令行、opsbot 这类外部程序）。
// 页面上的做法是浏览器每次请求自带模型配置，服务端不存密钥；命令行没有浏览器，
// 改为三处依次查找，每个字段各自取第一个有值的地方：
//   命令行参数 > 环境变量 > 数据目录下的 llm.json
// 密钥只在进程内存里用，不写进评分卡，也不写进报告。

import fs from 'node:fs';
import path from 'node:path';
import type { AIProviderConfig } from '@/lib/ai/analyzer';
import { insightDataHome } from '@/lib/ingest/import-paths';

/** 数据目录下的配置文件名：{ "baseUrl": "...", "apiKey": "...", "model": "..." } */
export const LLM_CONFIG_FILE = 'llm.json';

export const LLM_CONFIG_ENV = {
  baseUrl: 'CONTEXT_INSIGHT_LLM_BASE_URL',
  apiKey: 'CONTEXT_INSIGHT_LLM_API_KEY',
  model: 'CONTEXT_INSIGHT_LLM_MODEL',
} as const;

type Field = keyof AIProviderConfig;

/** 命令行参数 / 环境变量里可能给出的配置（没给的字段不出现） */
export type LlmConfigValues = Partial<Record<Field, string>>;

export interface LlmConfigSource {
  /** 命令行参数 */
  args?: LlmConfigValues;
  /** 环境变量；缺省读当前进程 */
  env?: NodeJS.ProcessEnv;
  /** 配置文件路径；undefined = 数据目录下的 llm.json，null = 不读文件 */
  file?: string | null;
}

export type LlmConfigResult =
  | { ok: true; provider: AIProviderConfig }
  | { ok: false; missing: Field[] }
  | { ok: false; error: string };

export function llmConfigFilePath(home: string = insightDataHome()): string {
  return path.join(home, LLM_CONFIG_FILE);
}

function readConfigFile(file: string): LlmConfigValues | { error: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { error: `${file} 不是合法的 JSON：${e instanceof Error ? e.message : String(e)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: `${file} 的内容应该是一个对象（{ "baseUrl", "apiKey", "model" }）` };
  }
  const obj = parsed as Record<string, unknown>;
  const out: LlmConfigValues = {};
  for (const field of ['baseUrl', 'apiKey', 'model'] as Field[]) {
    const v = obj[field];
    if (typeof v === 'string' && v.trim()) out[field] = v.trim();
    else if (v !== undefined && v !== null && v !== '') {
      return { error: `${file} 里的 ${field} 应该是非空字符串` };
    }
  }
  return out;
}

/** 按命令行参数 > 环境变量 > 配置文件取评审模型配置；缺字段时列出缺的是哪几个 */
export function resolveLlmProvider(source: LlmConfigSource = {}): LlmConfigResult {
  const env = source.env ?? process.env;
  let fromFile: LlmConfigValues = {};
  if (source.file !== null) {
    const file = source.file ?? llmConfigFilePath();
    const read = readConfigFile(file);
    if ('error' in read) return { ok: false, error: read.error };
    fromFile = read;
  }
  const pick = (field: Field): string | undefined => {
    const v = source.args?.[field] ?? env[LLM_CONFIG_ENV[field]] ?? fromFile[field];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const provider = { baseUrl: pick('baseUrl'), apiKey: pick('apiKey'), model: pick('model') };
  const missing = (Object.keys(provider) as Field[]).filter(f => !provider[f]);
  return missing.length ? { ok: false, missing } : { ok: true, provider: provider as AIProviderConfig };
}
