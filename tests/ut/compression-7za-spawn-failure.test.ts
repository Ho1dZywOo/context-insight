// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// You may refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See the LICENSE in the root of the software repository for the full text of the License.

// 7za 起不来时的报错内容 IT。
// 现场：7zip-bin 发布包里的 7za 不带执行位，只读挂载上 chmod 补不上（或二进制
// 缺失）时 spawnSync 的 status 为 null、stderr 为空，run7za 报出来的是
// 「7za e failed (exit null): 」——用户看不出是缺文件还是没权限。
// 修复后：进程没起来就按 spawn 的 error 给出原因与 7za 路径；7za 自己报错
// （退出码非 0）的报法不变。7za 路径经 seven-zip-bin 唯一出处替换，不碰
// node_modules 里的真二进制。

import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as sevenZipModule from '@/lib/seven-zip-bin';
import { readCaptureBuffer, compressCaptureFile } from '@/lib/compression';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-7za-spawn-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

describe.runIf(process.platform !== 'win32')('compression — 7za 进程起不来时的报错', () => {
  it('7za 二进制不存在（ENOENT）→ 报「找不到」并给出路径，不再是「exit null」', () => {
    const ghost = path.join(tmpRoot, 'no-such-7za');
    vi.spyOn(sevenZipModule, 'sevenZipBin').mockReturnValue(ghost);

    let message = '';
    try {
      compressCaptureFile(path.join(tmpRoot, 'plain.jsonl'));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('找不到 7za 可执行文件');
    expect(message).toContain(ghost);
    expect(message).not.toContain('exit null');
  });

  it('7za 没有执行位（EACCES，全新 npm install 后的现场）→ 报「没有执行权限」并给出路径', () => {
    const noExec = path.join(tmpRoot, '7za-noexec');
    fs.writeFileSync(noExec, '#!/bin/sh\necho not really 7za\n');
    fs.chmodSync(noExec, 0o644);
    vi.spyOn(sevenZipModule, 'sevenZipBin').mockReturnValue(noExec);

    let message = '';
    try {
      compressCaptureFile(path.join(tmpRoot, 'plain2.jsonl'));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain('7za 没有执行权限');
    expect(message).toContain(noExec);
    expect(message).not.toContain('exit null');
  });

  it('7za 自己报错（退出码非 0）→ 报法不变：仍带 exit 退出码', () => {
    const broken = path.join(tmpRoot, 'broken.jsonl.7z');
    fs.writeFileSync(broken, 'this is not a 7z archive at all');
    let message = '';
    try {
      readCaptureBuffer(broken);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/failed \(exit \d+\)/);
  });
});
