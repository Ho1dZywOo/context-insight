// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// run 工作台离线导出 IT（run 工作台自身即离线查看器）：gather 按工作台
// 同一 URL 构造器取数（run 级端点 + runMemberUrlFor 成员视图）、成员富轮仓
// 与静态档案分离、对账结果 sessionStorage 迁移——URL/键契约是离线内核
// fetch 应答的存活不变量，锁死映射防漂移。

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { gatherRunExportData, assembleEmbeddedHtml, urlKeyOf, restorableFilePathsOf } from '@/lib/observe/export-html';
import { analyzeFileReadsForRows } from '@/lib/observe/collectors/files';

const sessionRef = {
  taskId: 'exp-t1', framework: 'claude-code', rowId: 'row-1', turns: 3, totalTokens: 120,
  durationMs: 1000, label: 'l', startTime: null, endTime: null,
  cacheReadTokens: 0, sourcePath: null,
};
const memberRef = {
  memberId: 'm1', kind: 'execute', role: 'execute', name: 'n', note: null,
  sessionId: 'exp-t1', location: null, startedAt: null, finishedAt: null,
  session: sessionRef,
};
const viewModel = {
  runId: 'run:exp', name: 'exp', status: 'passed', exportDataComplete: true,
  startedAt: null, finishedAt: null, generations: [1],
  nodes: [{
    key: 'n-a-g1', nodeId: 'a', generation: 1, label: 'a', taskType: 'agent',
    status: 'passed', executionState: 'executed', carriedFromGeneration: null,
    attempts: [{
      ordinal: 1, status: 'passed', startedAt: null, finishedAt: null, outputText: null,
      verification: { type: 't', status: 's', reason: null },
      executeMember: memberRef, verifyMember: null,
    }],
    pendingMembers: [],
    retryPolicy: null, runOnFailure: null, predecessorKeys: [], parentKey: null, hasSubgraph: false,
  }],
  rollbacks: [],
  views: [{
    id: 'main', title: '主图', parentKey: null, nodeKeys: ['n-a-g1'], ranks: {},
    edges: [], edgeChains: [], rollbackLinks: [],
    layout: { bands: [], positions: {}, width: 0, height: 0 },
  }],
  warnings: [],
};

const json = (body: unknown) => ({ ok: true, json: () => Promise.resolve(body) });
let calls: string[] = [];

beforeEach(() => {
  calls = [];
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('run 工作台离线导出：gather（工作台同一 URL 构造器取数）', () => {
  it('run 级端点 + 成员视图端点全量取数；file-restore 按清单枚举', async () => {
    vi.stubGlobal('fetch', (u: string) => {
      calls.push(u);
      if (u === '/api/observe/run/run%3Aexp') return Promise.resolve(json({ run: { runId: 'run:exp', kind: 'run' }, viewModel }));
      if (u.includes('/file-reads')) return Promise.resolve(json({ files: [{ path: '/a/b.ts' }, { path: '/a/b.ts' }], summary: {} }));
      if (u.includes('/member-detail')) {
        return Promise.resolve(json({
          sessionId: 'row-1',
          taskId: 'exp-t1',
          skills: [{ skillName: 's1' }],
          agents: [{ agentName: 'a1', isSubagent: true }, { agentName: null, isSubagent: false }],
        }));
      }
      if (u.includes('/member-turns')) return Promise.resolve(json({ items: [{ turnId: 't0' }], total: 1 }));
      return Promise.resolve(json({ ok: true }));
    });

    const payload = await gatherRunExportData('run:exp');

    // run 级聚合端点
    for (const ep of ['executions', 'skills', 'bridges', 'context', 'lanes', 'file-reads']) {
      expect(calls).toContain(`/api/observe/run/run%3Aexp/${ep}`);
    }
    // 文件还原：file-reads 清单去重枚举
    expect(calls.filter(u => u.includes('/file-restore'))).toEqual([
      '/api/observe/run/run%3Aexp/file-restore?filePath=%2Fa%2Fb.ts',
    ]);
    // 成员域：富轮仓三投影旗 + 转发端点（与 UI 同一 runMemberUrlFor 构造）
    expect(calls).toContain('/api/observe/run/run%3Aexp/member-turns?includeContent=true&includeToolDetail=true&includeMeta=true&member=exp-t1');
    expect(calls).toContain('/api/observe/run/run%3Aexp/turn-digest?member=exp-t1');
    expect(calls).toContain('/api/observe/run/run%3Aexp/main-agent-workflow?member=exp-t1');
    // 评分卡一个 run 一张：run 级端点取一次，不逐成员取
    expect(calls).toContain('/api/observe/run/run%3Aexp/scorecard');
    expect(calls).toContain('/api/observe/run/run%3Aexp/scorecard/mate-agent');
    expect(calls.some(u => u.includes('/scorecard?'))).toBe(false);
    expect(calls).toContain('/api/observe/run/run%3Aexp/skill-content?taskId=exp-t1&skillName=s1&member=exp-t1');
    expect(calls).toContain('/api/observe/run/run%3Aexp/agent-content?taskId=exp-t1&agentName=a1&framework=claude-code&member=exp-t1');
    // 不再触碰退役的 session 端点
    expect(calls.some(u => u.includes('/api/observe/session'))).toBe(false);

    // 静态档案：精确 URL 键（含 run 详情自身）
    expect(Object.keys(payload.archive)).toContain('/api/observe/run/run%3Aexp');
    expect(Object.keys(payload.archive)).toContain(urlKeyOf('/api/observe/run/run%3Aexp/scorecard'));
    expect(Object.keys(payload.archive)).toContain(urlKeyOf('/api/observe/run/run%3Aexp/scorecard/mate-agent'));
    expect(Object.keys(payload.archive)).toContain(urlKeyOf('/api/observe/run/run%3Aexp/file-restore?filePath=%2Fa%2Fb.ts'));

    // 成员富轮仓：合成器的单一数据源（成员归因 + framework + items 原样）；
    // sessionId 取 member-detail 的会话行 id（row-1），而非成员 taskId（exp-t1）
    expect(payload.memberTurns).toEqual([{
      member: { taskId: 'exp-t1', label: expect.any(String) },
      sessionId: 'row-1',
      framework: 'claude-code',
      items: [{ turnId: 't0' }],
    }]);
  });

  it('对账结果迁移：run-audit 前缀全收、_html 剥离、skill-audit 按成员前缀收', async () => {
    vi.stubGlobal('fetch', (u: string) => {
      calls.push(u);
      if (u === '/api/observe/run/run%3Aexp') return Promise.resolve(json({ run: { runId: 'run:exp', kind: 'run' }, viewModel }));
      return Promise.resolve(json({ files: [], summary: {} }));
    });
    sessionStorage.setItem(`run-audit-run:exp-skill-s1`, JSON.stringify({ verdict: 'pass', _html: '<b>big</b>' }));
    sessionStorage.setItem('run-audit-other-run-skill-x', JSON.stringify({ verdict: 'pass' }));
    sessionStorage.setItem(`skill-audit-exp-t1-agent-a1`, JSON.stringify({ ok: 1, _html: 'x' }));
    sessionStorage.setItem('unrelated-key', 'v');

    const payload = await gatherRunExportData('run:exp');
    expect(payload.audits['run-audit-run:exp-skill-s1']).toBe(JSON.stringify({ verdict: 'pass' }));
    expect(payload.audits['skill-audit-exp-t1-agent-a1']).toBe(JSON.stringify({ ok: 1 }));
    expect(Object.keys(payload.audits)).not.toContain('run-audit-other-run-skill-x');
    expect(Object.keys(payload.audits)).not.toContain('unrelated-key');
  });

  it('单端点失败容忍：member-turns 失败记空仓（该成员离线降级不阻塞导出）', async () => {
    vi.stubGlobal('fetch', (u: string) => {
      calls.push(u);
      if (u === '/api/observe/run/run%3Aexp') return Promise.resolve(json({ run: { runId: 'run:exp', kind: 'run' }, viewModel }));
      if (u.includes('/member-turns')) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: 'boom' }) });
      if (u.includes('/scorecard')) return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: 'no' }) });
      return Promise.resolve(json({ ok: true }));
    });
    const payload = await gatherRunExportData('run:exp');
    expect(payload.memberTurns[0].items).toEqual([]);
    // 失败端点不入档案（离线侧该能力缺位而非坏数据）
    expect(Object.keys(payload.archive)).not.toContain(urlKeyOf('/api/observe/run/run%3Aexp/scorecard?taskId=exp-t1&framework=claude-code&member=exp-t1'));
  });

  // 真实采集器驱动：file-reads 的清单来自 analyzeFileReadsForRows（测试库里的
  // Read / shell 读取行），不再手写响应——清单字段名以采集器为准，导出按它归档
  it('Files 页签逐文件还原：file-reads 清单来自真实采集器，每个文件都归档 file-restore', async () => {
    const prisma = new PrismaClient();
    const SID = 'exp-files-it';
    await prisma.session.deleteMany({ where: { taskId: SID } });
    const session = await prisma.session.create({ data: { taskId: SID, framework: 'claude-code' } });
    const turn = await prisma.turn.create({ data: { sessionId: session.id, turnIndex: 0, role: 'assistant' } });
    const read = (toolCallId: string, filePath: string) => ({
      turnId: turn.id, toolCallId, toolName: 'read', state: 'ok',
      argsJson: JSON.stringify({ filePath }), resultJson: 'line 1\nline 2',
    });
    await prisma.toolCall.createMany({
      data: [
        read('tc-1', '/src/a.ts'),
        read('tc-2', '/src/a.ts'),
        read('tc-3', '/src/deep/b.py'),
        { turnId: turn.id, toolCallId: 'tc-4', toolName: 'bash', state: 'ok', argsJson: JSON.stringify({ command: 'cat /src/c.md' }), resultJson: 'c\n' },
      ],
    });
    try {
      const fileReads = await analyzeFileReadsForRows(prisma, [session.id]);
      expect(fileReads.files.length).toBeGreaterThanOrEqual(3);
      const paths = restorableFilePathsOf(fileReads);
      expect(paths).toEqual([...new Set(fileReads.files.map(f => f.path))]);

      vi.stubGlobal('fetch', (u: string) => {
        calls.push(u);
        if (u === '/api/observe/run/run%3Aexp') return Promise.resolve(json({ run: { runId: 'run:exp', kind: 'run' }, viewModel }));
        if (u === '/api/observe/run/run%3Aexp/file-reads') return Promise.resolve(json(fileReads));
        if (u.includes('/file-restore')) {
          const filePath = decodeURIComponent(u.split('filePath=')[1]);
          return Promise.resolve(json({ path: filePath, lines: [{ n: 1, content: 'line 1', source: 'read' }], maxLine: 1, opsUsed: 1 }));
        }
        return Promise.resolve(json({ ok: true }));
      });

      const payload = await gatherRunExportData('run:exp');

      // 每个文件一条 file-restore 请求，键与 Files 页签发出的地址逐字一致
      const restoreCalls = calls.filter(u => u.includes('/file-restore'));
      expect(restoreCalls).toHaveLength(paths.length);
      for (const p of paths) {
        const key = urlKeyOf(`/api/observe/run/run%3Aexp/file-restore?filePath=${encodeURIComponent(p)}`);
        expect(restoreCalls).toContain(`/api/observe/run/run%3Aexp/file-restore?filePath=${encodeURIComponent(p)}`);
        expect(payload.archive[key]).toMatchObject({ path: p });
      }
    } finally {
      await prisma.session.deleteMany({ where: { taskId: SID } });
      await prisma.$disconnect();
    }
  });
});

describe('run 工作台离线导出：assemble（档案全局内联）', () => {
  it('四个全局 + </script 序列鲁棒转义', () => {
    const html = assembleEmbeddedHtml(
      'body{}',
      'console.log(1)',
      'run:exp',
      '演示 run',
      {
        archive: { '/api/observe/run/run%3Aexp': { evil: '</script><b>x' } },
        memberTurns: [{ member: { taskId: 't', label: null }, sessionId: 't', framework: null, items: [] }],
        audits: {},
      },
    );
    expect(html).toContain('window.__EXPORT_RUN_ID = "run:exp";');
    expect(html).toContain('window.__EXPORT_ARCHIVE =');
    expect(html).toContain('window.__EXPORT_MEMBER_TURNS =');
    expect(html).toContain('window.__EXPORT_AUDITS =');
    expect(html).toContain('演示 run');
    expect(html).toContain('<\\/script>');
    expect(html).not.toMatch(/<\/script><b>/);
  });

  it('urlKeyOf：path + 排序后 query 归一化（与离线内核匹配键一致）', () => {
    expect(urlKeyOf('/api/observe/run/x/turns?member=a&pageSize=200')).toBe(
      '/api/observe/run/x/turns?member=a&pageSize=200',
    );
    expect(urlKeyOf('/api/observe/run/x/turns?pageSize=200&member=a')).toBe(
      '/api/observe/run/x/turns?member=a&pageSize=200',
    );
    expect(urlKeyOf('/api/observe/run/x')).toBe('/api/observe/run/x');
  });
});
