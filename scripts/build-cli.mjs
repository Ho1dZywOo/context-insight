// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// CLI 单文件 bundle（npm prepack 钩子）：src/cli/index.ts → dist/cli.mjs。
// 动机：tsx 在 node_modules 内的文件上硬性禁用 tsconfig paths（isDependencyPath），
// npm 全局安装态（包位于 lib/node_modules/<name>）下 `--import tsx` 起 src/cli/index.ts
// 会在 `@/lib/...` 别名导入上 ERR_MODULE_NOT_FOUND。esbuild 在打包期解析别名，
// 产物运行时零别名依赖；bin 启动器优先用 dist/cli.mjs，仓内开发态（无 dist）回退 tsx。
// packages:"external" —— 只打包自有 src，依赖（commander/ink/react 等）运行时从包内
// node_modules 正常解析（native/生成码不进 bundle）。
// 打包选项（含 @prisma/client 的延迟加载处理）在 cli-bundle.mjs 里，和产物检查测试共用。
import esbuild from "esbuild"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { cliBundleOptions } from "./cli-bundle.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

await esbuild.build(cliBundleOptions(root)).catch((e) => {
  console.error(e)
  process.exit(1)
})
