// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// the CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT OF MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Score 评测数据导出 IT（issue #116：数据用于自循环演进 RSI）：域服务
// buildScoreExport（三层结构：分数层/匹配关系层/溯源层 + 缺卡容错）与
// solo run 端点 GET 全链路（scope 解析 → 组装 → attachment）。独立 sid
// （ses_scoreexp_*）+ tmp SCORING_* 目录隔离（不读不写真实用户目录）。

import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import { buildScoreExport, SCORE_EXPORT_SCHEMA, SCORECARD_SCHEMA, SCORER_VERSION, BUILTIN_DIMENSIONS } from '@/lib/scoring';
import { VERSION as INSIGHT_VERSION } from '@/lib/version';
import { GET as scoreExportGET } from '@/app/api/observe/run/[runId]/score-export/route';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'score-export-it-'));
process.env.SCORING_DATA_DIR = path.join(TMP, 'scorecards');
process.env.SCORING_BASELINE_DIR = path.join(TMP, 'baselines');
process.env.SCORING_PROFILE_DIR = path.join(TMP, 'profiles');
process.env.SCORING_USER_DEF_DIR = path.join(TMP, 'user-defs');

const prisma = new PrismaClient();

async function seedSession(sid: string, calls: Array<{ args: string; state?: string; error?: string }>) {
  const s = await prisma.session.create({ data: { taskId: sid, framework: 'opencode' } });
  if (calls.length === 0) return s;
  const t = await prisma.turn.create({
    data: { sessionId: s.id, turnIndex: 0, role: 'assistant', totalTokens: 100 },
  });
  await prisma.toolCall.createMany({
    data: calls.map((c, i) => ({
      turnId: t.id,
      toolCallId: `${sid}-c${i}`,
      toolName: 'Bash',
      argsJson: c.args,
      state: c.state ?? 'ok',
      errorMessage: c.error ?? null,
    })),
  });
  return s;
}

afterAll(async () => {
  await prisma.$disconnect();
  fs.rmSync(TMP, { recursive: true, force: true });
});

describe('Score 评测数据导出（issue #116，RSI 演进语料）', () => {
  it('buildScoreExport：信封 + 这一个 run 的评分卡 + 维度定义快照', async () => {
    const a = await seedSession('ses_scoreexp_a', [
      { args: '{"cmd":"ls"}' },
      { args: '{"cmd":"pwd"}' },
      { args: '{"cmd":"date"}' },
    ]);
    try {
      const file = await buildScoreExport({ runId: 'solo:ses_scoreexp_a', name: null, kind: 'solo' }, prisma);

      // 溯源层：信封 + 版本单一源（insight/scorer/评分卡 schema）
      expect(file.schema).toBe(SCORE_EXPORT_SCHEMA);
      expect(file.schema).toBe('insight-score-export@2');
      expect(file.version).toBe(2);
      expect(new Date(file.generatedAt).toString()).not.toBe('Invalid Date');
      expect(file.source.insightVersion).toBe(INSIGHT_VERSION);
      expect(file.source.scorerVersion).toBe(SCORER_VERSION);
      expect(file.source.scorecardSchema).toBe(SCORECARD_SCHEMA);

      // 分数层：这个 run 的卡（页面同款派生形态）原样内嵌
      expect(file.scorecardError).toBeUndefined();
      expect(file.scorecard!.schemaVersion).toBe(SCORECARD_SCHEMA);
      expect(file.scorecard!.subject).toEqual({ kind: 'run', id: 'solo:ses_scoreexp_a' });
      expect(file.scorecard!.dimensions.length).toBe(6);
      expect(file.run).toEqual({ runId: 'solo:ses_scoreexp_a', name: null, kind: 'solo', sessionCount: 1 });

      // 匹配关系层：生效口径的维度定义快照（维度↔子项↔权重↔聚合策略，可整体序列化）
      expect(file.dimensions).toEqual(BUILTIN_DIMENSIONS);
      expect(file.dimensions.every(d => d.items.length > 0)).toBe(true);
      expect(JSON.parse(JSON.stringify(file.dimensions))).toEqual(file.dimensions);

      // 证据可回溯：轮次序号是数字或缺省，来源会话在 member 上
      const evidences = file.scorecard!.dimensions.flatMap(d => d.items.flatMap(i => i.evidence ?? []));
      expect(evidences.every(e => e.turnIndex === null || typeof e.turnIndex === 'number')).toBe(true);
    } finally {
      await prisma.session.delete({ where: { id: a.id } }).catch(() => {});
    }
  });

  it('solo run 端点：GET → 200 + JSON attachment + 这一个 run 的卡', async () => {
    const b = await seedSession('ses_scoreexp_b', [
      { args: '{"cmd":"git status"}' },
      { args: '{"cmd":"make test"}' },
    ]);
    try {
      const res = await scoreExportGET(
        new NextRequest('http://localhost/api/observe/run/solo:ses_scoreexp_b/score-export'),
        { params: Promise.resolve({ runId: 'solo:ses_scoreexp_b' }) },
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(res.headers.get('content-disposition')).toContain('session_ses_scoreexp_b_score.json');
      const file = await res.json();
      expect(file.schema).toBe('insight-score-export@2');
      expect(file.run).toEqual({ runId: 'solo:ses_scoreexp_b', name: null, kind: 'solo', sessionCount: 1 });
      expect(file.scorecard.subject).toEqual({ kind: 'run', id: 'solo:ses_scoreexp_b' });
      expect(file.scorecard.dimensions).toHaveLength(6);
    } finally {
      await prisma.session.delete({ where: { id: b.id } }).catch(() => {});
    }
  });

  it('solo run 双行消歧：?framework 透传——导出的卡与实际看的行同源（meta.framework 对齐）', async () => {
    // 同 taskId 双行：原生 opencode + 捕获 opencode-proxy，各一条 assistant turn 带不同 model
    const taskId = 'ses_scoreexp_dual';
    const native = await prisma.session.create({ data: { taskId, framework: 'opencode' } });
    const proxy = await prisma.session.create({ data: { taskId, framework: 'opencode-proxy' } });
    await prisma.turn.create({ data: { sessionId: native.id, turnIndex: 0, role: 'assistant', totalTokens: 100, model: 'native-model' } });
    await prisma.turn.create({ data: { sessionId: proxy.id, turnIndex: 0, role: 'assistant', totalTokens: 200, model: 'proxy-model' } });
    try {
      // 服务层：framework 透传给派生读取 → 出生捕获行的卡
      const file = await buildScoreExport(
        { runId: `solo:${taskId}`, name: null, kind: 'solo' },
        prisma,
        { framework: 'opencode-proxy' },
      );
      expect(file.scorecard!.meta!.framework).toBe('opencode-proxy');
      expect(file.scorecard!.context!.models).toContain('proxy-model');
      expect(file.scorecard!.context!.models).not.toContain('native-model');

      // 端点：GET ?framework=opencode-proxy 同款（不传则回落原生行）
      const res = await scoreExportGET(
        new NextRequest(`http://localhost/api/observe/run/solo:${taskId}/score-export?framework=opencode-proxy`),
        { params: Promise.resolve({ runId: `solo:${taskId}` }) },
      );
      expect(res.status).toBe(200);
      const routed = await res.json();
      expect(routed.scorecard.meta.framework).toBe('opencode-proxy');
      expect(routed.scorecard.context.models).toContain('proxy-model');
      expect(routed.scorecard.context.models).not.toContain('native-model');
    } finally {
      await prisma.session.deleteMany({ where: { taskId } }).catch(() => {});
    }
  });

  it('run 不存在：404（run-not-found）', async () => {
    const res = await scoreExportGET(
      new NextRequest('http://localhost/api/observe/run/no-such-run/score-export'),
      { params: Promise.resolve({ runId: 'no-such-run' }) },
    );
    expect(res.status).toBe(404);
    expect((await res.json()).reason).toBe('run-not-found');
  });
});
