// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 工具调用成败的判断入口。导入和读取都调用这里，规则只有一份。
//
// 判断按可靠程度分三级，前一级有结论就不再看后一级：
//   1. 来源明确给出了失败：协议里的标志（is_error）、数据库里的状态、导出时的声明。
//   2. 工具框架写在结果里的固定用语，或结果开头的退出码。
//   3. 输出里的报错迹象。报错出自这条命令里没有被兜底的命令时，记为失败；否则只记为疑似失败。
//      这一级只对 shell 命令判断，规则见 shell-signals.ts。
// 三级都没有结论时返回 null：这次调用既不算失败，也不算疑似。

import { isShellToolCall } from '@/lib/tool-conventions';
import { evidenceBucketOf, exitHeadCodeOf, exitTailCodeOf, extractErrorEvidence, truncateEvidence } from './evidence';
import { matchHarnessMarker } from './harness-markers';
import { shellOutcomeOf } from './shell-signals';
import { unwrapStructuredResult } from './structured-output';
import type { ToolCallOutcome } from './types';
import type { ToolCallErrorType } from './types';

export type { ToolCallErrorType, ToolCallOutcome, ToolCallBlame, ToolCallOutcomeBasis, ToolCallOutcomeStatus } from './types';
export { blameOfErrorType } from './types';

export interface ToolOutcomeInput {
  toolName: string;
  argsJson?: string | null;
  resultJson?: string | null;
  state?: string | null;
  errorType?: string | null;
  errorMessage?: string | null;
}

/** 结果正文被清除后，留在开头的那句话 */
export const CLEARED_RESULT_PREFIX = '[Old tool result content cleared]';

/** 还没有结束的状态：调用发出去后没有等到结果。这样的调用不算失败。 */
const UNFINISHED_STATES = new Set(['pending', 'running', 'queued', 'in_progress']);

/** 状态是否说明这次调用失败。没有结束的状态不算。 */
export function isFailureState(state: string | null | undefined): boolean {
  if (state == null) return false;
  if (state === 'ok' || state === 'completed' || state === 'success') return false;
  return !UNFINISHED_STATES.has(state);
}

export function isUnfinishedState(state: string | null | undefined): boolean {
  return state != null && UNFINISHED_STATES.has(state);
}

// 结果开头这一段用来判断固定用语
const HEAD_LENGTH = 600;

interface TextHit {
  errorType: ToolCallErrorType;
  evidence: string;
  basis: 'harness' | 'exit_code';
  /** 只知道失败了、不知道是哪一类：是 shell 命令时，再按输出里的报错细分类别 */
  unclassified?: true;
}

function lastLineOf(text: string): string {
  const tail = text.length > 2000 ? text.slice(-2000) : text;
  const lines = tail.split('\n').map(line => line.trim()).filter(line => line !== '');
  return lines[lines.length - 1] ?? '';
}

/** 从结果正文里找失败的依据。找不到返回 null。 */
function findTextHit(resultJson: string): TextHit | null {
  const structured = unwrapStructuredResult(resultJson);
  const head = structured?.text ?? (resultJson.length > HEAD_LENGTH ? resultJson.slice(0, HEAD_LENGTH) : resultJson);
  const marker = matchHarnessMarker(head, resultJson);
  if (marker != null) return { ...marker, basis: 'harness' };

  if (structured != null) return null;

  // 有的工具框架把退出码写在结尾
  if (exitTailCodeOf(resultJson) != null) {
    return { errorType: 'exec_failed', evidence: truncateEvidence(lastLineOf(resultJson)), basis: 'exit_code', unclassified: true };
  }

  const evidence = extractErrorEvidence(resultJson);
  if (evidence == null) return null;
  const exitCode = exitHeadCodeOf(resultJson);
  return {
    errorType: evidenceBucketOf(evidence) ?? (exitCode != null ? 'exec_failed' : 'tool_error'),
    evidence,
    basis: exitCode != null ? 'exit_code' : 'harness',
  };
}

/** 判断一次工具调用的成败。见文件开头的三级说明。 */
export function resolveToolOutcome(input: ToolOutcomeInput): ToolCallOutcome | null {
  const state = input.state ?? 'completed';
  if (isUnfinishedState(state)) return null;

  // 第一级：适配器已经解析出类别的，直接采用
  if (input.errorType != null) {
    const evidence = input.errorMessage
      ?? (input.resultJson != null ? extractErrorEvidence(input.resultJson) : null)
      ?? state;
    return { status: 'failed', basis: 'source', errorType: input.errorType as ToolCallErrorType, evidence };
  }

  const text = input.resultJson;
  // 正文已被清除，或这次调用没有留下结果：不从正文里找依据
  const readable = text != null && text.trim() !== '' && !text.startsWith(CLEARED_RESULT_PREFIX);
  const hit = readable ? findTextHit(text!) : null;

  // 第一级：来源说失败了。正文能说明种类就用正文，说明不了记为原因不明
  if (isFailureState(state)) {
    if (hit != null) return { status: 'failed', basis: 'source', errorType: hit.errorType, evidence: hit.evidence };
    return {
      status: 'failed',
      basis: 'source',
      errorType: 'unknown',
      evidence: truncateEvidence((input.errorMessage ?? '').trim()) || state,
    };
  }

  // 没有可读的正文：不下结论
  if (!readable) return null;

  // 第二级：来源没有说明，正文里有框架的固定用语或退出码
  if (hit != null) {
    // 结尾只写了退出码：是 shell 命令时，输出里的报错能说明是哪一类
    const detail = hit.unclassified && isShellToolCall(input.toolName) ? shellOutcomeOf(text!, input.argsJson).failure : null;
    if (detail != null) return { status: 'failed', basis: hit.basis, errorType: detail.errorType, evidence: detail.evidence };
    return { status: 'failed', basis: hit.basis, errorType: hit.errorType, evidence: hit.evidence };
  }

  // 第三级：输出里的报错迹象，只在 shell 命令里找
  if (isShellToolCall(input.toolName)) {
    const shell = shellOutcomeOf(text!, input.argsJson);
    if (shell.failure != null) {
      const { errorType, evidence } = shell.failure;
      return { status: 'failed', basis: 'output', errorType, evidence };
    }
    if (shell.suspect != null) {
      return { status: 'suspected', basis: 'output', errorType: 'suspected', evidence: shell.suspect.evidence };
    }
  }

  return null;
}

/** 是否为确定的失败（疑似不算）。 */
export function isConfirmedFailure(outcome: ToolCallOutcome | null | undefined): boolean {
  return outcome?.status === 'failed';
}

/** 读取持久化的一行。行上记录了导入时的结论时直接采用；没有记录（按旧规则导入的行）时按原文重新判断。 */
export function outcomeOfStoredCall(
  row: { toolName?: string; argsJson?: string | null; resultJson?: string | null; state?: string | null; errorType?: string | null; errorMessage?: string | null },
): ToolCallOutcome | null {
  if (isUnfinishedState(row.state)) return null;
  const stored = row.errorType;
  // 按旧规则导入的行：开头是 Exit code: 0 说明命令成功，行上按关键字记下的错误类别不成立，改按原文重新判断
  if (!isFailureState(row.state) && row.resultJson != null && exitHeadCodeOf(row.resultJson) === 0) {
    return resolveToolOutcome({ toolName: row.toolName ?? '', argsJson: row.argsJson, resultJson: row.resultJson, state: row.state });
  }
  if (stored === 'suspected') return { status: 'suspected', basis: 'output', errorType: 'suspected', evidence: row.errorMessage ?? '' };
  if (stored != null) return { status: 'failed', basis: 'source', errorType: stored as ToolCallErrorType, evidence: row.errorMessage ?? '' };
  if (isFailureState(row.state)) {
    return { status: 'failed', basis: 'source', errorType: 'unknown', evidence: row.errorMessage ?? row.state ?? '' };
  }
  if (row.resultJson == null || row.resultJson === '') return null;
  return resolveToolOutcome({
    toolName: row.toolName ?? '',
    argsJson: row.argsJson,
    resultJson: row.resultJson,
    state: row.state,
  });
}
