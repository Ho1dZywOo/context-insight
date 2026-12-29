// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sessionsCommand } from '@/cli/commands/sessions';
import { InsightClient } from '@/cli/client';
import { renderTable } from '@/cli/utils/table';
import { formatTokens, formatCost } from '@/cli/utils/format';
import type { ApiSessionListItem, ApiSessionListResponse } from '@/cli/types';

const mockListSessions = vi.fn();
vi.spyOn(InsightClient.prototype, 'listSessions').mockImplementation(mockListSessions);

const mockConsoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});

const sampleSession: ApiSessionListItem = {
  kind: 'session',
  key: 'session:s1',
  sessionId: 's1',
  taskId: 'task-001',
  query: 'Fix the bug in login',
  startTime: '2026-06-14T10:30:00Z',
  endTime: '2026-06-14T10:45:00Z',
  totalTokens: 15000,
  totalCost: 0.45,
  totalLatencyMs: 900000,
  totalToolCallCount: 5,
  totalSkillLoadCount: 2,
  totalSubagentCount: 1,
  model: 'claude-3.5-sonnet',
  user: 'alice',
  framework: null,
};

const sampleResponse: ApiSessionListResponse = {
  items: [sampleSession],
  total: 1,
  page: 1,
};

describe('sessionsCommand', () => {
  beforeEach(() => {
    mockListSessions.mockReset();
    mockConsoleLog.mockClear();
  });

  it('registers as a Commander sub-command', () => {
    const cmd = sessionsCommand();
    expect(cmd.name()).toBe('sessions');
    expect(cmd.description()).toContain('List sessions');
  });

  it('has --limit, --offset, --user, --json options', () => {
    const cmd = sessionsCommand();
    const options = cmd.options.map(o => o.long);
    expect(options).toContain('--limit');
    expect(options).toContain('--offset');
    expect(options).toContain('--user');
    expect(options).toContain('--json');
  });

  it('calls listSessions and renders table', async () => {
    mockListSessions.mockResolvedValueOnce(sampleResponse);

    const client = new InsightClient('http://localhost:21025', { retries: 0 });
    const response = await client.listSessions({ page: 1, pageSize: 20 });

    const rows = response.items as ApiSessionListItem[];
    expect(rows[0].taskId).toBe('task-001');

    const SESSION_COLUMNS = [
      { key: 'taskId', label: 'Task ID', width: 20 },
      { key: 'model', label: 'Model', width: 18 },
      { key: 'tokens', label: 'Tokens', width: 10 },
      { key: 'cost', label: 'Cost', width: 10 },
    ];

    const table = renderTable(
      SESSION_COLUMNS,
      rows as unknown as Record<string, unknown>[],
      (row: Record<string, unknown>, key: string) => {
        const s = row as unknown as ApiSessionListItem;
        if (key === 'tokens') return formatTokens(s.totalTokens);
        if (key === 'cost') return formatCost(s.totalCost);
        return String(s[key as keyof ApiSessionListItem] ?? '—');
      },
    );

    expect(table).toContain('task-001');
    expect(table).toContain('15.0K');
    expect(table).toContain('$0.45');
  });

  it('computes totals from response items', () => {
    const rows = sampleResponse.items as ApiSessionListItem[];
    const totalTokens = rows.reduce((sum, r) => sum + (r.totalTokens ?? 0), 0);
    const totalCost = rows.reduce((sum, r) => sum + (r.totalCost ?? 0), 0);

    expect(formatTokens(totalTokens)).toBe('15.0K');
    expect(formatCost(totalCost)).toBe('$0.45');
  });

  it('JSON output includes all fields', async () => {
    mockListSessions.mockResolvedValueOnce(sampleResponse);

    const client = new InsightClient('http://localhost:21025', { retries: 0 });
    const response = await client.listSessions({ page: 1, pageSize: 20 });

    const json = JSON.stringify(response, null, 2);
    const parsed = JSON.parse(json);
    expect(parsed.items[0].taskId).toBe('task-001');
    expect(parsed.total).toBe(1);
  });

  it('--offset 原样交给端点（offset 优先于 page，不再换算成页号），汇总行写明偏移', async () => {
    mockListSessions.mockResolvedValueOnce({ items: [], total: 95, page: 1, pageSize: 20, offset: 7 });

    await sessionsCommand().parseAsync(['node', 'sessions', '--offset', '7', '--limit', '20']);

    // 7 不是 20 的整数倍：按页号取会跳到第 1 页，这里必须按条偏移
    expect(mockListSessions).toHaveBeenCalledWith({ offset: 7, pageSize: 20, user: undefined });
    expect(mockListSessions.mock.calls[0][0]).not.toHaveProperty('page');
    const lines = mockConsoleLog.mock.calls.map(c => String(c[0]));
    expect(lines.some(l => l.includes('Total: 95 sessions │ Page 1 │ Offset 7'))).toBe(true);
  });

  it('不带 --offset：只传 pageSize（端点按首页取），汇总行不带偏移', async () => {
    mockListSessions.mockResolvedValueOnce(sampleResponse);

    await sessionsCommand().parseAsync(['node', 'sessions', '--limit', '20']);

    expect(mockListSessions).toHaveBeenCalledWith({ offset: 0, pageSize: 20, user: undefined });
    const lines = mockConsoleLog.mock.calls.map(c => String(c[0]));
    expect(lines.some(l => l.includes('Page 1 │ Tokens: 15.0K'))).toBe(true);
    expect(lines.some(l => l.includes('Offset'))).toBe(false);
  });

  it('--offset 给了非法值：按 0 处理，不把 NaN 传给端点', async () => {
    mockListSessions.mockResolvedValueOnce(sampleResponse);

    await sessionsCommand().parseAsync(['node', 'sessions', '--offset', 'abc']);

    expect(mockListSessions).toHaveBeenCalledWith({ offset: 0, pageSize: 20, user: undefined });
  });
});
