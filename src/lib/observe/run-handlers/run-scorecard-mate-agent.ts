// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 级 Mate Agent 评审端点：GET 探测本机可用的 agent 工具；POST 规则部分重算 + 用本机的
// claude / opencode 评 LLM 子项，NDJSON 流式响应（逐维报进度，收尾 done 带整卡或 error）。
// 与会话卡的 Mate Agent 一样不需要模型配置。

import { NextRequest, NextResponse } from 'next/server';
import { logError, logInfo } from '@/lib/logger';
import { prisma } from '@/lib/db';
import { deriveForRunUi } from '@/lib/scoring';
import { mateFailureNote, runRunScorecardWithMate } from '@/lib/scoring/run/mate';
import { detectMateAgentTools, type MateAgentTool } from '@/lib/scoring/mate-agent/runner';
import { loadRunRegistry } from '@/lib/scoring/run/registry';

export async function GET() {
  return NextResponse.json({ tools: detectMateAgentTools() });
}

export async function POST(request: NextRequest, runId: string): Promise<NextResponse> {
  const body = await request.json().catch(() => ({})) as { tool?: string };
  const tool = body.tool as MateAgentTool;
  if (tool !== 'claude' && tool !== 'opencode') {
    return NextResponse.json({ error: 'Missing tool（claude/opencode）' }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start: controller => {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
      const t0 = Date.now();
      logInfo('route:observe/run/run-scorecard/mate-agent', 'Mate 评审开始', { runId, tool });
      (async () => {
        try {
          const got = await runRunScorecardWithMate(runId, prisma, tool, {
            onProgress: p => send({ type: 'progress', done: p.done, total: p.total, current: p.current }),
          });
          if (!got.card) {
            send({ type: 'error', message: got.reason === 'run-not-found' ? 'Run not found' : '这次 run 不适用 run 级评分（没有主控会话，或成员会话不足两个）' });
            return;
          }
          const failureNote = mateFailureNote(got.failures);
          logInfo('route:observe/run/run-scorecard/mate-agent', 'Mate 评审完成', { runId, tool, ms: Date.now() - t0, failedDims: Object.keys(got.failures).join(',') });
          send({ type: 'done', card: deriveForRunUi(got.card, loadRunRegistry().defs), ...(failureNote ? { failureNote } : {}) });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Unknown error';
          logError('route:observe/run/run-scorecard/mate-agent', 'Mate 评审失败', { runId, error: message });
          send({ type: 'error', message });
        } finally {
          controller.close();
        }
      })();
    },
  });

  return new NextResponse(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
