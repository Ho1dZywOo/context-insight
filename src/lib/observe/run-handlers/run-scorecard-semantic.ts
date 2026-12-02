// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 级完整评审端点：规则部分重算 + LLM 子项，NDJSON 流式响应（每个候选一条进度，
// 收尾 done 带整卡或 error）。LLM 配置沿用会话卡的做法：浏览器带上本地保存的模型配置，
// 服务端不另存密钥。

import { NextRequest, NextResponse } from 'next/server';
import { logError, logInfo } from '@/lib/logger';
import { prisma } from '@/lib/db';
import { deriveForRunUi, runRunScorecardWithLlm } from '@/lib/scoring';
import { loadRunRegistry } from '@/lib/scoring/run/registry';

export async function POST(request: NextRequest, runId: string): Promise<NextResponse> {
  let apiKey = '';
  try {
    const body = await request.json() as {
      provider?: { baseUrl?: string; apiKey?: string; model?: string };
    };
    if (!body.provider?.baseUrl || !body.provider?.model) {
      return NextResponse.json({ error: 'Missing provider config (baseUrl/model required)' }, { status: 400 });
    }
    apiKey = body.provider.apiKey ?? '';
    if (!apiKey) {
      return NextResponse.json({ error: 'Missing provider apiKey（在设置页配置 LLM）' }, { status: 400 });
    }
    const provider = { baseUrl: body.provider.baseUrl, apiKey, model: body.provider.model };

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        const send = (obj: unknown) => controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
        const t0 = Date.now();
        logInfo('route:observe/run/run-scorecard/semantic', '完整评审开始', { runId, model: provider.model });
        (async () => {
          try {
            const got = await runRunScorecardWithLlm(runId, prisma, provider, {
              onProgress: p => send({ type: 'progress', done: p.done, total: p.total, current: p.current }),
            });
            logInfo('route:observe/run/run-scorecard/semantic', '完整评审完成', { runId, ms: Date.now() - t0 });
            if (!got.card) send({ type: 'error', message: got.reason ?? 'Run not found' });
            else send({ type: 'done', card: deriveForRunUi(got.card, loadRunRegistry().defs) });
          } catch (err) {
            let message = err instanceof Error ? err.message : 'Unknown error';
            if (apiKey) message = message.split(apiKey).join('***');
            logError('route:observe/run/run-scorecard/semantic', '完整评审失败', { runId, error: message });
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
  } catch (error) {
    let message = error instanceof Error ? error.message : 'Unknown error';
    if (apiKey) message = message.split(apiKey).join('***');
    logError('route:observe/run/run-scorecard/semantic', '完整评审请求失败', { runId, error: message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
