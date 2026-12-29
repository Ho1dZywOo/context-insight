// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You should not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// runId 命名空间单点（design: docs/design/run-first-architecture/design.md §3.1）。
// runId ∈ { bundle runId（workflow 导入） | solo run（会话视图，合成） }。
// `solo:` 前缀是保留命名空间——判定一律经此单点，禁止散落 startsWith；
// bundle 清单 id 不得使用该前缀（solo 分支优先级高于 run-store 读取）。
//
// solo run 的两种写法（会话的身份 = taskId + framework，这里是它唯一的书写形式）：
//   solo:<taskId>                旧写法，只认 taskId。库里这个 taskId 只有一行时就是
//                                那一行；有多行时（同一个会话的原生记录和 cpx 抓取
//                                记录各一行）按默认规则选一行，见 session-link 的
//                                resolveSessionRow。
//   solo:<taskId>:<framework>    指明 framework，精确指向一行。资产列表的链接、
//                                compare、CLI、AI 分析都按这种写法指向抓取那一行。
// 解析按最后一个冒号切开：framework 是标识符，不含冒号；taskId 里的冒号、斜杠、
// 中文都原样保留。旧链接里 taskId 本身带冒号时可能被切开，解析入口
// （solo.ts 的 resolveSoloSession）在精确查找查无此行时会退回把整段当 taskId。

export const SOLO_RUN_PREFIX = 'solo:';

export function isSoloRunId(runId: string): boolean {
  return runId.startsWith(SOLO_RUN_PREFIX) && runId.length > SOLO_RUN_PREFIX.length;
}

/** solo run id 拆出来的会话身份；framework 为 null 表示是旧写法（只认 taskId） */
export interface SoloRunIdentity {
  taskId: string;
  framework: string | null;
}

/** solo:<taskId> 或 solo:<taskId>:<framework> → 会话身份；不是 solo run 返回 null */
export function parseSoloRunId(runId: string): SoloRunIdentity | null {
  if (!isSoloRunId(runId)) return null;
  const tail = runId.slice(SOLO_RUN_PREFIX.length);
  const cut = tail.lastIndexOf(':');
  // 冒号在开头或结尾（framework 为空）不算指定了 framework，整段都是 taskId
  if (cut <= 0 || cut === tail.length - 1) return { taskId: tail, framework: null };
  return { taskId: tail.slice(0, cut), framework: tail.slice(cut + 1) };
}

export function soloTaskIdOf(runId: string): string | null {
  return parseSoloRunId(runId)?.taskId ?? null;
}

/** 写在 solo run id 里的 framework；旧写法（或不是 solo run）为 null */
export function soloFrameworkOf(runId: string): string | null {
  return parseSoloRunId(runId)?.framework ?? null;
}

/** 会话身份 → solo run id。不给 framework 就是旧写法，由解析端按默认规则选行 */
export function soloRunIdOf(taskId: string, framework?: string | null): string {
  if (!framework) return SOLO_RUN_PREFIX + taskId;
  if (framework.includes(':')) {
    throw new Error(`solo run id 里的 framework 不能含冒号：${framework}`);
  }
  return `${SOLO_RUN_PREFIX}${taskId}:${framework}`;
}

/** 会话行 → 工作台页面链接。`solo:` 字面不转义（与存量链接同形），taskId 与 framework 各自转义 */
export function soloRunHref(taskId: string, framework?: string | null): string {
  const fw = framework ? `:${encodeURIComponent(framework)}` : '';
  return `/run/${SOLO_RUN_PREFIX}${encodeURIComponent(taskId)}${fw}`;
}

/** 请求实际要找的 framework：runId 里写明的优先；runId 是旧写法时才看查询参数
 *  `?framework=`（评分、导出等端点早于 runId 写法支持的消歧参数，继续兼容） */
export function effectiveSoloFramework(runId: string, queryFramework?: string | null): string | undefined {
  return soloFrameworkOf(runId) ?? queryFramework ?? undefined;
}

/**
 * 动态段归一化：Next 客户端导航时 use(params) 可能拿到保持 URL 编码形态的
 * 段值（solo%3A…；SSR/直刷为解码形态）。decodeURIComponent 对已解码且不含 %
 * 的常规 id 幂等，统一在此归一；畸形态（孤立 %）原样返回不抛。
 */
export function normalizeRunIdParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
