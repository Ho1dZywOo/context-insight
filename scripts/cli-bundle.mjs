// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0.
// Please refer to the License for details on how to use this software in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root directory of the software for the full text of the License.

// 命令行单文件 bundle 的打包选项。scripts/build-cli.mjs 用它产出 dist/cli.mjs，
// tests/ut/cli/unit/cli-bundle.test.ts 用同一份选项检查产物，保证两边始终一致。
import path from "node:path"
import fs from "node:fs"

/** 打包文件顶层不能引用 @prisma/client，原因见 src/cli/prisma-client.ts */
export const prismaLazyShim = "src/cli/prisma-client.ts"

export function cliBundleOptions(root) {
  const atAliasPlugin = {
    name: "at-alias",
    setup(build) {
      build.onResolve({ filter: /^@\// }, (args) => {
        const rel = args.path.replace(/^@\//, "")
        const base = path.resolve(root, "src", rel)
        for (const ext of ["", ".tsx", ".ts", "/index.tsx", "/index.ts", "/index.js"]) {
          const candidate = base + ext
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return { path: candidate }
          }
        }
        throw new Error(`@/ 别名解析失败: ${args.path}`)
      })
    },
  }

  // 服务端代码里对 @prisma/client 的静态导入，在打包文件里改为指向延迟加载替身。
  // 动态导入（命令执行时才加载）保持原样，不加干预。
  const prismaLazyPlugin = {
    name: "prisma-lazy",
    setup(build) {
      build.onResolve({ filter: /^@prisma\/client$/ }, (args) => {
        if (args.kind === "dynamic-import") return null
        return { path: path.resolve(root, prismaLazyShim) }
      })
    },
  }

  return {
    entryPoints: [path.resolve(root, "src/cli/index.ts")],
    bundle: true,
    outfile: path.resolve(root, "dist/cli.mjs"),
    format: "esm",
    platform: "node",
    target: "node20",
    packages: "external",
    loader: { ".ts": "ts", ".tsx": "tsx" },
    plugins: [atAliasPlugin, prismaLazyPlugin],
    resolveExtensions: [".tsx", ".ts", ".jsx", ".js", ".json"],
    legalComments: "none",
    logLevel: "info",
  }
}
