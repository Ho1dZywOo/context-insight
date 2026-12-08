// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0.
// Please refer to the License for details on how to use this software in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root directory of the software for the full text of the License.

// 子项出错的归因与显示文案。纯数据，服务端与页面共用。

/** 评审模型这一路没给出回答的几种情况 */
export type ChannelErrorKind = 'unreachable' | 'timeout' | 'rejected' | 'empty';

/** 子项出错的归因：评审模型没答上（四种）、答了但格式不合要求、评分程序自己出错 */
export type ReviewErrorKind = ChannelErrorKind | 'format' | 'internal';

export const REVIEW_ERROR_TEXT: Record<ReviewErrorKind, string> = {
  unreachable: '连不上评审模型',
  timeout: '评审模型响应超时',
  rejected: '评审模型服务拒绝了请求',
  empty: '评审模型没有给出正文',
  format: '评审模型的回答不符合要求的格式',
  internal: '评分程序出错',
};

