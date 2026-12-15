// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

import { PrismaClient } from '@prisma/client';

// BigInt JSON 垫片（roll-up BigInt 列配套）：任何经本单例触库的入口
// （脚本/CLI/测试）都连带获得 bigint→number 的序列化安全，详见模块头。
import './bigint-json';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

// 整个进程只建一个连接。生产模式下每个路由各自打包一份服务端代码，不挂在
// globalThis 上就会每个路由各建一个；按连接实例区分的缓存（见 shared-state）也会
// 跟着各算各的。
export const prisma = globalForPrisma.prisma ?? new PrismaClient();

globalForPrisma.prisma = prisma;
