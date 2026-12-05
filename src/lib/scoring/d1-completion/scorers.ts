// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// D1 评分器：D1.stopReason~verifiedRun 代码直算（v1 资产迁移）+ D1.acceptance/goalCoverage LLM（judge 基建实例化）。

import { Scorer, okResult, notApplicable, ev, round2, type ScorerContext } from '../core/scorer';
import type { ScoreItemSchema } from '../core/schema';
import type { SubItemResult } from '../core/types';
import { ChecklistJudgeScorer, CoverageJudgeScorer } from '../core/judge';
import { findLastVerifiedRun, lastWriteSeq, isCodeWrite } from '../core/test-parser';
import { countsText, parseReportedFraction, parseTaskCounts, taskCountScore, type TaskCounts, type TaskCountsForm } from '../core/task-counts';
import { extractFilePath } from '@/lib/file-restore';
import type { ScoreToolCall } from '../core/assembler/types';

const item = (id: string): ScoreItemSchema => ({
  id,
  dimension: 'D1',
  name: { 'D1.stopReason': '结束原因', 'D1.selfReport': '自报完成态', 'D1.planReconcile': '计划对账', 'D1.verifiedRun': '验证证据', 'D1.acceptance': '验收清单对账', 'D1.goalCoverage': '目标覆盖对账' }[id] ?? id,
  scorerKind: 'rule',
});

// ── D1.stopReason 结束原因（前置门的原料；truncated 由执行器整卡中止）──

class FinishReasonScorer extends Scorer {
  readonly id = 'D1.stopReason';
  readonly needs = ['finishReason'] as const;

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const fr = ctx.input.finishReason;
    const map: Record<string, { verdict: string; label: string }> = {
      normal: { verdict: 'normal', label: '正常结束' },
      error: { verdict: 'error', label: '错误崩溃' },
      truncated: { verdict: 'truncated', label: '上下文截断' },
      unknown: { verdict: 'unknown', label: '无法确定（记录里没有任务的结束状态）' },
    };
    const m = map[fr] ?? map.unknown;
    return okResult(ctx.def, {
      verdict: m.verdict,
      value: m.label,
      ...(fr === 'normal' ? { score: 1 } : fr === 'error' ? { score: 0 } : {}),   // 完成度分：unknown 不掺
      formula: `任务结束的方式：${m.label}`,
    });
  }
}

// ── D1.selfReport 自报完成态（末次 TodoWrite）───────────────────────

export function extractTodoSteps(toolCalls: ScoreToolCall[]): Array<{ content: string; status: string }> | null {
  const todoCalls = toolCalls.filter(tc => {
    const n = tc.toolName.toLowerCase();
    return n === 'todowrite' || n === 'todo_write' || n === 'todo';
  });
  if (todoCalls.length === 0) return null;
  const last = todoCalls[todoCalls.length - 1];
  if (!last.argsJson) return null;
  try {
    const parsed = JSON.parse(last.argsJson) as { todos?: Array<{ content?: unknown; status?: unknown }> };
    if (!Array.isArray(parsed.todos) || parsed.todos.length === 0) return null;
    const steps = parsed.todos
      .map(t => ({ content: typeof t.content === 'string' ? t.content : '', status: typeof t.status === 'string' ? t.status : '' }))
      .filter(t => t.content.length > 0);
    return steps.length > 0 ? steps : null;
  } catch {
    return null;
  }
}

/** 没有待办清单时的自报：末尾几条助手消息里最后一处带计数的汇报（「已完成 54/57」） */
function reportedCounts(ctx: ScorerContext): SubItemResult {
  const reports = ctx.input.turns
    .filter(t => !t.isSubagent && t.role === 'assistant' && (t.content ?? '').trim().length > 0)
    .slice(-5)
    .reverse();
  for (const turn of reports) {
    const counts = parseReportedFraction(turn.content ?? '');
    if (!counts) continue;
    const completed = counts.failed === 0 && counts.unsettled === 0;
    return okResult(ctx.def, {
      verdict: completed ? 'completed' : 'incomplete',
      value: countsText(counts),
      score: taskCountScore(counts),
      formula: `第 ${turn.turnIndex} 轮 agent 自己报告：${countsText(counts)} → 报告为${completed ? '已完成' : '未完成'}`,
      evidence: [ev(turn.turnIndex, `自报：${countsText(counts)}`)],
      note: 'agent 自己说做完了不算数，做没做成要看验证结果',
    });
  }
  return notApplicable(ctx.def, '没有待办清单，末尾的汇报里也没有任务计数，无法评判');
}

class SelfReportScorer extends Scorer {
  readonly id = 'D1.selfReport';
  readonly needs = ['toolCalls', 'turns'] as const;

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const steps = extractTodoSteps(ctx.input.toolCalls);
    if (!steps) return reportedCounts(ctx);
    const open = steps.filter(s => !['completed', 'done'].includes(s.status.toLowerCase()));
    const verdict = open.length === 0 ? 'completed' : 'incomplete';
    return okResult(ctx.def, {
      verdict,
      value: `${steps.length - open.length}/${steps.length}`,
      score: round2((steps.length - open.length) / steps.length),   // 完成度分 = 已勾 / 总数
      formula: `最后一份待办清单共 ${steps.length} 项，其中 ${open.length} 项没有勾选 → 报告为${verdict === 'completed' ? '已完成' : '未完成'}`,
      evidence: open.slice(0, 5).map(s => ev(null, `未勾：${s.content.slice(0, 60)}`)),
      note: 'agent 自己说做完了不算数；说做完了却没有验证，按可疑处理',
    });
  }
}

// ── D1.planReconcile 计划对账（v1 computePlanDeviation 迁移，只取两端）──

function tokenizeStep(step: string): string[] {
  const out = new Set<string>();
  const lower = step.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9_\-./]{2,}/g)) out.add(m[0]);
  for (const m of lower.matchAll(/[一-鿿]+/g)) {
    const run = m[0];
    if (run.length <= 2) out.add(run);
    else for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2));
  }
  return [...out];
}

const HIGH_PLAN = 0.8;
const LOW_PLAN = 0.5;

class PlanDeviationScorer extends Scorer {
  readonly id = 'D1.planReconcile';
  readonly needs = ['toolCalls'] as const;

  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const steps = extractTodoSteps(ctx.input.toolCalls);
    if (!steps) return notApplicable(ctx.def, '缺少 TodoWrite 计划声明，无法评判');

    const searchSpace = ctx.input.toolCalls
      .filter(tc => {
        const n = tc.toolName.toLowerCase();
        return n !== 'todowrite' && n !== 'todo_write' && n !== 'todo';
      })
      .map(tc => ({
        tc,
        text: `${tc.argsJson ?? ''}\n${(tc.resultJson ?? '').slice(0, 20000)}`.toLowerCase(),
      }));

    const matches = steps.map(step => {
      const tokens = tokenizeStep(step.content);
      let hit: { turnIndex: number; tool: string } | null = null;
      for (const s of searchSpace) {
        const found = tokens.filter(t => s.text.includes(t));
        const ok = found.length >= 2 || (found.length >= 1 && found[0].length >= 4);
        if (ok) { hit = { turnIndex: s.tc.turnIndex, tool: s.tc.toolName }; break; }
      }
      return { step: step.content, matched: hit !== null, hit };
    });

    const total = steps.length;
    const matched = matches.filter(m => m.matched).length;
    const ratio = total === 0 ? 0 : matched / total;
    const verdict = ratio >= HIGH_PLAN ? 'high' : ratio < LOW_PLAN ? 'low' : 'mid';

    return okResult(ctx.def, {
      verdict,
      value: round2(ratio),
      score: round2(ratio),   // 完成度分 = 计划对账率
      unit: 'ratio',
      formula: `计划里共 ${total} 个步骤，其中 ${matched} 个能在操作记录里找到执行痕迹（${round2(ratio)}）；执行痕迹很多算好，很少算差`,
      evidence: matches.filter(m => !m.matched).slice(0, 5).map(m => ev(null, `无痕迹：${m.step.slice(0, 60)}`))
        .concat(matches.filter(m => m.matched).slice(0, 3).map(m => ev(m.hit!.turnIndex, `「${m.step.slice(0, 40)}」→ ${m.hit!.tool}`))),
      note: '只有在操作记录里留了痕迹的步骤才算做过',
    });
  }
}

// ── D1.verifiedRun 验证证据（白名单 + 时序：最后一次改代码之后）───────
// 改代码口径（isCodeWrite，与 D3.testResults 共用）：源码/配置/构建文件算，
// 纯文档写不算——测试跑完后只补文档的收尾不该把验证窗口推到最后。

/** 没跑验证命令时的运行状态：最后一次读回的任务计数（编排型会话的「验证」就是看运行结果）。
 *  进度行里会混着分支、子检查的进度（「branch-2 100%（26/26）」），而这次运行的任务总数只会随着
 *  重试、子图增加：取进度行里最大的那个总数，运行状态 = 这个总数下最后一处进度 */
function readStatus(ctx: ScorerContext): SubItemResult | null {
  const reads: Array<{ tc: ScoreToolCall; counts: TaskCounts; form: TaskCountsForm }> = [];
  for (const tc of ctx.input.toolCalls) {
    const parsed = tc.resultJson ? parseTaskCounts(tc.resultJson) : null;
    if (parsed) reads.push({ tc, ...parsed });
  }
  const progress = reads.filter(r => r.form === 'progress');
  const runTotal = Math.max(0, ...progress.map(r => r.counts.total));
  const hit = (runTotal > 0 ? [...progress].reverse().find(r => r.counts.total === runTotal) : null)
    ?? [...reads].reverse().find(r => r.form === 'status-words')
    ?? [...reads].reverse().find(r => r.form === 'fraction')
    ?? null;
  if (!hit) return null;
  const { tc, counts } = hit;
  const passed = counts.failed === 0 && counts.unsettled === 0;
  return okResult(ctx.def, {
    verdict: passed ? 'passed' : 'failed',
    value: countsText(counts),
    score: taskCountScore(counts),
    formula: `最后一次读到的测试进度：${countsText(counts)} → ${passed ? '全部通过' : '有失败或未结束的任务'}`,
    evidence: [ev(tc.turnIndex, `读到的测试进度：${countsText(counts)}`)],
    note: passed ? undefined : '以最后一次读到的整体进度为准',
  });
}

const UNPARSED_RUN_VALUE = '运行了测试但读不出结果';

class VerificationScorer extends Scorer {
  readonly id = 'D1.verifiedRun';
  readonly needs = ['toolCalls'] as const;

  /** 一个 run 里「验证」有两种：跑了测试命令，或者主控读了运行结果。测试命令跑了但读不出计数时，
   *  不停在「不可解析」上，接着看最后读到的任务计数；两边的线索都留在卡上 */
  async run(ctx: ScorerContext): Promise<SubItemResult> {
    const byCommand = await this.byCommand(ctx);
    if (byCommand.verdict !== 'none' || byCommand.value !== UNPARSED_RUN_VALUE) return byCommand;
    const status = readStatus(ctx);
    if (!status) return byCommand;
    const unparsed = byCommand.evidence.map(e => `第 ${e.turnIndex} 轮的测试输出读不出通过数量`).join('、');
    return { ...status, note: [status.note, `${unparsed}，改为看任务完成情况`].filter(Boolean).join('；') };
  }

  private async byCommand(ctx: ScorerContext): Promise<SubItemResult> {
    const since = lastWriteSeq(ctx.input.toolCalls, tc => isCodeWrite(tc.toolName, tc.argsJson));
    const last = findLastVerifiedRun(ctx.input.toolCalls, { sinceSeq: since });
    if (!last) {
      const status = readStatus(ctx);
      if (status) return status;
      // 指到最后一次改代码的轮次——用户可跳过去自查之后是否真的没验证
      const lastWrite = since >= 0 ? ctx.input.toolCalls.find(tc => tc.seq === since) : undefined;
      return okResult(ctx.def, {
        verdict: 'none',
        value: since >= 0 ? '改代码后没有运行测试' : '没有运行测试',
        formula: '最后一次修改代码之后，没有运行测试命令（如 npm test / pytest / make / ctest）',
        evidence: lastWrite ? [ev(lastWrite.turnIndex, `最后一次改代码：${extractFilePath(lastWrite.argsJson) ?? lastWrite.toolName}`)] : [],
        note: '只把测试命令当作测试，避免把其他命令误认为测试',
      });
    }
    const { call, summary } = last;
    if (summary && summary.failed === 0 && summary.passed > 0) {
      return okResult(ctx.def, {
        verdict: 'passed',
        value: `${summary.passed} passed`,
        score: 1,
        formula: `最后一次修改代码之后，第 ${call.turnIndex} 轮运行了 ${summary.framework}：${summary.passed} 个通过 / ${summary.skipped} 个跳过`,
        evidence: [ev(call.turnIndex, `验证命令（${summary.framework}）`)],
      });
    }
    if (summary && summary.failed > 0) {
      return okResult(ctx.def, {
        verdict: 'failed',
        value: `${summary.passed} passed / ${summary.failed} failed`,
        score: 0,
        formula: `第 ${call.turnIndex} 轮运行 ${summary.framework}：${summary.passed} 个通过 / ${summary.failed} 个失败`,
        evidence: [ev(call.turnIndex, `验证失败（${summary.framework}）`)],
      });
    }
    return okResult(ctx.def, {
      verdict: 'none',
      value: UNPARSED_RUN_VALUE,
      formula: `第 ${call.turnIndex} 轮运行了测试命令，但输出里没有通过和失败的数量，按没有测试计`,
      evidence: [ev(call.turnIndex, '测试输出读不出通过数量')],
    });
  }
}

// ── 汇总导出 ────────────────────────────────────────────────

export function d1Scorers(): Scorer[] {
  return [
    new FinishReasonScorer(),
    new SelfReportScorer(),
    new PlanDeviationScorer(),
    new VerificationScorer(),
    new ChecklistJudgeScorer(item('D1.acceptance'), {
      declaration: input => input.workflowDecl?.acceptance ?? null,
      declarationLabel: '验收清单',
      completionScore: true,
      itemStatuses: ['met', 'unmet', 'not-run', 'unidentifiable'],
      failStatuses: ['unmet', 'not-run'],
      failVerdict: 'unmet',
      passVerdict: 'met',
      fallbackVerdict: 'na',
    }),
    new CoverageJudgeScorer(item('D1.goalCoverage'), { completionScore: true }),
  ];
}
