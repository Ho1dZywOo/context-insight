// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

'use client';

// 「更多」菜单：不常用的动作收在一个按钮后面，工具条上只留评审与导出。

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { EllipsisIcon, LoaderIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface MoreAction {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** 进行中：标题转灰、右端转圈 */
  busy?: boolean;
  title?: string;
}

export function MoreActions({ actions }: { actions: MoreAction[] }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={rootRef} className="relative" data-score-more>
      <Button variant="outline" size="sm" className="h-8 gap-1.5 rounded-full px-3.5 text-[13px]" onClick={() => setOpen(v => !v)}
        aria-expanded={open} title="更多操作" data-score-more-trigger>
        <EllipsisIcon className="size-4" />
        更多
      </Button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-20 mt-1.5 min-w-48 rounded-xl border border-black/[0.06] bg-popover p-1 shadow-[0_8px_24px_-6px_rgba(0,0,0,0.14),0_24px_48px_-12px_rgba(0,0,0,0.12)] dark:border-white/[0.08]">
          {actions.map(a => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              disabled={a.disabled}
              title={a.title}
              onClick={() => { setOpen(false); a.onClick(); }}
              className="flex min-h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-[13px] text-foreground transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-40"
            >
              {a.icon && <span className="shrink-0 text-muted-foreground">{a.icon}</span>}
              <span className="flex-1">{a.label}</span>
              {a.busy && <LoaderIcon className="size-3.5 animate-spin text-muted-foreground" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
