// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// start.sh 构建缓存判定：prisma/ 下的运行数据库不是构建输入。
//
// 现场：start.sh 把整个 prisma/ 目录算进「源码变了」的比较，而 dev.db 及其
// -wal / -shm / -journal 附属文件每次写库都会更新——于是每次启动都判定缓存
// 失效、全量重建。这里在临时目录里搭一个最小仓库，直接驱动共用的判定脚本
// scripts/build-stale-check.sh（start.sh 与 E2E 的 boot-server.sh 都调它）：
// 数据库文件比 BUILD_ID 新 → 不重建；源码 / public / 配置 / schema / migrations
// 比 BUILD_ID 新 → 重建；public/export-view.js（每次启动重写的产物）→ 不重建。
// 另有源码级锁：两个启动脚本都必须走共用脚本，自己不再写 find -newer。
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(REPO_ROOT, 'scripts/build-stale-check.sh');
const START_SH = path.join(REPO_ROOT, 'start.sh');
const BOOT_SH = path.join(REPO_ROOT, 'tests/e2e/boot/boot-server.sh');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-build-stale-'));
let repo: string;
let buildId: string;

/** 一份最小「仓库」：全部构建输入与 BUILD_ID 都放在过去，后面谁被 touch 谁就更新 */
function makeRepo(distDir: string): string {
  const dir = path.join(tmpRoot, `repo-${Math.random().toString(36).slice(2, 8)}`);
  const write = (rel: string) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'x\n');
    fs.utimesSync(full, new Date('2019-01-01Z'), new Date('2019-01-01Z'));
  };
  for (const rel of [
    'src/app/page.tsx', 'public/next.svg', 'public/export-view.js',
    'package.json', 'next.config.ts', 'tsconfig.json',
    'prisma/schema.prisma', 'prisma/migrations/20200101000000_init/migration.sql',
    'prisma/dev.db', 'prisma/dev.db-wal', 'prisma/dev.db-shm', 'prisma/dev.db-journal',
  ]) write(rel);
  // 目录自身的 mtime 也是判定对象（目录下增删文件会更新它）：初始一并放到过去，
  // 用例里 touch 某个文件时只让那个文件变新
  const past = new Date('2019-01-01Z');
  for (const d of ['src', 'src/app', 'public', 'prisma', 'prisma/migrations', 'prisma/migrations/20200101000000_init']) {
    fs.utimesSync(path.join(dir, d), past, past);
  }
  const id = path.join(dir, distDir, 'BUILD_ID');
  fs.mkdirSync(path.dirname(id), { recursive: true });
  fs.writeFileSync(id, 'build-id\n');
  fs.utimesSync(id, new Date('2020-01-01Z'), new Date('2020-01-01Z'));
  return dir;
}

function check(distDir = '.next'): string {
  const r = spawnSync('bash', [SCRIPT, `${distDir}/BUILD_ID`, repo], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
}

const touch = (rel: string) => fs.utimesSync(path.join(repo, rel), new Date(), new Date());

beforeEach(() => {
  repo = makeRepo('.next');
  buildId = path.join(repo, '.next/BUILD_ID');
});

afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

describe('scripts/build-stale-check.sh — 构建输入的新旧判定', () => {
  it('没有任何构建输入更新 → 输出为空（可跳过构建）', () => {
    expect(check()).toBe('');
  });

  it('prisma 目录下的运行数据库（dev.db 及 -wal / -shm / -journal）比 BUILD_ID 新 → 不触发重建', () => {
    for (const rel of ['prisma/dev.db', 'prisma/dev.db-wal', 'prisma/dev.db-shm', 'prisma/dev.db-journal']) touch(rel);
    expect(fs.statSync(path.join(repo, 'prisma/dev.db-wal')).mtimeMs).toBeGreaterThan(fs.statSync(buildId).mtimeMs);
    expect(check()).toBe('');
    // 写库时新建 / 删除附属文件还会更新 prisma/ 目录自身的 mtime——目录不在比较范围内，同样不触发
    fs.rmSync(path.join(repo, 'prisma/dev.db-journal'));
    fs.writeFileSync(path.join(repo, 'prisma/dev.db-wal'), 'grown');
    expect(fs.statSync(path.join(repo, 'prisma')).mtimeMs).toBeGreaterThan(fs.statSync(buildId).mtimeMs);
    expect(check()).toBe('');
  });

  it('prisma/schema.prisma 与 prisma/migrations 比 BUILD_ID 新 → 重建，并报出是哪个文件', () => {
    touch('prisma/schema.prisma');
    expect(check()).toBe('prisma/schema.prisma');

    repo = makeRepo('.next');
    touch('prisma/migrations/20200101000000_init/migration.sql');
    expect(check()).toContain('prisma/migrations');
  });

  it('源码 / public / 配置文件比 BUILD_ID 新 → 重建', () => {
    for (const rel of ['src/app/page.tsx', 'public/next.svg', 'package.json', 'next.config.ts', 'tsconfig.json']) {
      repo = makeRepo('.next');
      touch(rel);
      expect(check(), rel).toBe(rel);
    }
  });

  it('public/export-view.js 是每次启动重写的构建产物 → 不触发重建', () => {
    touch('public/export-view.js');
    expect(check()).toBe('');
  });

  it('BUILD_ID 不存在 → 输出占位标记（调用方照常重建），不报错', () => {
    fs.rmSync(buildId);
    expect(check()).toBe('<no-build-id>');
  });

  it('产物目录由调用方指定（E2E 用隔离的 .next-e2e）', () => {
    repo = makeRepo('.next-e2e');
    expect(check('.next-e2e')).toBe('');
    touch('src/app/page.tsx');
    expect(check('.next-e2e')).toBe('src/app/page.tsx');
  });
});

describe('start.sh / boot-server.sh 共用同一份判定（源码级锁）', () => {
  it('两个启动脚本都调用 scripts/build-stale-check.sh，自己不再各写一遍 find -newer', () => {
    for (const file of [START_SH, BOOT_SH]) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, path.relative(REPO_ROOT, file)).toContain('scripts/build-stale-check.sh');
      expect(src, path.relative(REPO_ROOT, file)).not.toContain('-newer');
    }
  });

  it('判定脚本出错按「需要重建」处理，不会被当成缓存有效', () => {
    for (const file of [START_SH, BOOT_SH]) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, path.relative(REPO_ROOT, file)).toMatch(/\|\| STALE="<check-failed>"/);
    }
  });
});
