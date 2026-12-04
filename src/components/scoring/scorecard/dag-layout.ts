// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

import type { SubItemResult } from '@/lib/scoring';
import type { ScoreGraph, ScoreGraphEdge } from '@/lib/run/score-graph';
import { mainOf, type Tone } from './score-view';

// 「问题落在哪些节点」的纯计算：DAG 怎么分层、每层里怎么排、卡片放哪，以及当前维度的证据落在哪些节点上。
// 不碰渲染。
//
// 画法是通用的分层布局（Sugiyama 一类，dagre / ELK Layered / d3-dag 都是这一路）：依赖自上而下流，
// 同一层内按上游的平均位置排，交叉少。在这个基础上按评分页的需要做了两处调整：
// 1. 一条直线下来的依赖（A 只有 B 一个下游、B 只有 A 一个上游）并排放进同一行，层数从 26 降到 15，
//    卡片才放得下节点名；
// 2. 跨过很多层的长依赖默认不画，只在卡片角上标个数字；悬停节点时再把它画出来。

/** 发起会话的格子 key（它不是 DAG 节点，和第 0 层放在一起） */
export const ROOT_KEY = 'root';

export const CARD_HEIGHT = 40;
/** 上下两层之间留给连线的空隙 */
export const LAYER_GAP = 38;
const CARD_GAP = 16;
/** 卡片最宽多少 */
const CARD_MAX = 150;
const EDGE_PAD = 10;

export interface DagBox {
  /** 节点 key，或发起会话的 ROOT_KEY */
  key: string;
  layer: number;
  /** 卡片左上角 */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DagLayout {
  boxes: DagBox[];
  /** 上下相邻两层之间的依赖 */
  nearEdges: ScoreGraphEdge[];
  /** 并排在同一行里、首尾相接的依赖（A → B 是一条直线下来的） */
  chainEdges: ScoreGraphEdge[];
  /** 跨过中间各层的长依赖 */
  longEdges: ScoreGraphEdge[];
  layers: number;
  width: number;
  height: number;
}

/** 每个节点的依赖 / 下游 */
function adjacency(graph: ScoreGraph): { preds: Map<string, string[]>, succs: Map<string, string[]> } {
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const n of graph.nodes) {
    preds.set(n.key, []);
    succs.set(n.key, []);
  }
  for (const e of graph.edges) {
    if (!preds.has(e.to) || !succs.has(e.from)) continue;
    preds.set(e.to, [...(preds.get(e.to) ?? []), e.from]);
    succs.set(e.from, [...(succs.get(e.from) ?? []), e.to]);
  }
  return { preds, succs };
}

/**
 * 每个节点在第几层：没有上游的是第 0 层；只有一个上游、且那个上游只有它一个下游的，和上游同层；
 * 其余比最靠下的上游再低一层。
 */
export function layersOf(graph: ScoreGraph): Map<string, number> {
  const { preds, succs } = adjacency(graph);
  const layerOf = new Map<string, number>();
  const depth = (key: string, trail: Set<string>): number => {
    const known = layerOf.get(key);
    if (known != null) return known;
    // 依赖成环时按没有上游处理，保证算得完
    if (trail.has(key)) return 0;
    trail.add(key);
    const ps = preds.get(key) ?? [];
    let d = 0;
    if (ps.length === 1 && (succs.get(ps[0]) ?? []).length === 1) d = depth(ps[0], trail);
    else if (ps.length > 0) d = 1 + Math.max(...ps.map(p => depth(p, trail)));
    layerOf.set(key, d);
    return d;
  };
  for (const n of graph.nodes) depth(n.key, new Set());
  return layerOf;
}

/**
 * 按可用宽度把节点摆成分层的卡片。
 *
 * 每层里：不是「接着同层上游」的节点先按上游的平均横位置排（没有上游的保持原序），
 * 接着同层上游的节点紧跟在它的上游右边。
 * @param withRoot 是否把发起会话放在第 0 层最左边
 */
export function layoutDag(graph: ScoreGraph, width: number, withRoot: boolean): DagLayout {
  const { preds, succs } = adjacency(graph);
  const layerOf = layersOf(graph);
  const orderOf = new Map(graph.nodes.map((n, i) => [n.key, i]));
  const layers: string[][] = [];
  for (const n of graph.nodes) {
    const l = layerOf.get(n.key) ?? 0;
    layers[l] = [...(layers[l] ?? []), n.key];
  }
  const layerCount = layers.length;
  // 最挤的一层决定卡片宽度；发起会话也算第 0 层里的一张
  const widest = Math.max(1, ...layers.map((l, i) => l.length + (withRoot && i === 0 ? 1 : 0)));
  const cardW = Math.max(64, Math.min(CARD_MAX, (width - EDGE_PAD * 2 - (widest - 1) * CARD_GAP) / widest));
  const pitch = cardW + CARD_GAP;

  const boxOf = new Map<string, DagBox>();
  // 节点少的那几行卡片放宽一些（最宽 CARD_MAX），名字能少截一点
  const place = (key: string, layer: number, i: number, n: number): void => {
    const w = Math.min(CARD_MAX, Math.max(cardW, (width - EDGE_PAD * 2 - (n - 1) * CARD_GAP) / n));
    const step = w + CARD_GAP;
    const rowW = n * step - CARD_GAP;
    boxOf.set(key, { key, layer, x: EDGE_PAD + (width - EDGE_PAD * 2 - rowW) / 2 + i * step, y: EDGE_PAD + layer * (CARD_HEIGHT + LAYER_GAP), w, h: CARD_HEIGHT });
  };
  if (withRoot) {
    place(ROOT_KEY, 0, 0, layers[0]?.length ? layers[0].length + 1 : 1);
  }
  for (let l = 0; l < layerCount; l += 1) {
    const items = layers[l] ?? [];
    // 接着同层上游的节点：它的上游在这一层，而且只有它一个下游
    const follows = (key: string): string | null => {
      const ps = preds.get(key) ?? [];
      const p = ps.length === 1 ? ps[0] : null;
      return p != null && layerOf.get(p) === l && (succs.get(p) ?? []).length === 1 ? p : null;
    };
    const followerOf = new Map<string, string>();
    for (const key of items) {
      const p = follows(key);
      if (p != null) followerOf.set(p, key);
    }
    const heads = items.filter(k => follows(k) == null).map((key, i) => {
      const known = (preds.get(key) ?? []).map(p => boxOf.get(p)).filter((b): b is DagBox => !!b);
      // 没有已摆好的上游时保持原序，有的按上游的平均横位置排
      return { key, score: known.length === 0 ? orderOf.get(key) ?? i : known.reduce((s, b) => s + b.x + b.w / 2, 0) / known.length };
    }).sort((a, b) => a.score - b.score);
    const ordered: string[] = [];
    for (const head of heads) {
      ordered.push(head.key);
      for (let f = followerOf.get(head.key); f; f = followerOf.get(f)) ordered.push(f);
    }
    const base = l === 0 && withRoot ? 1 : 0;
    const n = ordered.length + base;
    ordered.forEach((key, i) => place(key, l, base + i, n));
  }

  const classify = (e: ScoreGraphEdge): ScoreGraphEdge[] => {
    const a = boxOf.get(e.from);
    const b = boxOf.get(e.to);
    if (!a || !b) return [];
    if (b.layer === a.layer) return chainEdges;
    return b.layer - a.layer === 1 ? nearEdges : longEdges;
  };
  const nearEdges: ScoreGraphEdge[] = [];
  const chainEdges: ScoreGraphEdge[] = [];
  const longEdges: ScoreGraphEdge[] = [];
  for (const e of graph.edges) classify(e).push(e);

  return {
    boxes: [...boxOf.values()],
    nearEdges,
    chainEdges,
    longEdges,
    layers: layerCount,
    // 卡片最窄也有个底：节点特别多时图会比容器宽，容器横向滚动
    width: Math.max(width, EDGE_PAD * 2 + widest * pitch - CARD_GAP),
    height: EDGE_PAD * 2 + layerCount * CARD_HEIGHT + Math.max(layerCount - 1, 0) * LAYER_GAP,
  };
}

export interface NodeProblem {
  /** 节点 key，或发起会话的 ROOT_KEY */
  key: string;
  /** 证据条数 */
  count: number;
  /** 涉及的子项里最严重的档位 */
  tone: Tone;
  /** 涉及的子项，证据多的在前 */
  items: SubItemResult[];
  /** 证据来自哪些会话 */
  sessions: Array<{ taskId: string; role: 'execute' | 'verify' | 'root' }>;
}

const TONE_RANK: Record<Tone, number> = { bad: 3, warn: 2, good: 1, none: 0 };

/**
 * 当前维度的证据落在哪些节点上。确认没问题的证据不算；不知道来源会话、或会话不属于任何节点的摆不上。
 * @param rootTaskId 发起会话的 taskId（评分卡 meta.rootTaskId）
 */
export function problemsOf(items: SubItemResult[], graph: ScoreGraph, rootTaskId: string | null | undefined): NodeProblem[] {
  const cellOfMember = new Map<string, { key: string; role: 'execute' | 'verify' | 'root' }>();
  for (const n of graph.nodes) {
    for (const s of n.sessions) cellOfMember.set(s.taskId, { key: n.key, role: s.role });
  }
  if (rootTaskId) cellOfMember.set(rootTaskId, { key: ROOT_KEY, role: 'root' });

  const byCell = new Map<string, NodeProblem>();
  const itemsOf = new Map<string, SubItemResult[]>();
  for (const item of items) {
    for (const e of item.evidence ?? []) {
      if (e.adj === 'fine' || e.member == null) continue;
      const cell = cellOfMember.get(e.member);
      if (!cell) continue;
      let p = byCell.get(cell.key);
      if (!p) byCell.set(cell.key, (p = { key: cell.key, count: 0, tone: 'none', items: [], sessions: [] }));
      p.count += 1;
      if (!p.sessions.some(s => s.taskId === e.member)) p.sessions.push({ taskId: e.member, role: cell.role });
      const list = itemsOf.get(cell.key) ?? [];
      if (!list.includes(item)) list.push(item);
      itemsOf.set(cell.key, list);
    }
  }
  return [...byCell.values()].map(p => {
    // 涉及的子项按证据条数排，最多的排在第一个：点格子时打开的就是它
    const sorted = [...(itemsOf.get(p.key) ?? [])].sort((a, b) => (b.evidence?.length ?? 0) - (a.evidence?.length ?? 0));
    const tone = sorted.map(i => mainOf(i).tone).reduce<Tone>((worst, t) => (TONE_RANK[t] > TONE_RANK[worst] ? t : worst), 'none');
    return { ...p, items: sorted, tone };
  });
}

/** 卡片上的名字最多两行：优先在连字符处换行，放不下时第二行末尾加省略号 */
export function wrapLabel(label: string, maxChars: number): string[] {
  const limit = Math.max(4, maxChars);
  // 按连字符切成小段；比一行还长的段按硬长度切开（切开的地方补回连字符会误导，所以不加）
  const atoms: Array<{ text: string; join: boolean }> = [];
  for (const part of label.split('-')) {
    for (let i = 0; i < part.length; i += limit) atoms.push({ text: part.slice(i, i + limit), join: i === 0 });
  }
  const lines: string[] = [];
  let line = '';
  let overflow = false;
  for (const atom of atoms) {
    if (line === '') {
      line = atom.text;
    } else if (line.length + (atom.join ? 1 : 0) + atom.text.length <= limit) {
      line += (atom.join ? '-' : '') + atom.text;
    } else if (lines.length === 0) {
      lines.push(line);
      line = atom.text;
    } else {
      // 第二行也放不下了
      overflow = true;
      break;
    }
  }
  if (lines.length < 2 && line !== '') lines.push(line);
  if (overflow) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = last.length >= limit ? `${last.slice(0, limit - 1)}…` : `${last}…`;
  }
  return lines;
}
