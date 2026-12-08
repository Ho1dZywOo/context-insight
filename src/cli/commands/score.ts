// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software; you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0.
// Please refer to the License for details on how to use this software in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root directory of the software repository for the full text of the License.

// `ctxi score <运行 id | bundle 目录>`：拉起一次完整评审（规则层 + 大模型），输出评分报告。
// 给 opsbot 这类外部程序调用：不经过网页服务，直接读 insight 的数据库；评出来的卡写进
// insight 的评分卡目录，页面上打开同一个运行看到的就是这份结果。
// - 输入是 bundle 目录时，先校验它是不是有效的 bundle，再把会话导入 insight，然后评审
// - 评审模型的配置按 命令行参数 > 环境变量 > 数据目录下的 llm.json 查找（llm-config.ts）
// - 标准输出只有报告（JSON 或简版文字），进度和导入情况都写到标准错误
// - 报告格式与页面「导出评分」拿到的文件相同（insight-score-export@2）
// 失败一律抛 InsightError（入口负责打印并以状态码 1 退出）：bundle 无效、会话导入失败、
// 运行不存在、模型配置缺失、评审没有完成（评审模型没有答上，多数子项没拿到结论）。
// 评审只完成了一部分时照常出报告，同时在标准错误上说明哪几项没评出来。

import { Command, Option } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { InsightError } from '../errors';
import { renderScoreText } from '../score-text';
import { resolveLlmProvider, type LlmConfigValues } from '@/lib/scoring/llm-config';
import { reviewFailureMessage, reviewPartialNote } from '@/lib/scoring/core/review-status';
import { insightDataHome } from '@/lib/ingest/import-paths';
import { isSoloRunId } from '@/lib/run/identity';
import { readRun } from '@/lib/run/run-store';
import type { ScoreExportFile } from '@/lib/scoring/core/score-export';
import type { ScorecardResult } from '@/lib/scoring/core/runner';
import type { Registry } from '@/lib/scoring/registry';
import type { AIProviderConfig } from '@/lib/ai/analyzer';

export interface ScoreOptions {
  out?: string;
  format?: 'json' | 'text';
  /** 评审模型配置（命令行参数） */
  llm?: LlmConfigValues;
  /** insight 数据库文件；缺省与环境变量 DATABASE_URL 一致，都没有时用数据目录下的 insight.db */
  db?: string;
  /** 不输出进度 */
  quiet?: boolean;
}

export interface BundleImportSummary {
  runId: string;
  imported: number;
  existing: number;
  missingFile: number;
  failed: number;
  /** 第一条失败原因 */
  error: string | null;
}

/** 依赖的注入点（测试用）；缺省都是真实实现 */
export interface ScoreDeps {
  prisma?: PrismaClient;
  /** 完整评审；缺省 runScorecardWithLlm */
  review?: (
    runId: string,
    prisma: PrismaClient,
    provider: AIProviderConfig,
    hooks: { onProgress?: (info: { done: number; total: number; current: string }) => void },
  ) => Promise<ScorecardResult>;
  /** 校验并导入 bundle；缺省 validateBundleDir + runImportJob */
  importBundle?: (dir: string, prisma: PrismaClient) => Promise<BundleImportSummary>;
  registry?: Registry;
}

export interface ScoreIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

const defaultIo = (): ScoreIo => ({
  out: t => process.stdout.write(t),
  err: t => process.stderr.write(t),
});

/** 评分用的数据库连接地址：显式指定 > DATABASE_URL（服务启动时设的也是它）> 数据目录下的 insight.db */
export function scoreDbUrl(db?: string): string {
  if (db) return `file:${path.resolve(db)}`;
  return process.env.DATABASE_URL || `file:${path.join(insightDataHome(), 'insight.db')}`;
}

/** 目标是磁盘上的目录 → bundle；其余一律当运行 id */
function isBundleDir(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

async function defaultImportBundle(dir: string, prisma: PrismaClient): Promise<BundleImportSummary> {
  const { validateBundleDir, runImportJob } = await import('@/lib/run/import-service');
  const validation = validateBundleDir(dir);
  if (!validation.ok || !validation.manifest) {
    throw new InsightError(`不是有效的 bundle：${validation.error}${validation.reason ? `（${validation.reason}）` : ''}`);
  }
  const state = {
    jobId: 'cli-score', dirPath: dir, runId: validation.manifest.id, step: 'validate' as const,
    total: 0, imported: 0, existing: 0, missingFile: 0, failed: 0, currentSid: null, error: null,
    warnings: [], startedAt: new Date().toISOString(), finishedAt: null,
  };
  await runImportJob(state as never, dir, validation.manifest, { prisma });
  return {
    runId: validation.manifest.id,
    imported: state.imported, existing: state.existing, missingFile: state.missingFile, failed: state.failed,
    error: state.error,
  };
}

/**
 * 拉起完整评审并返回报告。调用方负责把报告输出到标准输出。
 * 自己打开的数据库连接在结束时关闭；外部传入的连接由外部管理。
 */
export async function runScoreReview(target: string, opts: ScoreOptions, deps: ScoreDeps = {}, io: ScoreIo = defaultIo()): Promise<ScoreExportFile> {
  if (!target || !target.trim()) throw new InsightError('缺少评分对象：给一个运行 id 或 bundle 目录');
  const say = opts.quiet ? () => {} : (t: string) => io.err(`${t}\n`);
  const config = resolveLlmProvider({ args: opts.llm });
  if (!config.ok) {
    throw new InsightError('error' in config
      ? `评审模型配置不可用：${config.error}`
      : `没有评审模型配置，缺：${config.missing.join('、')}。可以用 --llm-base-url / --llm-api-key / --llm-model 给出，或设环境变量 CONTEXT_INSIGHT_LLM_BASE_URL / CONTEXT_INSIGHT_LLM_API_KEY / CONTEXT_INSIGHT_LLM_MODEL，或在数据目录下写 llm.json`);
  }
  const provider = config.provider;

  // 评审相关模块在读库前才加载，保证它们拿到的数据库连接地址已经是下面确定的这个
  const { PrismaClient: Client } = await import('@prisma/client');
  const prisma = deps.prisma ?? new Client({ datasources: { db: { url: scoreDbUrl(opts.db) } } });
  let runId = target.trim();
  try {
    if (isBundleDir(runId)) {
      say(`校验并导入 bundle：${runId}`);
      const summary = await (deps.importBundle ?? defaultImportBundle)(runId, prisma);
      say(`会话 ${summary.imported + summary.existing + summary.missingFile + summary.failed} 个：新导入 ${summary.imported}，已存在 ${summary.existing}，没有正文 ${summary.missingFile}，失败 ${summary.failed}`);
      if (summary.failed > 0) {
        throw new InsightError(`有 ${summary.failed} 个会话导入失败，这次不做评审。第一条失败原因：${summary.error ?? '未记录'}`);
      }
      runId = summary.runId;
    }

    const [{ runScorecardWithLlm }, registryMod] = await Promise.all([
      import('@/lib/scoring/core/runner'),
      import('@/lib/scoring/registry'),
    ]);
    const registry = deps.registry ?? await registryMod.loadRegistry();
    const review = deps.review ?? ((id, p, prov, hooks) => runScorecardWithLlm(id, p, prov, { registry, onProgress: hooks.onProgress }));
    say(`开始评审运行 ${runId}（模型 ${provider.model}）`);
    const got = await review(runId, prisma, provider, {
      onProgress: opts.quiet ? undefined : p => say(`  进度 ${p.done}/${p.total}：${p.current}`),
    });
    if (!got.card) {
      if (got.reason === 'review-failed') throw new InsightError(got.reviewStatus ? reviewFailureMessage(got.reviewStatus) : '评审没有完成');
      throw new InsightError(got.reason === 'run-not-found' ? `运行不存在：${runId}` : `运行 ${runId} 里没有可评的会话`);
    }
    // 有一小部分子项没评出来：报告照常出，但必须说出来（--quiet 只关进度，不关这一条）
    if (got.reviewStatus && got.card.review?.outcome === 'partial') io.err(`${reviewPartialNote(got.reviewStatus)}\n`);

    const [{ deriveForUi }, { scoreExportOf }] = await Promise.all([
      import('@/lib/scoring/core/scorecard-read'),
      import('@/lib/scoring/core/score-export'),
    ]);
    const stored = isSoloRunId(runId) ? null : readRun(runId);
    return scoreExportOf(await deriveForUi(got.card, registry), {
      runId,
      name: stored?.manifest.name ?? null,
      kind: isSoloRunId(runId) ? 'solo' : stored?.manifest.kind ?? 'run',
    }, registry);
  } finally {
    if (!deps.prisma) await prisma.$disconnect();
  }
}

export function scoreCommand(): Command {
  const cmd = new Command('score');
  cmd
    .description('对一个运行拉起完整评审（规则层 + 大模型），输出评分报告')
    .argument('<target>', '运行 id，或一个 workflow bundle 目录（先校验并导入，再评审）')
    .option('--out <file>', '同时把报告写到这个文件')
    .addOption(new Option('--format <format>', 'json = 完整报告（缺省）；text = 给人看的简版结论').choices(['json', 'text']).default('json'))
    .option('--llm-base-url <url>', '评审模型的服务地址（OpenAI 兼容接口）')
    .option('--llm-api-key <key>', '评审模型的密钥')
    .option('--llm-model <model>', '评审模型的名称')
    .option('--db <file>', 'insight 数据库文件；缺省与环境变量 DATABASE_URL 一致，都没有时用数据目录下的 insight.db')
    .option('--quiet', '不输出进度')
    .action(async (target: string, opts: { out?: string; format: 'json' | 'text'; llmBaseUrl?: string; llmApiKey?: string; llmModel?: string; db?: string; quiet?: boolean }) => {
      // 标准输出只留给报告。insight 的运行日志默认也写标准输出，评审过程中的其他输出
      // （日志、导入信息）一律改道到标准错误：没显式设置的日志开关关掉标准输出这一路
      // （日志仍写文件），再有漏网的输出也由下面的改道兜住
      if (process.env.CONTEXT_LOG_STDOUT === undefined) process.env.CONTEXT_LOG_STDOUT = 'false';
      const io = defaultIo();
      const write = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => (process.stderr.write as (...a: unknown[]) => boolean)(chunk, ...rest)) as typeof process.stdout.write;
      let report: ScoreExportFile;
      try {
        report = await runScoreReview(target, {
          out: opts.out,
          format: opts.format,
          llm: { baseUrl: opts.llmBaseUrl, apiKey: opts.llmApiKey, model: opts.llmModel },
          db: opts.db,
          quiet: opts.quiet,
        }, {}, io);
      } finally {
        process.stdout.write = write;
      }
      const text = opts.format === 'text' ? renderScoreText(report) : JSON.stringify(report, null, 2);
      if (opts.out) {
        fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
        fs.writeFileSync(opts.out, text.endsWith('\n') ? text : `${text}\n`, 'utf-8');
        if (!opts.quiet) io.err(`报告已写入 ${opts.out}\n`);
      }
      io.out(text.endsWith('\n') ? text : `${text}\n`);
    });
  return cmd;
}
