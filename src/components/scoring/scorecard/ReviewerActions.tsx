// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

'use client';

// 评审入口（会话卡与 run 卡共用）：评审器二选一（Mate Agent 默认·推荐）+ 单一「运行评审」。

import { BotIcon, LoaderIcon, PlayIcon, SparklesIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ReviewRunApi } from './useReviewRun';

const REVIEWERS = [['mate', 'Mate Agent'], ['llm', 'LLM']] as const;
const REVIEWER_TITLE: Record<ReviewRunApi['reviewer'], string> = {
  mate: '本地 claude/opencode 读原始数据判语义子项（规则层仍代码直算）——推荐：材料更全、能核对工具答复链等证据',
  llm: '直连 LLM 端点评语义子项（需已配置 LLM）',
};

export function ReviewerActions({ review, disabled = false }: { review: ReviewRunApi; disabled?: boolean }) {
  const locked = disabled || review.run != null;
  return (
    <>
      <div className="flex items-center rounded-md border border-border bg-muted/30 p-0.5" role="radiogroup" aria-label="评审器（二选一，后跑覆盖先跑）">
        {REVIEWERS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={review.reviewer === key}
            disabled={locked}
            onClick={() => review.setReviewer(key)}
            title={REVIEWER_TITLE[key]}
            className={`h-6 rounded px-2 text-xs inline-flex items-center gap-1 transition-colors disabled:opacity-50 ${review.reviewer === key ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {key === 'mate' ? <BotIcon className="size-3.5" /> : <SparklesIcon className="size-3.5" />}
            {label}
            {key === 'mate' && <span className="rounded-sm bg-green-500/15 px-1 py-px text-[9px] leading-none text-green-600 dark:text-green-400">推荐</span>}
          </button>
        ))}
      </div>
      {review.reviewer === 'mate' && review.mateTools.length > 0 && (
        <select
          value={review.mateTool}
          onChange={e => review.setMateTool(e.target.value)}
          disabled={locked}
          className="h-7 rounded-md border border-border bg-background px-1.5 text-xs text-muted-foreground"
          title="选择本地 agent 工具"
        >
          {review.mateTools.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      )}
      <Button
        variant="outline"
        size="sm"
        className="h-7 text-xs gap-1"
        onClick={() => void review.start()}
        disabled={locked || (review.reviewer === 'mate' && review.mateTools.length === 0)}
        title={review.reviewer === 'mate' ? '用本地 agent 读原始数据取证评审（推荐）' : '确定性层 + LLM 层整体重跑（需已配置 LLM）——与 Mate 评审二选一，后跑的覆盖先跑的'}
      >
        {review.run != null ? <LoaderIcon className="size-3.5 animate-spin" /> : <PlayIcon className="size-3.5" />}
        运行评审
      </Button>
    </>
  );
}
