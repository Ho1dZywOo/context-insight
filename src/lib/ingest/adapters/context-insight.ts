// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { peekSqliteTables } from '../sqlite-detect';
import type { SessionListItem, RawInteraction, ToolCallInfo, TokenUsage } from '../../shared/types';
import type { SessionFileRef, SessionSourceMeta, StoredSessionRow, StoredToolCallFacts, StoredTurnFacts } from './contract';

// 内容级识别（SourceDescriptor.detectContent 能力，格式轴）：ExportMeta
// 格式头（producer 声明表）是强信号；存量旧件无此表回落 Prisma 大写表
// "Session" 启发式（导出库 schema）；其余可读库明确不认领（false）；读不出
// → null。
export function detectContent(filePath: string): boolean | null {
  const tables = peekSqliteTables(filePath);
  if (tables == null) return null;
  if (tables.has('ExportMeta')) return true;
  return tables.has('Session');
}

// 命名层：context_session_<taskId>（及存量前缀）件名即会话身份，与 registry
// sniffFile 的前缀同源；后缀 .db/.sqlite/.sqlite3 均可。
const CONTEXT_EXPORT_NAME_RE = /^(?:context|cannbot)_session_(.+)\.(?:db|sqlite3|sqlite)$/i;

/** 文件路径 → 会话 id（SourceDescriptor.deriveSessionId 能力，身份轴）：
 *  非 sid 命名的导出件身份来自件名，目录名只定位不冒充会话 id。 */
export function deriveSessionId(filePath: string): string | null {
  return CONTEXT_EXPORT_NAME_RE.exec(path.basename(filePath))?.[1] ?? null;
}

// 会话原始文件集（SourceDescriptor.listSessionFiles 能力实现）：导出件一整个
// 文件就是该会话的原件（件内可含多行 Session，但文件本身不可拆）；文件不在
// 盘上 → 空数组（有原件、已缺失）。
export function listSessionFiles(dbPath: string): SessionFileRef[] | null {
  if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) return [];
  return [{ role: 'main', filePath: dbPath, relPath: path.basename(dbPath) }];
}

export function listSessions(dbPath: string): SessionListItem[] {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch {
    return [];
  }

  try {
    const sessions = db.prepare(
      'SELECT id, taskId, query, model, startTime, endTime, totalLlmCallCount, totalTokens FROM "Session" ORDER BY COALESCE(endTime, startTime) DESC'
    ).all() as {
      id: string; taskId: string; query: string | null; model: string | null;
      startTime: string; endTime: string | null; totalLlmCallCount: number; totalTokens: number | null;
    }[];

    // 逐列容错而非合并查询：version/framework 列分属不同代际的导出件
    // （version 先落、framework 后落），合并 SELECT 会在缺任一列的旧件上
    // 整体失败，把另一列也带丢
    const versionBySession: Map<string, string | null> = new Map();
    try {
      const versionRows = db.prepare(
        'SELECT taskId, version FROM "Session"'
      ).all() as { taskId: string; version: string | null }[];
      for (const r of versionRows) versionBySession.set(r.taskId, r.version);
    } catch { /* column may not exist in older exports */ }
    const frameworkBySession: Map<string, string | null> = new Map();
    try {
      const frameworkRows = db.prepare(
        'SELECT taskId, framework FROM "Session"'
      ).all() as { taskId: string; framework: string | null }[];
      for (const r of frameworkRows) frameworkBySession.set(r.taskId, r.framework);
    } catch { /* framework column may not exist in older exports */ }

    return sessions.map(s => ({
      id: s.taskId,
      createdAt: new Date(s.startTime).toISOString(),
      endedAt: s.endTime ? new Date(s.endTime).toISOString() : null,
      firstQuery: s.query,
      turnCount: s.totalLlmCallCount,
      modelName: s.model,
      totalTokens: s.totalTokens ?? 0,
      version: versionBySession.get(s.taskId) ?? null,
      framework: frameworkBySession.get(s.taskId) ?? null,
    }));
  } finally {
    db.close();
  }
}

/** Session 行的列按类型防御读取：导出件 schema 分代际演进，缺列 / 列值为
 *  非预期类型时取缺省，不因一列带丢整行。 */
function readString(row: Record<string, unknown>, col: string): string | null {
  const v = row[col];
  return typeof v === 'string' ? v : null;
}

function readNumber(row: Record<string, unknown>, col: string): number {
  const v = row[col];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function readNullableNumber(row: Record<string, unknown>, col: string): number | null {
  const v = row[col];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// 会话行原样读出（SourceDescriptor.readSessionRow 能力）：SELECT * 而非点名列
// （与 opencode 同款纪律）：导出件 schema 演进加列不炸旧读方，字段防御读取兜底。
export function readSessionRow(dbPath: string, sessionId: string): StoredSessionRow | null {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch {
    return null;
  }

  try {
    const row = db.prepare('SELECT * FROM "Session" WHERE taskId = ?').get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;

    return {
      framework: typeof row.framework === 'string' ? row.framework : undefined,
      version: readString(row, 'version'),
      parentId: (readString(row, 'parentId') || null),
      title: readString(row, 'label'),
      directory: readString(row, 'directory'),
      summaryAdditions: readNumber(row, 'summaryAdditions'),
      summaryDeletions: readNumber(row, 'summaryDeletions'),
      summaryFiles: readNumber(row, 'summaryFiles'),
      query: readString(row, 'query'),
      model: readString(row, 'model'),
      startTime: typeof row.startTime === 'string' ? row.startTime : new Date(0).toISOString(),
      endTime: readString(row, 'endTime'),
      totalTokens: readNumber(row, 'totalTokens'),
      totalInputTokens: readNumber(row, 'totalInputTokens'),
      totalOutputTokens: readNumber(row, 'totalOutputTokens'),
      totalReasoningTokens: readNumber(row, 'totalReasoningTokens'),
      totalCacheReadTokens: readNumber(row, 'totalCacheReadTokens'),
      totalCacheWriteTokens: readNumber(row, 'totalCacheWriteTokens'),
      totalCost: readNumber(row, 'totalCost'),
      totalLatencyMs: readNumber(row, 'totalLatencyMs'),
      totalToolCallCount: readNumber(row, 'totalToolCallCount'),
      totalLlmCallCount: readNumber(row, 'totalLlmCallCount'),
      totalSkillLoadCount: readNumber(row, 'totalSkillLoadCount'),
      totalSubagentCount: readNumber(row, 'totalSubagentCount'),
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

// 会话级身份声明（SourceDescriptor.readSessionMeta 能力，身份轴）：容器
// 导出件里的会话身份在 Session 行（framework 可能带 -proxy 记录类后缀，
// 导出时已定型——透传不重拼）。由 readSessionRow 派生，两个能力读同一行。
export function readSessionMeta(dbPath: string, sessionId: string): SessionSourceMeta | null {
  const row = readSessionRow(dbPath, sessionId);
  if (!row) return null;
  return {
    framework: row.framework,
    version: row.version,
    parentId: row.parentId,
    title: row.title,
    directory: row.directory,
    summaryAdditions: row.summaryAdditions,
    summaryDeletions: row.summaryDeletions,
    summaryFiles: row.summaryFiles,
  };
}

// 逐轮落库事实（SourceDescriptor.readStoredTurns 能力）：导出件是库快照，
// 输入消息快照 / 上下文占用 / 首 token 时延 / 采样参数 / 工具调用错误结论
// 这些列 RawInteraction 带不回来，按 turnIndex + toolCallId 原样交给 data-service 盖回。
export function readStoredTurns(dbPath: string, sessionId: string): StoredTurnFacts[] | null {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch {
    return null;
  }

  try {
    const session = db.prepare('SELECT id FROM "Session" WHERE taskId = ?').get(sessionId) as { id: string } | undefined;
    if (!session) return null;
    const turns = db.prepare('SELECT * FROM "Turn" WHERE sessionId = ? ORDER BY turnIndex').all(session.id) as Record<string, unknown>[];
    const toolCalls = turns.length > 0
      ? (db.prepare(`SELECT * FROM "ToolCall" WHERE turnId IN (${turns.map(() => '?').join(',')})`).all(...turns.map(t => t.id as string)) as Record<string, unknown>[])
      : [];
    const toolCallsByTurn = new Map<string, StoredToolCallFacts[]>();
    for (const tc of toolCalls) {
      const list = toolCallsByTurn.get(tc.turnId as string) ?? [];
      list.push({ toolCallId: tc.toolCallId as string, errorType: readString(tc, 'errorType'), errorMessage: readString(tc, 'errorMessage') });
      toolCallsByTurn.set(tc.turnId as string, list);
    }
    return turns.map(t => ({
      turnIndex: readNumber(t, 'turnIndex'),
      contentJson: readString(t, 'contentJson'),
      inputMessagesJson: readString(t, 'inputMessagesJson'),
      inputMessagesCount: readNumber(t, 'inputMessagesCount'),
      inputMessagesTokens: readNumber(t, 'inputMessagesTokens'),
      contextWindowPct: readNullableNumber(t, 'contextWindowPct'),
      ttftMs: readNullableNumber(t, 'ttftMs'),
      temperature: readNullableNumber(t, 'temperature'),
      maxTokens: readNullableNumber(t, 'maxTokens'),
      toolCalls: toolCallsByTurn.get(t.id as string) ?? [],
    }));
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export function readSession(dbPath: string, sessionId: string): RawInteraction[] {
  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch {
    return [];
  }

  try {
    const session = db.prepare(
      'SELECT id, taskId FROM "Session" WHERE taskId = ?'
    ).get(sessionId) as { id: string; taskId: string } | undefined;

    if (!session) return [];

    const turns = db.prepare(
      'SELECT * FROM "Turn" WHERE sessionId = ? ORDER BY turnIndex'
    ).all(session.id) as TurnRow[];

    if (turns.length === 0) return [];

    const turnIds = turns.map(t => t.id);

    const toolCalls = turnIds.length > 0
      ? (db.prepare(
          `SELECT * FROM "ToolCall" WHERE turnId IN (${turnIds.map(() => '?').join(',')})`
        ).all(...turnIds) as ToolCallRow[])
      : [];

    const skillEvents = turnIds.length > 0
      ? (db.prepare(
          `SELECT * FROM "SkillEvent" WHERE turnId IN (${turnIds.map(() => '?').join(',')})`
        ).all(...turnIds) as SkillEventRow[])
      : [];

    const toolCallsByTurn = new Map<string, ToolCallInfo[]>();
    for (const tc of toolCalls) {
      const info: ToolCallInfo = {
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        argsJson: tc.argsJson,
        resultJson: tc.resultJson,
        state: tc.state,
      };
      // 工具起止时刻是快照里的事实（原生导入时从来源解析出来的），原样带回；
      // 缺列 / 空值的旧导出件不带，切分管线照旧降级
      const startedMs = tc.startedAt ? new Date(tc.startedAt).getTime() : NaN;
      const completedMs = tc.completedAt ? new Date(tc.completedAt).getTime() : NaN;
      if (!Number.isNaN(startedMs)) info.startedAt = startedMs;
      if (!Number.isNaN(completedMs)) info.completedAt = completedMs;
      if (!toolCallsByTurn.has(tc.turnId)) toolCallsByTurn.set(tc.turnId, []);
      toolCallsByTurn.get(tc.turnId)!.push(info);
    }

    const result: RawInteraction[] = [];

    for (const t of turns) {
      const createdTs = (t.createdAt_ts ?? t.createdAt) ? new Date(t.createdAt_ts ?? t.createdAt).getTime() : 0;
      const completedTs = t.completedAt ? new Date(t.completedAt).getTime() : undefined;

      const timeInfo = {
        created: createdTs,
        completed: completedTs,
      };

      const latency = (t.latencyMs ?? 0) || (completedTs && createdTs ? completedTs - createdTs : null);

      const totalTokens = t.totalTokens ?? 0;
      const inputTokens = t.inputTokens ?? 0;
      const outputTokens = t.outputTokens ?? 0;
      const reasoningTokens = t.reasoningTokens ?? 0;
      const cacheReadTokens = t.cacheReadTokens ?? 0;
      const cacheWriteTokens = t.cacheWriteTokens ?? 0;

      const usage: TokenUsage | null = {
        total: totalTokens,
        input: inputTokens,
        output: outputTokens,
        reasoning: reasoningTokens,
        cacheRead: cacheReadTokens,
        cacheWrite: cacheWriteTokens,
        cost: 0,
        inputMessagesTokens: inputTokens + cacheReadTokens + cacheWriteTokens,
      };

      let model: string | null = null;
      if (t.modelId) {
        model = t.providerId && t.modelId ? `${t.providerId}/${t.modelId}` : t.modelId;
      } else if (t.model) {
        model = t.model;
      }

      result.push({
        role: t.role,
        content: t.content ?? t.contentSummary ?? null,
        timestamp: new Date(createdTs || Date.now()).toISOString(),
        timeInfo,
        agent: t.agentName ?? null,
        subagent_name: t.subagentName ?? null,
        subagent_session_id: t.subagentSessionId ?? null,
        subagent_type: null,
        tool_calls: toolCallsByTurn.has(t.id) ? toolCallsByTurn.get(t.id)! : null,
        usage,
        model,
        modelID: t.modelId ?? null,
        providerID: t.providerId ?? null,
        latency,
        finish_reason: t.finishReason ?? null,
      });
    }

    return result;
  } finally {
    db.close();
  }
}

interface TurnRow {
  id: string;
  sessionId: string;
  turnIndex: number;
  role: string;
  content: string | null;
  contentJson: string | null;
  contentSummary: string | null;
  agentName: string | null;
  subagentName: string | null;
  subagentSessionId: string | null;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  createdAt_ts: string | null;
  completedAt: string | null;
  latencyMs: number;
  ttftMs: number | null;
  model: string | null;
  modelId: string | null;
  providerId: string | null;
  finishReason: string | null;
  isSubagent: number;
  createdAt: string;
}

interface ToolCallRow {
  id: string;
  turnId: string;
  toolCallId: string;
  toolName: string;
  argsJson: string | null;
  resultJson: string | null;
  state: string;
  startedAt?: string | null;
  completedAt?: string | null;
}

interface SkillEventRow {
  id: string;
  turnId: string;
  skillName: string;
  eventType: string;
}
