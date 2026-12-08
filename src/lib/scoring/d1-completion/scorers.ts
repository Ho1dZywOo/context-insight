// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// D1 评分器：D1.stopReason / selfReport / verifiedRun 代码直算 + D1.acceptance / goalCoverage LLM（judge 基建实例化）。
// agent 列的待办清单不在这里按步骤对账：一个步骤有没有真的做，要看操作内容才知道，交给目标覆盖（评审模型）核对。

import { Scorer, okResult, notApplicable, ev, round2, type ScorerContext } from '../core/scorer';
import type { ScoreItemSchema } from '../core/schema';
import type { SubItemResult } from '../core/types';
import { ChecklistJudgeScorer, CoverageJudgeScorer } from '../core/judge';
import { commandOf, findLastVerifiedRun } from '../core/test-parser';
import { lastCodeChangeSeq } from '../core/code-change';
import { extractTodoSteps } from '../core/todo-steps';
import { countsText, parseReportedFraction, taskCountScore } from '../core/task-counts';
import { extractFilePath } from '@/lib/file-restore';
import { isShellToolCall } from '@/lib/tool-conventions';

const item = (id: string): ScoreItemSchema => ({
  id,
  dimension: 'D1',
  name: { 'D1.stopReason': '结束原因', 'D1.selfReport': '自报完成态', 'D1.verifiedRun': '验证证据', 'D1.acceptance': '验收清单对账', 'D1.goalCoverage': '目标覆盖对账' }[id] ?? id,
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

// ── D1.verifiedRun 验证证据（白名单 + 时序：最后一次改代码之后）───────
// 「最后一次修改代码」的口径在 core/code-change.ts，与 D3.testResults 共用。

const UNPARSED_RUN_VALUE = '运行了测试但读不出结果';

class VerificationScorer extends Scorer {
  readonly id = 'D1.verifiedRun';
  readonly needs = ['toolCalls'] as const;

  /** 只认输出里带标准汇总行的测试命令（最后一次修改代码之后的最后一次）；
   *  运行了测试但输出读不出数量时不猜，由「测试结果」一项交评审模型判断 */
  async run(ctx: ScorerContext): Promise<SubItemResult> {
    return this.byCommand(ctx);
  }

  private async byCommand(ctx: ScorerContext): Promise<SubItemResult> {
    const since = lastCodeChangeSeq(ctx.input.toolCalls, ctx.input.workDirs);
    const last = findLastVerifiedRun(ctx.input.toolCalls, { sinceSeq: since });
    if (!last) {
      // 指到最后一次改代码的轮次——用户可跳过去自查之后是否真的没验证
      const lastWrite = since >= 0 ? ctx.input.toolCalls.find(tc => tc.seq === since) : undefined;
      return okResult(ctx.def, {
        verdict: 'none',
        value: since >= 0 ? '改代码后没有运行测试' : '没有运行测试',
        formula: '最后一次修改代码之后，没有运行测试命令（如 npm test / pytest / make / ctest）',
        evidence: lastWrite ? [ev(lastWrite.turnIndex, `最后一次改代码：${isShellToolCall(lastWrite.toolName) ? commandOf(lastWrite.argsJson).replace(/\s+/g, ' ').slice(0, 80) : extractFilePath(lastWrite.argsJson) ?? lastWrite.toolName}`)] : [],
        note: '只把测试命令当作测试，避免把其他命令误认为测试',
      });
    }
    const { call, summary } = last;
    if (summary?.framework === 'gate' && summary.failed > 0) {
      return okResult(ctx.def, {
        verdict: 'none',
        value: '测试有用例没通过，是否算问题待评审确认',
        formula: `最后一次修改代码之后运行了测试，输出里的准入结论行写着 ${summary.passed} 个通过、${summary.failed} 个没通过`,
        evidence: [ev(call.turnIndex, `最后一次测试：第 ${call.turnIndex} 轮`)],
        note: '没通过是不是问题要看上下文（比如与基线相同、随后已复核通过），由「测试结果」一项交评审模型判断；这里不据此判未完成',
      });
    }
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
      formula: `第 ${call.turnIndex} 轮运行了测试命令，但输出里没有写明通过和失败的数量，不据此下结论；这次测试的结果由评审模型看输出判断`,
      evidence: [ev(call.turnIndex, '测试输出读不出通过数量')],
      note: '测试输出读不出通过数量',
    });
  }
}

// ── 汇总导出 ────────────────────────────────────────────────

export function d1Scorers(): Scorer[] {
  return [
    new FinishReasonScorer(),
    new SelfReportScorer(),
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
