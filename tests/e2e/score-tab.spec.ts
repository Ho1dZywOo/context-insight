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
  test("run 卡：结论带（刻度环总分 + 提示 + 六个维度小环）+ 选中那一维的逐项数据块 + 详情抽屉；内容超高时可滚到底", async ({ page }) => {
    const run = new RunWorkbenchPO(page);
    await run.goto(E2E_TOOL_RUN_ID, "tab=score");
    await run.expectTabActive("score");

    const panel = run.panel("score");
    await expect(panel.locator('[data-run-score-layer="run"]')).toBeVisible();
    // 规则层在服务端现算（零 LLM）：首次要等装配与评分
    const card = panel.locator("[data-run-scorecard]");
    await expect(card).toHaveAttribute("data-run-scorecard", "ok", { timeout: 60_000 });
    // 结论区：大号总分，是 0–100 的整数
    const total = panel.locator("[data-scorecard-hero] [data-score-total]");
    await expect(total).toBeVisible();
    await expect(total).toHaveText(/^\d{1,3}$/);
    // 提示胶囊 + 六个维度小环（名称 = 内置维度定义名，单一源 src/lib/scoring/*/definition）
    await expect(panel.locator("[data-score-findings]")).toBeVisible();
    await expect(panel.locator("[data-score-dim]")).toHaveCount(6);
    for (const name of ["完成度", "行为可信", "完成质量", "完成效率", "冗余度", "自主性"]) {
      await expect(panel.locator("[data-score-dim]", { hasText: name })).toBeVisible();
    }
    // 逐项数据块一次只显示一维（默认第一维）；点一个维度小环，换成那一维
    await expect(panel.locator("[data-score-detail]")).toHaveCount(1);
    await expect(panel.locator("[data-score-detail]")).toHaveAttribute("data-score-detail", (await panel.locator("[data-score-dim]").first().getAttribute("data-score-dim")) ?? "");
    const ring = panel.locator("[data-score-dim]").nth(2);
    await ring.click();
    await expect(panel.locator("[data-score-detail]")).toHaveAttribute("data-score-detail", (await ring.getAttribute("data-score-dim")) ?? "");
    // run 的 DAG 画成分层的卡片，每个节点一张（哪些节点有问题见单测）
    await expect(panel.locator("[data-score-dag] [data-score-node]").first()).toBeVisible();
    const tile = panel.locator("[data-score-item]").first();
    await tile.click();
    const drawer = page.locator("[data-score-item-detail]");
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    // 「评分怎么算的」是弹窗，评分标准正文在里面
    await panel.locator("[data-score-criteria-open]").click();
    await expect(page.locator("[data-score-criteria]")).toBeVisible();
    // 六个维度是单列手风琴：展开一个不影响其他维度的排布，且一次只展开一个
    await page.locator('[data-criteria-dim="D3"] summary').click();
    await expect(page.locator('[data-criteria-dim="D3"]')).toHaveAttribute('open', '');
    await page.locator('[data-criteria-dim="D5"] summary').click();
    await expect(page.locator('[data-criteria-dim="D5"]')).toHaveAttribute('open', '');
    await expect(page.locator('[data-criteria-dim="D3"]')).not.toHaveAttribute('open', '');
    const boxes = await page.locator('[data-criteria-dim]').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().left)));
    expect(new Set(boxes).size).toBe(1);
    await page.keyboard.press("Escape");
    // 面板自己滚动：窄屏三栏叠成单列，靠下的重点提示也能滚进视口（此前外壳裁切、滚不动）
    await page.setViewportSize({ width: 900, height: 700 });
    const findings = panel.locator("[data-score-findings]");
    await findings.scrollIntoViewIfNeeded();
    await expect(findings).toBeInViewport();
  });

  test("导出评分 JSON 钮常驻", async ({ page }) => {
    const run = new RunWorkbenchPO(page);
    await run.goto(E2E_TOOL_RUN_ID, "tab=score");
    await run.expectTabActive("score");

    // 板块内导出钮（issue #116，RSI 自循环演进语料出口）
    await expect(page.getByTitle(EXPORT_TITLE)).toBeVisible();
  });
});
