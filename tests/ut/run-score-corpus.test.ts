// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

// run 评分刻度与权重的语料回归锁：tests/data/run-score-corpus.json 记录了 9 次真实运行
// 在每个子项上的原始量值与得分、各维维度分与总分，以及权重设计用的「一个严重问题」
// 参照缺陷。三件事：
// ① 刻度可复算——带原始量值的子项，用定义里的 scale 重算等于记录的得分；
// ② 真实语料的总分可复算——子项得分经真实聚合器得到的维度分与总分等于记录；
// ③ 权重设计成立——每个维度的参照缺陷让总分至少掉 4 分，完成度至少 5 分。
// 改刻度、改权重的人会在这里看到真实运行的结果怎么变，再决定是不是有意为之。

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { RUN_DIMENSIONS, WEIGHTS } from '@/lib/scoring/run/definitions';
import { loadRunRegistry } from '@/lib/scoring/run/registry';
import { BUILTIN_DIMENSIONS } from '@/lib/scoring/definitions';
import { applyScale } from '@/lib/scoring/run/scorers';
import { aggregateCard, aggregateDimension } from '@/lib/scoring/core/aggregator';
import type { DimensionResult, SubItemResult } from '@/lib/scoring/core/types';

interface Cell { status: string; score: number | null; raw?: number; verdict?: string }
interface CorpusRun {
  id: string; nodes: number; members: number; verdict: string;
  dims: Record<string, number | null>; total: number | null;
  items: Record<string, Cell>;
}
interface Corpus {
  note: string;
  runs: CorpusRun[];
  referenceDefects: { note: string; minCostPoints: Record<string, number>; patches: Record<string, Record<string, number | { score: number; verdict: string }>> };
}

const corpus = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'tests/data/run-score-corpus.json'), 'utf-8')) as Corpus;
const itemDef = new Map(RUN_DIMENSIONS.flatMap(d => d.items.map(i => [i.id, { def: i, dim: d.id }] as const)));

const toItems = (cells: Record<string, Cell>): SubItemResult[] =>
  Object.entries(cells).map(([itemId, c]) => ({
    itemId, label: itemDef.get(itemId)?.def.name ?? itemId, status: c.status as SubItemResult['status'], evidence: [], score: c.score ?? undefined, verdict: c.verdict,
  }));

function score(cells: Record<string, Cell>) {
  const items = toItems(cells);
  const dims = RUN_DIMENSIONS.map(def => ({
    dimensionId: def.id, name: def.name, role: def.role, items: items.filter(i => i.itemId.startsWith(`${def.id}.`)),
    ...aggregateDimension(def, items.filter(i => i.itemId.startsWith(`${def.id}.`))),
  }));
  const card = aggregateCard(dims as DimensionResult[], RUN_DIMENSIONS);
  return { dims: Object.fromEntries(dims.map(d => [d.dimensionId, d.score])) as Record<string, number | null | undefined>, total: card.totalScore };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

describe('run 评分：真实语料回归锁', () => {
  it('语料是 9 次真实运行、六个维度；2 次未完成被否决、7 次完成', () => {
    expect(corpus.runs).toHaveLength(9);
    expect(RUN_DIMENSIONS.map(d => d.id)).toEqual(['D1', 'D2', 'D3', 'D4', 'D5', 'D6']);
    expect(corpus.runs.filter(r => r.verdict === '完成')).toHaveLength(7);
    expect(corpus.runs.filter(r => r.verdict === '未完成').map(r => r.total)).toEqual([0, 0]);
  });

  it('刻度可复算：带原始量值的子项，定义里的 scale 套上去等于记录的得分', () => {
    let checked = 0;
    for (const run of corpus.runs) {
      for (const [itemId, cell] of Object.entries(run.items)) {
        if (cell.raw === undefined || cell.score === null) continue;
        const scale = itemDef.get(itemId)!.def.scale;
        expect(applyScale(scale, cell.raw), `${run.id} ${itemId} raw=${cell.raw}`).toBe(cell.score);
        checked++;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(50);
  });

  it('真实语料的维度分与总分可复算', () => {
    for (const run of corpus.runs) {
      const got = score(run.items);
      for (const [id, expected] of Object.entries(run.dims)) {
        expect(got.dims[id] == null ? null : r2(got.dims[id] as number), `${run.id} ${id}`).toBe(expected);
      }
      expect(got.total === null ? null : r2(got.total), `${run.id} total`).toBe(run.total === null ? null : r2(run.total));
    }
  });

  it('权重设计：每个维度的「一个严重问题」让总分至少掉 4 分，完成度至少 5 分', () => {
    const { patches, minCostPoints } = corpus.referenceDefects;
    // 基准 = 好的一档：各子项在 7 次完成的运行上取第 5 好（≈ p75）；无法评判的子项按 1
    const done = corpus.runs.filter(r => r.verdict === '完成');
    const ids = [...itemDef.keys()].filter(id => !itemDef.get(id)!.def.diagnostic);
    const good = Object.fromEntries(ids.map(id => {
      const vals = done.map(r => r.items[id]!).map(c => c.status === 'ok' && c.score !== null ? c.score : 1).sort((a, b) => a - b);
      return [id, { status: 'ok', score: vals[Math.floor((vals.length - 1) * 0.75)]! }];
    }));
    const base = score(good);
    const costs = Object.entries(patches).map(([dim, patch]) => {
      const got = score({
        ...good,
        ...Object.fromEntries(Object.entries(patch).map(([id, p]) => [id, typeof p === 'number' ? { status: 'ok', score: p } : { status: 'ok', ...p }])),
      });
      return [dim, Math.round(((base.total! - got.total!) * 100) * 100) / 100] as const;
    });
    for (const [dim, cost] of costs) {
      expect(cost, `${dim} 的参照缺陷代价`).toBeGreaterThanOrEqual(minCostPoints[dim]!);
    }
  });
});

describe('run 卡与会话卡的边界', () => {
  const d1Items = (sinkScore: number): SubItemResult[] => [
    { itemId: 'D1.terminal', label: '节点收口', status: 'ok', evidence: [], verdict: '完成' },
    { itemId: 'D1.sinks', label: '末端通过率', status: 'ok', evidence: [], score: sinkScore },
    { itemId: 'D1.closure', label: '运行收尾', status: 'ok', evidence: [], score: 1 },
    { itemId: 'D1.executed', label: '验收执行率', status: 'ok', evidence: [], score: 0.5 },
    { itemId: 'D1.coverage', label: '验收覆盖率', status: 'ok', evidence: [], score: 0.8 },
    { itemId: 'D1.cost', label: '验收成本', status: 'ok', evidence: [], score: 1 },
  ];
  const totalsWith = (d1Def: (typeof RUN_DIMENSIONS)[number]) => [1, 0.2].map(sink => {
    const rest = corpus.runs[0]!.items;
    const dims = RUN_DIMENSIONS.map(def => def.id === 'D1'
      ? { dimensionId: 'D1', name: def.name, role: 'veto' as const, items: d1Items(sink), ...aggregateDimension(d1Def, d1Items(sink)) }
      : { dimensionId: def.id, name: def.name, role: def.role, items: toItems(rest), ...aggregateDimension(def, toItems(rest)) });
    return aggregateCard(dims as DimensionResult[], RUN_DIMENSIONS).totalScore;
  });

  it('只有 run 的 D1 声明 completionInTotal：会话卡的 D1 仍是纯门禁，子项分再低也不动总分', () => {
    expect(RUN_DIMENSIONS.find(d => d.id === 'D1')!.completionInTotal).toBe(true);
    for (const def of BUILTIN_DIMENSIONS) expect(def.completionInTotal, def.id).toBeUndefined();
    const sessionD1 = BUILTIN_DIMENSIONS.find(d => d.id === 'D1')!;
    expect(sessionD1.role).toBe('veto');
    const [sessionGood, sessionBad] = totalsWith(sessionD1 as never);
    expect(sessionGood).toBe(sessionBad);
    const [runGood, runBad] = totalsWith(RUN_DIMENSIONS.find(d => d.id === 'D1')!);
    expect(runGood!).toBeGreaterThan(runBad!);
  });

  it('run 注册表默认不吃 profile：定义就是 RUN_DIMENSIONS、权重是实验那组、每个子项都有评分器', () => {
    const reg = loadRunRegistry();
    expect(reg.defs).toBe(RUN_DIMENSIONS);
    expect(Object.fromEntries(reg.defs.map(d => [d.id, d.weightInTotal]))).toEqual(WEIGHTS);
    expect([...reg.scorerOf.keys()].sort()).toEqual(RUN_DIMENSIONS.flatMap(d => d.items.map(i => i.id)).sort());
  });
});
