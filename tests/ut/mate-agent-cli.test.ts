// @vitest-environment node

// Mate 评审 CLI 的调用契约：参数按 CLI 自己声明的 flag 表组（不按版本号猜），
// 工作目录三重对齐（cwd / $PWD / --dir），CLI 拒绝参数时说清原因且不盲重试。
// 假 CLI 是真子进程：像真 opencode 一样对不认的 flag 打 USAGE 退出 1。

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cliRejectionOf, mateFailureReason, mateModelFromConfig, mateNonRetryableReason, providerErrorOf, mateSpawnSpec, mateToolReadiness, parseLongFlags, probeOpenCodeRun, setMateToolCommand,
} from '../../src/lib/scoring/mate-agent/cli';
import { runMateProcess } from '../../src/lib/scoring/mate-agent/runner';

const data = (f: string) => fs.readFileSync(path.resolve(__dirname, '../data/mate-agent', f), 'utf-8');
const HELP_V2 = data('opencode-run-help-v2.0.24.txt');
const HELP_V1 = data('opencode-run-help-v1.x.txt');

// ── 假 opencode（夹具脚本，真子进程；用 node 写——bash 会自己纠正不符的 $PWD，观察不到泄漏）：
//    帮助版式与 run 行为由环境变量控制 ──
const FIXTURE_DIR = path.resolve(__dirname, '../data/mate-agent');
let tmp: string;
let fake: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mate-cli-'));
  // spawn 需要可执行位；git 不保证夹具脚本的 mode，复制一份再 chmod
  fake = path.join(tmp, 'opencode');
  fs.writeFileSync(fake, fs.readFileSync(path.join(FIXTURE_DIR, 'fake-opencode.mjs')));
  fs.chmodSync(fake, 0o755);
});
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });
afterEach(() => { setMateToolCommand('opencode', 'opencode'); });

function useFake(help: 'v1' | 'v2', extra: Record<string, string> = {}) {
  const helpFile = path.join(tmp, `help-${help}.txt`);
  fs.writeFileSync(helpFile, help === 'v1' ? HELP_V1 : HELP_V2);
  const out = path.join(tmp, 'out');
  fs.mkdirSync(out, { recursive: true });
  fs.copyFileSync(path.join(FIXTURE_DIR, 'fake-opencode-reply.ndjson'), path.join(tmp, 'fake-opencode-reply.ndjson'));
  Object.assign(process.env, { FAKE_OC_HELP_FILE: helpFile, FAKE_OC_OUT: out, FAKE_OC_REJECT_DIR: '0', ...extra });
  setMateToolCommand('opencode', fake);
  return out;
}

describe('flag 表解析：两种帮助版式都认', () => {
  it('2.x（cliffy：--continue, -c）与 1.x（--dir <dir>）各自的长 flag 全读出来', () => {
    const v2 = parseLongFlags(HELP_V2);
    expect(v2.has('format')).toBe(true);
    expect(v2.has('auto')).toBe(true);
    expect(v2.has('continue')).toBe(true);
    expect(v2.has('dir')).toBe(false);
    const v1 = parseLongFlags(HELP_V1);
    expect(v1.has('dir')).toBe(true);
    expect(v1.has('auto')).toBe(true);
    expect(v1.has('format')).toBe(true);
  });
});

describe('参数按 CLI 声明组，工作目录三重对齐', () => {
  it('声明了 --dir 的版本（1.x）：传 --dir，cwd 与 $PWD 同指材料目录', () => {
    const spec = mateSpawnSpec('opencode', 'PROMPT', '/tmp/mate-dir', parseLongFlags(HELP_V1));
    expect(spec.args).toEqual(['run', '--auto', '--format', 'json', '--dir', '/tmp/mate-dir', 'PROMPT']);
    expect(spec.cwd).toBe('/tmp/mate-dir');
    expect(spec.env.PWD).toBe('/tmp/mate-dir');
  });

  it('没声明 --dir 的版本（2.0.24）：不传 --dir，目录只走 cwd + $PWD', () => {
    const spec = mateSpawnSpec('opencode', 'PROMPT', '/tmp/mate-dir', parseLongFlags(HELP_V2));
    expect(spec.args).toEqual(['run', '--auto', '--format', 'json', 'PROMPT']);
    expect(spec.cwd).toBe('/tmp/mate-dir');
    expect(spec.env.PWD).toBe('/tmp/mate-dir');
  });

  it('探测不到（null）：保守口径不传 --dir', () => {
    expect(mateSpawnSpec('opencode', 'P', '/d', null).args).toEqual(['run', '--auto', '--format', 'json', 'P']);
  });

  it('claude：参数不含目录，cwd 与 $PWD 同指材料目录', () => {
    const spec = mateSpawnSpec('claude', 'P', '/tmp/mate-dir');
    expect(spec.cmd).toBe('claude');
    expect(spec.args[0]).toBe('-p');
    expect(spec.args.join(' ')).not.toContain('/tmp/mate-dir');
    expect(spec.cwd).toBe('/tmp/mate-dir');
    expect(spec.env.PWD).toBe('/tmp/mate-dir');
  });
});

describe('真子进程：探测 → 拉起 → 子进程看到的工作目录', () => {
  it('2.0.24 版式：不传 --dir，假 CLI 正常运行并读到 $PWD = cwd = 材料目录（父进程的 $PWD 不泄漏进去）', async () => {
    const out = useFake('v2');
    process.env.PWD = '/somewhere/else';
    const caps = probeOpenCodeRun();
    expect(caps.flags?.has('dir')).toBe(false);
    const dir = fs.mkdtempSync(path.join(tmp, 'material-'));
    const res = await runMateProcess(mateSpawnSpec('opencode', 'PROMPT', dir, caps.flags ?? undefined), 'opencode', 20_000);
    expect(res.parsed).toMatchObject({ dimensionId: 'D3' });
    expect(fs.readFileSync(path.join(out, 'pwd'), 'utf-8')).toBe(dir);
    expect(fs.readFileSync(path.join(out, 'cwd'), 'utf-8')).toBe(dir);
  });

  it('1.x 版式：传 --dir 同样跑通', async () => {
    useFake('v1');
    const caps = probeOpenCodeRun();
    expect(caps.flags?.has('dir')).toBe(true);
    const dir = fs.mkdtempSync(path.join(tmp, 'material-'));
    const res = await runMateProcess(mateSpawnSpec('opencode', 'PROMPT', dir, caps.flags ?? undefined), 'opencode', 20_000);
    expect(res.parsed).toMatchObject({ dimensionId: 'D3' });
  });

  it('声明与行为不一致（帮助里有 --dir 但 run 拒绝）：原因说「不认启动参数」，判为 CLI 拒绝', async () => {
    useFake('v1', { FAKE_OC_REJECT_DIR: '1' });
    const caps = probeOpenCodeRun();
    const res = await runMateProcess(mateSpawnSpec('opencode', 'PROMPT', tmp, caps.flags ?? undefined), 'opencode', 20_000);
    expect(res.parsed).toBeNull();
    expect(res.parseError).toBe('CLI 不认启动参数：Unrecognized flag: --dir in command opencode run');
    expect(cliRejectionOf({ exitCode: res.exitCode, stdout: res.raw, stderr: res.stderr })).toBeTruthy();
  });
});

describe('就绪检查与失败原因', () => {
  it('缺少 --auto 的老版本：就绪检查不过，原因直接说明缺什么', () => {
    const old = path.join(tmp, 'help-old.txt');
    fs.writeFileSync(old, HELP_V1.replace(/.*--auto.*/, ''));
    Object.assign(process.env, { FAKE_OC_HELP_FILE: old, FAKE_OC_OUT: tmp, FAKE_OC_REJECT_DIR: '0' });
    setMateToolCommand('opencode', fake);
    const ready = mateToolReadiness('opencode');
    expect(ready.ok).toBe(false);
    expect(ready.reason).toContain('--auto');
  });

  it('CLI 探测不到：就绪检查不过并说明；下一次探测不缓存失败', () => {
    setMateToolCommand('opencode', path.join(tmp, 'no-such-opencode'));
    expect(mateToolReadiness('opencode').ok).toBe(false);
    useFake('v2');
    expect(mateToolReadiness('opencode').ok).toBe(true);
  });

  it('失败原因分级：退出码非零带 stderr 首行；退出码 0 只是没有 JSON', () => {
    expect(mateFailureReason({ exitCode: 2, stdout: '', stderr: 'auth required\nmore', parsed: false })).toBe('CLI 退出码 2：auth required');
    expect(mateFailureReason({ exitCode: 0, stdout: 'just prose', stderr: '', parsed: false })).toBe('输出里没有可直接解析的 JSON 对象');
    expect(mateFailureReason({ exitCode: 0, stdout: '{}', stderr: '', parsed: true })).toBeNull();
    expect(mateFailureReason({ exitCode: null, stdout: '', stderr: 'spawn ENOENT', parsed: false })).toBe('输出里没有可直接解析的 JSON 对象');
  });

  it('评审模型：环境变量 > 配置里的默认 model > 唯一 provider 的第一个模型；读不出来就不指定', () => {
    const gateway = '{"$schema":"https://opencode.ai/config.json","provider":{"gateway":{"npm":"@ai-sdk/openai-compatible","models":{"deepseek-v4-pro":{},"zhipu/glm-5.4":{}}}}}';
    expect(mateModelFromConfig(gateway, 'gateway/zhipu/glm-5.4')).toBe('gateway/zhipu/glm-5.4');
    expect(mateModelFromConfig(gateway)).toBe('gateway/deepseek-v4-pro');
    expect(mateModelFromConfig('{"model":"gateway/zhipu/glm-5.4","provider":{}}')).toBe('gateway/zhipu/glm-5.4');
    // 多个 provider 又没指定默认：不替用户挑
    expect(mateModelFromConfig('{"provider":{"a":{"models":{"x":{}}},"b":{"models":{"y":{}}}}}')).toBeNull();
    expect(mateModelFromConfig('{"provider":{}}')).toBeNull();
    expect(mateModelFromConfig('not json')).toBeNull();
    // JSONC：注释（含字符串里的 URL）与结尾逗号都不影响
    const jsonc = `{\n  // 网关\n  "$schema": "https://opencode.ai/config.json",\n  "provider": { "gateway": { "models": { "m1": {} } } },\n}`;
    expect(mateModelFromConfig(jsonc)).toBe('gateway/m1');
  });

  it('opencode 的评审进程带上 --model（CLI 声明了才传）；claude 不涉及', () => {
    const flags = new Set(['format', 'auto', 'dir', 'model']);
    expect(mateSpawnSpec('opencode', 'p', '/d', flags, 'gateway/m1').args).toContain('--model');
    expect(mateSpawnSpec('opencode', 'p', '/d', flags, 'gateway/m1').args).toContain('gateway/m1');
    expect(mateSpawnSpec('opencode', 'p', '/d', new Set(['format']), 'gateway/m1').args).not.toContain('gateway/m1');
    expect(mateSpawnSpec('opencode', 'p', '/d', flags, null).args).not.toContain('model');
    expect(mateSpawnSpec('claude', 'p', '/d', flags, 'gateway/m1').args).not.toContain('model');
  });

  it('模型服务故障（opencode 的一行 JSON 错误）→ 说人话，并判为重试无意义', () => {
    const quota = JSON.stringify({
      type: 'error',
      error: { type: 'provider.quota', message: 'Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to keep going: https://opencode.ai/go', status: 429 },
    });
    const out = { exitCode: 1, stdout: quota, stderr: '' };
    expect(providerErrorOf(out)).toBe('模型服务的额度已用完（provider.quota）：Free usage limit reached.');
    expect(mateNonRetryableReason(out)).toBe('模型服务的额度已用完（provider.quota）：Free usage limit reached.');
    expect(mateFailureReason({ ...out, parsed: false })).toBe('模型服务的额度已用完（provider.quota）：Free usage limit reached.');
    // 不认识的类型带上原始类型；正常事件行与退出码 0 都不算
    expect(providerErrorOf({ exitCode: 1, stdout: JSON.stringify({ type: 'error', error: { type: 'provider.auth', message: 'Invalid API key' } }), stderr: '' }))
      .toBe('模型服务认证失败（provider.auth）：Invalid API key');
    expect(providerErrorOf({ exitCode: 1, stdout: JSON.stringify({ type: 'error', error: { type: 'model.overloaded', message: 'Busy' } }), stderr: '' }))
      .toBe('模型服务报错（model.overloaded）：Busy');
    expect(providerErrorOf({ exitCode: 1, stdout: JSON.stringify({ type: 'text', text: '{"items":[]}' }), stderr: '' })).toBeNull();
    expect(providerErrorOf({ exitCode: 0, stdout: quota, stderr: '' })).toBeNull();
    // 不是 JSON 错误的退出码失败：仍按原样报，且照常重试
    expect(mateNonRetryableReason({ exitCode: 1, stdout: '', stderr: 'auth required' })).toBeNull();
  });

  it('只打帮助（USAGE）非零退出 → 判为 CLI 拒绝参数', () => {
    expect(cliRejectionOf({ exitCode: 1, stdout: 'DESCRIPTION\n\nUSAGE\n  opencode run [flags] [<message...>]\n\nFLAGS', stderr: '' })).toBe('CLI 打印了帮助而没有运行：不认某个启动参数');
    expect(cliRejectionOf({ exitCode: 1, stdout: 'some model error', stderr: '' })).toBeNull();
  });
});
