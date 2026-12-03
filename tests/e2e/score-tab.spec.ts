// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// Score 面板的两级递进（lib/run/score-level）：多成员 run 的根是 Run 总览（run
// 评分主卡 + 成员评分卡片墙），点成员卡进入会话视图（六维雷达 + D1~D6 维度卡），
// 头部可翻页 / 返回总览；板块内评分导出钮常驻（下载旅程已在 session-view.spec
// 锁定，这里锁钮的常驻在场）。语料 = e2e-tools01（两个成员会话）。

import { expect, test } from "./fixtures";
import { E2E_TOOL_RUN_ID, E2E_TOOL_MEMBER_A, E2E_TOOL_MEMBER_B } from "./constants";
import { RunWorkbenchPO } from "./support/pom/RunWorkbenchPO";

const EXPORT_TITLE = "导出评分 JSON（全员评分卡 + 维度定义快照——RSI 自循环演进语料）";

test.describe("Score 面板", () => {
  test("Run 总览 → 点成员卡 → 六维雷达 + 维度卡（D1~D6 中文名逐字在场）", async ({ page }) => {
    const run = new RunWorkbenchPO(page);
    await run.goto(E2E_TOOL_RUN_ID, "tab=score");
    await run.expectTabActive("score");

    const panel = run.panel("score");
    // 根 = Run 总览层：成员评分卡片墙（成员卡以 taskId 为 title 锚）。
    // 这个夹具只有节点下的会话、没有主控会话，run 评分不适用、不出 run 卡——
    // 所以总览层没有雷达图（run 卡版式由 tests/ut/run-scorecard-render.test.tsx 锁）
    const overview = panel.locator('[data-run-score-layer="overview"]');
    await expect(overview).toBeVisible();
    await expect(panel.locator(`[data-member-score-card="${E2E_TOOL_MEMBER_A}"]`)).toBeVisible({ timeout: 30_000 });
    await expect(panel.locator(`[data-member-score-card="${E2E_TOOL_MEMBER_B}"]`)).toBeVisible();
    await expect(panel.locator('[data-run-scorecard]')).toHaveCount(0);
    await expect(panel.locator('svg[aria-label="六维能力雷达图"]')).toHaveCount(0);

    // 成员卡各自取到会话卡：总分落卡（0–100 的整数）
    const cardA = panel.locator(`[data-member-score-card="${E2E_TOOL_MEMBER_A}"]`);
    await expect(cardA.locator('[data-member-score]')).toHaveText(/^\d{1,3}$/);
    // 点成员卡 → 会话视图层：身份锚 = 该成员
    await panel.locator(`[data-member-score-card="${E2E_TOOL_MEMBER_A}"]`).click();
    await expect(panel.locator(`[data-score-session="${E2E_TOOL_MEMBER_A}"]`)).toBeVisible();
    // 六维雷达（DimensionRadar：纯 SVG + aria-label 语义锚）
    await expect(panel.locator('svg[aria-label="六维能力雷达图"]').first()).toBeVisible({ timeout: 30_000 });
    // 维度卡标题 = 内置维度定义名（D1~D6，单一源 src/lib/scoring/*/definition；
    // CardTitle 是 div——按精确文本锁定，逐字不模糊）
    for (const name of ["完成度", "行为可信", "完成质量", "完成效率", "冗余度", "自主性"]) {
      await expect(panel.getByText(name, { exact: true }).first()).toBeVisible();
    }
  });

  test("成员翻页 + 返回 Run 总览：评分卡随成员重渲染；导出钮常驻", async ({ page }) => {
    const run = new RunWorkbenchPO(page);
    await run.goto(E2E_TOOL_RUN_ID, "tab=score");
    await run.expectTabActive("score");

    const panel = run.panel("score");
    await expect(panel.locator(`[data-member-score-card="${E2E_TOOL_MEMBER_B}"]`)).toBeVisible({ timeout: 30_000 });
    // 板块内导出钮（issue #116，RSI 自循环演进语料出口）在两层都常驻
    const exportButton = page.getByTitle(EXPORT_TITLE);
    await expect(exportButton).toBeVisible();

    // 切到另一成员：会话视图层头部显示位次，雷达随成员渲染
    await panel.locator(`[data-member-score-card="${E2E_TOOL_MEMBER_B}"]`).click();
    await expect(panel.locator(`[data-score-session="${E2E_TOOL_MEMBER_B}"]`)).toBeVisible();
    await expect(panel.locator('svg[aria-label="六维能力雷达图"]').first()).toBeVisible({ timeout: 30_000 });
    const nav = panel.locator("[data-score-session-nav]");
    await expect(nav).toContainText("3 / 3");
    await expect(exportButton).toBeVisible();

    // 「上一个成员」→ 切到相邻成员（位次 2 / 3）
    await panel.getByRole("button", { name: "上一个成员" }).click();
    await expect(panel.locator(`[data-score-session="${E2E_TOOL_MEMBER_B}"]`)).toHaveCount(0);
    await expect(nav).toContainText("2 / 3");

    // 「← Run 评分」→ 回到 Run 总览层
    await panel.locator("button", { hasText: "Run 评分" }).click();
    await expect(panel.locator('[data-run-score-layer="overview"]')).toBeVisible();
    await expect(panel.locator(`[data-member-score-card="${E2E_TOOL_MEMBER_A}"]`)).toBeVisible();
    await expect(exportButton).toBeVisible();
  });
});
