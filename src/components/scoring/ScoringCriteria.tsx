// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分标准公示：维度定义由调用方给（会话卡传会话六维，run 卡传 run 六维），直接引用
// 注册表——评分器用什么标准，这里就公示什么，永不漂移。套用评分配置 profile 的卡再给
// profiles 端点，公示当前生效的模板名。
// 版式是单列手风琴：一次只展开一个维度，展开时其他维度行不受影响。

import { useEffect, useState } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import type { DimensionDefinition } from '@/lib/scoring/core/schema';
import { PRESETS } from '@/lib/scoring/core/profile/presets';

function roleText(dim: DimensionDefinition): string {
  const pct = dim.weightInTotal != null ? `${Math.round(dim.weightInTotal * 100)}%` : '—';
  if (dim.role === 'veto') return dim.completionInTotal ? `门禁 · 占总分 ${pct}` : '门禁';
  return dim.weightInTotal != null ? `占总分 ${pct}` : '不计入总分';
}

export function ScoringCriteria({ definitions, formula, profilesUrl }: {
  definitions: DimensionDefinition[];
  /** 总分算式的一句话说明 */
  formula: string;
  /** 评分配置 profile 端点；不给 = 这张卡不套用 profile，不公示模板名 */
  profilesUrl?: string;
}) {
  const [activeName, setActiveName] = useState<string | null>(null);
  useEffect(() => {
    if (!profilesUrl) return;
    queueMicrotask(() => {
      void (async () => {
        try {
          const res = await fetch(profilesUrl);
          const data = await res.json() as { activeId?: string | null; profiles?: Array<{ id: string; name: string }> };
          if (!res.ok) return;
          const activeId = data.activeId ?? null;
          if (activeId == null) return;
          setActiveName(PRESETS.find(p => p.id === activeId)?.name
            ?? data.profiles?.find(p => p.id === activeId)?.name
            ?? activeId);
        } catch { /* 口径行拿不到就按默认显示 */
        }
      })();
    });
  }, [profilesUrl]);
  return (
    <div className="space-y-3" data-score-criteria-body>
      {activeName != null && (
        <p className="rounded-xl bg-blue-500/10 px-3 py-2 text-xs leading-relaxed text-blue-700 dark:text-blue-400">
          当前生效评分模板：{activeName}。下方公示的是默认标准，实际子项和权重以重算后的评分卡为准。
        </p>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">{formula}</p>
      <div className="divide-y divide-foreground/[0.06] rounded-2xl bg-foreground/[0.03]">
        {definitions.map(dim => (
          <details key={dim.id} name="scoring-criteria-dim" className="group" data-criteria-dim={dim.id}>
            <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 select-none [&::-webkit-details-marker]:hidden">
              <span className="w-7 shrink-0 font-mono text-xs text-muted-foreground">{dim.id}</span>
              <span className="shrink-0 text-sm font-medium text-foreground">{dim.name}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {roleText(dim)} · {dim.items.length} 个子项
              </span>
              <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180" />
            </summary>
            <ul className="space-y-2 px-4 pb-3 pl-[56px]">
              {dim.items.map(item => (
                <li key={item.id} className="text-xs leading-relaxed" title={item.id}>
                  <span className="font-medium text-foreground">{item.name}</span>
                  {item.note && <span className="ml-2 text-muted-foreground">{item.note}</span>}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </div>
  );
}
