// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评分标准公示面板：维度定义由调用方给（会话卡传会话六维，run 卡传 run 六维），直接引用
// 注册表——评分器用什么标准，这里就公示什么，永不漂移。套用评分配置 profile 的卡再给
// profiles 端点，公示当前生效的模板名。

import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { DimensionDefinition } from '@/lib/scoring/core/schema';
import { PRESETS } from '@/lib/scoring/core/profile/presets';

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
    <Card size="sm">
      <CardHeader className="py-3">
        <CardTitle className="text-sm">评分标准</CardTitle>
      </CardHeader>
      <CardContent className="px-3 pb-3 space-y-2 text-xs">
        {activeName != null && (
          <p className="text-blue-600 dark:text-blue-400">
            当前使用的评分模板：{activeName}。下面列出的是默认模板，实际评哪些项、各项占多少比重，以「评分配置」里设置的为准。
          </p>
        )}
        <p className="text-muted-foreground">
          {formula}
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {definitions.map(dim => (
          <details key={dim.id} className="rounded border border-border bg-card/50">
            <summary className="cursor-pointer select-none px-3 py-1.5 flex items-center gap-2 flex-wrap">
              <span className="font-medium">{dim.name}</span>
              <span className="text-muted-foreground">{dim.english}</span>
              <span className="text-[10px] text-muted-foreground">
                {dim.role === 'veto'
                  ? `占 ${dim.weightInTotal != null ? Math.round(dim.weightInTotal * 100) + '%' : '—'}，任务未完成则总分为 0`
                  : `占 ${dim.weightInTotal != null ? Math.round(dim.weightInTotal * 100) + '%' : '—'}`}
                {' · '}{dim.items.length} 项
              </span>
            </summary>
            <div className="px-3 pb-2 space-y-1">
              {dim.items.map(item => (
                <div key={item.id} className="flex gap-2 text-[11px]">
                  <span className="w-28 shrink-0 truncate" title={item.name}>{item.name}</span>
                  <span className="text-muted-foreground flex-1 min-w-0">{item.note ?? ''}</span>
                </div>
              ))}
            </div>
          </details>
        ))}
        </div>
        <p className="text-[10px] text-muted-foreground">
          评审模型只负责给分和分类，总分、加权、是否通过全部由代码计算；评审给出的每条证据都必须指向记录里真实存在的一轮对话；
          评审结果读不出来时标为出错，不猜；每次评审花费的 token 也记在评分卡上。
        </p>
      </CardContent>
    </Card>
  );
}
