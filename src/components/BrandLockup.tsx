// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

"use client";

// 品牌区（页头左翼）：渐变图标 + 双色字标 + 版本，点击回工作台首页。
// 所在的左翼是 @container，宽度恒等于自己那半份页头（放不下也不外推）：本区
// 按左翼自身宽度决定显示到哪一层——图标恒在；版本先让（它是元信息），字标
// 后让。tab 导航不因品牌区变宽而离开页头正中，与页头宽度、tab 个数、版本号
// 长短（beta 长号）都无关。版本用紧凑形态（`v1.0.9-beta`），完整号在 title。
// 阈值 = 返回钮 32 + 间距 4 + 本区各形态宽 + 翼内留白 12 的实测值上取整
// （Geist 字标 99、紧凑版本 chip ≈ 75）：字标 ≥ 204px，字标 + 版本 ≥ 288px。
// 阈值留了余量；字体度量若仍超出，字标与版本各自截断（它们 min-w-0，不计入
// 本区的下限），不外推、不盖到 tab 条。本区下限 = 图标 28 + 留白 14 = 42px：
// 图标恒完整。
// Tailwind 类名须是完整字面量，改一并改。

import Link from "next/link";
import { BrandMark } from "@/components/BrandMark";
import { BRAND_NAME } from "@/lib/branding";
import { VERSION_DISPLAY, VERSION_DISPLAY_COMPACT } from "@/lib/version";

export function BrandLockup() {
  return (
    <Link
      href="/"
      className="flex min-w-[42px] items-center gap-2 rounded-full py-0.5 pl-0.5 pr-3 transition-colors hover:bg-foreground/[0.04] dark:hover:bg-foreground/[0.08]"
      title={`${BRAND_NAME} ${VERSION_DISPLAY} · 回到工作台`}
    >
      <BrandMark />
      <span
        data-brand-wordmark
        className="hidden min-w-0 items-baseline gap-1 overflow-hidden whitespace-nowrap tracking-tight @min-[204px]:flex"
      >
        <span className="text-sm font-bold">Context</span>
        <span className="text-sm font-semibold text-muted-foreground">Insight</span>
      </span>
      <span
        data-brand-version
        className="hidden min-w-0 truncate rounded-full bg-foreground/[0.05] px-1.5 py-px font-mono text-[9.5px] font-medium text-muted-foreground @min-[288px]:block"
        title={VERSION_DISPLAY}
      >
        {VERSION_DISPLAY_COMPACT}
      </span>
    </Link>
  );
}
