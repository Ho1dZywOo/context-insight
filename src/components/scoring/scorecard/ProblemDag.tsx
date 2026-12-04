// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the License in the root of the software repository for the full text of the License.

'use client';

// 问题落在哪些节点：run 的 DAG 按分层布局自上而下画（一个节点一张带名字的卡片，依赖是相邻两层之间的短曲线）。
// 跨层的长依赖平时不画，只在卡片角上标个数；悬停一个节点时把它的全部依赖画在最上层，其余节点变淡。
// 当前维度里有证据的会话，它所属的节点用圆角框框出来，框的角上是证据条数；点它打开这个会话证据最多的那一项的详情。

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SubItemResult } from '@/lib/scoring';
import type { ScoreGraph, ScoreGraphEdge } from '@/lib/run/score-graph';
import { cn } from '@/lib/utils';
import {
  ROOT_KEY, layoutDag, problemsOf, wrapLabel,
  type DagBox, type DagLayout,
} from './dag-layout';
import { TONE_HEX, TONE_TEXT, type Tone } from './score-view';

/** 还没量到容器宽度时（以及量不到的环境里）按这个宽度排 */
const FALLBACK_WIDTH = 960;
const FONT_SIZE = 12;
const ROLE_TEXT = { execute: '执行', verify: '验收', root: '发起会话' } as const;
const STATUS_TEXT: Record<string, string> = { passed: '通过', failed: '失败', running: '运行中', stopped: '已停止', pending: '未运行', carried: '沿用上代', unknown: '未知' };

/** 量容器宽度：宽度变了卡片跟着缩放，整张图始终铺满 */
function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** 相邻两层之间的连线：从上游卡片底部中间出发，到下游卡片顶部中间 */
function edgePath(a: DagBox, b: DagBox): string {
  const x1 = a.x + a.w / 2;
  const x2 = b.x + b.w / 2;
  const y1 = a.y + a.h;
  const y2 = b.y;
  const bend = (y2 - y1) / 2;
  return `M${x1},${y1} C${x1},${y1 + bend} ${x2},${y2 - bend} ${x2},${y2}`;
}

export function ProblemDag({ graph, rootTaskId, items, focus, onFocus, onOpen }: {
  graph: ScoreGraph;
  /** 发起会话的 taskId：有就和第 0 层放在一起 */
  rootTaskId: string | null | undefined;
  /** 当前维度的子项 */
  items: SubItemResult[];
  /** 正被呼应的子项（悬停在数据块上） */
  focus: readonly string[];
  onFocus: (itemIds: readonly string[]) => void;
  onOpen: (item: SubItemResult) => void;
}) {
  const [ref, width] = useWidth();
  const markerId = useId();
  // 悬停的节点：它的全部依赖画出来，标题右侧显示它的全名
  const [hovered, setHovered] = useState<string | null>(null);
  const withRoot = rootTaskId != null;
  const nodeOf = useMemo(() => new Map(graph.nodes.map(n => [n.key, n])), [graph]);
  const problems = useMemo(() => problemsOf(items, graph, rootTaskId), [items, graph, rootTaskId]);
  const problemOf = useMemo(() => new Map(problems.map(p => [p.key, p])), [problems]);
  const layout = useMemo<DagLayout | null>(() => (graph.nodes.length === 0 ? null : layoutDag(graph, width > 0 ? width - 32 : FALLBACK_WIDTH, withRoot)), [graph, width, withRoot]);
  const boxOf = useMemo(() => new Map(layout?.boxes.map(b => [b.key, b])) , [layout]);
  // 数据块悬停到的有证据的节点，和直接悬停的节点一起算「正在看的节点」
  const active = useMemo(() => {
    const set = new Set<string>();
    if (hovered) set.add(hovered);
    for (const p of problems) if (p.items.some(i => focus.includes(i.itemId))) set.add(p.key);
    return set;
  }, [hovered, problems, focus]);
  const { touching, neighbours, longCount } = useMemo(() => {
    const touching = new Map<string, ScoreGraphEdge[]>();
    const neighbours = new Set<string>();
    const longCount = new Map<string, number>();
    const touch = (key: string): ScoreGraphEdge[] => {
      const list = touching.get(key);
      if (list) return list;
      const made: ScoreGraphEdge[] = [];
      touching.set(key, made);
      return made;
    };
    for (const e of graph.edges) {
      touch(e.from).push(e);
      touch(e.to).push(e);
      if (layout?.longEdges.includes(e)) {
        longCount.set(e.from, (longCount.get(e.from) ?? 0) + 1);
        longCount.set(e.to, (longCount.get(e.to) ?? 0) + 1);
      }
    }
    for (const key of active) for (const e of touch(key)) {
      neighbours.add(e.from);
      neighbours.add(e.to);
    }
    return { touching, neighbours, longCount };
  }, [graph, layout, active]);
  // 有证据的节点按条数从多到少列在图下面
  const ranked = useMemo(() => {
    const box = (key: string): DagBox | undefined => boxOf.get(key);
    return [...problems].sort((a, b) => b.count - a.count || (box(a.key)?.layer ?? 0) - (box(b.key)?.layer ?? 0) || (box(a.key)?.x ?? 0) - (box(b.key)?.x ?? 0));
  }, [problems, boxOf]);

  if (!layout) return null;
  const labelOf = (key: string): string => {
    const node = nodeOf.get(key);
    if (!node) return '发起会话';
    return node.generation > 0 ? `${node.label}（第 ${node.generation + 1} 代）` : node.label;
  };
  // 正在看某个节点时：它自己保持清楚，和它直接相连的节点稍淡，其余更淡
  const opacityOf = (key: string): number => (active.size === 0 || active.has(key) ? 1 : neighbours.has(key) ? 0.55 : 0.22);
  // 画出来的连线用哪个颜色：连着有证据的节点就用那个节点的档位色，否则用前景色
  const accentOf = (e: ScoreGraphEdge): string => {
    const p = problemOf.get(e.from) ?? problemOf.get(e.to);
    return p ? TONE_HEX[p.tone] : 'color-mix(in srgb, var(--foreground) 75%, transparent)';
  };
  const shownEdges = active.size === 0 ? [] : [...new Set([...active].flatMap(k => touching.get(k) ?? []))];

  const renderBox = (box: DagBox) => {
    const node = nodeOf.get(box.key);
    const problem = problemOf.get(box.key);
    const isRoot = box.key === ROOT_KEY;
    const tone: Tone = problem?.tone ?? 'none';
    const detail = problem ? `，${problem.count} 处证据：${problem.items.map(i => i.label).join('、')}` : '';
    const lines = wrapLabel(isRoot ? '发起会话' : (node?.label ?? box.key), Math.floor((box.w - 16) / (FONT_SIZE * 0.56)));
    const long = longCount.get(box.key) ?? 0;
    return (
      <g
        key={box.key}
        data-score-node={box.key}
        data-layer={box.layer}
        data-problem={problem?.count}
        data-long={long > 0 ? long : undefined}
        className={cn('transition-opacity duration-200', problem && 'cursor-pointer')}
        style={{ opacity: opacityOf(box.key) }}
        role={problem ? 'button' : 'img'}
        tabIndex={problem ? 0 : undefined}
        aria-label={`${labelOf(box.key)}${detail}`}
        onMouseEnter={() => { setHovered(box.key); onFocus(problem ? problem.items.map(i => i.itemId) : []); }}
        onMouseLeave={() => { setHovered(null); onFocus([]); }}
        onClick={() => { if (problem) onOpen(problem.items[0]); }}
        onKeyDown={e => { if (problem && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(problem.items[0]); } }}
      >
        <title>{`${labelOf(box.key)}${node ? ` · ${STATUS_TEXT[node.status] ?? node.status}` : ''}${long > 0 ? ` · ${long} 条跨层依赖` : ''}${detail}`}</title>
        {problem && (
          <rect x={box.x - 4} y={box.y - 4} width={box.w + 8} height={box.h + 8} rx={13} fill="none" stroke={TONE_HEX[tone]} strokeWidth={2} />
        )}
        <rect
          x={box.x} y={box.y} width={box.w} height={box.h} rx={9}
          fill={problem ? `color-mix(in srgb, ${TONE_HEX[tone]} 14%, var(--card))` : 'var(--card)'}
          // 有证据的节点外面已经有同色的框，卡片自己不再描边
          stroke={problem ? 'none' : node?.status === 'failed' ? 'rgb(239 68 68 / 0.6)' : 'color-mix(in srgb, var(--foreground) 15%, transparent)'}
          strokeDasharray={isRoot ? '5 4' : node?.parentKey ? '2.5 3' : undefined}
          strokeWidth={problem ? 1.5 : 1}
        />
        {lines.map((line, i) => (
          <text
            key={i}
            x={box.x + box.w / 2}
            y={box.y + box.h / 2 + (lines.length === 1 ? 4 : i === 0 ? -3 : 12)}
            textAnchor="middle"
            fontSize={FONT_SIZE}
            fontWeight={problem ? 600 : 500}
            fill={problem ? 'var(--foreground)' : 'color-mix(in srgb, var(--foreground) 85%, transparent)'}
          >
            {line}
          </text>
        ))}
        {/* 跨层的长依赖平时不画，右下角的数字是它有几条；悬停这张卡片就能看到 */}
        {long > 0 && (
          <>
            <circle cx={box.x + box.w - 2} cy={box.y + box.h - 2} r={8} fill="var(--card)" stroke="color-mix(in srgb, var(--foreground) 22%, transparent)" strokeWidth={1} />
            <text x={box.x + box.w - 2} y={box.y + box.h - 2} textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={600} fill="color-mix(in srgb, var(--foreground) 60%, transparent)">{long}</text>
          </>
        )}
        {problem && (
          <>
            <circle cx={box.x + box.w + 4} cy={box.y - 4} r={9.5} fill={TONE_HEX[tone]} />
            <text x={box.x + box.w + 4} y={box.y - 4} textAnchor="middle" dominantBaseline="central" fontSize={11} fontWeight={700} fill="#fff">{problem.count}</text>
          </>
        )}
      </g>
    );
  };

  return (
    <div className="mt-8" data-score-dag data-problems={ranked.length} data-layers={layout.layers}>
      <header className="mb-3 flex items-baseline gap-3 px-1">
        <h3 className="shrink-0 text-xl font-semibold tracking-tight text-foreground">问题落在哪些节点</h3>
        <p className="truncate text-sm text-muted-foreground">
          {graph.nodes.length} 个节点 · {ranked.length} 个有证据
        </p>
        {hovered && (
          <p className="ml-auto shrink-0 truncate text-sm text-muted-foreground" data-score-dag-hovered>
            <span className="font-medium text-foreground">{labelOf(hovered)}</span>
            {nodeOf.get(hovered) && ` · ${STATUS_TEXT[nodeOf.get(hovered)!.status] ?? nodeOf.get(hovered)!.status}`}
          </p>
        )}
      </header>
      <div
        ref={ref}
        className={cn('overflow-x-auto rounded-2xl bg-card px-4 py-3 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.04)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]')}
      >
        <svg
          width={layout.width}
          height={layout.height}
          role="img"
          aria-label={`run 的 DAG，${graph.nodes.length} 个节点，${ranked.length} 个有证据`}
          className="mx-auto block overflow-visible"
        >
          <defs>
            <marker id={`${markerId}-arrow`} viewBox="0 0 8 8" refX={6.5} refY={4} markerWidth={7} markerHeight={7} orient="auto">
              <path d="M0,0.8 L7.2,4 L0,7.2 Z" fill="color-mix(in srgb, var(--foreground) 45%, transparent)" />
            </marker>
          </defs>
          {/* 平时只画相邻两层之间、以及同一行里首尾相接的依赖；正在看某个节点时这一组退到后面 */}
          <g fill="none" strokeWidth={1.2} stroke="color-mix(in srgb, var(--foreground) 26%, transparent)" markerEnd={`url(#${markerId}-arrow)`} style={{ opacity: active.size === 0 ? 1 : 0.18 }} data-score-edges="base">
            {layout.chainEdges.map(e => {
              const a = boxOf.get(e.from);
              const b = boxOf.get(e.to);
              if (!a || !b) return null;
              return <line key={`${e.from}>${e.to}`} data-score-edge="chain" x1={a.x + a.w} y1={a.y + a.h / 2} x2={b.x - 1} y2={b.y + b.h / 2} />;
            })}
            {layout.nearEdges.map(e => {
              const a = boxOf.get(e.from);
              const b = boxOf.get(e.to);
              if (!a || !b) return null;
              return <path key={`${e.from}>${e.to}`} data-score-edge="near" d={edgePath(a, b)} strokeDasharray={e.generated ? '3 3' : undefined} />;
            })}
          </g>
          {layout.boxes.map(renderBox)}
          {/* 正在看的节点的全部依赖（含跨层的长依赖）画在最上层 */}
          <g fill="none" strokeWidth={1.8} data-score-edges="active">
            {shownEdges.map(e => {
              const a = boxOf.get(e.from);
              const b = boxOf.get(e.to);
              if (!a || !b) return null;
              const colour = accentOf(e);
              const long = b.layer - a.layer > 1;
              return (
                <g key={`${e.from}>${e.to}`} data-score-edge={long ? 'long' : a.layer === b.layer ? 'chain' : 'near'} stroke={colour} fill="none">
                  {a.layer === b.layer ? (
                    <>
                      <line x1={a.x + a.w} y1={a.y + a.h / 2} x2={b.x - 6} y2={b.y + b.h / 2} />
                      {/* 箭头：指向右 */}
                      <path d={`M${b.x - 7},${b.y + b.h / 2 - 3.4} L${b.x - 0.5},${b.y + b.h / 2} L${b.x - 7},${b.y + b.h / 2 + 3.4} Z`} fill={colour} stroke="none" />
                    </>
                  ) : (
                    <>
                      <path d={edgePath(a, b)} strokeDasharray={e.generated ? '4 3' : undefined} opacity={long ? 0.9 : 1} />
                      {/* 箭头：指向上下游卡片的顶部 */}
                      <path d={`M${b.x + b.w / 2 - 3.4},${b.y - 7} L${b.x + b.w / 2},${b.y - 0.5} L${b.x + b.w / 2 + 3.4},${b.y - 7} Z`} fill={colour} stroke="none" opacity={long ? 0.9 : 1} />
                    </>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
        {ranked.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2" data-score-dag-legend>
            {ranked.map(p => (
              <button
                key={p.key}
                type="button"
                data-score-dag-chip={p.key}
                onClick={() => onOpen(p.items[0])}
                onMouseEnter={() => { setHovered(p.key); onFocus(p.items.map(i => i.itemId)); }}
                onMouseLeave={() => { setHovered(null); onFocus([]); }}
                className={cn(
                  'flex cursor-pointer items-center gap-1.5 rounded-full border bg-background px-3 py-1 text-[13px] transition-opacity',
                  active.size > 0 && !active.has(p.key) && 'opacity-50',
                  TONE_TEXT[p.tone],
                )}
                style={{ borderColor: TONE_HEX[p.tone] }}
              >
                <span className="font-semibold text-foreground">{labelOf(p.key)}</span>
                <span className="text-muted-foreground">{p.sessions.map(s => ROLE_TEXT[s.role]).join(' / ')}</span>
                <span className="font-semibold tabular-nums">{p.count} 处</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
