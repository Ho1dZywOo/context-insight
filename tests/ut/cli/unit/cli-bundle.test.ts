// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0.
// Please refer to the License for details on how to use this software in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root directory of the software for the full text of the License.

// 命令行打包产物的约束：打包文件顶层不能引用 @prisma/client。
// 背景：服务端代码在顶层按名称导入 @prisma/client，这些模块进入打包文件后，对应的 import 会被提到
// 打包文件顶层；没有生成 Prisma 客户端的环境里，命令行一启动就报错（连 --version 都执行不了）。
// 这里用和 scripts/build-cli.mjs 相同的选项打一份产物来检查，同时检查延迟加载替身的用法与真正的
// 构造函数一致。

import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';
import { cliBundleOptions } from '../../../../scripts/cli-bundle.mjs';
import { PrismaClient, loadPrismaClient } from '@/cli/prisma-client';

const root = path.resolve(__dirname, '../../../..');

async function bundleText(): Promise<string> {
  // cli-bundle.mjs 是打包脚本，没有类型声明；这里按 esbuild 的选项类型使用
  const options = cliBundleOptions(root) as esbuild.BuildOptions;
  const result = await esbuild.build({ ...options, write: false, logLevel: 'silent' });
  const file = result.outputFiles?.[0];
  if (!file) throw new Error('打包没有产出文件');
  return file.text;
}

describe('命令行打包产物', () => {
  it('顶层没有对 @prisma/client 的静态导入', async () => {
    const lines = (await bundleText()).split('\n');
    const staticImports = lines.filter(line => /^import\s/.test(line) || /^export\s.*\bfrom\s/.test(line));
    const offending = staticImports.filter(line => /@prisma\/client/.test(line));
    expect(offending).toEqual([]);
  });

  it('服务端代码里的 PrismaClient 已换成延迟加载替身', async () => {
    // db.ts、data-service.ts 仍被打进产物，它们用的 PrismaClient 来自替身所在的模块
    const text = await bundleText();
    expect(text).toContain('// src/lib/db.ts');
    expect(text).toContain('// src/lib/ingest/data-service.ts');
    expect(text).toContain('// src/cli/prisma-client.ts');
  });
});

describe('命令行的 PrismaClient 延迟加载', () => {
  it('拿到的是 @prisma/client 里真正的构造函数', () => {
    const Real = createRequire(import.meta.url)('@prisma/client').PrismaClient;
    expect(loadPrismaClient()).toBe(Real);
  });

  it('替身可以像构造函数一样使用', async () => {
    // PrismaClient 的构造函数本身就是一个代理，实例不满足 instanceof，所以比较原型和可用方法
    const direct = new (loadPrismaClient())();
    const client = new PrismaClient();
    expect(Object.getPrototypeOf(client)).toBe(Object.getPrototypeOf(direct));
    expect(typeof client.$disconnect).toBe('function');
    expect(Reflect.get(PrismaClient, 'name')).toBe(loadPrismaClient().name);
    await Promise.all([client.$disconnect(), direct.$disconnect()]);
  });
});
