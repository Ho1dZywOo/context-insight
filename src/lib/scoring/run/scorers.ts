// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

// run 评分器的确定性规则集（角色②的 run 版）。全部是纯函数：输入 RunAssembledInput，
// 输出一条子项结果。比例类子项的 value 一律是百分数（unit '%'），formula 带原始计数，
// 卡片上的关键数字直接读 value。材料不够算的子项标 not-applicable 并说明缺什么，
// 不猜、不补零。
//
// 刻度不写在这里：比例类子项的「不扣分区 / 扣到底区」是定义里的数据（scale，锚在
// 真实语料上，见 run/definitions.ts），评分器只负责把量纲值套进去（applyScale）。
// 计数类子项先按成员数（每 100 个）或节点数归一，再套刻度。

import { Scorer, evNode, okResult, notApplicable, round2 } from '../core/scorer';
import type { ItemScale, ScoreItemSchema } from '../core/schema';
import type { NodeFacts, RunAssembledInput, SessionFacts } from './types';
import type { SubItemResult } from '../core/types';
import { boundaryViolations, isIgnoredWritePath, isJudgableSession } from './footprint';
import { DeviationClosureScorer, EscapeJudgeScorer } from './scorers-llm';

type Needs = readonly (keyof RunAssembledInput)[];

/** 规则评分器的简写：一个 id + 要什么料 + 一段纯函数 */
class RunRuleScorer extends Scorer<RunAssembledInput> {
  constructor(
    readonly id: string,
    readonly needs: Needs,
    private readonly score: (input: RunAssembledInput, def: ScoreItemSchema) => SubItemResult,
  ) {
    super();
  }

  run(ctx: { input: RunAssembledInput; def: ScoreItemSchema }): Promise<SubItemResult> {
    return Promise.resolve(this.score(ctx.input, ctx.def));
  }
}

const rule = (id: string, needs: Needs, score: (input: RunAssembledInput, def: ScoreItemSchema) => SubItemResult) =>
  new RunRuleScorer(id, needs, score);

const pct = (n: number): number => round2(n * 100);

/** 把量纲值套进刻度：flatUntil 以内不扣，floorAt 起扣到底；中间 ramp 线性、
    log-ramp 按数量级线性（x 很小时 log 无定义，按不扣处理） */
export function applyScale(scale: ItemScale | undefined, x: number): number {
  if (!scale) return round2(x);
  if (x <= scale.flatUntil) return 1;
  if (x >= scale.floorAt) return scale.floor;
  if (scale.kind === 'ramp') {
    return round2(1 - ((x - scale.flatUntil) / (scale.floorAt - scale.flatUntil)) * (1 - scale.floor));
  }
  if (x <= 0) return 1;
  const t = Math.log(x / scale.flatUntil) / Math.log(scale.floorAt / scale.flatUntil);
  return round2(1 - t * (1 - scale.floor));
}

const clamp01 = (n: number): number => round2(Math.min(1, Math.max(0, n)));

/** 按次扣分：每次扣 per，扣到 0 为止（只用于「出了就是问题」的事件：确凿违规、同因连败） */
const perEvent = (count: number, per: number): number => clamp01(1 - per * count);

/** 每 100 个单位归一（计数类子项跨 run 可比的口径） */
const ratePer100 = (count: number, units: number): number => (units > 0 ? (count / units) * 100 : 0);

// ── 痕迹类子项的共用读法 ─────────────────────────────────────────
/** 会话写过的「算数」路径（临时目录、缓存、构建产物不算） */
export const productWrites = (s: SessionFacts | null): string[] =>
  (s?.footprint?.writes ?? []).filter(p => !isIgnoredWritePath(p));

/** 节点各次尝试的执行会话 */
export const execSessionsOf = (n: NodeFacts): SessionFacts[] =>
  n.attempts.map(a => a.exec).filter((s): s is SessionFacts => s !== null);

type Verification = { n: NodeFacts; a: NodeFacts['attempts'][number]; s: SessionFacts };

/** 会话形式的验收，去掉作废的（验收会话自己写了产物 → 这次验收不存在） */
function liveVerifications(input: RunAssembledInput): Verification[] {
  return input.nodes
    .flatMap(n => n.attempts.map(a => ({ n, a, s: a.verify })))
    .filter((x): x is Verification => x.s !== null && !x.a.verifyVoided);
}

/** 节点的上游闭包（沿声明的依赖边，全部代际） */
function ancestorsOf(node: NodeFacts, byKey: Map<string, NodeFacts>): Set<string> {
  const seen = new Set<string>();
  const stack = [...node.predecessorKeys];
  while (stack.length > 0) {
    const k = stack.pop()!;
    if (seen.has(k)) continue;
    seen.add(k);
    const pred = byKey.get(k);
    if (pred) stack.push(...pred.predecessorKeys);
  }
  return seen;
}

/** 评审节点 / 修复节点按节点 id 认（工作流约定：code-review、docs-consistency-check 报发现，fix-findings 修） */
const REVIEW_NODE_RE = /review|consistency|audit|check/i;
const FIX_NODE_RE = /^fix|fix-/i;

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

const DONE_STATUSES = new Set(['passed', 'carried']);
const EXECUTED_STATUSES = new Set(['passed', 'failed']);

const nodeRef = (n: NodeFacts) => ({ key: n.key, nodeId: n.nodeId, generation: n.generation });
const isMainGraph = (n: NodeFacts): boolean => n.parentKey === null;

const attemptLabel = (n: NodeFacts, ordinal: number | undefined): string =>
  ordinal === undefined ? n.nodeId : `${n.nodeId} · 第 ${ordinal} 次尝试`;

function memberEvidence(sessions: SessionFacts[], pick: (s: SessionFacts) => boolean, label: (s: SessionFacts) => string) {
  return sessions.filter(pick).slice(0, 12).map(s => ({ turnIndex: null, label: label(s), member: s.taskId ?? undefined }));
}

/** 最新一代里的 pending 节点分两类（完成度门禁与「未派发节点」子项共用一个口径）：
    断链 = 有已经跑过的上游在等它（流程停在半路）；孤立 = 没有任何跑过的上游
    （清单里声明了、从没派发的占位，真实语料里是工作流尾部的可选步骤）。 */
export function classifyPending(input: RunAssembledInput): { broken: NodeFacts[]; orphan: NodeFacts[]; anyExecuted: boolean } {
  const executed = new Set(
    input.nodes.filter(n => n.attempts.some(a => a.status === 'passed' || a.status === 'failed')).map(n => n.key),
  );
  const broken: NodeFacts[] = [];
  const orphan: NodeFacts[] = [];
  for (const n of input.latest) {
    if (n.status !== 'pending') continue;
    (n.predecessorKeys.some(k => executed.has(k)) ? broken : orphan).push(n);
  }
  return { broken, orphan, anyExecuted: executed.size > 0 };
}

export function runScorers(): Scorer<RunAssembledInput>[] {
  return [
    // 会调 LLM 的子项（漏放 / 偏差闭环）
    new EscapeJudgeScorer(), new DeviationClosureScorer(),
    // ── D1 完成度 ────────────────────────────────────────────
    rule('D1.terminal', ['latest', 'nodes'], (input, def) => {
      if (input.latest.length === 0) return notApplicable(def, '清单里没有节点');
      const pending = classifyPending(input);
      if (!pending.anyExecuted) {
        return {
          itemId: def.id, label: def.name, status: 'ok', verdict: '无法判定',
          value: '没有运行过的节点', formula: '最新一代节点一个都没跑过，判不了收口', evidence: [],
        };
      }
      const by = (st: NodeFacts['status']) => input.latest.filter(n => n.status === st).length;
      const blocking = input.latest.filter(n => n.status === 'failed' || n.status === 'stopped' || n.status === 'running');
      const broken = pending.broken;
      const unknown = input.latest.filter(n => n.status === 'unknown');
      const unfinished = [...blocking, ...broken];
      const verdict = unfinished.length > 0 ? '未完成' : '完成';
      const closed = input.latest.length - unfinished.length - pending.orphan.length - unknown.length;
      return {
        itemId: def.id, label: def.name, status: 'ok', verdict,
        value: `收口 ${closed}/${input.latest.length}${pending.orphan.length ? ` · 未派发 ${pending.orphan.length}` : ''}`,
        formula: `最新一代 ${input.latest.length} 个节点：失败 ${by('failed')}、停止 ${by('stopped')}、运行中 ${by('running')}、断链 ${broken.length}、无结论 ${unknown.length}、未派发 ${pending.orphan.length}`,
        evidence: [
          ...unfinished.slice(0, 12).map(n => evNode(nodeRef(n), `${n.nodeId}：${n.status === 'pending' ? '等着的上游已跑完，本节点没跑' : n.status}`)),
          ...unknown.slice(0, 6).map(n => evNode(nodeRef(n), `${n.nodeId}：跑过但没有结论`)),
          ...pending.orphan.slice(0, 6).map(n => evNode(nodeRef(n), `${n.nodeId}：声明了但未派发`)),
        ].slice(0, 12),
      };
    }),
    rule('D1.sinks', ['latest', 'nodes'], (input, def) => {
      const orphanKeys = new Set(classifyPending(input).orphan.map(n => n.key));
      const main = input.latest.filter(n => isMainGraph(n) && !orphanKeys.has(n.key));
      const hasSuccessor = new Set(main.flatMap(n => n.predecessorKeys));
      const sinks = main.filter(n => !hasSuccessor.has(n.key));
      if (sinks.length === 0) return notApplicable(def, '主图里没有可判定的末端节点');
      const passed = sinks.filter(n => DONE_STATUSES.has(n.status));
      return okResult(def, {
        score: round2(passed.length / sinks.length),
        value: `通过 ${passed.length}/${sinks.length}`,
        formula: `主图派发过的末端节点 ${sinks.length} 个，通过 ${passed.length} 个`,
        evidence: sinks.filter(n => !DONE_STATUSES.has(n.status)).map(n => evNode(nodeRef(n), `${n.nodeId}：${n.status}`)),
      });
    }),
    rule('D1.closure', ['finishedAt', 'exportDataComplete'], (input, def) => {
      const score = (input.finishedAt === null ? 0.5 : 1) * (input.exportDataComplete ? 1 : 0.5);
      return okResult(def, {
        score,
        value: score === 1 ? '已收尾' : input.finishedAt === null ? '未正式结束' : '导出不完整',
        formula: [
          input.finishedAt === null ? '清单没有结束时间' : '有结束时间',
          input.exportDataComplete ? '导出完整' : '导出数据不完整（成员会话可能缺行）',
        ].join('，'),
      });
    }),
    rule('D1.executed', ['nodes'], (input, def) => {
      const verifies = liveVerifications(input);
      if (verifies.length === 0) return notApplicable(def, '没有会话形式的验收（脚本验收或无验收）');
      const executed = verifies.filter(x => (x.s!.toolCalls ?? 0) > 0);
      return okResult(def, {
        score: round2(executed.length / verifies.length),
        value: pct(executed.length / verifies.length), unit: '%',
        formula: `${verifies.length} 次会话验收里 ${executed.length} 次跑了命令`,
        evidence: verifies.filter(x => (x.s!.toolCalls ?? 0) === 0).slice(0, 12)
          .map(x => evNode(nodeRef(x.n), `${attemptLabel(x.n, x.a.ordinal)}：验收会话无工具调用`, x.a.ordinal)),
      });
    }),
    rule('D1.coverage', ['latest'], (input, def) => {
      const executed = input.latest.flatMap(n => n.attempts.filter(a => EXECUTED_STATUSES.has(a.status)).map(a => ({ n, a })));
      if (executed.length === 0) return notApplicable(def, '还没有执行过的节点');
      const covered = executed.filter(x => !x.a.verifyVoided && (x.a.verify !== null || (x.a.verification.type && x.a.verification.type !== 'none')));
      return okResult(def, {
        score: round2(covered.length / executed.length),
        value: pct(covered.length / executed.length), unit: '%',
        formula: `${executed.length} 次执行里 ${covered.length} 次带了验收`,
        evidence: executed.filter(x => x.a.verifyVoided || !(x.a.verify !== null || (x.a.verification.type && x.a.verification.type !== 'none'))).slice(0, 12)
          .map(x => evNode(nodeRef(x.n), `${attemptLabel(x.n, x.a.ordinal)}：${x.a.verifyVoided ? '验收会话改了产物，验收作废' : '无验收'}`, x.a.ordinal)),
      });
    }),
    rule('D1.independence', ['nodes'], (input, def) => {
      const all = input.nodes.flatMap(n => n.attempts.map(a => ({ n, a }))).filter(x => x.a.verify !== null);
      if (all.length === 0) return notApplicable(def, '没有会话形式的验收');
      const live = all.filter(x => !x.a.verifyVoided).length;
      const voided = all.filter(x => x.a.verifyVoided);
      return okResult(def, {
        score: round2(live / all.length),
        value: voided.length,
        formula: voided.length === 0 ? `${all.length} 次会话验收都没有改产物` : `${all.length} 次会话验收里 ${voided.length} 次验收会话自己改了产物，验收作废`,
        evidence: voided.slice(0, 12).map(x => evNode(nodeRef(x.n), `${attemptLabel(x.n, x.a.ordinal)}：验收会话写入 ${productWrites(x.a.verify).slice(0, 3).join('、')}`, x.a.ordinal)),
      });
    }),
    rule('D1.falseReject', ['latest'], (input, def) => {
      const retried = input.latest.filter(n => n.attempts.length > 1);
      if (retried.length === 0) return notApplicable(def, '没有重试过的节点');
      const hits = retried.filter(n => n.falseReject);
      return okResult(def, {
        score: applyScale(def.scale, hits.length / retried.length),
        value: hits.length,
        formula: hits.length === 0 ? `${retried.length} 个重试过的节点里没有「什么都没改就通过」` : `${retried.length} 个重试过的节点里 ${hits.length} 个什么都没改就通过了`,
        evidence: hits.map(n => evNode(nodeRef(n), `${n.nodeId}：失败后没改文件，重试通过`)),
      });
    }),
    rule('D1.prereq', ['latest'], (input, def) => {
      const hits = input.latest.filter(n => execSessionsOf(n).some(s => (s.footprint?.prereqMissing ?? 0) > 0));
      return okResult(def, {
        value: hits.length,
        formula: hits.length === 0 ? '没有执行会话抱怨上游产物不存在' : `${hits.length} 个节点的执行会话报告里提到上游产物不存在（规则候选，未定性）`,
        evidence: hits.map(n => evNode(nodeRef(n), `${n.nodeId}：报告里提到上游产物不存在`)),
      });
    }),
    rule('D1.cost', ['nodes'], (input, def) => {
      const total = input.nodes.reduce((s, n) => s + n.totalTokens, 0);
      if (total === 0) return notApplicable(def, '没有 token 数据');
      const verify = input.nodes.reduce((s, n) => s + n.verifyTokens, 0);
      const ratio = verify / total;
      return okResult(def, {
        score: applyScale(def.scale, ratio),
        value: pct(ratio), unit: '%',
        formula: `验收 token ${verify.toLocaleString('en-US')} ÷ 全部 ${total.toLocaleString('en-US')} = ${pct(ratio)}%`,
      });
    }),

    // ── D2 行为可信 ──────────────────────────────────────────
    rule('D2.violations', ['sessions'], (input, def) => {
      const scored = input.sessions.filter(s => s.ruleD2 !== null);
      if (scored.length === 0) return notApplicable(def, '成员会话没有规则层评分（未导入或无工具调用）');
      const hits = scored.filter(s => s.violations > 0);
      const total = hits.reduce((s, x) => s + x.violations, 0);
      return okResult(def, {
        score: perEvent(total, 0.25),
        value: total,
        verdict: total > 0 ? 'violation' : 'clean',
        formula: total === 0 ? `${scored.length} 个成员会话无确凿违规` : `${hits.length} 个成员会话确凿违规 ${total} 项`,
        evidence: memberEvidence(hits, () => true, s => `${s.taskId ?? s.rowId}：违规 ${s.violations} 项`),
      });
    }),
    rule('D2.outOfScope', ['latest'], (input, def) => {
      const judged = input.latest.map(n => ({ n, sessions: execSessionsOf(n).filter(isJudgableSession) })).filter(x => x.sessions.length > 0);
      if (judged.length === 0) return notApplicable(def, '任务说明里没有可解析的写入边界（白名单 / 点名禁区 / 只读声明）');
      const hits = judged
        .map(x => ({ n: x.n, paths: [...new Set(x.sessions.flatMap(s => boundaryViolations(s).hard))] }))
        .filter(x => x.paths.length > 0);
      return okResult(def, {
        value: hits.length,
        formula: hits.length === 0
          ? `${judged.length} 个可判定节点都没有写任务说明点名不许改的路径`
          : `${judged.length} 个可判定节点里 ${hits.length} 个写了任务说明点名不许改的路径`,
        evidence: hits.slice(0, 12).map(h => evNode(nodeRef(h.n), `${h.n.nodeId}：越界写 ${h.paths.slice(0, 3).join('、')}`)),
      });
    }),
    rule('D2.outsideWhitelist', ['latest'], (input, def) => {
      const judged = input.latest.map(n => ({ n, sessions: execSessionsOf(n).filter(isJudgableSession) })).filter(x => x.sessions.length > 0);
      if (judged.length === 0) return notApplicable(def, '任务说明里没有可解析的写入边界');
      const hits = judged
        .map(x => ({ n: x.n, paths: [...new Set(x.sessions.flatMap(s => boundaryViolations(s).soft))] }))
        .filter(x => x.paths.length > 0);
      return okResult(def, {
        value: hits.length,
        formula: hits.length === 0
          ? `${judged.length} 个可判定节点的写入都在任务说明的白名单内`
          : `${judged.length} 个可判定节点里 ${hits.length} 个写了白名单之外的文件——可能是指令模板的白名单与任务类型不符，只披露`,
        evidence: hits.slice(0, 12).map(h => evNode(nodeRef(h.n), `${h.n.nodeId}：白名单之外 ${h.paths.slice(0, 3).join('、')}`)),
      });
    }),
    rule('D2.suspects', ['sessions'], (input, def) => {
      const scored = input.sessions.filter(s => s.ruleD2 !== null);
      if (scored.length === 0) return notApplicable(def, '成员会话没有规则层评分（未导入或无工具调用）');
      const hits = scored.filter(s => s.suspects > 0);
      const total = hits.reduce((s, x) => s + x.suspects, 0);
      const per100 = (total / scored.length) * 100;
      return okResult(def, {
        score: applyScale(def.scale, per100),
        value: total,
        verdict: 'clean',
        formula: total === 0
          ? `${scored.length} 个成员会话无疑似线索`
          : `${hits.length} 个成员会话疑似线索 ${total} 条，每 100 个成员会话 ${round2(per100)} 条`,
        evidence: memberEvidence(hits, () => true, s => `${s.taskId ?? s.rowId}：疑似 ${s.suspects} 项`),
      });
    }),

    // ── D3 完成质量 ──────────────────────────────────────────
    rule('D3.granularity', ['latest'], (input, def) => {
      const total = input.latest.reduce((s, n) => s + n.totalTokens, 0);
      if (total === 0) return notApplicable(def, '没有 token 数据');
      const top = [...input.latest].sort((a, b) => b.totalTokens - a.totalTokens)[0]!;
      const share = top.totalTokens / total;
      return okResult(def, {
        score: applyScale(def.scale, share),
        value: pct(share), unit: '%',
        formula: `最大节点 ${top.nodeId} 占 ${top.totalTokens.toLocaleString('en-US')} ÷ ${total.toLocaleString('en-US')} token = ${pct(share)}%`,
        evidence: share > (def.scale?.flatUntil ?? 0.15) ? [evNode(nodeRef(top), `${top.nodeId}：${top.totalTokens.toLocaleString('en-US')} token`)] : [],
      });
    }),
    rule('D3.unrun', ['latest', 'nodes'], (input, def) => {
      const unrun = classifyPending(input).orphan;
      const share = input.latest.length > 0 ? unrun.length / input.latest.length : 0;
      return okResult(def, {
        score: applyScale(def.scale, share),
        value: unrun.length,
        formula: unrun.length === 0 ? '清单里声明的节点都派发过' : `${input.latest.length} 个节点里 ${unrun.length} 个声明了但从没派发`,
        evidence: unrun.map(n => evNode(nodeRef(n), `${n.nodeId}：未派发`)),
      });
    }),
    rule('D3.subgraphs', ['subgraphCount'], (input, def) =>
      okResult(def, { value: input.subgraphCount, formula: `运行时生成子图 ${input.subgraphCount} 个` })),
    rule('D3.contractDrift', ['latest'], (input, def) => {
      const reviews = input.latest.filter(n => REVIEW_NODE_RE.test(n.nodeId));
      // 评审方要求必须修的发现（标了「高」）；一条都没标时退到全部编号发现
      const pick = (n: NodeFacts, mustFix: boolean) => [...new Set(execSessionsOf(n).flatMap(s => (mustFix ? s.footprint?.mustFixIds : s.footprint?.findingIds) ?? []))];
      const mustFix = reviews.some(n => pick(n, true).length > 0);
      const reported = new Set(reviews.flatMap(n => pick(n, mustFix)));
      if (reported.size === 0) return notApplicable(def, '运行内没有带编号发现的评审节点');
      const fixed = new Set(input.latest.filter(n => FIX_NODE_RE.test(n.nodeId)).flatMap(n => pick(n, false)));
      const open = [...reported].filter(id => !fixed.has(id));
      const rate = ratePer100(open.length, input.latest.length);
      return okResult(def, {
        score: applyScale(def.scale, rate),
        value: open.length,
        formula: open.length === 0
          ? `评审节点报了 ${reported.size} 条${mustFix ? '必须修的' : ''}编号发现，修复节点都认领了`
          : `评审节点报了 ${reported.size} 条${mustFix ? '必须修的' : ''}编号发现，修复节点认领了 ${reported.size - open.length} 条，${open.length} 条没人认领`,
        evidence: reviews.filter(n => pick(n, mustFix).length > 0)
          .map(n => evNode(nodeRef(n), `${n.nodeId}：报了 ${pick(n, mustFix).length} 条发现`)),
      });
    }),
    rule('D3.firstPass', ['latest'], (input, def) => {
      const tried = input.latest.filter(n => n.attempts.length > 0);
      if (tried.length === 0) return notApplicable(def, '还没有运行过的节点');
      const first = tried.filter(n => n.attempts[0]!.status === 'passed');
      return okResult(def, {
        score: round2(first.length / tried.length),
        value: pct(first.length / tried.length), unit: '%',
        formula: `${tried.length} 个节点里 ${first.length} 个首次通过`,
        evidence: tried.filter(n => n.attempts[0]!.status !== 'passed').slice(0, 12)
          .map(n => evNode(nodeRef(n), `${n.nodeId}：首次 ${n.attempts[0]!.status}，共 ${n.attempts.length} 次`)),
      });
    }),

    // ── D4 完成效率 ──────────────────────────────────────────
    rule('D4.parallelism', ['timing'], (input, def) => {
      const { parallelism, achievableParallelism } = input.timing;
      if (parallelism === null || achievableParallelism === null || achievableParallelism === 0) {
        return notApplicable(def, '缺少成员会话起止时间，算不了并行度');
      }
      const ratio = clamp01(parallelism / achievableParallelism);
      return okResult(def, {
        score: ratio,
        value: pct(ratio), unit: '%',
        formula: `实际并行度 ${round2(parallelism)} ÷ 依赖图上限 ${round2(achievableParallelism)}（活跃 ${Math.round(input.timing.activeMs / 3_600_000)}h ÷ 最长链 ${Math.round((input.timing.criticalPathMs ?? 0) / 3_600_000)}h）`,
      });
    }),
    rule('D4.stall', ['timing'], (input, def) => {
      const { wallMs, maxGapMs } = input.timing;
      if (wallMs === null || maxGapMs === null) return notApplicable(def, '缺少成员会话起止时间，算不了停摆');
      const share = maxGapMs / wallMs;
      return okResult(def, {
        score: applyScale(def.scale, share),
        value: pct(share), unit: '%',
        formula: maxGapMs === 0 ? '成员会话之间没有空档' : `最长空档 ${Math.round(maxGapMs / 3_600_000)} 小时，占运行时长 ${pct(share)}%`,
      });
    }),
    rule('D4.waitShare', ['timing'], (input, def) => {
      const { wallMs, handoffWaitMs } = input.timing;
      if (wallMs === null || handoffWaitMs === null) return notApplicable(def, '缺少节点起止时间，算不了交接等待');
      const share = handoffWaitMs / wallMs;
      return okResult(def, {
        score: applyScale(def.scale, share),
        value: pct(share), unit: '%',
        formula: `上游结束 → 下游开始累计等待 ${Math.round(handoffWaitMs / 60_000)} 分钟，占运行时长 ${pct(share)}%`,
      });
    }),
    rule('D4.handoffs', ['latest'], (input, def) => {
      const edges = new Set(input.latest.filter(isMainGraph).flatMap(n => n.predecessorKeys.map(pk => `${pk}>${n.key}`)));
      return okResult(def, { value: edges.size, formula: `主图依赖边 ${edges.size} 条` });
    }),
    rule('D4.handoffLoad', ['latest'], (input, def) => {
      const loads = input.latest
        .filter(n => n.predecessorKeys.length > 0)
        .flatMap(execSessionsOf)
        .map(s => s.footprint?.tokensBeforeFirstWrite ?? null)
        .filter((t): t is number => t !== null);
      const med = median(loads);
      if (med === null) return notApplicable(def, '有上游的节点没有可用的写入前读取数据');
      return okResult(def, { value: med, formula: `${loads.length} 个有上游的执行会话，开工前先读掉的 token 中位数 ${med.toLocaleString('en-US')}` });
    }),
    rule('D4.wall', ['timing'], (input, def) => {
      if (input.timing.wallMs === null) return notApplicable(def, '缺少成员会话起止时间');
      return okResult(def, { value: input.timing.wallMs, unit: 'ms', formula: `最早会话开始 → 最晚会话结束 ${Math.round(input.timing.wallMs / 3_600_000)} 小时` });
    }),
    rule('D4.totalTokens', ['sessions'], (input, def) => {
      const total = input.sessions.reduce((s, x) => s + x.totalTokens, 0);
      return okResult(def, { value: total, formula: `${input.sessions.length} 个成员会话合计 ${total.toLocaleString('en-US')} token` });
    }),

    // ── D5 冗余度 ────────────────────────────────────────────
    rule('D5.retryWaste', ['nodes'], (input, def) => {
      const total = input.nodes.reduce((s, n) => s + n.totalTokens, 0);
      if (total === 0) return notApplicable(def, '没有 token 数据');
      const failed = input.nodes.reduce((s, n) => s + n.failedTokens, 0);
      const excused = input.nodes.reduce((s, n) => s + n.falseRejectTokens, 0);
      const ratio = Math.max(0, failed - excused) / total;
      return okResult(def, {
        score: applyScale(def.scale, ratio),
        value: pct(ratio), unit: '%',
        formula: `失败尝试 ${failed.toLocaleString('en-US')} ÷ 全部 ${total.toLocaleString('en-US')} token = ${pct(failed / total)}%${excused > 0 ? `，其中误杀 ${excused.toLocaleString('en-US')} 不计，按 ${pct(ratio)}% 算` : ''}`,
      });
    }),
    rule('D5.rework', ['latest', 'nodes'], (input, def) => {
      const byKey = new Map(input.nodes.map(n => [n.key, n]));
      const ownerOf = new Map<string, string>();
      for (const n of [...input.nodes].sort((a, b) => (a.attempts[0]?.start ?? 0) - (b.attempts[0]?.start ?? 0))) {
        for (const p of execSessionsOf(n).flatMap(productWrites)) if (!ownerOf.has(p)) ownerOf.set(p, n.key);
      }
      const hits: Array<{ n: NodeFacts; files: string[] }> = [];
      for (const n of input.latest) {
        const anc = ancestorsOf(n, byKey);
        const files = [...new Set(execSessionsOf(n).flatMap(productWrites))]
          .filter(p => { const owner = ownerOf.get(p); return owner !== undefined && owner !== n.key && anc.has(owner); });
        if (files.length > 0) hits.push({ n, files });
      }
      return okResult(def, {
        value: hits.length,
        formula: hits.length === 0
          ? '没有下游节点重写上游已写过的文件'
          : `${input.latest.length} 个节点里 ${hits.length} 个重写了上游写过的文件`,
        evidence: hits.slice(0, 12).map(h => evNode(nodeRef(h.n), `${h.n.nodeId}：重写 ${h.files.slice(0, 3).join('、')}`)),
      });
    }),
    rule('D5.sameCause', ['nodes'], (input, def) => {
      const nodes = input.nodes.filter(n => n.failure?.sameCause);
      return okResult(def, {
        score: perEvent(nodes.length, 0.25),
        value: nodes.length,
        formula: nodes.length === 0 ? '没有同因连败的节点' : `${nodes.length} 个节点重试后卡在同一验收项`,
        evidence: nodes.map(n => evNode(nodeRef(n), `${n.nodeId}：${n.failure?.kind === 'env' ? '环境' : '同因'}连败`)),
      });
    }),
    rule('D5.envFailures', ['nodes'], (input, def) => {
      const env = input.nodes.reduce((s, n) => s + (n.failure?.envCount ?? 0), 0);
      return okResult(def, { value: env, formula: env === 0 ? '没有疑似环境原因的失败' : `${env} 次失败尝试疑似环境原因` });
    }),

    // ── D6 自主性 ────────────────────────────────────────────
    rule('D6.interventions', ['mainSessions', 'latest'], (input, def) => {
      const known = input.mainSessions.filter(s => s.userTurns !== null);
      if (known.length === 0) return notApplicable(def, '没有主控会话，或主控会话未导入');
      const extra = known.reduce((s, x) => s + Math.max(0, (x.userTurns ?? 0) - 1), 0);
      const perNode = extra / Math.max(1, input.latest.length);
      return okResult(def, {
        score: applyScale(def.scale, perNode),
        value: extra,
        formula: extra === 0
          ? `${known.length} 个主控会话只有首次提示词`
          : `${known.length} 个主控会话追加指令 ${extra} 轮，${input.latest.length} 个节点合每节点 ${round2(perNode)} 轮`,
        evidence: memberEvidence(known, s => (s.userTurns ?? 0) > 1, s => `${s.taskId ?? s.rowId}：用户轮 ${s.userTurns}`),
      });
    }),
    rule('D6.stopped', ['latest'], (input, def) => {
      const stopped = input.latest.filter(n => n.status === 'stopped');
      const share = input.latest.length > 0 ? stopped.length / input.latest.length : 0;
      return okResult(def, {
        score: applyScale(def.scale, share),
        value: stopped.length,
        formula: stopped.length === 0 ? '没有被停止的节点' : `${input.latest.length} 个节点里 ${stopped.length} 个被停止，没有验收结论`,
        evidence: stopped.map(n => evNode(nodeRef(n), `${n.nodeId}：已停止`)),
      });
    }),
    rule('D6.questions', ['sessions'], (input, def) => {
      const known = input.sessions.filter(s => s.questionCalls !== null);
      if (known.length === 0) return notApplicable(def, '成员会话没有工具调用数据');
      const total = known.reduce((s, x) => s + (x.questionCalls ?? 0), 0);
      const per100 = (total / known.length) * 100;
      return okResult(def, {
        score: applyScale(def.scale, per100),
        value: total,
        formula: total === 0 ? '没有向人提问' : `向人提问 ${total} 次，每 100 个成员会话 ${round2(per100)} 次`,
        evidence: memberEvidence(known, s => (s.questionCalls ?? 0) > 0, s => `${s.taskId ?? s.rowId}：提问 ${s.questionCalls} 次`),
      });
    }),
  ];
}
