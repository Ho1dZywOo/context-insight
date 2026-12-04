#!/usr/bin/env node
// 假 opencode（Mate 评审 CLI 契约测试用，真子进程）。用 node 写而不是 bash：
// bash 启动时发现 $PWD 与实际 cwd 不符会自己纠正，就观察不到父进程泄漏进来的旧 $PWD；
// node 不动环境变量，记下来的就是继承到的原值。行为对齐真 CLI：
//  - `run --help` 打印 FAKE_OC_HELP_FILE 里的 flag 表，退出 0
//  - run 时对帮助里没声明的 flag 打 USAGE + "Unrecognized flag"，退出 1
//  - FAKE_OC_REJECT_DIR=1 模拟「帮助里有 --dir 但 run 不认」的版本
//  - 像 opencode 一样把工作区取自 $PWD，把看到的 $PWD 与 cwd 记到 FAKE_OC_OUT
//  - 末尾打一行 text 事件的 NDJSON（正文是评审 JSON）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const env = process.env;
if (args[0] === 'run' && args[1] === '--help') {
  process.stdout.write(fs.readFileSync(env.FAKE_OC_HELP_FILE, 'utf-8'));
  process.exit(0);
}
const help = fs.readFileSync(env.FAKE_OC_HELP_FILE, 'utf-8');
const reject = flag => {
  console.log('USAGE');
  console.log('  opencode run [flags] [<message...>]');
  console.log('ERROR');
  console.log(` Unrecognized flag: ${flag} in command opencode run`);
  process.exit(1);
};
for (const a of args) {
  if (a === '--dir' && (env.FAKE_OC_REJECT_DIR === '1' || !help.includes('--dir'))) reject('--dir');
  if (a === '--auto' && !help.includes('--auto')) reject('--auto');
}
fs.writeFileSync(path.join(env.FAKE_OC_OUT, 'pwd'), env.PWD ?? '');
fs.writeFileSync(path.join(env.FAKE_OC_OUT, 'cwd'), process.cwd());
process.stdout.write(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-opencode-reply.ndjson'), 'utf-8'));
