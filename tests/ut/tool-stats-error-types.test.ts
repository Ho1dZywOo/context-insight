// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 工具耗时卡的错误类别 IT（API 层，真 test.db）：一个工具的失败分布在 6 个类别
// 上时，tool-stats 的 errorTypes 要全量给出（按次数降序、同次数按名升序），
// 不再截到前 5 个——错误类别是闭集，悬停里逐条列出才看得全。

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { GET as toolStatsGET } from '@/app/api/observe/run/[runId]/tool-stats/route';
import { soloRunIdOf } from '@/lib/run/identity';

const prisma = new PrismaClient();
const SID = `ts-errtypes-${process.env.VITEST_POOL_ID ?? '0'}`;
const FRAMEWORK = 'claude-code';

beforeAll(async () => {
  await prisma.session.deleteMany({ where: { taskId: SID } });
  const session = await prisma.session.create({ data: { taskId: SID, framework: FRAMEWORK } });
  const turn = await prisma.turn.create({ data: { sessionId: session.id, turnIndex: 0, role: 'assistant' } });
  // 六个类别各若干次（not_found 3 次、permission 2 次、其余各 1 次）+ 2 次成功 + 1 次疑似
  const types: string[] = ['not_found', 'not_found', 'not_found', 'permission', 'permission', 'server_error', 'format', 'bad_args', 'shell_syntax'];
  await prisma.toolCall.createMany({
    data: [
      ...types.map((errorType, i) => ({
        turnId: turn.id, toolCallId: `tc-err-${i}`, toolName: 'bash', state: 'error', errorType, durationMs: 10,
      })),
      { turnId: turn.id, toolCallId: 'tc-ok-1', toolName: 'bash', state: 'ok', durationMs: 10 },
      { turnId: turn.id, toolCallId: 'tc-ok-2', toolName: 'bash', state: 'ok', durationMs: 10 },
      { turnId: turn.id, toolCallId: 'tc-sus-1', toolName: 'bash', state: 'ok', errorType: 'suspected', durationMs: 10 },
    ],
  });
});

afterAll(async () => {
  await prisma.session.deleteMany({ where: { taskId: SID } });
  await prisma.$disconnect();
});

describe('tool-stats errorTypes：错误类别全量给出', () => {
  it('同一工具的失败分布在 6 个类别上 → 6 类都在，按次数降序、同次数按名升序', async () => {
    const runId = soloRunIdOf(SID, FRAMEWORK);
    const res = await toolStatsGET(
      new NextRequest(`http://localhost/api/observe/run/${encodeURIComponent(runId)}/tool-stats`),
      { params: Promise.resolve({ runId }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const bash = (body.tools as Array<{ toolName: string; calls: number; errors: number; suspected: number; errorTypes: Array<{ type: string; count: number }> }>)
      .find(t => t.toolName === 'bash')!;

    expect(bash.calls).toBe(12);
    expect(bash.errors).toBe(9);
    expect(bash.suspected).toBe(1);
    expect(bash.errorTypes).toEqual([
      { type: 'not_found', count: 3 },
      { type: 'permission', count: 2 },
      { type: 'bad_args', count: 1 },
      { type: 'format', count: 1 },
      { type: 'server_error', count: 1 },
      { type: 'shell_syntax', count: 1 },
    ]);
  });
});
