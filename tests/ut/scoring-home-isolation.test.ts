// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

// 评分数据根的隔离回归锁：评分卡、基线、评审日志、用户自定义维度这些运行时产物
// 都落在 CONTEXT_INSIGHT_HOME 下，与 run 清单同一个根。之前它们硬编码在
// ~/.context-insight，e2e 的隔离 home 对评分数据不生效——每次跑 e2e 都往开发者的
// 真实目录里写卡。

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ENV_KEYS = ['CONTEXT_INSIGHT_HOME', 'SCORING_DATA_DIR', 'SCORING_USER_DEF_DIR', 'SCORING_ADJUDICATION_DIR'] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; }
  vi.resetModules();
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]!;
  }
});

describe('评分数据根跟 CONTEXT_INSIGHT_HOME 走', () => {
  it('不设 SCORING_DATA_DIR 时，会话卡与 run 卡都落在隔离 home 的 scorecards/ 下，不碰 ~/.context-insight', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-scoring-home-'));
    process.env.CONTEXT_INSIGHT_HOME = home;
    delete process.env.SCORING_DATA_DIR;
    const { scorecardStore } = await import('@/lib/scoring/core/store');
    const { SCORECARD_SCHEMA } = await import('@/lib/scoring/core/types');
    const base = {
      schemaVersion: SCORECARD_SCHEMA, taskType: 'unknown', computedAt: '2026-12-02T00:00:00.000Z', status: 'completed' as const,
      framework: { totalScore: 1, veto: null, coverage: 1, weightsUsed: {}, profile: null }, dimensions: [],
    };
    const store = scorecardStore();
    await store.put({ ...base, subject: { kind: 'session', id: 'row-1' } } as never);
    await store.put({ ...base, subject: { kind: 'run', id: 'run-1' } } as never);

    expect(fs.existsSync(path.join(home, 'scorecards', 'row-1.json'))).toBe(true);
    expect(fs.existsSync(path.join(home, 'scorecards', 'runs', 'run-1.json'))).toBe(true);
    // 真实用户目录里没有这两个文件
    const real = path.join(os.homedir(), '.context-insight', 'scorecards');
    expect(fs.existsSync(path.join(real, 'row-1.json'))).toBe(false);
    expect(fs.existsSync(path.join(real, 'runs', 'run-1.json'))).toBe(false);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('SCORING_DATA_DIR 仍可单独覆盖评分卡目录', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-scoring-dir-'));
    delete process.env.CONTEXT_INSIGHT_HOME;
    process.env.SCORING_DATA_DIR = dir;
    const { scorecardStore } = await import('@/lib/scoring/core/store');
    const { SCORECARD_SCHEMA } = await import('@/lib/scoring/core/types');
    await scorecardStore().put({
      schemaVersion: SCORECARD_SCHEMA, subject: { kind: 'session', id: 'row-2' }, taskType: 'unknown',
      computedAt: '2026-12-02T00:00:00.000Z', status: 'completed',
      framework: { totalScore: 1, veto: null, coverage: 1, weightsUsed: {}, profile: null }, dimensions: [],
    } as never);
    expect(fs.existsSync(path.join(dir, 'row-2.json'))).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
