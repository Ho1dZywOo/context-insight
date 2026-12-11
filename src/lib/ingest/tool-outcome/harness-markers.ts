// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 工具框架写在结果开头的固定用语。这些用语只由框架产生，出现即说明这次调用失败，
// 用语本身也说明了失败的种类。

import type { ToolCallErrorType } from './types';
import { truncateEvidence } from './evidence';

export interface HarnessMarkerHit {
  errorType: ToolCallErrorType;
  evidence: string;
}

interface HarnessMarker {
  errorType: ToolCallErrorType;
  re: RegExp;
  /** 用语后面还跟着具体原因、原因不同类别不同的，按原因归类 */
  classify?: (reason: string) => ToolCallErrorType;
}

/** 「Error executing tool …」「Subagent failed …」后面的原因各不相同：参数传错是调用方的问题，
 *  限流、连不上是外部服务的问题，用户拒绝是用户做的决定。 */
function wrappedErrorTypeOf(reason: string): ToolCallErrorType {
  if (/timed out\b/i.test(reason)) return 'timeout';
  const http = reason.match(/\bHTTP (\d{3})\b/);
  if (http != null) {
    if (http[1]!.startsWith('5') || http[1] === '429') return 'server_error';
    if (http[1] === '403') return 'permission';
    return 'bad_args';
  }
  if (/user (?:rejected|dismissed)/i.test(reason)) return 'user_declined';
  if (/unauthorized|access token|permission denied/i.test(reason)) return 'permission';
  if (/invalid ?parameter|validation error|is required|unknown |not found|does not exist|disallowed|consent/i.test(reason)) return 'bad_args';
  if (/usage limit|cannot connect|resource_unavailable|internal error|connection error/i.test(reason)) return 'server_error';
  return 'server_error';
}

// 逐条对照各框架的实际结果整理。前面的规则先匹配。
// 退出码、<tool_use_error> 这两种形态由 evidence.ts 负责，不在此重复。
export const HARNESS_MARKERS: readonly HarnessMarker[] = [
  { errorType: 'interrupted', re: /^\s*\[Tool execution was interrupted\]/ },
  { errorType: 'interrupted', re: /^\s*Tool execution aborted\b/ },
  // 取消子任务本身成功时写的是 Task cancelled successfully，不算失败
  { errorType: 'interrupted', re: /^\s*Task cancelled\b(?! successfully)/ },
  { errorType: 'interrupted', re: /^\s*The user aborted the (?:command|request|operation)\b/i },
  { errorType: 'user_declined', re: /^\s*The user (?:rejected|denied) (?:permission|this (?:action|request|tool call))\b/i },
  { errorType: 'user_declined', re: /^\s*The user dismissed this (?:question|prompt)\b/i },
  { errorType: 'timeout', re: /^\s*Request timed out\b/ },
  // Claude Code 的命令工具：超时的命令被终止后，退出码后面跟着超时说明
  { errorType: 'timeout', re: /^\s*Exit code -?\d+\s*\n?Command timed out after\b/ },
  { errorType: 'timeout', re: /^\s*MCP error -\d+: Request timed out\b/ },
  { errorType: 'permission', re: /^\s*\[permission-guard\]/ },
  { errorType: 'permission', re: /^\s*PermissionDenied:?\b/ },
  { errorType: 'permission', re: /^\s*Permission to use [^\n]+ has been denied\b/ },
  { errorType: 'permission', re: /^\s*permission denied:/ },
  { errorType: 'bad_args', re: /^\s*The arguments provided to the tool are invalid\b/ },
  { errorType: 'bad_args', re: /^\s*The [A-Za-z_]+ tool was called with invalid arguments\b/ },
  { errorType: 'not_found', re: /^\s*File not found:/ },
  { errorType: 'not_found', re: /^\s*File does not exist\b/ },
  { errorType: 'not_found', re: /^\s*Skill "[^"\n]+" not found\b/ },
  { errorType: 'not_found', re: /^\s*No such skill available\b/ },
  { errorType: 'tool_error', re: /^\s*Could not find (?:oldString|the old string) in the file\b/ },
  { errorType: 'tool_error', re: /^\s*Found multiple matches for (?:oldString|the old string)\b/ },
  { errorType: 'tool_error', re: /^\s*(?:ripgrep execution failed|Cannot read binary file|cannot start stage)\b/ },
  { errorType: 'server_error', re: /^\s*StatusCode: non 2xx status code\b/ },
  { errorType: 'server_error', re: /^\s*MCP error -\d+:/ },
  { errorType: 'server_error', re: /^\s*Error executing tool\b/, classify: wrappedErrorTypeOf },
  { errorType: 'server_error', re: /^\s*Transport error \(/ },
  { errorType: 'server_error', re: /^\s*Subagent failed\b/, classify: wrappedErrorTypeOf },
];

// opencode 的命令工具把这次调用的说明放在结果末尾的 <shell_metadata> 里，
// 命令超时或被用户中止时只在这里说明，正文里没有别的标志。
const SHELL_METADATA_RE = /<shell_metadata>\s*([^<]{0,400})<\/shell_metadata>/;
const SHELL_METADATA_SIGNALS: readonly HarnessMarker[] = [
  { errorType: 'timeout', re: /shell tool terminated command after exceeding timeout/ },
  { errorType: 'interrupted', re: /User aborted the command/ },
];

/** 固定用语查询用的结果开头前缀。存量数据没有记录类别，查询时按这些前缀取回候选行。 */
export const TOOL_OUTCOME_QUERY_OR: Array<{ resultJson: { startsWith: string } }> = [
  '[Tool execution was interrupted',
  '[permission-guard]',
  'Tool execution aborted',
  'Task cancelled',
  'Request timed out',
  'PermissionDenied',
  'permission denied:',
  'The arguments provided to the tool are invalid',
  'The user rejected permission',
  'The user dismissed this question',
  'File not found:',
  'File does not exist',
  'Skill "',
  'MCP error -',
  'Error executing tool',
  'Transport error (',
  'Subagent failed',
  'StatusCode: non 2xx',
  'Could not find oldString',
  'Found multiple matches for oldString',
].map(prefix => ({ resultJson: { startsWith: prefix } }));

function firstLine(text: string): string {
  const end = text.indexOf('\n');
  return end === -1 ? text : text.slice(0, end);
}

/** 在一段文本里找固定用语。head 是判断「开头」的那一段（结果的开头或结构化结果里的消息），
 *  whole 是完整结果（用于看末尾的 <shell_metadata>）。没有命中返回 null。 */
export function matchHarnessMarker(head: string, whole: string = head): HarnessMarkerHit | null {
  for (const marker of HARNESS_MARKERS) {
    if (marker.re.test(head)) {
      const line = firstLine(head).trim();
      return { errorType: marker.classify?.(line) ?? marker.errorType, evidence: truncateEvidence(line) };
    }
  }
  const tail = whole.length > 2000 ? whole.slice(-2000) : whole;
  const metadata = tail.match(SHELL_METADATA_RE);
  if (metadata != null) {
    for (const marker of SHELL_METADATA_SIGNALS) {
      if (marker.re.test(metadata[1])) {
        return { errorType: marker.errorType, evidence: truncateEvidence(metadata[1].trim()) };
      }
    }
  }
  return null;
}
