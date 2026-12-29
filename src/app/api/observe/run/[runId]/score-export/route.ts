// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Score 评测数据导出端点（issue #116：数据用于自循环演进 RSI）：这个 run 的评分卡 +
// 维度定义快照，一个 JSON 文件（insight-score-export@2）。GET 幂等只读（读最新缓存卡，
// 没有则现算规则层——要新卡先 POST scorecard 重算）。页面按钮与程序化拉取（curl）同款载荷。

import { NextRequest, NextResponse } from 'next/server';
import { withRouteLog } from '@/lib/api-route';
import { prisma } from '@/lib/db';
import { resolveRunScope } from '@/lib/run/observe/scope';
import { readRun } from '@/lib/run/run-store';
import { isSoloRunId, effectiveSoloFramework } from '@/lib/run/identity';
import { buildScoreExport } from '@/lib/scoring';
import { scoreExportFileName } from '@/lib/observe/score-export-name';

export const GET = withRouteLog<{ params: Promise<{ runId: string }> }>('observe/run/score-export', async (
  request: NextRequest,
  ctx: { params: Promise<{ runId: string }> },
) => {
  const { runId } = await ctx.params;
  const scope = await resolveRunScope(runId, prisma);
  if (!scope) {
    return NextResponse.json({ error: `Run not found: ${runId}`, reason: 'run-not-found' }, { status: 404 });
  }

  // run 身份：solo 合成作用域无 run-store 记录（kind=solo）
  const solo = isSoloRunId(runId);
  const stored = solo ? null : readRun(runId);
  // solo run 同 taskId 双行消歧：导出取卡与实际看的行同源——runId 里写明的
  // framework 优先，旧写法（solo:<taskId>）才看 ?framework=（透传给派生读取）
  const framework = effectiveSoloFramework(runId, request.nextUrl.searchParams.get('framework'));
  const file = await buildScoreExport(
    { runId, name: stored?.manifest.name ?? null, kind: solo ? 'solo' : stored?.manifest.kind ?? 'run' },
    prisma,
    { framework },
  );

  // 文件名单一源：与页面按钮同款命名（solo 会话口径 / bundle run 身份，安全字符收敛）
  const filename = scoreExportFileName({
    solo,
    runId,
    taskId: solo ? scope.members[0]?.taskId ?? null : null,
    runName: solo ? null : stored?.manifest.name ?? null,
  });
  // 头值只能是 Latin-1：run 名含中文时 filename 用安全 ASCII 兜底，原名走 RFC 5987 的 filename*
  const asciiName = filename.replace(/[^\x20-\x7e]/g, '_');
  return new NextResponse(JSON.stringify(file, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    },
  });
});
