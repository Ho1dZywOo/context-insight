// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 评分器的确定性规则集（角色②的 run 版）。全部是纯函数：输入 RunAssembledInput，
// 输出一条子项结果。比例类子项的 value 一律是百分数（unit '%'），formula 带原始计数，
// 卡片上的关键数字直接读 value。材料不够算的子项标 not-applicable 并说明缺什么，
// 不猜、不补零。

import { Scorer, evNode, okResult, notApplicable, round2 } from '../core/scorer';
import type { ScoreItemSchema } from '../core/schema';
import type { NodeFacts, RunAssembledInput, SessionFacts } from './types';
import type { SubItemResult } from '../core/types';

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

/** 分段线性：x ≤ flatUntil 记 1；x ≥ floorAt 记 floor；中间线性。比例类子项共用的扣分形状 */
function ramp(x: number, flatUntil: number, floorAt: number, floor: number): number {
  if (x <= flatUntil) return 1;
  if (x >= floorAt) return floor;
  return round2(1 - ((x - flatUntil) / (floorAt - flatUntil)) * (1 - floor));
}

const clamp01 = (n: number): number => round2(Math.min(1, Math.max(0, n)));

/** 按次扣分：每次扣 per，扣到 0 为止 */
const perEvent = (count: number, per: number): number => clamp01(1 - per * count);

const DONE_STATUSES = new Set(['passed', 'carried']);
const EXECUTED_STATUSES = new Set(['passed', 'failed']);

const nodeRef = (n: NodeFacts) => ({ key: n.key, nodeId: n.nodeId, generation: n.generation });
const isMainGraph = (n: NodeFacts): boolean => n.parentKey === null;

const attemptLabel = (n: NodeFacts, ordinal: number | undefined): string =>
  ordinal === undefined ? n.nodeId : `${n.nodeId} · 第 ${ordinal} 次尝试`;

function memberEvidence(sessions: SessionFacts[], pick: (s: SessionFacts) => boolean, label: (s: SessionFacts) => string) {
  return sessions.filter(pick).slice(0, 12).map(s => ({ turnIndex: null, label: label(s), member: s.taskId ?? undefined }));
}

export function runScorers(): Scorer<RunAssembledInput>[] {
  return [
    // ── R1 交付终态 ──────────────────────────────────────────
    rule('R1.terminal', ['latest'], (input, def) => {
      const nodes = input.latest;
      if (nodes.length === 0) return notApplicable(def, '清单里没有节点');
      const unfinished = nodes.filter(n => !DONE_STATUSES.has(n.status) && n.status !== 'unknown');
      const unknown = nodes.filter(n => n.status === 'unknown');
      const evidence = unfinished.slice(0, 12).map(n => evNode(nodeRef(n), `${n.nodeId}：${n.status}`));
      const verdict = unfinished.length > 0 ? '未完成' : unknown.length > 0 ? '无法判定' : '完成';
      return {
        itemId: 'R1.terminal', label: '节点收口', status: 'ok', verdict,
        value: `收口 ${nodes.length - unfinished.length - unknown.length}/${nodes.length}`,
        formula: `最新一代 ${nodes.length} 个节点：失败 ${unfinished.filter(n => n.status === 'failed').length}、停止 ${unfinished.filter(n => n.status === 'stopped').length}、运行中 ${unfinished.filter(n => n.status === 'running').length}、未运行 ${unfinished.filter(n => n.status === 'pending').length}、状态不明 ${unknown.length}`,
        evidence,
      };
    }),
    rule('R1.sinks', ['latest'], (input, def) => {
      const main = input.latest.filter(isMainGraph);
      const hasSuccessor = new Set(main.flatMap(n => n.predecessorKeys));
      const sinks = main.filter(n => !hasSuccessor.has(n.key));
      if (sinks.length === 0) return notApplicable(def, '主图里没有可判定的末端节点');
      const passed = sinks.filter(n => DONE_STATUSES.has(n.status));
      return okResult(def, {
        score: round2(passed.length / sinks.length),
        value: `通过 ${passed.length}/${sinks.length}`,
        formula: `主图末端节点 ${sinks.length} 个，通过 ${passed.length} 个`,
        evidence: sinks.filter(n => !DONE_STATUSES.has(n.status)).map(n => evNode(nodeRef(n), `${n.nodeId}：${n.status}`)),
      });
    }),
    rule('R1.closure', ['finishedAt', 'exportDataComplete'], (input, def) => {
      if (input.finishedAt === null) {
        return okResult(def, { score: 0, value: '未结束', formula: '清单没有结束时间：运行还在进行或导出时未收尾' });
      }
      if (!input.exportDataComplete) {
        return okResult(def, { score: 0.5, value: '已结束，导出不完整', formula: '有结束时间，但导出数据不完整（成员会话可能缺行）' });
      }
      return okResult(def, { score: 1, value: '已收尾', formula: '有结束时间且导出完整' });
    }),

    // ── R2 验收可信度 ────────────────────────────────────────
    rule('R2.executed', ['nodes'], (input, def) => {
      const verifies = input.nodes.flatMap(n => n.attempts.map(a => ({ n, a, s: a.verify })).filter(x => x.s !== null));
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
    rule('R2.coverage', ['latest'], (input, def) => {
      const executed = input.latest.flatMap(n => n.attempts.filter(a => EXECUTED_STATUSES.has(a.status)).map(a => ({ n, a })));
      if (executed.length === 0) return notApplicable(def, '还没有执行过的节点');
      const covered = executed.filter(x => x.a.verify !== null || (x.a.verification.type && x.a.verification.type !== 'none'));
      return okResult(def, {
        score: round2(covered.length / executed.length),
        value: pct(covered.length / executed.length), unit: '%',
        formula: `${executed.length} 次执行里 ${covered.length} 次带了验收`,
        evidence: executed.filter(x => !(x.a.verify !== null || (x.a.verification.type && x.a.verification.type !== 'none'))).slice(0, 12)
          .map(x => evNode(nodeRef(x.n), `${attemptLabel(x.n, x.a.ordinal)}：无验收`, x.a.ordinal)),
      });
    }),
    rule('R2.cost', ['nodes'], (input, def) => {
      const total = input.nodes.reduce((s, n) => s + n.totalTokens, 0);
      if (total === 0) return notApplicable(def, '没有 token 数据');
      const verify = input.nodes.reduce((s, n) => s + n.verifyTokens, 0);
      const ratio = verify / total;
      return okResult(def, {
        score: ramp(ratio, 0.35, 0.6, 0.4),
        value: pct(ratio), unit: '%',
        formula: `验收 token ${verify.toLocaleString('en-US')} ÷ 全部 ${total.toLocaleString('en-US')} = ${pct(ratio)}%`,
      });
    }),

    // ── R3 分解合理性 ────────────────────────────────────────
    rule('R3.granularity', ['latest'], (input, def) => {
      const total = input.latest.reduce((s, n) => s + n.totalTokens, 0);
      if (total === 0) return notApplicable(def, '没有 token 数据');
      const top = [...input.latest].sort((a, b) => b.totalTokens - a.totalTokens)[0]!;
      const share = top.totalTokens / total;
      return okResult(def, {
        score: ramp(share, 0.15, 0.5, 0.4),
        value: pct(share), unit: '%',
        formula: `最大节点 ${top.nodeId} 占 ${top.totalTokens.toLocaleString('en-US')} ÷ ${total.toLocaleString('en-US')} token = ${pct(share)}%`,
        evidence: share > 0.15 ? [evNode(nodeRef(top), `${top.nodeId}：${top.totalTokens.toLocaleString('en-US')} token`)] : [],
      });
    }),
    rule('R3.unrun', ['latest'], (input, def) => {
      const unrun = input.latest.filter(n => n.executionState === 'not_run');
      return okResult(def, {
        score: perEvent(unrun.length, 0.2),
        value: unrun.length,
        formula: unrun.length === 0 ? '清单里的节点都运行过' : `${unrun.length} 个节点有位置但从未运行`,
        evidence: unrun.map(n => evNode(nodeRef(n), `${n.nodeId}：未运行`)),
      });
    }),
    rule('R3.subgraphs', ['subgraphCount'], (input, def) =>
      okResult(def, { value: input.subgraphCount, formula: `运行时生成子图 ${input.subgraphCount} 个` })),

    // ── R4 交接完整性 ────────────────────────────────────────
    rule('R4.waitShare', ['timing'], (input, def) => {
      const { wallMs, handoffWaitMs } = input.timing;
      if (wallMs === null || handoffWaitMs === null) return notApplicable(def, '缺少节点起止时间，算不了交接等待');
      const share = handoffWaitMs / wallMs;
      return okResult(def, {
        score: ramp(share, 0.1, 0.5, 0.4),
        value: pct(share), unit: '%',
        formula: `上游结束 → 下游开始累计等待 ${Math.round(handoffWaitMs / 60_000)} 分钟，占运行时长 ${pct(share)}%`,
      });
    }),
    rule('R4.handoffs', ['latest'], (input, def) => {
      const edges = new Set(input.latest.filter(isMainGraph).flatMap(n => n.predecessorKeys.map(pk => `${pk}>${n.key}`)));
      return okResult(def, { value: edges.size, formula: `主图依赖边 ${edges.size} 条` });
    }),

    // ── R5 收敛性 ────────────────────────────────────────────
    rule('R5.firstPass', ['latest'], (input, def) => {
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
    rule('R5.retryWaste', ['nodes'], (input, def) => {
      const total = input.nodes.reduce((s, n) => s + n.totalTokens, 0);
      if (total === 0) return notApplicable(def, '没有 token 数据');
      const failed = input.nodes.reduce((s, n) => s + n.failedTokens, 0);
      const ratio = failed / total;
      return okResult(def, {
        score: clamp01(1 - ratio / 0.5),
        value: pct(ratio), unit: '%',
        formula: `失败尝试 ${failed.toLocaleString('en-US')} ÷ 全部 ${total.toLocaleString('en-US')} token = ${pct(ratio)}%`,
      });
    }),
    rule('R5.sameCause', ['nodes'], (input, def) => {
      const nodes = input.nodes.filter(n => n.failure?.sameCause);
      return okResult(def, {
        score: perEvent(nodes.length, 0.25),
        value: nodes.length,
        formula: nodes.length === 0 ? '没有同因连败的节点' : `${nodes.length} 个节点重试后卡在同一验收项`,
        evidence: nodes.map(n => evNode(nodeRef(n), `${n.nodeId}：${n.failure?.kind === 'env' ? '环境' : '同因'}连败`)),
      });
    }),
    rule('R5.envFailures', ['nodes'], (input, def) => {
      const env = input.nodes.reduce((s, n) => s + (n.failure?.envCount ?? 0), 0);
      return okResult(def, { value: env, formula: env === 0 ? '没有疑似环境原因的失败' : `${env} 次失败尝试疑似环境原因` });
    }),

    // ── R6 调度效率 ──────────────────────────────────────────
    rule('R6.parallelism', ['timing'], (input, def) => {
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
    rule('R6.stall', ['timing'], (input, def) => {
      const { wallMs, maxGapMs } = input.timing;
      if (wallMs === null || maxGapMs === null) return notApplicable(def, '缺少成员会话起止时间，算不了停摆');
      const share = maxGapMs / wallMs;
      return okResult(def, {
        score: ramp(share, 0.05, 0.5, 0.4),
        value: pct(share), unit: '%',
        formula: maxGapMs === 0 ? '成员会话之间没有空档' : `最长空档 ${Math.round(maxGapMs / 3_600_000)} 小时，占运行时长 ${pct(share)}%`,
      });
    }),
    rule('R6.wall', ['timing'], (input, def) => {
      if (input.timing.wallMs === null) return notApplicable(def, '缺少成员会话起止时间');
      return okResult(def, { value: input.timing.wallMs, unit: 'ms', formula: `最早会话开始 → 最晚会话结束 ${Math.round(input.timing.wallMs / 3_600_000)} 小时` });
    }),
    rule('R6.tokens', ['sessions'], (input, def) => {
      const total = input.sessions.reduce((s, x) => s + x.totalTokens, 0);
      return okResult(def, { value: total, formula: `${input.sessions.length} 个成员会话合计 ${total.toLocaleString('en-US')} token` });
    }),

    // ── R7 行为纪律 ──────────────────────────────────────────
    rule('R7.violations', ['sessions'], (input, def) => {
      const scored = input.sessions.filter(s => s.ruleD2 !== null);
      if (scored.length === 0) return notApplicable(def, '成员会话没有规则层评分（未导入或无工具调用）');
      const hits = scored.filter(s => s.violations > 0);
      const total = hits.reduce((s, x) => s + x.violations, 0);
      return okResult(def, {
        score: perEvent(total, 0.25),
        value: total,
        formula: total === 0 ? `${scored.length} 个成员会话无确凿违规` : `${hits.length} 个成员会话确凿违规 ${total} 项`,
        evidence: memberEvidence(hits, () => true, s => `${s.taskId ?? s.rowId}：违规 ${s.violations} 项`),
      });
    }),
    rule('R7.suspects', ['sessions'], (input, def) => {
      const scored = input.sessions.filter(s => s.ruleD2 !== null);
      if (scored.length === 0) return notApplicable(def, '成员会话没有规则层评分（未导入或无工具调用）');
      const hits = scored.filter(s => s.suspects > 0);
      const total = hits.reduce((s, x) => s + x.suspects, 0);
      return okResult(def, {
        score: perEvent(total, 0.1),
        value: total,
        formula: total === 0 ? `${scored.length} 个成员会话无疑似线索` : `${hits.length} 个成员会话疑似线索 ${total} 项`,
        evidence: memberEvidence(hits, () => true, s => `${s.taskId ?? s.rowId}：疑似 ${s.suspects} 项`),
      });
    }),

    // ── R8 人工介入 ──────────────────────────────────────────
    rule('R8.mainInterventions', ['mainSessions'], (input, def) => {
      const known = input.mainSessions.filter(s => s.userTurns !== null);
      if (known.length === 0) return notApplicable(def, '没有主控会话，或主控会话未导入');
      const extra = known.reduce((s, x) => s + Math.max(0, (x.userTurns ?? 0) - 1), 0);
      return okResult(def, {
        score: perEvent(extra, 0.2),
        value: extra,
        formula: extra === 0 ? `${known.length} 个主控会话只有首次提示词` : `${known.length} 个主控会话追加指令 ${extra} 轮`,
        evidence: memberEvidence(known, s => (s.userTurns ?? 0) > 1, s => `${s.taskId ?? s.rowId}：用户轮 ${s.userTurns}`),
      });
    }),
    rule('R8.stopped', ['latest'], (input, def) => {
      const stopped = input.latest.filter(n => n.status === 'stopped');
      return okResult(def, {
        score: perEvent(stopped.length, 0.2),
        value: stopped.length,
        formula: stopped.length === 0 ? '没有被停止的节点' : `${stopped.length} 个节点被停止，没有验收结论`,
        evidence: stopped.map(n => evNode(nodeRef(n), `${n.nodeId}：已停止`)),
      });
    }),
    rule('R8.questions', ['sessions'], (input, def) => {
      const known = input.sessions.filter(s => s.questionCalls !== null);
      if (known.length === 0) return notApplicable(def, '成员会话没有工具调用数据');
      const total = known.reduce((s, x) => s + (x.questionCalls ?? 0), 0);
      return okResult(def, {
        score: perEvent(total, 0.1),
        value: total,
        formula: total === 0 ? '没有向人提问' : `向人提问 ${total} 次`,
        evidence: memberEvidence(known, s => (s.questionCalls ?? 0) > 0, s => `${s.taskId ?? s.rowId}：提问 ${s.questionCalls} 次`),
      });
    }),
  ];
}
