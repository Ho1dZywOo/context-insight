// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// bundle 导入端到端 IT（完整数据流：bundle 目录 → job 编排 → importSession
// 管线 → test.db 断言 → run-store 落盘断言）：
// - meta 的 insight-export framework 声明回原生行（opencode），无 meta 走
//   claude-jsonl 缺省（claude-code）
// - 未引用会话目录照样导入（用户决策 #2：导入即全量）
// - 重跑幂等（(taskId, framework) 唯一索引 → existing 计数）
// fixture：tests/ut/data/run/mini-bundle/（3 引用会话 + 1 未引用 + 回滚 + 子图；
// ses_mini_a.native/subagents/＝bundle 会话目录布局的子代理样本）

import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { PrismaClient } from '@prisma/client';
import { parseManifest, buildIndex } from '@/lib/run/reader';
import {
  runImportJob,
  validateBundleDir,
  orderSessionsByManifest,
  type ImportJobState,
} from '@/lib/run/import-service';
import { enumerateBundleSessions, resolveSessionPayload } from '@/lib/run/bundle-payload';
import { materializeV1Fixture } from '../helpers/materialize-v1-fixture';
import { exportSession } from '@/lib/ingest/export-service';
import { readRun } from '@/lib/run/run-store';
import { resolveSessionIsolation, deleteOwnedSessionRows } from '@/lib/run/session-scope';
import { listSubagentSessions } from '@/lib/ingest/adapters/claude-jsonl';

const BUNDLE = path.resolve(__dirname, './data/run/mini-bundle');
const prisma = new PrismaClient();
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-run-import-'));
const MINI_SIDS = ['ses_mini_a', 'ses_mini_b', 'ses_mini_c', 'ses_mini_unref'];

// 结构校验权威：临时构造的 bundle 也要带 workflow.schema.json（与真实导出件同源）
const SCHEMA_TEXT = fs.readFileSync(path.resolve(__dirname, './data/run/workflow-bundle.v1.schema.json'), 'utf-8');

function writeBundleSchema(dir: string): void {
  fs.writeFileSync(path.join(dir, 'workflow.schema.json'), SCHEMA_TEXT, 'utf-8');
}

function freshState(runId: string, dirPath: string): ImportJobState {
  return {
    jobId: 'test-job',
    dirPath,
    runId,
    step: 'validate',
    total: 0,
    imported: 0,
    existing: 0,
    missingFile: 0,
    failed: 0,
    currentSid: null,
    error: null,
    warnings: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
}

afterAll(async () => {
  try {
    await prisma.session.deleteMany({ where: { taskId: { in: MINI_SIDS } } });
  } catch { /* ignore */ }
  await prisma.$disconnect();
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

describe('validateBundleDir：入口校验', () => {
  it('合法 mini-bundle：manifest 解析 + sessions 目录定位', () => {
    const v = validateBundleDir(BUNDLE);
    expect(v.ok).toBe(true);
    expect(v.manifest?.id).toBe('minidemo01');
    expect(v.manifestFile).toBe('workflow.json');
    expect(v.sessionsDir).toBe(path.join(BUNDLE, 'sessions'));
  });

  it('目录不存在 → 404；缺 workflow.json → 400', () => {
    expect(validateBundleDir('/nonexistent/bundle')).toMatchObject({ ok: false, status: 404 });
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-empty-bundle-'));
    try {
      expect(validateBundleDir(empty)).toMatchObject({ ok: false, status: 400, reason: 'bundle-manifest-missing' });
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it('关系端点悬空 → 400（buildIndex 双闸，不进 job）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-bad-bundle-'));
    try {
      fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'workflow.json'),
        JSON.stringify({
          schema: 'workflow-bundle', version: 1, id: 'badbundle', kind: 'workflow', name: 'bad',
          startedAt: null, finishedAt: null,
          data: {
            exportDataComplete: true,
            members: [{ id: 'M1', kind: 'process', name: 'x', startedAt: null, finishedAt: null }],
            relations: [{ from: 'M1', to: 'GHOST', annotation: { type: 'depends_on' } }],
          },
        }),
      );
      writeBundleSchema(dir);
      expect(validateBundleDir(dir)).toMatchObject({ ok: false, status: 400, reason: 'bundle-manifest-invalid' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('id 不能作为 run 目录名（含 / 或 ..）→ 400 入口拒绝，不进 job', () => {
    for (const badId of ['a/b', '../escape', 'x..y']) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-badid-bundle-'));
      try {
        fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'workflow.json'),
          JSON.stringify({
            schema: 'workflow-bundle', version: 1, id: badId, kind: 'workflow', name: 'bad-id',
            startedAt: null, finishedAt: null,
            data: { exportDataComplete: true, members: [], relations: [] },
          }),
        );
        writeBundleSchema(dir);
        expect(validateBundleDir(dir)).toMatchObject({ ok: false, status: 400, reason: 'bundle-invalid-run-id' });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('manifest.json 别名同样被识别（与 browse 共用 MANIFEST_FILENAMES 双文件名）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-manifest-alias-'));
    try {
      fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          schema: 'workflow-bundle', version: 1, id: 'alias01', kind: 'workflow', name: 'alias',
          startedAt: null, finishedAt: null,
          data: { exportDataComplete: true, members: [], relations: [] },
        }),
      );
      writeBundleSchema(dir);
      const v = validateBundleDir(dir);
      expect(v.ok).toBe(true);
      expect(v.manifestFile).toBe('manifest.json');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('会话枚举与排序（lake 双记录布局）', () => {
  it('枚举 <sid>.native 目录并按 sid 定位 jsonl 载荷（jsonl 族 → claude-jsonl 布局）', () => {
    const entries = enumerateBundleSessions(path.join(BUNDLE, 'sessions'));
    expect(entries.map(e => e.sid).sort()).toEqual([...MINI_SIDS].sort());
    expect(entries.find(e => e.sid === 'ses_mini_a')!.payload).toEqual({
      path: path.join(BUNDLE, 'sessions/ses_mini_a.native/ses_mini_a.jsonl'),
      format: 'jsonl',
      sourceType: 'claude-jsonl',
      sid: 'ses_mini_a',
    });
  });

  it('manifest 引用优先 + 未引用殿后 + 包内缺失清单', () => {
    const entries = enumerateBundleSessions(path.join(BUNDLE, 'sessions'));
    const manifest = parseManifest(
      JSON.parse(fs.readFileSync(path.join(BUNDLE, 'workflow.json'), 'utf-8')),
    );
    // 造一个"manifest 引用但包内没有"的 sid：改内存对象后重建真实索引
    const ghostManifest = JSON.parse(JSON.stringify(manifest));
    (ghostManifest.data.members[0] as Record<string, unknown>).sessionId = 'ses_ghost';
    const { ordered, unreferenced, missingOnDisk } = orderSessionsByManifest(entries, buildIndex(ghostManifest));
    expect(ordered.map(e => e.sid)).toEqual(['ses_mini_a', 'ses_mini_b', 'ses_mini_c', 'ses_mini_unref']);
    expect(unreferenced.map(e => e.sid)).toEqual(['ses_mini_unref']);
    expect(missingOnDisk).toEqual(['ses_ghost']);
  });
});

describe('runImportJob：全量导入端到端（test.db）', () => {
  it('首轮：4 会话全导入，framework 按 meta 声明回原生行，import.json 汇总', async () => {
    const manifest = parseManifest(
      JSON.parse(fs.readFileSync(path.join(BUNDLE, 'workflow.json'), 'utf-8')),
    );
    const state = freshState(manifest.id, BUNDLE);
    await runImportJob(state, BUNDLE, manifest, { prisma, root: TMP_ROOT });

    expect(state.step).toBe('done');
    expect(state.total).toBe(4);
    expect(state.imported).toBe(4);
    expect(state.failed).toBe(0);
    // 未引用目录照样导入 → 警告透传
    expect(state.warnings.some(w => w.includes('ses_mini_unref'))).toBe(true);

    const rows = await prisma.session.findMany({
      where: { taskId: { in: MINI_SIDS } },
      select: { taskId: true, framework: true, turns: { select: { id: true } } },
    });
    expect(rows).toHaveLength(4);
    const fw = Object.fromEntries(rows.map(r => [r.taskId, r.framework]));
    // meta（insight-export）声明 opencode → 原生行；无 meta → claude-jsonl 缺省
    expect(fw.ses_mini_a).toBe('opencode');
    expect(fw.ses_mini_c).toBe('opencode');
    expect(fw.ses_mini_b).toBe('claude-code');
    expect(fw.ses_mini_unref).toBe('claude-code');
    // 管线完整走通：simple-session.jsonl 1 问 1 答至少 1 turn
    expect(rows.every(r => r.turns.length >= 1)).toBe(true);

    // run-store 落盘：manifest + import.json
    const stored = readRun(manifest.id, TMP_ROOT)!;
    expect(stored).not.toBeNull();
    expect(stored.meta?.data.sessions).toMatchObject({ total: 4, imported: 4, failed: 0 });
    expect(stored.index.relations).toHaveLength(7);
  });

  it('重跑：幂等（imported=0 / existing=4），meta 覆盖更新', async () => {
    const manifest = parseManifest(
      JSON.parse(fs.readFileSync(path.join(BUNDLE, 'workflow.json'), 'utf-8')),
    );
    const state = freshState(manifest.id, BUNDLE);
    await runImportJob(state, BUNDLE, manifest, { prisma, root: TMP_ROOT });

    expect(state.step).toBe('done');
    expect(state.imported).toBe(0);
    expect(state.existing).toBe(4);
    const rows = await prisma.session.findMany({ where: { taskId: { in: MINI_SIDS } } });
    expect(rows).toHaveLength(4); // 不重复入库
    const stored = readRun(manifest.id, TMP_ROOT)!;
    expect(stored.meta?.data.sessions).toMatchObject({ total: 4, imported: 0, existing: 4 });
  });

  it('会话目录存在但无正文文件：missingFile 计数 + sid 收进 warnings（可定位缺正文会话）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-missingfile-bundle-'));
    try {
      fs.mkdirSync(path.join(dir, 'sessions', 'ses_empty.native'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'workflow.json'),
        JSON.stringify({
          schema: 'workflow-bundle', version: 1, id: 'missingfile01', kind: 'workflow', name: 'missing-file',
          data: {
            exportDataComplete: false,
            members: [
              {
                id: 'S_EMPTY', kind: 'session', name: '空目录会话',
                startedAt: null, finishedAt: null,
                sessionId: 'ses_empty', location: 'sessions/ses_empty.native',
                annotation: { graph: { role: 'execute', nodeId: 'n', generation: 0, attempt: 1 } },
              },
            ],
            relations: [],
          },
        }),
      );
      const manifest = parseManifest(
        JSON.parse(fs.readFileSync(path.join(dir, 'workflow.json'), 'utf-8')),
      );
      const state = freshState(manifest.id, dir);
      await runImportJob(state, dir, manifest, { prisma, root: TMP_ROOT });

      expect(state.step).toBe('done');
      expect(state.total).toBe(1);
      expect(state.missingFile).toBe(1);
      expect(state.imported).toBe(0);
      expect(state.failed).toBe(0);
      // 缺正文的 sid 必须可定位（对照 missingOnDisk 的 warning 行为）
      expect(state.warnings.some(w => w.includes('ses_empty') && w.includes('无可导入正文'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('owned 收编路径边界（sessions/ 前缀隔离，防误收编数据丢失）', () => {
  const BOUNDARY_SID = 'ses_boundary_a';
  const BOUNDARY_JSONL = [
    '{"type":"user","message":{"role":"user","content":"What is 2+2?"}}',
    '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"2+2 equals 4."}],"model":"claude-haiku-3-20250415","usage":{"input_tokens":10,"output_tokens":5}},"duration_ms":1000}',
    '{"type":"result","subtype":"success","result":"4","cost_usd":0.001,"duration_ms":2000}',
  ].join('\n');

  it('sessions-export/ 同 sid 前缀目录不得收编为 owned（旧 startsWith 前缀匹配会误收）', async () => {
    const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-boundary-bundle-'));
    const sessionDir = path.join(bundle, 'sessions', `${BOUNDARY_SID}.native`);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, `${BOUNDARY_SID}.jsonl`), BOUNDARY_JSONL);
    // sessions/ 旁的同名前缀目录：其内同 sid 会话与包内成员同 sid，但路径在包外
    fs.mkdirSync(path.join(bundle, 'sessions-export'), { recursive: true });
    fs.writeFileSync(
      path.join(bundle, 'workflow.json'),
      JSON.stringify({
        schema: 'workflow-bundle', version: 1, id: 'boundary01', kind: 'workflow', name: 'boundary',
        data: {
          exportDataComplete: false,
          members: [
            {
              id: 'S_BOUNDARY', kind: 'session', name: '边界会话',
              startedAt: null, finishedAt: null,
              sessionId: BOUNDARY_SID, location: `sessions/${BOUNDARY_SID}.native`,
              annotation: { graph: { role: 'execute', nodeId: 'n', generation: 0, attempt: 1 } },
            },
          ],
          relations: [],
        },
      }),
    );
    // 用户自有行：同 sid，framework 独立，sourcePath 落在 sessions-export/ 前缀目录
    const own = await prisma.session.create({
      data: {
        taskId: BOUNDARY_SID,
        framework: 'custom-fw',
        sourcePath: path.join(bundle, 'sessions-export', `${BOUNDARY_SID}.jsonl`),
      },
    });
    try {
      const manifest = parseManifest(
        JSON.parse(fs.readFileSync(path.join(bundle, 'workflow.json'), 'utf-8')),
      );
      const root = path.join(TMP_ROOT, 'boundary');
      const state = freshState(manifest.id, bundle);
      await runImportJob(state, bundle, manifest, { prisma, root });

      const owned = readRun(manifest.id, root)?.meta?.data.ownedSessions ?? [];
      // 包内 run 行进 owned（无 meta 声明 → claude-jsonl 缺省 framework）
      expect(owned.some(o => o.sid === BOUNDARY_SID && o.framework === 'claude-code')).toBe(true);
      // sessions-export/ 前缀目录的用户自有行不得收编（数据丢失防线）
      expect(owned.some(o => o.sid === BOUNDARY_SID && o.framework === 'custom-fw')).toBe(false);
    } finally {
      await prisma.session.delete({ where: { id: own.id } }).catch(() => {});
      await prisma.session.deleteMany({ where: { taskId: BOUNDARY_SID } }).catch(() => {});
      fs.rmSync(bundle, { recursive: true, force: true });
    }
  });
});

describe('Sessions 域隔离（ownedSessions sidecar，用户决策：run 会话不进 Sessions 视图）', () => {
  it('sidecar 登记 4 个 owned 行（(taskId, framework) 精确对），重导入覆盖写不丢失', () => {
    const stored = readRun('minidemo01', TMP_ROOT)!;
    const owned = stored.meta?.data.ownedSessions ?? [];
    expect(owned).toHaveLength(4);
    const bySid = Object.fromEntries(owned.map(o => [o.sid, o.framework]));
    expect(bySid.ses_mini_a).toBe('opencode');
    expect(bySid.ses_mini_b).toBe('claude-code');
    expect(bySid.ses_mini_c).toBe('opencode');
    expect(bySid.ses_mini_unref).toBe('claude-code');
  });

  it('排除集命中 owned 行；同 sid 用户自有行（sourcePath 包外）不受影响', async () => {
    // 用户自有行：同 sid、不同 framework（导入 run 前就存在的会话）
    const own = await prisma.session.create({
      data: { taskId: 'ses_mini_a', framework: 'custom-fw', sourcePath: '/home/user/own.jsonl' },
    });
    try {
      const isolation = await resolveSessionIsolation(prisma, TMP_ROOT);
      const excluded = isolation?.rowIds ?? [];
      const rows = await prisma.session.findMany({
        where: { taskId: { in: ['ses_mini_a', 'ses_mini_b', 'ses_mini_c', 'ses_mini_unref'] } },
        select: { id: true, taskId: true, framework: true },
      });
      expect(rows).toHaveLength(5); // 4 run 行 + 1 自有行
      const runOwnedIds = rows.filter(r => r.framework !== 'custom-fw').map(r => r.id);
      for (const id of runOwnedIds) expect(excluded).toContain(id);
      expect(excluded).not.toContain(own.id);
      expect(excluded).toHaveLength(4);
      // 隔离片段可直接并入 Session 查询（本用例库内 run 行 < 分片阈值，单片段）
      expect(isolation?.size).toBe(4);
      expect(await prisma.session.count({ where: isolation!.where })).toBe(await prisma.session.count() - 4);
    } finally {
      await prisma.session.delete({ where: { id: own.id } }).catch(() => {});
    }
  });

  it('run 删除级联：owned 行含子行清理，自有行保留', async () => {
    const own = await prisma.session.create({
      data: { taskId: 'ses_mini_a', framework: 'custom-fw', sourcePath: '/home/user/own.jsonl' },
    });
    try {
      const stored = readRun('minidemo01', TMP_ROOT)!;
      const owned = stored.meta!.data.ownedSessions!;
      expect(owned.length).toBe(4);
      const deleted = await deleteOwnedSessionRows(prisma, owned);
      expect(deleted).toBe(4);
      const remaining = await prisma.session.findMany({
        where: { taskId: { in: MINI_SIDS } },
        select: { taskId: true, framework: true },
      });
      expect(remaining).toEqual([{ taskId: 'ses_mini_a', framework: 'custom-fw' }]);
    } finally {
      await prisma.session.delete({ where: { id: own.id } }).catch(() => {});
    }
  });
});

describe('bundle 子代理发现（会话目录布局：subagents/ 与主 jsonl 同目录）', () => {
  const SUBFIX_SID = 'ses_subfix_a';
  const SUBFIX_SUB = 'ses_subfix_sub';
  const SUBFIX_MAIN_JSONL = [
    '{"type":"user","message":{"role":"user","content":"run the fix"}}',
    '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"dispatching reviewer"}],"model":"claude-haiku-3-20250415","usage":{"input_tokens":10,"output_tokens":5}},"duration_ms":1000}',
    '{"type":"result","subtype":"success","result":"ok","cost_usd":0.001,"duration_ms":2000}',
  ].join('\n');
  const SUBFIX_SUB_JSONL = [
    '{"type":"user","message":{"role":"user","content":"review the fix"}}',
    '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"fix reviewed"}],"model":"claude-haiku-3-20250415","usage":{"input_tokens":8,"output_tokens":3}},"duration_ms":500}',
  ].join('\n');

  it('首导即并入：isSubagent 打标 + 泳道连接键 + 会话聚合，子代理不另建会话行', async () => {
    // 前一 describe 的删除级联已清 mini 行：重导一轮重建（幂等）
    const manifest = parseManifest(
      JSON.parse(fs.readFileSync(path.join(BUNDLE, 'workflow.json'), 'utf-8')),
    );
    await runImportJob(freshState(manifest.id, BUNDLE), BUNDLE, manifest, { prisma, root: TMP_ROOT });

    const row = await prisma.session.findFirst({
      where: { taskId: 'ses_mini_a' },
      include: { turns: { select: { isSubagent: true, subagentSessionId: true, subagentName: true } } },
    });
    expect(row).not.toBeNull();
    const subTurns = row!.turns.filter(t => t.isSubagent);
    expect(subTurns.length).toBeGreaterThan(0);
    expect(subTurns.every(t => t.subagentSessionId === 'ses_mini_sub_a')).toBe(true);
    expect(subTurns.some(t => t.subagentName === '审查 mini bundle（子代理）')).toBe(true);
    expect(row!.totalSubagentCount).toBe(1);
    expect(row!.turns.some(t => !t.isSubagent)).toBe(true);
    expect(await prisma.session.count({ where: { taskId: 'ses_mini_sub_a' } })).toBe(0);
  });

  it('修复现场自愈：先导（无子代理）→ 补 subagents/ → 重导并入，主链轮不重不漏', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-subfix-bundle-'));
    const sessionDir = path.join(dir, 'sessions', `${SUBFIX_SID}.native`);
    const root = path.join(TMP_ROOT, 'subfix');
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(path.join(sessionDir, `${SUBFIX_SID}.jsonl`), SUBFIX_MAIN_JSONL);
      fs.writeFileSync(
        path.join(dir, 'workflow.json'),
        JSON.stringify({
          schema: 'workflow-bundle', version: 1, id: 'subfix01', kind: 'workflow', name: 'subfix',
          data: {
            exportDataComplete: true,
            members: [{
              id: 'S_SUBFIX', kind: 'session', name: '补导会话',
              startedAt: null, finishedAt: null,
              sessionId: SUBFIX_SID, location: `sessions/${SUBFIX_SID}.native`,
              annotation: { graph: { role: 'execute', nodeId: 'n', generation: 0, attempt: 1 } },
            }],
            relations: [],
          },
        }),
      );
      writeBundleSchema(dir);
      const manifest = parseManifest(
        JSON.parse(fs.readFileSync(path.join(dir, 'workflow.json'), 'utf-8')),
      );

      await runImportJob(freshState(manifest.id, dir), dir, manifest, { prisma, root });
      const first = await prisma.session.findFirst({
        where: { taskId: SUBFIX_SID },
        include: { turns: { select: { isSubagent: true } } },
      });
      expect(first!.turns.every(t => !t.isSubagent)).toBe(true);
      const mainTurnCount = first!.turns.length;

      const subDir = path.join(sessionDir, 'subagents');
      fs.mkdirSync(subDir);
      fs.writeFileSync(path.join(subDir, `${SUBFIX_SUB}.jsonl`), SUBFIX_SUB_JSONL);
      fs.writeFileSync(
        path.join(subDir, `${SUBFIX_SUB}.meta.json`),
        JSON.stringify({
          toolUseId: null,
          name: '复查修复（bundle 子代理）',
          agentType: null,
          x_cannbay: {
            schema: 'cc-subagent-meta',
            version: 1,
            data: {
              toolUseId: null,
              name: '复查修复（bundle 子代理）',
              agentType: null,
              subagentSessionId: SUBFIX_SUB,
            },
          },
        }),
      );

      await runImportJob(freshState(manifest.id, dir), dir, manifest, { prisma, root });
      const second = await prisma.session.findFirst({
        where: { taskId: SUBFIX_SID },
        include: { turns: { select: { isSubagent: true, subagentSessionId: true, subagentName: true } } },
      });
      const subTurns = second!.turns.filter(t => t.isSubagent);
      expect(subTurns.length).toBeGreaterThan(0);
      expect(subTurns.every(t => t.subagentSessionId === SUBFIX_SUB)).toBe(true);
      expect(second!.turns.length).toBe(mainTurnCount + subTurns.length);
      expect(second!.totalSubagentCount).toBe(1);
    } finally {
      await prisma.session.deleteMany({ where: { taskId: { in: [SUBFIX_SID, SUBFIX_SUB] } } }).catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('负向：与主 jsonl 同目录的 subagents 若是文件（非目录）不误吞', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-subagents-file-'));
    try {
      fs.writeFileSync(path.join(dir, 'main.jsonl'), '{}\n');
      fs.writeFileSync(path.join(dir, 'subagents'), 'stray file');
      expect(listSubagentSessions(path.join(dir, 'main.jsonl'), 'main')).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── sqlite 载荷：opencode 单会话切片库 / context-insight 导出件 ──────────────
// bundle 的会话正文不限于 jsonl（bundle-payload）：sessions/<sid>.native/<sid>.db
// 按内容识别为 opencode-db 走原生适配器；导出件按自身规范命名
// （context_session_<taskId>.db）时靠目录内唯一候选容错认领，并纠偏到
// context-insight 容器源。数据流：切片库 → 枚举识别 → importSession(opencode-db)
// → test.db 断言（framework / sourcePath / turns）→ owned 收编。
describe('sqlite 载荷（opencode 切片库 / context-insight 导出件）', () => {
  const SAMPLE_MAIN_SID = 'ses_2051a32a4ffevX0jGBWVDDEqCk';
  const OC_SID = 'ses_ocbundle01main';
  const GHOST_SID = 'ses_ocbundle01ghost';
  const SRC_DB = materializeV1Fixture('run-bundle', {
    replaceSid: { from: SAMPLE_MAIN_SID, to: OC_SID },
  });
  const SQLITE_ROOT = fs.mkdtempSync(path.join(TMP_ROOT, 'sqlite-payload-'));

  /** 从共享库切出单会话：schema 原样 + 带 session_id 列的表按会话过滤 */
  function sliceSession(srcDb: string, dstDb: string, sid: string): void {
    const src = new Database(srcDb, { readonly: true });
    const dst = new Database(dstDb);
    try {
      const tables = src.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL",
      ).all() as Array<{ name: string; sql: string }>;
      // 引用序：session → message → 其余（part 等经 session_id/message_id 外键指回）
      const ordered = [...tables].sort((a, b) => rank(a.name) - rank(b.name));
      dst.pragma('foreign_keys = OFF');
      dst.exec('BEGIN');
      for (const { sql } of ordered) dst.exec(sql);
      for (const { name } of ordered) {
        const cols = (src.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>).map(c => c.name);
        if (name === 'session') {
          const rows = src.prepare('SELECT * FROM session WHERE id = ?').all(sid);
          if (rows.length > 0) insertRows(dst, 'session', cols, rows);
        } else if (cols.includes('session_id')) {
          insertRows(dst, name, cols, src.prepare(`SELECT * FROM "${name}" WHERE session_id = ?`).all(sid));
        }
      }
      dst.exec('COMMIT');
    } finally {
      src.close();
      dst.close();
    }
  }

  const rank = (t: string) => (t === 'session' ? 0 : t === 'message' ? 1 : 2);

  function insertRows(db: Database.Database, table: string, cols: string[], rows: unknown[]): void {
    if (rows.length === 0) return;
    const stmt = db.prepare(
      `INSERT INTO "${table}" (${cols.map(c => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    );
    for (const row of rows) stmt.run(...cols.map(c => (row as Record<string, unknown>)[c]));
  }

  function writeManifest(dir: string, runId: string, members: unknown[]): void {
    fs.writeFileSync(
      path.join(dir, 'workflow.json'),
      JSON.stringify({
        schema: 'workflow-bundle', version: 1, id: runId, kind: 'workflow', name: runId,
        startedAt: null, finishedAt: null,
        data: { exportDataComplete: true, members, relations: [] },
      }),
    );
    writeBundleSchema(dir);
  }

  function sessionMember(id: string, sid: string): Record<string, unknown> {
    return {
      id, kind: 'session', name: id, startedAt: null, finishedAt: null,
      sessionId: sid, location: `sessions/${sid}.native`,
      nodeId: 'n1', generation: 0, attempt: 1, executionState: 'finished',
      annotation: { role: 'execute' },
    };
  }

  function putSlice(bundle: string, sid: string, srcSid: string = sid): string {
    const dir = path.join(bundle, 'sessions', `${sid}.native`);
    fs.mkdirSync(dir, { recursive: true });
    const dbPath = path.join(dir, `${sid}.db`);
    sliceSession(SRC_DB, dbPath, srcSid);
    return dbPath;
  }

  afterAll(async () => {
    // 本组用例经共享 prisma 落库（与文件内其它用例同一约定）：按 sid 清理，不残留到测试库
    await prisma.session.deleteMany({
      where: { taskId: { in: [OC_SID, 'ses_ocbundle01jsonl', GHOST_SID] } },
    }).catch(() => { /* ignore */ });
    fs.rmSync(path.dirname(SRC_DB), { recursive: true, force: true });
  });

  it('枚举：<sid>.native/<sid>.db 识别为 sqlite 族 → opencode-db', () => {
    const bundle = fs.mkdtempSync(path.join(SQLITE_ROOT, 'enum-'));
    putSlice(bundle, OC_SID);
    const entries = enumerateBundleSessions(path.join(bundle, 'sessions'));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ sid: OC_SID });
    expect(entries[0].payload).toEqual({
      path: path.join(bundle, 'sessions', `${OC_SID}.native`, `${OC_SID}.db`),
      format: 'sqlite',
      sourceType: 'opencode-db',
      sid: OC_SID,
    });
  });

  it('jsonl 与 sqlite 混装：两种载荷各走各的适配器，行归属与正文都正确，重跑幂等', async () => {
    const bundle = fs.mkdtempSync(path.join(SQLITE_ROOT, 'mixed-'));
    putSlice(bundle, OC_SID);
    const jsonlDir = path.join(bundle, 'sessions', 'ses_ocbundle01jsonl.native');
    fs.mkdirSync(jsonlDir, { recursive: true });
    fs.writeFileSync(
      path.join(jsonlDir, 'ses_ocbundle01jsonl.jsonl'),
      fs.readFileSync(path.join(BUNDLE, 'sessions/ses_mini_b.native/ses_mini_b.jsonl')),
    );
    writeManifest(bundle, 'mixedpayload01', [
      sessionMember('M_JSONL', 'ses_ocbundle01jsonl'),
      sessionMember('M_SQLITE', OC_SID),
    ]);
    const manifest = parseManifest(JSON.parse(fs.readFileSync(path.join(bundle, 'workflow.json'), 'utf-8')));
    const root = path.join(TMP_ROOT, 'mixed-payload');
    const state = freshState(manifest.id, bundle);
    await runImportJob(state, bundle, manifest, { prisma, root });

    expect(state.step).toBe('done');
    expect(state.imported).toBe(2);
    expect(state.failed).toBe(0);
    expect(state.missingFile).toBe(0);
    const rows = await prisma.session.findMany({
      where: { taskId: { in: [OC_SID, 'ses_ocbundle01jsonl'] } },
      select: { taskId: true, framework: true, sourcePath: true, turns: { select: { id: true } } },
    });
    expect(rows).toHaveLength(2);
    const oc = rows.find(r => r.taskId === OC_SID)!;
    expect(oc.framework).toBe('opencode');
    expect(oc.sourcePath).toBe(path.join(bundle, 'sessions', `${OC_SID}.native`, `${OC_SID}.db`));
    expect(oc.turns.length).toBeGreaterThan(0);
    expect(rows.find(r => r.taskId === 'ses_ocbundle01jsonl')!.framework).toBe('claude-code');
    const owned = readRun(manifest.id, root)?.meta?.data.ownedSessions ?? [];
    expect(owned).toEqual(expect.arrayContaining([
      { sid: OC_SID, framework: 'opencode' },
      { sid: 'ses_ocbundle01jsonl', framework: 'claude-code' },
    ]));

    const rerun = freshState(manifest.id, bundle);
    await runImportJob(rerun, bundle, manifest, { prisma, root });
    expect(rerun.imported).toBe(0);
    expect(rerun.existing).toBe(2);
    expect(await prisma.session.count({ where: { taskId: { in: [OC_SID, 'ses_ocbundle01jsonl'] } } })).toBe(2);
  });

  it('切片库缺该 sid：记 failed 而非 existing（成员正文缺失可定位）', async () => {
    const bundle = fs.mkdtempSync(path.join(SQLITE_ROOT, 'ghost-'));
    putSlice(bundle, GHOST_SID, OC_SID); // 库里只有 OC_SID
    writeManifest(bundle, 'ghostpayload01', [sessionMember('M_GHOST', GHOST_SID)]);
    const manifest = parseManifest(JSON.parse(fs.readFileSync(path.join(bundle, 'workflow.json'), 'utf-8')));
    const state = freshState(manifest.id, bundle);
    await runImportJob(state, bundle, manifest, { prisma, root: path.join(TMP_ROOT, 'ghost-payload') });

    expect(state.step).toBe('done');
    expect(state.failed).toBe(1);
    expect(state.existing).toBe(0);
    expect(state.imported).toBe(0);
    expect(await prisma.session.count({ where: { taskId: GHOST_SID } })).toBe(0);
    const stored = readRun(manifest.id, path.join(TMP_ROOT, 'ghost-payload'))!;
    expect(stored.meta?.data.failures).toEqual([
      expect.objectContaining({ sid: GHOST_SID, error: expect.stringContaining('载荷内不含会话') }),
    ]);
  });

  it('切片库缺该 sid 且库内已有另一 framework 的同 sid 行：仍记 failed（不撞另一行）', async () => {
    // 用户自有行：同 sid、不同 framework（原生/捕获双会话是多行一等形态）
    const own = await prisma.session.create({
      data: { taskId: GHOST_SID, framework: 'claude-code', sourcePath: '/home/user/ghost.jsonl' },
    });
    try {
      const bundle = fs.mkdtempSync(path.join(SQLITE_ROOT, 'ghost-cross-'));
      putSlice(bundle, GHOST_SID, OC_SID); // 库里只有 OC_SID，不含 GHOST_SID
      writeManifest(bundle, 'ghostcrossfw01', [sessionMember('M_GHOSTX', GHOST_SID)]);
      const manifest = parseManifest(JSON.parse(fs.readFileSync(path.join(bundle, 'workflow.json'), 'utf-8')));
      const state = freshState(manifest.id, bundle);
      await runImportJob(state, bundle, manifest, { prisma, root: path.join(TMP_ROOT, 'ghost-cross-fw') });

      expect(state.step).toBe('done');
      expect(state.failed).toBe(1);
      expect(state.existing).toBe(0);
      expect(state.imported).toBe(0);
      // 自有行仍在（空切片不新建也不删），但不被误记成 existing
      expect(await prisma.session.count({ where: { taskId: GHOST_SID } })).toBe(1);
      const stored = readRun(manifest.id, path.join(TMP_ROOT, 'ghost-cross-fw'))!;
      expect(stored.meta?.data.failures).toEqual([
        expect.objectContaining({ sid: GHOST_SID, error: expect.stringContaining('载荷内不含会话') }),
      ]);
    } finally {
      await prisma.session.delete({ where: { id: own.id } }).catch(() => {});
    }
  });

  it('context_session_<taskId>.db（非 sid 命名）：目录内唯一候选认领 + 内容纠偏到 context-insight', async () => {
    const bundle = fs.mkdtempSync(path.join(SQLITE_ROOT, 'export-'));
    const dir = path.join(bundle, 'sessions', `${OC_SID}.native`);
    fs.mkdirSync(dir, { recursive: true });
    const exportPath = path.join(dir, `context_session_${OC_SID}.db`);
    await exportSession(OC_SID, exportPath, prisma, 'opencode');
    const payload = resolveSessionPayload(dir, OC_SID);
    expect(payload).toMatchObject({ path: exportPath, format: 'sqlite', sourceType: 'context-insight' });

    // 全链：导出件作为载荷导入 → 回既有 opencode 行（容器源按件内声明归身份）
    writeManifest(bundle, 'exportpayload01', [sessionMember('M_EXPORT', OC_SID)]);
    const manifest = parseManifest(JSON.parse(fs.readFileSync(path.join(bundle, 'workflow.json'), 'utf-8')));
    const state = freshState(manifest.id, bundle);
    await runImportJob(state, bundle, manifest, { prisma, root: path.join(TMP_ROOT, 'export-payload') });
    expect(state.failed).toBe(0);
    expect(state.existing).toBe(1);
    expect(await prisma.session.count({ where: { taskId: OC_SID } })).toBe(1);
  });

  it('目录名与导出件名不符：身份取自件名，导入落 <taskId> 行、manifest 不误报缺失', async () => {
    const bundle = fs.mkdtempSync(path.join(SQLITE_ROOT, 'mismatch-dir-'));
    const dirName = 'ses_mismatch_dir';
    const dir = path.join(bundle, 'sessions', `${dirName}.native`);
    fs.mkdirSync(dir, { recursive: true });
    const exportPath = path.join(dir, `context_session_${OC_SID}.db`);
    await exportSession(OC_SID, exportPath, prisma, 'opencode');
    writeManifest(bundle, 'mismatchpayload01', [{
      id: 'M_MISMATCH', kind: 'session', name: 'mismatch-dir', startedAt: null, finishedAt: null,
      sessionId: OC_SID, location: `sessions/${dirName}.native`,
      annotation: { role: 'execute' },
    }]);
    const manifest = parseManifest(JSON.parse(fs.readFileSync(path.join(bundle, 'workflow.json'), 'utf-8')));

    // 枚举：生效身份 = 件名解析的 taskId，而非目录名
    const entries = enumerateBundleSessions(path.join(bundle, 'sessions'));
    expect(entries).toHaveLength(1);
    expect(entries[0].sid).toBe(OC_SID);
    expect(entries[0].payload).toMatchObject({ sourceType: 'context-insight' });

    // 全链：manifest 引用的会话不再误报「不在包内」，导入回既有 opencode 行
    const state = freshState(manifest.id, bundle);
    const root = path.join(TMP_ROOT, 'mismatch-payload');
    await runImportJob(state, bundle, manifest, { prisma, root });
    expect(state.failed).toBe(0);
    expect(state.imported + state.existing).toBe(1);
    expect(state.warnings.some(w => w.includes('不在包内'))).toBe(false);
    expect(await prisma.session.count({ where: { taskId: OC_SID } })).toBe(1);
    expect(await prisma.session.count({ where: { taskId: dirName } })).toBe(0);
  });

  it('负向：目录内多个候选且无 <sid> 同名文件 → 身份不明不认领（missingFile）', () => {
    const bundle = fs.mkdtempSync(path.join(SQLITE_ROOT, 'ambiguous-'));
    const dir = path.join(bundle, 'sessions', `${OC_SID}.native`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.db'), 'not sqlite');
    fs.writeFileSync(path.join(dir, 'b.jsonl'), '{}\n');
    expect(resolveSessionPayload(dir, OC_SID)).toBeNull();
  });

  it('负向：会话目录内同后缀子目录（<sid>.db 目录）不误认领为载荷', () => {
    const bundle = fs.mkdtempSync(path.join(SQLITE_ROOT, 'dir-as-db-'));
    const dir = path.join(bundle, 'sessions', `${OC_SID}.native`);
    fs.mkdirSync(path.join(dir, `${OC_SID}.db`), { recursive: true });
    expect(resolveSessionPayload(dir, OC_SID)).toBeNull();
  });
});
