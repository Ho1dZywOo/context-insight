// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 统一资产列表（design: docs/design/unified-workbench/design.md §3.2/§7）。
// 会话 + run 单表混排（kind=all 默认）/单类过滤（kind=session|run）；
// 混排分页与 run 会话隔离闸统一在 list-service 单点（修复此前翻页/搜索
// 路由未隔离的缺口）。无 kind 参数 = all（向后兼容）。

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { withRouteLog } from '@/lib/api-route';
import { normalizeAssetPaging, queryAssetList } from '@/lib/collection/list-service';
import type { AssetKindFilter } from '@/lib/collection/types';

export const GET = withRouteLog('observe/data', async (request: NextRequest) => {
  const { searchParams } = request.nextUrl;
  // 分页读法与 SSR 首屏同一单点：非法值落默认；offset（按条跳过）优先于 page
  const paging = normalizeAssetPaging({
    page: searchParams.get('page'),
    pageSize: searchParams.get('pageSize'),
    offset: searchParams.get('offset'),
  });
  const kindParam = searchParams.get('kind');
  const kind: AssetKindFilter = kindParam === 'session' || kindParam === 'run' ? kindParam : 'all';

  const result = await queryAssetList(prisma, {
    q: searchParams.get('q')?.trim() ?? '',
    kind,
    user: searchParams.get('user') ?? undefined,
    isSubagent: searchParams.get('isSubagent') ?? undefined,
    page: paging.page,
    pageSize: paging.pageSize,
    offset: paging.offset ?? undefined,
  });

  return NextResponse.json({
    items: result.items,
    total: result.total,
    page: paging.page,
    pageSize: paging.pageSize,
    ...(paging.offset != null ? { offset: paging.offset } : {}),
    ...(result.totalCount != null ? { totalCount: result.totalCount } : {}),
  });
});
