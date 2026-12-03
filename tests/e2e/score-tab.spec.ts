// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Score 面板：一个 run 一张评分卡（只有会话卡骨架这一层，不再分 run 总览 / 成员会话两级）。
// 语料 = e2e-tools01（只有节点下的两个会话、没有主控会话——发起会话落到最早开始的那个，
// 照常出卡）；板块内评分导出钮常驻（下载旅程在 session-view.spec 锁定，这里锁钮的在场）。

import { expect, test } from "./fixtures";
import { E2E_TOOL_RUN_ID } from "./constants";
import { RunWorkbenchPO } from "./support/pom/RunWorkbenchPO";

const EXPORT_TITLE = "导出评分 JSON（这个 run 的评分卡 + 维度定义快照——RSI 自循环演进语料）";

test.describe("Score 面板", () => {
  test("run 卡：六维能力图 + 维度卡（D1~D6 中文名逐字在场）+ 总分", async ({ page }) => {
    const run = new RunWorkbenchPO(page);
    await run.goto(E2E_TOOL_RUN_ID, "tab=score");
    await run.expectTabActive("score");

    const panel = run.panel("score");
    await expect(panel.locator('[data-run-score-layer="run"]')).toBeVisible();
    // 规则层在服务端现算（零 LLM）：首次要等装配与评分
    const card = panel.locator("[data-run-scorecard]");
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expect(card).toHaveAttribute("data-run-scorecard", "ok", { timeout: 60_000 });
    // 六维能力图（ScoreHexagon：纯 SVG + aria-label 语义锚）
    await expect(panel.locator('svg[aria-label="六维能力图"]').first()).toBeVisible();
    // 维度卡标题 = 内置维度定义名（D1~D6，单一源 src/lib/scoring/*/definition）
    for (const name of ["完成度", "行为可信", "完成质量", "完成效率", "冗余度", "自主性"]) {
      await expect(panel.getByText(name, { exact: true }).first()).toBeVisible();
    }
    // 总分落卡（0–100 的整数）
    await expect(panel.locator("[data-scorecard-hero] .num-glow")).toHaveText(/^\d{1,3}$/);
  });

  test("导出评分 JSON 钮常驻", async ({ page }) => {
    const run = new RunWorkbenchPO(page);
    await run.goto(E2E_TOOL_RUN_ID, "tab=score");
    await run.expectTabActive("score");

    // 板块内导出钮（issue #116，RSI 自循环演进语料出口）
    await expect(page.getByTitle(EXPORT_TITLE)).toBeVisible();
  });
});
