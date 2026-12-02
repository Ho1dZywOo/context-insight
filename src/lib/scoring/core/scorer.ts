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

/** run 证据：节点实例定位（key = 图视图实例键；attempt 可选，按尝试归因的子项才给） */
export function evNode(node: { key: string; nodeId: string; generation: number }, label: string, attempt?: number): Evidence {
  return { turnIndex: null, label, node: { key: node.key, nodeId: node.nodeId, generation: node.generation }, ...(attempt != null ? { attempt } : {}) };
}

export const round2 = (n: number): number => Math.round(n * 100) / 100;
