// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 级评分卡端点（评分对象 = 整次运行）：GET 读最新缓存卡，没有则现算确定性层
// （幂等只读）；POST 强制重算（旧卡归档）。成员的会话卡仍走 scorecard?member=…
// 转发到 session 处理器。solo / 无图 run 没有 run 级评分：返回 200 + scorecard null
// + reason，页面据此只展示成员卡。

import { NextRequest, NextResponse } from 'next/server';
import { withRouteLog } from '@/lib/api-route';
import { prisma } from '@/lib/db';
import { getDerivedRunScorecard, runRunScorecard } from '@/lib/scoring';

function respond(got: Awaited<ReturnType<typeof getDerivedRunScorecard>>, runId: string): NextResponse {
  if (got.reason === 'run-not-found') {
    return NextResponse.json({ error: `Run not found: ${runId}`, reason: 'run-not-found' }, { status: 404 });
  }
  return NextResponse.json({ scorecard: got.card, reason: got.reason });
}

export const GET = withRouteLog<{ params: Promise<{ runId: string }> }>('observe/run/run-scorecard', async (
  _request: NextRequest,
  ctx: { params: Promise<{ runId: string }> },
) => {
  const { runId } = await ctx.params;
  return respond(await getDerivedRunScorecard(runId, prisma), runId);
});

export const POST = withRouteLog<{ params: Promise<{ runId: string }> }>('observe/run/run-scorecard', async (
  _request: NextRequest,
  ctx: { params: Promise<{ runId: string }> },
) => {
  const { runId } = await ctx.params;
  return respond(await runRunScorecard(runId, prisma), runId);
});
