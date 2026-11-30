// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Version 2.0 (the "License").
// You should refer to the License for the details.
// You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// Prisma 大列表过滤的参数上限处理（跨模型通用原语）。
//
// 背景（SQLite 连接器，Prisma 6，实测）：findMany 的 where 里单个 IN / NOT IN
// 列表达到 1000 个元素时，查询引擎要求把查询拆成多条执行。正向 IN 可以拆
// （引擎自己分片合并，调用方无感）；否定过滤（NOT IN）无法拆分，直接抛
// P2029 "Query parameter limit exceeded"。count / aggregate 不走拆分路径，
// 同样的列表长度不报错——所以问题只在"列表 + 取行"的组合上出现，容易被
// 漏测。
//
// 解法：把一条大列表拆成多条小列表，用 AND 串起来。
//   id NOT IN (a1..aN)  ≡  AND[ id NOT IN (a1..a500), id NOT IN (a501..a1000), ... ]
// 逻辑等价，每条子列表都在拆分阈值以下，引擎不再要求拆分。同一语句的总
// 参数量仍受 SQLite 绑定参数上限约束（实测 33000 可用），列表规模到几万
// 量级前无需关心。

/** 单条子列表的安全长度：远低于 1000 的拆分阈值，留足余量 */
export const NOT_IN_CHUNK_SIZE = 500;

/** 大列表否定过滤片段：`{ AND: [ { key: { notIn: 分片 } }, ... ] }`。
 *  空列表返回 null——"不排除任何东西"应由调用方按"无附加条件"处理，
 *  而不是生成一条空 NOT IN。 */
export function notInWhere<K extends string>(
  ids: readonly string[],
  key: K,
  chunkSize: number = NOT_IN_CHUNK_SIZE,
): { AND: Record<K, { notIn: string[] }>[] } | null {
  if (ids.length === 0) return null;
  const chunks: Record<K, { notIn: string[] }>[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    chunks.push({ [key]: { notIn: ids.slice(i, i + chunkSize) } } as Record<K, { notIn: string[] }>);
  }
  return { AND: chunks };
}
