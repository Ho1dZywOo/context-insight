// 评分器统一接口（角色②）：规则 / LLM / 基线对比三类共用一个形状。
// needs 声明要什么料——执行器按此注入（TS 无运行时签名反射，显式声明）。
// 输入类型是泛型参数：会话评分器吃 AssembledInput，run 评分器吃 RunAssembledInput，
// 执行循环对两者一视同仁。

import type { AssembledInput, LlmClient } from './assembler/types';
import type { ScoreItemSchema } from './schema';
import type { Evidence, SubItemResult } from './types';

export interface ScorerContext<I = AssembledInput> {
  input: I;
  def: ScoreItemSchema;
  llm?: LlmClient;
  /** 多次采样次数，默认 1（留口：评审花钱，先省着） */
  samples?: number;
  /** 本评分对象的内部 ID（user-input 评分器按它读用户填报值） */
  subjectId?: string;
  /** 评分器内部的进度（一次要审多条材料的 LLM 子项用：每审完一条报一次） */
  progress?: (current: string) => void;
}

export abstract class Scorer<I = AssembledInput> {
  abstract readonly id: string;
  abstract readonly needs: readonly (keyof I)[];
  abstract run(ctx: ScorerContext<I>): Promise<SubItemResult>;

  /** 不调用评审模型就能定下的结果（这一项不适用、没有需要判断的材料、事实已经足够）；
   *  需要评审模型时返回 undefined。规则层出卡时据此决定 LLM 子项是直接出结果还是留待评审 */
  settleWithoutModel?(ctx: { input: I; def: ScoreItemSchema }): SubItemResult | undefined | Promise<SubItemResult | undefined>;
}

// ── 结果构造器：三种状态各一个出口，评分器体里只填内容 ─────────

export function okResult(def: ScoreItemSchema, fields: Partial<SubItemResult> = {}): SubItemResult {
  return { itemId: def.id, label: def.name, status: 'ok', evidence: [], ...fields };
}

export function notApplicable(def: ScoreItemSchema, note: string, fields: Partial<SubItemResult> = {}): SubItemResult {
  return { itemId: def.id, label: def.name, status: 'not-applicable', note, evidence: [], ...fields };
}

export function errorResult(def: ScoreItemSchema, message: string): SubItemResult {
  return { itemId: def.id, label: def.name, status: 'error', evidence: [], error: { message } };
}

/** 会话证据：轮次定位 */
export function ev(turnIndex: number | null, label: string, quote?: string): Evidence {
  return { turnIndex, label, quote };
}

export const round2 = (n: number): number => Math.round(n * 100) / 100;
