// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 的完整评审（规则层 + LLM 子项），流式回报进度。LLM 配置由浏览器带上。

import type { NextRequest } from 'next/server';
import { withRouteLog } from '@/lib/api-route';
import { semantic } from '@/lib/observe/run-handlers/scorecard';

export const maxDuration = 60;

export const POST = withRouteLog<{ params: Promise<{ runId: string }> }>('observe/run/scorecard/semantic', async (request: NextRequest, ctx: { params: Promise<{ runId: string }> }) =>
  semantic(request, (await ctx.params).runId));
