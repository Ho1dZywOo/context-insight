// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS OF PARTICULAR PURPOSE.
// See the License for the root of the software repository for the full text of the License.

// lake git 子进程的环境变量：单一出处。同步（runGit / spawnGitAuthed）与异步
// （runGitAsync / captureGitAsync / 流式 cat-file）的全部 git 调用都从这里取 env，
// 不要在调用点直接展开 process.env。
//
// GIT_CONFIG_GLOBAL 缺省指向空文件：全局层（~/.gitconfig、$XDG 下的 git config）
// 是机器的个人状态，不参与服务端网络面。现场事故：全局 url.*.insteadOf 把界面上
// 显式配置的 https 数据仓静默改道 ssh，22 端口不通即超时（classifyLakeError 只能
// 判 unknown），用户配置的地址与实际协议脱钩——地址和协议是显式约定，机器不得改写。
// 边界三条：
//   ① 调用方已显式设置 process.env.GIT_CONFIG_GLOBAL（运维/测试意图）时原样透传——
//      测试里的诱饵 helper、受控环境的合规定制照常参与；
//   ② 系统层（/etc/gitconfig，管理员域）保留——机房代理等合法配置仍然生效；
//   ③ 凭据层不受影响：单源在管期间靠 -c 清位项隔离，撤销后回到机器的自然形态
//      （系统级 helper 仍生效，个人级走全局文件——被 ① 封掉的是这一档；产品另有
//      官方凭据通道，见 MissingPushCredentialsError）。
// 代理需要显式走 https_proxy 等环境变量（git 原生识别），不再隐式读个人 gitconfig。
//
// GIT_TERMINAL_PROMPT 固定为 0，调用方不能覆盖：服务端 git 绝不允许终端交互——
// 私有仓匿名 401 时 git 会退到终端问用户名，把 HTTP 请求冻到超时、提示串进服务器
// 终端。快速失败，错误文案由 classifyLakeError 分诊为 auth-failed。
//
// extra：调用方的附加变量（如 notes 记录链的临时 GIT_INDEX_FILE），在上述规则之后
// 合并，但 GIT_TERMINAL_PROMPT 始终以本函数的值为准。
import os from 'node:os';

export function lakeGitEnv(extra?: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {
    ...process.env,
    GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL ?? os.devNull,
    ...(extra ?? {}),
    GIT_TERMINAL_PROMPT: '0',
  };
  // process.env 整体展开在前，NODE_ENV 等必填项来自进程自身
  return env as NodeJS.ProcessEnv;
}
