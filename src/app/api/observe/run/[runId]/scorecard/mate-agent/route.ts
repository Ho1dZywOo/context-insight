// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 的 Mate Agent 评审：GET 探测本机可用的 agent 工具；POST 评审，流式回报进度。

import type { NextRequest } from 'next/server';
import { withRouteLog } from '@/lib/api-route';
import { mateAgentGET, mateAgentPOST } from '@/lib/observe/run-handlers/scorecard';

export const maxDuration = 900;

export const GET = withRouteLog('observe/run/scorecard/mate-agent', async () => mateAgentGET());

export const POST = withRouteLog<{ params: Promise<{ runId: string }> }>('observe/run/scorecard/mate-agent', async (request: NextRequest, ctx: { params: Promise<{ runId: string }> }) =>
  mateAgentPOST(request, (await ctx.params).runId));
