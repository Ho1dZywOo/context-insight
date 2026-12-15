// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the License for the specific language governing permissions and
// limitations under the License.
"use client";

import { LoaderCircleIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** 正在打开某一页时，入口图标位置上的转圈（与侧栏图标同尺寸） */
export function NavSpinner({ className }: { className?: string }) {
  return (
    <LoaderCircleIcon
      aria-label="Loading"
      className={cn("size-4 shrink-0 animate-spin text-emerald-600 dark:text-emerald-300", className)}
    />
  );
}
