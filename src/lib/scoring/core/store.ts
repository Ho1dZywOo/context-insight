// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 评分卡存取（文件实现）。评分对象决定落盘位置：
//   会话卡  <dir>/<sessionId>.json          （存量位置不动）
//   run 卡  <dir>/runs/<runId>.json
// 历史各归各的 archive/<sessionId>/ 与 archive/runs/<runId>/。
// 事实源永远是 turns 数据 / run 清单，盘上的卡只是缓存——随时可删、可整目录重算。
// 不动 Prisma（"零 schema 变更"红线不破例）；将来上库只换本文件一个实现。
// 运行时产物住数据根不住代码目录（CONTEXT_INSIGHT_HOME，缺省 ~/.context-insight——与 run 清单 /
// lake / proxy 同一个根，多份数据目录或多实例互不串台；SCORING_DATA_DIR 单独覆盖本目录）；
// 这里用相对路径引叶子模块 import-paths：lake 的测试子进程经 logger 走相对路径加载本文件，没有 @/ 别名。
// 旧仓库 data/scorecards/ 首次访问时自动搬过来。
// 读时归一：上一代卡（workflow-scorecard@2，只有 sessionId）读进来就是
// subject = session 的现行卡，盘上文件不动、下次写入自然升级。

import { promises as fs } from 'node:fs';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Scorecard, ScoreSubject } from './types';
import { insightDataHome } from '../../ingest/import-paths';
import { LEGACY_SCORECARD_SCHEMA, SCORECARD_SCHEMA } from './types';

export interface BaselineFilter {
  taskType?: 'operator' | 'general' | 'unknown';
  schemaVersion?: string;
}

export interface ScorecardStore {
  get(subject: ScoreSubject): Promise<Scorecard | null>;
  put(scorecard: Scorecard): Promise<void>;
  /** 会话卡的基线语料扫描（run 卡不进会话基线） */
  listForBaseline(f?: BaselineFilter): Promise<Scorecard[]>;
}

const SAFE_ID_RE = /^[A-Za-z0-9_.\-]+$/;

const RUN_DIR = 'runs';

/** 对象 → 存储键（写队列互斥用）与落盘路径的单一来源 */
function subjectKey(subject: ScoreSubject): string {
  return `${subject.kind}:${subject.id}`;
}

function safeId(id: string): string {
  if (!SAFE_ID_RE.test(id)) {
    throw new Error(`非法评分对象 id（含路径字符）：${id.slice(0, 40)}`);
  }
  return id;
}

/** 评分对象 → 落盘用的文件名主体。run 的 id 可能带冒号（solo:<taskId>），换成下划线 */
export function fileIdOfSubject(subject: ScoreSubject): string {
  return safeId(subject.id.replace(/:/g, '_'));
}

/** 读时归一：@2 卡 → @3（sessionId → subject.session）；其他形态原样 */
export function normalizeCard(v: unknown): Scorecard | null {
  if (!v || typeof v !== 'object') return null;
  const c = v as Partial<Scorecard> & { sessionId?: unknown };
  if (c.schemaVersion === SCORECARD_SCHEMA) {
    const s = c.subject as Partial<ScoreSubject> | undefined;
    if (!s || (s.kind !== 'session' && s.kind !== 'run') || typeof s.id !== 'string') return null;
    return c as Scorecard;
  }
  if (c.schemaVersion === LEGACY_SCORECARD_SCHEMA) {
    if (typeof c.sessionId !== 'string') return null;
    const rest = { ...c } as Partial<Omit<Scorecard, 'subject'>> & { sessionId?: unknown };
    delete rest.sessionId;
    return { ...rest, schemaVersion: SCORECARD_SCHEMA, subject: { kind: 'session', id: c.sessionId } } as Scorecard;
  }
  return null;
}

export class FileScorecardStore implements ScorecardStore {
  constructor(private readonly dir: string) {}

  /** 同对象写串行化：put 是读-归档-替换序列，并发交错会让第二个 rename 吃
   * ENOENT（上抛 500）或 tmp 互踩。本仓有多个并发触发源（viewer 清单 8 路并
   * 发现算、评审 done、上报重算），进程内队列互斥即可——多进程写同卡本就不支持
   * （事实源是 turns，卡只是缓存）。 */
  private writeQueues = new Map<string, Promise<void>>();

  private latestPath(subject: ScoreSubject): string {
    const id = fileIdOfSubject(subject);
    return subject.kind === 'run'
      ? path.join(this.dir, RUN_DIR, `${id}.json`)
      : path.join(this.dir, `${id}.json`);
  }

  private archiveDir(subject: ScoreSubject): string {
    const id = fileIdOfSubject(subject);
    return subject.kind === 'run'
      ? path.join(this.dir, 'archive', RUN_DIR, id)
      : path.join(this.dir, 'archive', id);
  }

  async get(subject: ScoreSubject): Promise<Scorecard | null> {
    try {
      const raw = await fs.readFile(this.latestPath(subject), 'utf-8');
      return normalizeCard(JSON.parse(raw) as unknown);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async put(scorecard: Scorecard): Promise<void> {
    // aborted 卡不写盘（整卡出局），调用方直接返回
    if (scorecard.status !== 'completed') return;
    const key = subjectKey(scorecard.subject);
    const prev = this.writeQueues.get(key) ?? Promise.resolve();
    const next = prev.then(() => this.putLocked(scorecard));
    // 队列续命用吞错副本：本亲失败不清空后续排队者；错误仍抛给本次调用方
    const tail = next.then(() => undefined, () => undefined);
    this.writeQueues.set(key, tail);
    try {
      await next;
    } finally {
      if (this.writeQueues.get(key) === tail) this.writeQueues.delete(key);
    }
  }

  private async putLocked(scorecard: Scorecard): Promise<void> {
    const { subject } = scorecard;
    await fs.mkdir(path.dirname(this.latestPath(subject)), { recursive: true });
    const latest = this.latestPath(subject);
    const prev = await this.get(subject);
    if (prev) {
      // 历史保留：重算不删旧卡，挪 archive（趋势/对比/远期人工修正都要）。
      // ENOENT 容忍：跨进程并发的兜底（本进程队列管不到的窗口）
      const archiveDir = this.archiveDir(subject);
      await fs.mkdir(archiveDir, { recursive: true });
      const stamp = prev.computedAt.replace(/[:.]/g, '-');
      await fs.rename(latest, path.join(archiveDir, `${stamp}.json`)).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
      });
    }
    const tmp = `${latest}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(scorecard, null, 2), 'utf-8');
    await fs.rename(tmp, latest);   // 原子替换
  }

  async listForBaseline(f: BaselineFilter = {}): Promise<Scorecard[]> {
    let names: string[];
    try {
      names = (await fs.readdir(this.dir)).filter(n => n.endsWith('.json'));
    } catch {
      return [];
    }
    const cards: Scorecard[] = [];
    for (const name of names) {
      try {
        const parsed = normalizeCard(JSON.parse(await fs.readFile(path.join(this.dir, name), 'utf-8')));
        if (!parsed || parsed.subject.kind !== 'session') continue;
        // 基线语料只收有效测量：否决卡是处分不是成绩，aborted 不存在盘上
        if (parsed.status !== 'completed') continue;
        if (parsed.framework?.veto?.triggered) continue;
        if (f.taskType && parsed.taskType !== f.taskType) continue;
        if (f.schemaVersion && (parsed.schemaVersion as string) !== f.schemaVersion) continue;
        cards.push(parsed);
      } catch { /* 单文件损坏跳过，不阻断扫描 */ }
    }
    return cards;
  }
}

/** 评分卡默认落在数据根的 scorecards/ 下；数据根与 run 清单、lake、proxy 同源 */
const DEFAULT_DIR = (): string => path.join(insightDataHome(), 'scorecards');

/**
 * 一次性迁移：把仓库内旧位置的数据搬到用户目录（目标已有数据则不动，防覆盖；
 * 跨文件系统 rename 失败回退为复制）。best-effort——搬不动就留在原地，不阻断。
 */
export function migrateLegacyDir(legacyDir: string, targetDir: string): 'moved' | 'skipped-target-exists' | 'skipped-no-legacy' | 'failed' {
  try {
    if (!existsSync(legacyDir)) return 'skipped-no-legacy';
    if (existsSync(targetDir) && readdirSync(targetDir).length > 0) return 'skipped-target-exists';
    mkdirSync(targetDir, { recursive: true });
    for (const name of readdirSync(legacyDir)) {
      const from = path.join(legacyDir, name);
      const to = path.join(targetDir, name);
      try {
        renameSync(from, to);
      } catch {
        cpSync(from, to, { recursive: true });   // EXDEV 等跨设备场景
        rmSync(from, { recursive: true, force: true });
      }
    }
    rmdirSync(legacyDir);
    return 'moved';
  } catch {
    return 'failed';
  }
}

let defaultStore: FileScorecardStore | null = null;

export function scorecardStore(): FileScorecardStore {
  if (!defaultStore) {
    if (!process.env.SCORING_DATA_DIR) {
      migrateLegacyDir(path.join(process.cwd(), 'data', 'scorecards'), DEFAULT_DIR());
    }
    defaultStore = new FileScorecardStore(process.env.SCORING_DATA_DIR ?? DEFAULT_DIR());
  }
  return defaultStore;
}
