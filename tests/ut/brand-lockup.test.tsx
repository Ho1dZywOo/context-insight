// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance
// with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// @vitest-environment happy-dom

// 页头品牌区 × 版本号 IT：发布流水线会把版本改写成 beta 长号
// （`1.0.9-beta.20261128.45.2`），页头左翼放不下这么宽的版本 chip——曾把居中的
// tab 条推偏（1280 宽偏 127px、tab 条被裁），Release Dry Run 的页头几何用例全挂。
// 锁——①版本两档展示形态：完整号不丢（title / 首页 / CLI），页头 chip 用紧凑
// 形态（核心版本 + 发布通道），宽度不随流水线号变；②品牌区按左翼自身宽度让位
// （版本先让、字标后让），文字层可截断、图标恒完整，不再挂页头宽度阈值；
// ③页头左翼恒等于自己那半份（下限只是「返回 + 图标」常量，不以内容宽为下限；
// 自身是 @container），右翼保留内容宽下限。
// 注：happy-dom 无布局引擎，让位与居中的几何由 e2e（run-workbench.spec）量。

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { compactVersion, VERSION, VERSION_DISPLAY, VERSION_DISPLAY_COMPACT } from '@/lib/version';
import { RunWorkbenchHeader } from '@/components/run/header/RunWorkbenchHeader';

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BETA = '1.0.9-beta.20261128.45.2';

let root: Root | null = null;

async function renderLockup(version: string) {
  vi.resetModules();
  vi.doMock('@/lib/version', async () => {
    const actual = await vi.importActual<typeof import('@/lib/version')>('@/lib/version');
    return { ...actual, VERSION: version, VERSION_DISPLAY: `v${version}`, VERSION_DISPLAY_COMPACT: compactVersion(version) };
  });
  const { BrandLockup } = await import('@/components/BrandLockup');
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(BrandLockup));
  });
  return container;
}

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  vi.doUnmock('@/lib/version');
});

describe('版本的展示形态', () => {
  it('紧凑形态只留核心版本与发布通道', () => {
    expect(compactVersion('1.0.9')).toBe('v1.0.9');
    expect(compactVersion(BETA)).toBe('v1.0.9-beta');
    expect(compactVersion('1.1.0-rc.1')).toBe('v1.1.0-rc');
    expect(compactVersion('not-a-version')).toBe('vnot-a-version');
  });

  it('VERSION_DISPLAY_COMPACT 与 VERSION 同源', () => {
    expect(VERSION_DISPLAY).toBe(`v${VERSION}`);
    expect(VERSION_DISPLAY_COMPACT).toBe(compactVersion(VERSION));
  });
});

describe('页头品牌区', () => {
  it('beta 长版本号：chip 显示紧凑形态，完整号在 title', async () => {
    const container = await renderLockup(BETA);
    const chip = container.querySelector('[data-brand-version]')!;
    expect(chip.textContent).toBe('v1.0.9-beta');
    expect(chip.getAttribute('title')).toBe(`v${BETA}`);
    expect(container.querySelector('a')!.getAttribute('title')).toContain(`v${BETA}`);
  });

  it('稳定版：chip 就是版本本身，title 同值', async () => {
    const container = await renderLockup('1.0.9');
    const chip = container.querySelector('[data-brand-version]')!;
    expect(chip.textContent).toBe('v1.0.9');
    expect(chip.getAttribute('title')).toBe('v1.0.9');
  });

  it('字标与版本按左翼自身宽度让位（版本先让），文字层可截断，图标恒完整', async () => {
    const container = await renderLockup('1.0.9');
    const link = container.querySelector('a')!;
    const wordmark = container.querySelector('[data-brand-wordmark]')!;
    const chip = container.querySelector('[data-brand-version]')!;
    const mark = link.firstElementChild as HTMLElement;
    expect(wordmark.className.split(' ')).toEqual(expect.arrayContaining(['hidden', 'min-w-0', '@min-[204px]:flex']));
    expect(chip.className.split(' ')).toEqual(expect.arrayContaining(['hidden', 'min-w-0', 'truncate', '@min-[288px]:block']));
    expect(link.className).toContain('min-w-[42px]');
    expect(mark.className.split(' ')).toContain('shrink-0');
    // 版本比字标晚一档出现：字标的阈值必须低于版本的阈值
    expect(Number(/@min-\[(\d+)px\]/.exec(wordmark.className)![1])).toBeLessThan(
      Number(/@min-\[(\d+)px\]/.exec(chip.className)![1]),
    );
    // 不再挂页头宽度阈值：品牌区只看左翼自己有多宽
    expect(link.className).not.toContain('@min-[1100px]');
    expect(wordmark.className).not.toContain('@min-[1100px]');
    expect(chip.className).not.toContain('@min-[1100px]');
  });
});

describe('页头左翼', () => {
  it('恒等于自己那半份（不以内容宽为下限、自身是 @container），右翼保留内容宽下限', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(RunWorkbenchHeader, { back: null, nav: null }));
    });
    const leading = container.querySelector('[data-run-header-zone="leading"]')!;
    const actions = container.querySelector('[data-run-header-zone="actions"]')!;
    const classes = (el: Element) => el.className.split(' ');
    expect(classes(leading)).toEqual(expect.arrayContaining(['@container', 'flex-1', 'min-w-[90px]']));
    // 下限是常量而非内容宽：品牌区变宽（长版本号）不会把 tab 条推离正中
    expect(classes(leading)).not.toContain('min-w-max');
    expect(classes(actions)).toContain('min-w-max');
  });
});
