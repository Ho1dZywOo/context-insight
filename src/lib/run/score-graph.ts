// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

import type { NodeStatus, RunViewModel } from './view-model';

// 评分页「问题落在哪些节点」用的 DAG：从 run 的视图模型里只取画 DAG 图要的东西——
// 节点叫什么、依赖谁、它名下有哪些会话（执行 / 验收）。不碰执行细节。
//
// 主图用主视图的节点和边（跨子图的依赖在视图里已经归约到生成器节点上）；
// 子图里的节点排在生成器右边，没有上游的子节点从生成器画一条虚线边过来。

export interface ScoreGraphNodeSession {
  taskId: string;
  /** execute = 执行会话，verify = 验收会话 */
  role: 'execute' | 'verify';
}

export interface ScoreGraphNode {
  /** 节点实例 key（`n-<nodeId>-g<generation>`） */
  key: string;
  /** 节点名（跨代稳定的逻辑名） */
  label: string;
  generation: number;
  status: NodeStatus;
  /** 这个节点属于哪个生成器节点的子图；主图节点为 null */
  parentKey: string | null;
  /** 这个节点名下的会话（各次尝试的执行、验收会话，去重） */
  sessions: ScoreGraphNodeSession[];
}

export interface ScoreGraphEdge {
  from: string;
  to: string;
  /** 子图节点由生成器产生、自己没有上游：这条边是「由它生成」，画成虚线 */
  generated: boolean;
}

export interface ScoreGraph {
  nodes: ScoreGraphNode[];
  edges: ScoreGraphEdge[];
}

export const EMPTY_SCORE_GRAPH: ScoreGraph = { nodes: [], edges: [] };

function sessionsOf(attempts: RunViewModel['nodes'][number]['attempts'] | undefined): ScoreGraphNodeSession[] {
  const sessions = new Map<string, ScoreGraphNodeSession>();
  for (const a of attempts ?? []) {
    if (a.executeMember?.sessionId) sessions.set(a.executeMember.sessionId, { taskId: a.executeMember.sessionId, role: 'execute' });
    if (a.verifyMember?.sessionId) sessions.set(a.verifyMember.sessionId, { taskId: a.verifyMember.sessionId, role: 'verify' });
  }
  return [...sessions.values()];
}

/** 视图模型 → 评分用的 DAG */
export function scoreGraphOf(vm: RunViewModel | null | undefined): ScoreGraph {
  if (!vm) return EMPTY_SCORE_GRAPH;
  const nodeOf = new Map(vm.nodes.map(n => [n.key, n]));
  const main = vm.views.find(v => v.parentKey == null);
  if (!main) return EMPTY_SCORE_GRAPH;

  const nodes = new Map<string, ScoreGraphNode>();
  const edges: ScoreGraphEdge[] = [];
  const addNode = (key: string, parentKey: string | null): void => {
    const n = nodeOf.get(key);
    if (!n || nodes.has(key)) return;
    nodes.set(key, {
      key,
      label: n.label || n.nodeId,
      generation: n.generation,
      status: n.status,
      parentKey,
      sessions: sessionsOf(n.attempts),
    });
  };

  const mainKeys = new Set(main.nodeKeys);
  for (const key of mainKeys) addNode(key, null);
  for (const e of main.edges) {
    if (mainKeys.has(e.from) && mainKeys.has(e.to)) edges.push({ from: e.from, to: e.to, generated: false });
  }

  for (const view of vm.views) {
    const generator = view.parentKey;
    if (!generator || !nodes.has(generator)) continue;
    const keys = new Set(view.nodeKeys);
    for (const key of keys) addNode(key, generator);
    for (const to of keys) {
      const preds = view.edges.filter(e => e.to === to && keys.has(e.from)).map(e => e.from);
      if (preds.length === 0) edges.push({ from: generator, to, generated: true });
      for (const from of preds) edges.push({ from, to, generated: false });
    }
  }
  return { nodes: [...nodes.values()], edges };
}
