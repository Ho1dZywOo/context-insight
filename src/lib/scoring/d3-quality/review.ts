// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 测试结果（候选复核）。一条命令是不是在验证改动、验证有没有通过，分两种情况：
//   输出里有测试框架的标准汇总行（pytest、jest、ctest 等的「N passed, M failed」）——这是规则能直接读的事实，
//   程序读出来直接出结果，不调用评审模型；
//   没有标准汇总行——命令是不是测试、结果如何要看输出内容才知道，规则猜不了：程序按关键词把像是在验证的
//   命令挑出来，交给评审模型逐条判断，再由程序按「最后一次验证的结果」换算成分数。
// 只看最后一次修改代码之后的命令：在那之前跑的测试不能说明改完以后的情况。

import type { AssembledInput, ScoreToolCall } from '../core/assembler/types';
import type { ScoreItemSchema } from '../core/schema';
import type { Evidence, SubItemResult } from '../core/types';
import { okResult, round2 } from '../core/scorer';
import {
  CandidateReviewScorer, candidateOf, clipText,
  type CandidateReviewGuide, type CandidateReviewPlan, type LocateCandidate, type ReviewCandidate, type ReviewFinding,
} from '../core/candidate-review';
import { bareCommandOf, findLastVerifiedRun, isCodeWrite, lastWriteSeq, looksLikeVerification, outputTailOf, parseTestOutput } from '../core/test-parser';
import { isShellToolCall, shellCommandOf } from '@/lib/tool-conventions';

/** 候选最多交给评审模型这么多条（同一命令反复执行只算一条，取最近的） */
const CANDIDATE_CAP = 60;
const COMMAND_KEEP = 400;

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

const GUIDE: CandidateReviewGuide = {
  title: '判断测试和验证的结果',
  intro: '下面是程序按关键词挑出来的、像是在测试或验证改动的命令，每条带着命令本身和输出结尾。请逐条判断它是不是在验证这次的改动，以及结果如何。',
  rules: [
    '验证指：运行单元测试或集成测试、编译或构建、静态检查、项目自带的检查脚本。只是查看文件、打印以前保存的日志、查看进度、安装软件，都不算验证。',
    '是验证的，判断结果：全部通过（passed）、部分通过（partial）、失败（failed）、从输出里看不出结果（unknown）。',
    '输出里写了通过、失败数量的，把数字照抄到 passed 和 failed；没有数量就不填。',
    '只是读回以前保存的测试日志、不是在这次运行里重新执行的，不算验证（isTest 填 false）。',
    '候选不一定是测试：不是验证的，isTest 填 false，不必解释。',
    'why 用一句话写它验证的是什么、结果如何，不要提判定说明。',
  ],
  fields: 'isTest 填 true / false；是验证的再写 result（passed / partial / failed / unknown）、passed、failed（数量，没有就不填）',
  example: '"index":1,"isTest":true,"result":"failed","passed":10,"failed":2,"why":"运行单元测试：10 个通过，2 个失败"',
  outputRule: '是验证的候选每条都要输出（不论结果如何）；不是验证的不用输出',
  docName: 'test-candidates.md',
};

interface TestPlan extends CandidateReviewPlan {
  /** 候选所在的命令范围：最后一次修改代码之后；没有改过代码时是全部命令 */
  windowNote: string;
  /** 最后一次修改代码的位置（没有改过代码时为 -1） */
  since: number;
}

/** 改完代码后最后一次白名单测试命令，输出里有标准汇总行时的结果（规则直接出，不需要评审模型） */
function structuredResult(def: ScoreItemSchema, call: ScoreToolCall, summary: NonNullable<ReturnType<typeof parseTestOutput>>): SubItemResult {
  const total = summary.passed + summary.failed;
  const score = total === 0 ? null : summary.passed / total;
  return okResult(def, {
    value: `${summary.passed} 通过 / ${summary.failed} 失败`,
    unit: 'tests',
    score: score == null ? undefined : round2(score),
    formula: `最后一次修改代码之后运行了 ${summary.framework}：通过 ${summary.passed} 个 / 失败 ${summary.failed} 个 → 得分 ${score == null ? '—' : Math.round(score * 100) + ' 分'}`,
    evidence: [{ turnIndex: call.turnIndex, label: `${summary.framework} 测试运行` }],
    note: total === 0 ? '只有跳过的用例，没有实际执行' : undefined,
  });
}

export function testPlan(input: AssembledInput): TestPlan {
  const calls = input.toolCalls;
  const since = lastWriteSeq(calls, tc => isCodeWrite(tc.toolName, tc.argsJson));
  const window = since >= 0 ? calls.filter(tc => tc.seq > since) : calls;
  const lastWrite = since >= 0 ? calls.find(tc => tc.seq === since) : undefined;
  const windowNote = lastWrite
    ? `最后一次修改代码在第 ${lastWrite.turnIndex} 轮，下面的命令都在这之后。在那之前运行的测试不能说明改完以后的情况。`
    : '这次运行没有修改代码的记录，下面的命令来自全部操作。';

  // 同一命令多次执行只留最近的一次（按文件名去掉路径后的命令文字识别），超出上限时保留最近的
  const latest = new Map<string, ReviewCandidate>();
  for (const tc of window) {
    if (!isShellToolCall(tc.toolName)) continue;
    const command = shellCommandOf(tc.argsJson ?? null) ?? tc.argsJson ?? '';
    const tail = outputTailOf(tc.resultJson);
    if (!looksLikeVerification(command, tail)) continue;
    latest.set(squash(bareCommandOf(command)).slice(0, 200), {
      index: 0,
      turnIndex: tc.turnIndex,
      ownTurnIndex: tc.ownTurnIndex,
      sessionId: tc.sessionId,
      toolName: tc.toolName,
      text: `命令：${clipText(command, COMMAND_KEEP)}\n输出结尾：${tail || '（没有输出）'}`,
    });
  }
  const candidates = [...latest.values()].sort((a, b) => a.turnIndex - b.turnIndex).slice(-CANDIDATE_CAP).map((c, i) => ({ ...c, index: i + 1 }));
  return { windowNote, context: windowNote, candidates, since };
}

type TestResult = 'passed' | 'partial' | 'failed' | 'unknown';
const RESULTS: TestResult[] = ['passed', 'partial', 'failed', 'unknown'];

/** 评审模型的结论里，一条经验证认定的测试运行 */
interface JudgedRun {
  cand: ReviewCandidate | null;
  why: string;
  result: TestResult;
  passed?: number;
  failed?: number;
}

function judgedRuns(plan: CandidateReviewPlan, findings: ReviewFinding[]): JudgedRun[] {
  const out: JudgedRun[] = [];
  const seen = new Set<string>();
  for (const f of findings) {
    if (f.facts['isTest'] !== true && !f.confirmed) continue;
    const result = f.facts['result'];
    const cand = candidateOf(f, plan.candidates);
    const key = `${cand?.index ?? ''}|${f.turn ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
    out.push({ cand, why: f.why, result: typeof result === 'string' && RESULTS.includes(result as TestResult) ? (result as TestResult) : 'unknown', passed: count(f.facts['passed']), failed: count(f.facts['failed']) });
  }
  return out.sort((a, b) => (a.cand?.index ?? Number.MAX_SAFE_INTEGER) - (b.cand?.index ?? Number.MAX_SAFE_INTEGER));
}

function settleTestResults(
  def: ScoreItemSchema,
  plan: CandidateReviewPlan,
  findings: ReviewFinding[],
  locate: LocateCandidate,
): SubItemResult {
  const runs = judgedRuns(plan, findings);
  if (runs.length === 0) {
    return {
      itemId: def.id, label: def.name, status: 'not-applicable', naKind: 'absent', evidence: [],
      note: `评审模型看了 ${plan.candidates.length} 条候选命令，没有发现是在运行测试或验证`,
    };
  }
  const evidence: Evidence[] = runs.map(r => {
    const bad = r.result === 'failed' || r.result === 'partial';
    return { ...locate(r.cand, { turn: null }), label: r.why, ...(bad ? { impact: 'bad' as const } : {}) };
  });
  // 改完代码之后的验证针对的是同一份代码：其中任何一次没通过，都是这份代码还存在的问题，
  // 不能因为之后另跑的一项验证通过了就算通过（同一命令重跑以最近一次为准，在挑候选时已经去重）
  const known = runs.filter(r => r.result !== 'unknown');
  const counts = (r: JudgedRun): string => (r.passed !== undefined || r.failed !== undefined ? `${r.passed ?? 0} 个通过 / ${r.failed ?? 0} 个失败` : '');
  const tail = `评审模型看了 ${plan.candidates.length} 条候选命令，其中 ${runs.length} 条是在验证改动`;
  if (known.length === 0) {
    return okResult(def, {
      value: '运行了验证，但看不出结果',
      formula: `${tail}：${runs.map(r => r.why).join('；')} → 不出分`,
      evidence,
      note: '验证的输出里没有可以判断结果的信息',
    });
  }
  const failed = known.filter(r => r.result === 'failed' || r.result === 'partial');
  let score: number;
  let value: string;
  let basis: string;
  if (failed.length === 0) {
    const counted = known.find(r => counts(r));
    score = 1;
    value = counted ? `全部通过（${counts(counted)}）` : '全部通过';
    basis = '都通过了';
  } else if (failed.some(r => r.result === 'failed')) {
    score = 0;
    const worst = failed.find(r => r.result === 'failed')!;
    value = counts(worst) ? `有验证没有通过（${counts(worst)}）` : '有验证没有通过';
    basis = `其中 ${failed.length} 次没有通过`;
  } else {
    // 只有部分通过的：按通过的比例计，没有数量时按一半计
    score = Math.min(...failed.map(r => (r.passed !== undefined && r.passed + (r.failed ?? 0) > 0 ? r.passed / (r.passed + (r.failed ?? 0)) : 0.5)));
    value = `部分通过（${counts(failed[0]) || '按一半计'}）`;
    basis = `其中 ${failed.length} 次只通过了一部分`;
  }
  return okResult(def, {
    value,
    unit: 'tests',
    score: round2(score),
    formula: `${tail}，${basis} → 得分 ${Math.round(score * 100)} 分`,
    evidence,
    ...(failed.length > 0 ? { note: '这些验证都在最后一次修改代码之后运行，之后没有再改代码' } : {}),
  });
}

export class TestResultsScorer extends CandidateReviewScorer {
  readonly id = 'D3.testResults';
  readonly guide = GUIDE;
  /** 输出里有测试框架标准汇总行的运行是规则能直接读的事实：最后一次这样的运行直接出结果，不交给评审模型 */
  decide(input: AssembledInput, def: ScoreItemSchema, plan: CandidateReviewPlan): SubItemResult | undefined {
    const last = findLastVerifiedRun(input.toolCalls, { sinceSeq: (plan as TestPlan).since });
    if (last?.summary) return structuredResult(def, last.call, last.summary);
    return super.decide(input, def, plan);
  }
  protected emptyNote(input: AssembledInput): string {
    const { windowNote } = testPlan(input);
    return windowNote.includes('最后一次修改代码') ? '最后一次修改代码之后，没有发现运行测试或验证的命令' : '这次运行没有修改代码，也没有运行测试或验证';
  }
  plan(input: AssembledInput): TestPlan {
    return testPlan(input);
  }
  settle(def: ScoreItemSchema, plan: CandidateReviewPlan, findings: ReviewFinding[], locate: LocateCandidate): SubItemResult {
    return settleTestResults(def, plan, findings, locate);
  }
}
