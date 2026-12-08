// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0.
// Please refer to the License for details on how to use this software in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root directory of the software for the full text of the License.

// 命令行运行时取 PrismaClient 的入口。
// 背景：命令行打包文件（dist/cli.mjs）是 ES 模块，顶层 import 在启动时全部执行。服务端代码
// （src/lib/db.ts、src/lib/ingest/data-service.ts）在顶层按名称导入 @prisma/client，这些模块
// 一旦进入打包文件，对应的 import 也会被提到打包文件顶层。@prisma/client 是 CommonJS 包，
// 它的导出名来自安装时生成的客户端；没有生成客户端的环境（例如安装脚本被拦截）里启动即报
// “Named export 'PrismaClient' not found”，连 `--version` 都执行不了。
// 所以命令行里对 @prisma/client 的引用一律延后到真正用到的时候：
// - loadPrismaClient：命令自己需要数据库时调用；
// - 下方的 PrismaClient：与真正的构造函数用法相同的替身，打包时用来替换服务端代码里的静态导入
//   （见 scripts/cli-bundle.mjs 的 prismaLazyPlugin），打包文件顶层因此不再出现 @prisma/client。

import { createRequire } from 'node:module';
import type { PrismaClient as PrismaClientType } from '@prisma/client';

type PrismaClientModule = {
  PrismaClient?: typeof PrismaClientType;
  default?: { PrismaClient?: typeof PrismaClientType };
};

const requireModule = createRequire(import.meta.url);

/** 加载 @prisma/client，返回其中的 PrismaClient 构造函数 */
export function loadPrismaClient(): typeof PrismaClientType {
  const mod = requireModule('@prisma/client') as PrismaClientModule;
  const Client = mod.PrismaClient ?? mod.default?.PrismaClient;
  if (typeof Client !== 'function') {
    throw new Error(
      '@prisma/client 里没有找到 PrismaClient。请确认安装时已生成 Prisma 客户端（prisma generate）。',
    );
  }
  return Client;
}

/**
 * PrismaClient 的延迟加载替身：被 new 或者访问属性时才加载 @prisma/client。
 * 只在命令行打包时使用，替身本身不引入 @prisma/client。
 */
export const PrismaClient: typeof PrismaClientType = new Proxy(
  function PrismaClient() {} as unknown as typeof PrismaClientType,
  {
    construct(_target, args) {
      return Reflect.construct(loadPrismaClient(), args);
    },
    get(_target, prop) {
      return Reflect.get(loadPrismaClient(), prop);
    },
  },
);
