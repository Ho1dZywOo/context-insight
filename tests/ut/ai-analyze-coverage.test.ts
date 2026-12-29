// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// AI 工作流分析的覆盖面 IT（API 层）：POST /api/ai/analyze-workflow → 真实
// analyzeWorkflow → 模型替身。交给模型的轮次摘要有输入预算（30K 字符），
// 长会话只有前面一段轮次参与分析——响应要如实带出覆盖面（分析了几轮 /
// 共几轮 / 到第几轮 / 是否截断），短会话不报截断。

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { POST as analyzeWorkflowPOST } from '@/app/api/ai/analyze-workflow/route';

const provider = { baseUrl: 'http://ai.local/v1', apiKey: 'k', model: 'm' };
const LONG_SID = 'ai-cov-long';
const SHORT_SID = 'ai-cov-short';

beforeAll(async () => {
  await prisma.session.deleteMany({ where: { taskId: { in: [LONG_SID, SHORT_SID] } } });
  const longRow = await prisma.session.create({ data: { taskId: LONG_SID, framework: 'claude-code' } });
  const shortRow = await prisma.session.create({ data: { taskId: SHORT_SID, framework: 'claude-code' } });

  // 长会话：每条 root assistant 轮的摘要行约 110 字符，450 条 ≈ 50K，必超 30K 预算；
  // 另混入子代理轮与工具轮（不进摘要，但计入会话总轮次）
  const filler = 'x'.repeat(80);
  const longTurns = Array.from({ length: 450 }, (_, i) => ({
    sessionId: longRow.id, turnIndex: i * 2, role: 'assistant', contentSummary: `${i} ${filler}`,
    createdAt_ts: new Date(Date.parse('2026-10-01T00:00:00Z') + i * 1000),
  }));
  const subTurns = Array.from({ length: 20 }, (_, i) => ({
    sessionId: longRow.id, turnIndex: i * 2 + 1, role: 'assistant', isSubagent: true, subagentName: 'sub', contentSummary: `sub ${i}`,
  }));
  await prisma.turn.createMany({ data: [...longTurns, ...subTurns] });

  const shortTurns = Array.from({ length: 5 }, (_, i) => ({
    sessionId: shortRow.id, turnIndex: i, role: i % 2 === 0 ? 'user' : 'assistant', contentSummary: `短会话第 ${i} 轮`,
    createdAt_ts: new Date(Date.parse('2026-10-02T00:00:00Z') + i * 1000),
  }));
  await prisma.turn.createMany({ data: shortTurns });
});

afterAll(async () => {
  await prisma.session.deleteMany({ where: { taskId: { in: [LONG_SID, SHORT_SID] } } });
  await prisma.$disconnect();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 调分析接口；模型替身记下收到的提示词 */
async function analyze(taskId: string): Promise<{ status: number; body: Record<string, unknown>; prompt: string }> {
  let prompt = '';
  vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
    prompt = String(JSON.parse(String(init?.body)).messages[1].content);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ phases: [] }) } }] }), { status: 200 });
  });
  const res = await analyzeWorkflowPOST(new NextRequest('http://localhost/api/ai/analyze-workflow', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ taskId, provider }),
  }));
  return { status: res.status, body: await res.json() as Record<string, unknown>, prompt };
}

describe('AI 工作流分析：响应带覆盖面', () => {
  it('长会话：轮次摘要超出预算被截断 → coverage 如实报出分析到第几轮、是否截断', async () => {
    const { status, body, prompt } = await analyze(LONG_SID);
    expect(status).toBe(200);
    const result = body.result as { coverage: Record<string, number | boolean | null> };
    const cov = result.coverage;

    // 会话总轮次 = 450 条 root 轮 + 20 条子代理轮
    expect(cov.totalTurns).toBe(470);
    // 候选 = root 的 assistant/user/system = 450；实际写入的少于候选
    expect(cov.candidateTurns).toBe(450);
    expect(cov.analyzedTurns).toBeLessThan(450);
    expect(cov.analyzedTurns).toBeGreaterThan(100);
    expect(cov.truncated).toBe(true);
    // 最后一条写进输入的轮次序号（turnIndex 隔一个递增）
    expect(cov.lastTurnIndex).toBe((Number(cov.analyzedTurns) - 1) * 2);

    // 提示词里的条数说明与覆盖面同一个数：模型被告知它看到的是精简后的一段
    expect(prompt).toContain(`(精简为 ${cov.analyzedTurns} 条，仅 root agent 的 assistant/user/system)`);
    expect(prompt).toContain('... (截断, 仅显示到 turn #');
  });

  it('短会话：全部轮次都参与分析 → 不报截断，最后一条即末轮', async () => {
    const { status, body, prompt } = await analyze(SHORT_SID);
    expect(status).toBe(200);
    const cov = (body.result as { coverage: Record<string, number | boolean | null> }).coverage;
    expect(cov).toEqual({ totalTurns: 5, candidateTurns: 5, analyzedTurns: 5, lastTurnIndex: 4, truncated: false });
    expect(prompt).toContain('(5 条)');
    expect(prompt).not.toContain('截断');
  });
});
