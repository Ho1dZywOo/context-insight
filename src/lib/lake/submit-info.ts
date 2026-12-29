// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS OF PARTICULAR PURPOSE.
// See the License for the root of the software repository for the full text of the License.

// 提交信息的提交人约定（会话与 bundle 上传共用，服务端 lake 编排层与 CLI 都从这里取）。
// 本文件不依赖 git、文件系统和数据库：CLI 在发起请求前就能用同一规则校验。
export const SUBMITTER_REQUIRED_MESSAGE = '提交人不能为空：请在提交信息中填写「提交人: <姓名>」（如「提交人: 张三」），不能使用默认值';

/** 从提交信息里取提交人：commit message 需含「提交人:<姓名>」。
 *  提交人强制非空 —— 空提交人的 commit author 会顶替为机器身份，
 *  列表"用户名"列失真。返回 error 表示不合规（调用方直接报给用户）。
 *  行内匹配：\s* 不跨行（\s 含 \n 会让"提交人:\n内容描述:x"吃下一行冒名通过）。 */
export function extractSubmitter(description: string | undefined): { submitter: string; error: string | null } {
  const m = (description ?? '').match(/提交人[ \t]*[:：][ \t]*(.*)/);
  const submitter = m ? m[1].trim() : '';
  if (!submitter) {
    return { submitter: '', error: SUBMITTER_REQUIRED_MESSAGE };
  }
  return { submitter, error: null };
}
