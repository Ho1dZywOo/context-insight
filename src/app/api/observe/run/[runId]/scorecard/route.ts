// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 的评分卡：GET 读最新缓存卡（没有则现算规则层）；POST 强制重算规则层。
// 处理器在 run-handlers/scorecard。

import { withRouteLog } from '@/lib/api-route';
import { GET as read, POST as recompute } from '@/lib/observe/run-handlers/scorecard';

export const GET = withRouteLog<{ params: Promise<{ runId: string }> }>('observe/run/scorecard', read);

export const POST = withRouteLog<{ params: Promise<{ runId: string }> }>('observe/run/scorecard', recompute);
