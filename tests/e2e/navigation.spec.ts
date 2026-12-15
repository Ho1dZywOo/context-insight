// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. Please do not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 站内跳转的进行中提示（src/components/layout/navigation/）：新页面迟迟不到时，
// 点下的入口立即标为进行中，随后当前内容退后、盖上目标页面的骨架；新页面到了
// 以后提示全部清除。各个时间点（120 毫秒后退后、450 毫秒后盖骨架）由
// tests/ut/navigation-state.test.ts 覆盖，这里不断言「点击后多久之内还没变化」——
// 机器忙的时候一次检查本身就不止 120 毫秒。

import { expect, test } from "./fixtures";
import { E2E_RUN_ID } from "./constants";
import { WorkbenchHomePO } from "./support/pom/WorkbenchHomePO";

const CONTENT = "[data-page-content]";

/** 扣住发往某个路径的请求，返回放行的函数 */
async function holdRequestsTo(page: import("@playwright/test").Page, prefix: string): Promise<() => void> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route((url) => url.pathname.startsWith(prefix), async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

test.describe("站内跳转的进行中提示", () => {
  test("新页面迟迟不到：入口立即标为进行中，随后当前内容退后、盖上目标页面的骨架；到达后清除", async ({ page }) => {
    const home = new WorkbenchHomePO(page);
    // 首页 → 设置：设置页的请求先扣住不放。链接一出现在页面上浏览器就会提前读取
    // 那一页，所以要赶在打开首页之前扣住，点击后才真的需要等
    const release = await holdRequestsTo(page, "/settings");
    await home.goto();
    await expect(home.runRow(E2E_RUN_ID)).toBeVisible();

    const settings = page.getByRole("link", { name: "Settings", exact: true });
    await settings.click();
    // 入口标为进行中（图标换成转圈）
    await expect(settings).toHaveAttribute("data-nav-pending", "true");
    await expect(settings.locator("svg.animate-spin")).toHaveCount(1);

    // 新页面没到：当前内容退后，上面盖着设置页的骨架
    await expect(page.locator(CONTENT)).toHaveAttribute("data-nav-stage", "leaving", { timeout: 5_000 });
    await expect(page.locator("[data-nav-skeleton]")).toBeVisible({ timeout: 5_000 });

    // 新页面到了：提示全部清除
    release();
    await page.waitForURL(/\/settings$/);
    await expect(page.locator("[data-nav-skeleton]")).toHaveCount(0);
    await expect(page.locator(CONTENT)).not.toHaveAttribute("data-nav-stage", /.*/);
    await expect(page.locator("[data-nav-pending]")).toHaveCount(0);
  });

  test("新页面到达后：提示全部清除，内容区上不留标记", async ({ page }) => {
    const home = new WorkbenchHomePO(page);
    await home.goto();
    const link = home.runRow(E2E_RUN_ID).getByRole("link");
    await expect(link).toBeVisible();

    await link.click();
    await page.waitForURL(new RegExp(`/run/${E2E_RUN_ID}$`));
    await expect(page.locator("[data-run-tabbar]")).toBeVisible();
    await expect(page.locator("[data-nav-pending]")).toHaveCount(0);
    // 新页面滑入结束后，内容区上不再有任何标记
    await expect(page.locator("main.nav-stage")).not.toHaveAttribute("data-nav-stage", /.*/, { timeout: 5_000 });
  });
});
