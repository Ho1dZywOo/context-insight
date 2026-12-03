// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 疑似点人工复核：记一条确认（有问题 / 没问题），返回重新聚合后的整卡。

import type { NextRequest } from 'next/server';
import { withRouteLog } from '@/lib/api-route';
import { adjudicate } from '@/lib/observe/run-handlers/scorecard';

export const POST = withRouteLog<{ params: Promise<{ runId: string }> }>('observe/run/scorecard/adjudicate', async (request: NextRequest, ctx: { params: Promise<{ runId: string }> }) =>
  adjudicate(request, ctx));
