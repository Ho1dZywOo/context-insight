// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 卡 LLM 调用的结果缓存：同一份材料、同一个模型、同一版提示词 → 同一份回答。
// 目的有两个：重复评审不重复花钱；同一节点在重算、跨次评审之间结论一致（缓存命中的
// 采样不可能翻转）。缓存键 = sha256(模型 + 提示词版本 + system + user)，正文里自然
// 含 run / 节点 / 尝试的全部材料，材料变了一点就是另一个键。

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { insightDataHome } from '@/lib/ingest/import-paths';
import type { JudgeCallMeta, LlmClient } from '../core/assembler/types';

const CACHE_DIR_NAME = 'llm-cache';
const CACHE_VERSION = 1;

interface CacheEntry {
  version: number;
  model: string;
  content: string;
  promptTokens: number;
  completionTokens: number;
  savedAt: string;
}

export function llmCacheDir(): string {
  if (process.env.SCORING_DATA_DIR) return path.join(process.env.SCORING_DATA_DIR, CACHE_DIR_NAME);
  return path.join(insightDataHome(), 'scorecards', CACHE_DIR_NAME);
}

/** 材料指纹（模型 + 提示词版本 + 全部材料）；评分卡逐条候选的比对只认同指纹 */
export function materialFingerprint(model: string, promptVersion: string, system: string, user: string): string {
  return createHash('sha256').update(`${model}\n${promptVersion}\n${system}\n${user}`).digest('hex').slice(0, 16);
}

export class CachedLlmClient implements LlmClient {
  readonly model: string;
  hits = 0;
  misses = 0;

  constructor(
    private readonly inner: LlmClient,
    private readonly dir: string = llmCacheDir(),
    private readonly promptVersion: string = '',
  ) {
    this.model = inner.model;
  }

  /** 材料指纹：模型 + 提示词版本 + 全部材料，也是缓存文件名 */
  fingerprint(system: string, user: string): string {
    return materialFingerprint(this.model, this.promptVersion, system, user);
  }

  private fileOf(system: string, user: string): string {
    return path.join(this.dir, `${this.fingerprint(system, user)}.json`);
  }

  async complete(system: string, user: string, meta?: JudgeCallMeta) {
    const file = this.fileOf(system, user);
    try {
      const entry = JSON.parse(readFileSync(file, 'utf8')) as Partial<CacheEntry>;
      if (entry.version === CACHE_VERSION && entry.model === this.model && typeof entry.content === 'string') {
        this.hits++;
        return { content: entry.content, promptTokens: entry.promptTokens ?? 0, completionTokens: entry.completionTokens ?? 0 };
      }
    } catch {
      // 没有缓存或读坏了：当作未命中
    }
    const r = await this.inner.complete(system, user, meta);
    this.misses++;
    try {
      mkdirSync(this.dir, { recursive: true });
      const entry: CacheEntry = { ...r, version: CACHE_VERSION, model: this.model, savedAt: new Date().toISOString() };
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(entry));
      renameSync(tmp, file);
    } catch {
      // 缓存写不进去不影响评审
    }
    return r;
  }
}
