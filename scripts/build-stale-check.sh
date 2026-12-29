#!/bin/bash
# Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
# This program is free software: you can redistribute it and/or modify it under the terms of
# CANN Open Software License Agreement Version 2.0 (the "License").
# You may refer to the License for details. You may not use this file except in compliance with
# the License.
# THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
# INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
# See the LICENSE in the root of the software repository for the full text of the License.

# 构建缓存新旧判定（start.sh 与 tests/e2e/boot/boot-server.sh 共用的唯一出处）。
# 用法：build-stale-check.sh <BUILD_ID 文件> [仓库根目录]
# stdout：比 BUILD_ID 新的第一个构建输入的路径；没有任何构建输入更新则输出为空，
# 调用方据此跳过重建。BUILD_ID 文件不存在时输出 <no-build-id>，调用方照常重建。
#
# 只看真正的构建输入：源码（src）、public、package.json、next.config.ts、tsconfig.json，
# 以及 prisma/schema.prisma 与 prisma/migrations（schema 变了生成的 client 也要重建）。
# prisma/ 下的运行数据库（dev.db 及 -wal / -shm / -journal 附属文件）不是构建输入——
# 此前把整个 prisma/ 目录算进去，任何一次写库都会让缓存失效，每次启动都全量重建。
# public/export-view.js 同样排除：它是 build:export-view 的产物（每次启动重写），且由
# next start 运行时直读，不进 next build 产物。
set -euo pipefail

BUILD_ID_FILE="${1:?usage: build-stale-check.sh <BUILD_ID file> [repo root]}"
REPO_ROOT="${2:-$PWD}"

cd "$REPO_ROOT"
case "$BUILD_ID_FILE" in
  /*) ;;
  *) BUILD_ID_FILE="$REPO_ROOT/$BUILD_ID_FILE" ;;
esac

if [ ! -f "$BUILD_ID_FILE" ]; then
  echo "<no-build-id>"
  exit 0
fi

# 只看文件：目录的修改时间随其下文件的增删而变（编辑器的临时文件、构建中间产物），
# 目录本身不是构建输入
find src public package.json next.config.ts tsconfig.json \
  prisma/schema.prisma prisma/migrations \
  \( -path public/export-view.js -prune \) \
  -o \( -type f -newer "$BUILD_ID_FILE" -print -quit \) 2>/dev/null || true
