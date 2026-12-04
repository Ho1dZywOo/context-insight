// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

import { describe, expect, it } from 'vitest';
import { scoreGraphOf, type ScoreGraph } from '@/lib/run/score-graph';
import type { RunViewModel } from '@/lib/run/view-model';
import type { SubItemResult } from '@/lib/scoring';
import { CARD_HEIGHT, LAYER_GAP, ROOT_KEY, layersOf, layoutDag, problemsOf, wrapLabel } from '@/components/scoring/scorecard/dag-layout';

// 评分页 DAG 图的纯计算：DAG 怎么从视图模型取、怎么分层怎么摆，证据落在哪些节点。

const session = (sessionId: string) => ({ sessionId, session: null } as unknown as RunViewModel['nodes'][number]['attempts'][number]['executeMember']);

function mkVm(): RunViewModel {
  const node = (key: string, label: string, extra: object = {}) => ({
    key, nodeId: label, generation: 0, label, taskType: 'agent', status: 'passed', executionState: 'executed',
    carriedFromGeneration: null, attempts: [], pendingMembers: [], retryPolicy: null, runOnFailure: null,
    predecessorKeys: [], parentKey: null, hasSubgraph: false, ...extra,
  });
  return {
    nodes: [
      node('n-a-g0', 'a'), node('n-gen-g0', 'gen'), node('n-b-g0', 'b'),
      { ...node('n-c0-g0', 'c0'), parentKey: 'n-gen-g0', attempts: [{ executeMember: session('ses_c0'), verifyMember: session('ses_c0v') }] as never },
      node('n-c1-g0', 'c1'),
    ],
    views: [
      { id: 'main', title: 'main', parentKey: null, nodeKeys: ['n-a-g0', 'n-gen-g0', 'n-b-g0'], edges: [{ from: 'n-a-g0', to: 'n-gen-g0' }, { from: 'n-gen-g0', to: 'n-b-g0' }, { from: 'n-c0-g0', to: 'n-b-g0' }] },
      { id: 'sub', title: 'sub', parentKey: 'n-gen-g0', nodeKeys: ['n-c0-g0', 'n-c1-g0'], edges: [{ from: 'n-c0-g0', to: 'n-c1-g0' }] },
    ],
  } as unknown as RunViewModel;
}

describe('scoreGraphOf', () => {
  it('主图用主视图的节点和边，跨子图的依赖不直接画；子图节点挂在生成器下，没有上游的由生成器生成', () => {
    const g = scoreGraphOf(mkVm());
    expect(g.nodes.map(n => [n.key, n.parentKey])).toEqual([
      ['n-a-g0', null], ['n-gen-g0', null], ['n-b-g0', null], ['n-c0-g0', 'n-gen-g0'], ['n-c1-g0', 'n-gen-g0'],
    ]);
    expect(g.edges).toEqual([
      { from: 'n-a-g0', to: 'n-gen-g0', generated: false },
      { from: 'n-gen-g0', to: 'n-b-g0', generated: false },
      { from: 'n-gen-g0', to: 'n-c0-g0', generated: true },
      { from: 'n-c0-g0', to: 'n-c1-g0', generated: false },
    ]);
    expect(g.nodes[3].sessions).toEqual([{ taskId: 'ses_c0', role: 'execute' }, { taskId: 'ses_c0v', role: 'verify' }]);
  });

  it('没有视图模型时是空图', () => {
    expect(scoreGraphOf(null)).toEqual({ nodes: [], edges: [] });
  });
});

// a → b → c 是一条直线下来的；d、e 是并行的两个上游；c 和 d、e 汇到 f；d 还直接连到很靠后的 g
const graph = (): ScoreGraph => ({
  nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(key => ({ key, label: key, generation: 0, status: 'passed', parentKey: null, sessions: [] })),
  edges: [
    { from: 'a', to: 'b', generated: false }, { from: 'b', to: 'c', generated: false },
    { from: 'd', to: 'f', generated: false }, { from: 'e', to: 'f', generated: false }, { from: 'c', to: 'f', generated: false },
    { from: 'd', to: 'g', generated: false }, { from: 'f', to: 'g', generated: false },
  ],
});

describe('分层', () => {
  it('一条直线下来的依赖并排在同一层；有分叉或汇合的才往下走一层', () => {
    expect([...layersOf(graph())]).toEqual([['a', 0], ['b', 0], ['c', 0], ['d', 0], ['e', 0], ['f', 1], ['g', 2]]);
  });

  it('上游还有别的下游（分叉）时，它的下游要下移一层，不然同一条线上会压着别的卡片', () => {
    const fork: ScoreGraph = {
      nodes: ['a', 'b', 'c'].map(key => ({ key, label: key, generation: 0, status: 'passed', parentKey: null, sessions: [] })),
      edges: [{ from: 'a', to: 'b', generated: false }, { from: 'a', to: 'c', generated: false }],
    };
    expect([...layersOf(fork)]).toEqual([['a', 0], ['b', 1], ['c', 1]]);
  });

  it('依赖成环不合常理，但也要算得完', () => {
    const ring: ScoreGraph = { nodes: graph().nodes.slice(0, 2), edges: [{ from: 'a', to: 'b', generated: false }, { from: 'b', to: 'a', generated: false }] };
    expect(layersOf(ring).size).toBe(2);
  });
});

describe('摆卡片', () => {
  it('同一层里接着上游的卡片排在它的上游右边；下游跟着上游的平均位置；依赖分成本层内、相邻层、跨层三种', () => {
    const layout = layoutDag(graph(), 900, false);
    const box = (key: string) => layout.boxes.find(b => b.key === key)!;
    // 节点少的那一行卡片更宽（容器够宽时每张都到最宽，所以用窄一点的容器看）
    const narrow = layoutDag(graph(), 600, false);
    expect(narrow.boxes.find(b => b.key === 'f')!.w).toBeGreaterThan(narrow.boxes.find(b => b.key === 'a')!.w);
    // a、b、c 在第 0 层里从左到右紧挨着
    expect([box('a').y, box('b').y, box('c').y]).toEqual([box('a').y, box('a').y, box('a').y]);
    expect(box('a').x + box('a').w).toBeLessThan(box('b').x);
    expect(box('b').x + box('b').w).toBeLessThan(box('c').x);
    // 第 1 层只有一个节点 f，水平居中；第 2 层只有 g
    expect(box('f').y).toBe(box('a').y + CARD_HEIGHT + LAYER_GAP);
    expect(box('f').x + box('f').w / 2).toBeCloseTo(450);
    expect(box('g').y).toBe(box('f').y + CARD_HEIGHT + LAYER_GAP);
    expect(layout).toMatchObject({ layers: 3 });
    expect(layout.height).toBe(10 * 2 + 3 * CARD_HEIGHT + 2 * LAYER_GAP);
    expect(layout.chainEdges.map(e => e.to)).toEqual(['b', 'c']);
    expect(layout.nearEdges.map(e => `${e.from}>${e.to}`)).toEqual(['d>f', 'e>f', 'c>f', 'f>g']);
    // d 直接连到两层之后的 g：这是一条跨层的长依赖
    expect(layout.longEdges.map(e => `${e.from}>${e.to}`)).toEqual(['d>g']);
  });

  it('发起会话放在第 0 层最左边；节点很多时卡片有最窄的底，图比容器宽', () => {
    const layout = layoutDag(graph(), 900, true);
    const root = layout.boxes.find(b => b.key === ROOT_KEY)!;
    expect(root.layer).toBe(0);
    // 发起会话算第 0 层里的一张：整行要摆得进图里
    expect(root.x).toBeGreaterThanOrEqual(0);
    const row = layout.boxes.filter(b => b.layer === 0);
    expect(row.at(-1)!.x + row.at(-1)!.w).toBeLessThanOrEqual(layout.width);
    expect(root.x).toBeLessThan(layout.boxes.find(b => b.key === 'a')!.x);
    const wide: ScoreGraph = { nodes: Array.from({ length: 30 }, (_, i) => ({ key: `n${i}`, label: `n${i}`, generation: 0, status: 'passed', parentKey: null, sessions: [] })), edges: [] };
    const small = layoutDag(wide, 600, false);
    expect(small.boxes[0].w).toBe(64);
    expect(small.width).toBeGreaterThan(600);
  });
});

describe('problemsOf', () => {
  const g: ScoreGraph = {
    nodes: [
      { key: 'n-a-g0', label: 'a', generation: 0, status: 'passed', parentKey: null, sessions: [{ taskId: 'ses_a', role: 'execute' }] },
      { key: 'n-b-g0', label: 'b', generation: 0, status: 'failed', parentKey: null, sessions: [{ taskId: 'ses_b', role: 'verify' }] },
    ],
    edges: [],
  };
  // 出错的子项是红档，待确认的子项是琥珀档
  const item = (itemId: string, tone: 'bad' | 'warn', evidence: SubItemResult['evidence']): SubItemResult =>
    ({ itemId, label: itemId, status: tone === 'bad' ? 'error' : 'ok', adjState: tone === 'warn' ? 'pending' : undefined, evidence }) as unknown as SubItemResult;

  it('证据按来源会话归到节点上，条数累加、档位取最严重的；确认没问题的和摆不上的不算', () => {
    const items = [
      item('warn-item', 'warn', [{ turnIndex: 1, label: 'w', member: 'ses_a' }, { turnIndex: 3, label: 'ok', member: 'ses_a', adj: 'fine' }]),
      item('bad-item', 'bad', [{ turnIndex: 4, label: 'b', member: 'ses_a' }]),
      item('lost-item', 'bad', [{ turnIndex: 5, label: '?', member: 'ses_none' }]),
      item('root-item', 'warn', [{ turnIndex: 6, label: 'r', member: 'ses_root' }]),
    ];
    const problems = problemsOf(items, g, 'ses_root');
    expect(problems.map(p => p.key)).toEqual(['n-a-g0', ROOT_KEY]);
    expect(problems[0]).toMatchObject({ count: 2, tone: 'bad', sessions: [{ taskId: 'ses_a', role: 'execute' }] });
    expect(problems[1]).toMatchObject({ count: 1, tone: 'warn', sessions: [{ taskId: 'ses_root', role: 'root' }] });
  });

  it('没有发起会话时，它的证据摆不上', () => {
    expect(problemsOf([item('x', 'warn', [{ turnIndex: 1, label: 'r', member: 'ses_root' }])], g, null)).toEqual([]);
  });
});

describe('wrapLabel', () => {
  it('放得下一行就一行；长了在连字符处换行，最多两行，还放不下时第二行末尾加省略号', () => {
    expect(wrapLabel('kernel', 17)).toEqual(['kernel']);
    expect(wrapLabel('write-design-api', 10)).toEqual(['write', 'design-api']);
    expect(wrapLabel('aclnn-impl-smoke', 8)).toEqual(['aclnn', 'impl…']);
    expect(wrapLabel('generate-design-subgraph', 17)).toEqual(['generate-design', 'subgraph']);
  });
});
