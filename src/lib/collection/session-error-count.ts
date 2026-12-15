// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance
// with the License. THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
// EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR
// FITNESS FOR A PARTICULAR PURPOSE. See the LICENSE in the root of the software repository for
// the full text of the License.

// 逐会话的工具调用 / 技能失败数，带缓存。
//
// 失败数要把会话的工具调用结果文本逐条过一遍判断规则：查询条件有 60 多个文本
// 匹配项，判断又要读每条调用的原文，一个大会话要花几秒。首页的 Errors 指标卡把
// 当前页上 run 的全部成员会话一起计入（上千个会话），每次渲染都重算要十几秒，
// 而且判断在主线程上同步进行，期间整个服务不响应别的请求。
//
// 会话的工具调用只在导入、刷新时变化，这些写入最后都会更新会话行的
// updatedAt。所以这里按会话缓存失败数，用 updatedAt 判断缓存是否还有效。
//
// 计算拆成小步（取时间戳、查出可能失败的调用、分批取原文并判断、复核时间戳），
// 由同一个调度循环执行，每一步之后让出事件循环：
// - 页面请求触发的计算优先，服务启动时的后台预热让路；
// - 主线程一次最多判断一批调用，期间到达的请求可以先处理；
// - 算完后再读一次 updatedAt，中途变过的会话重新算。
//
// 缓存和调度按 PrismaClient 实例分开（服务进程里只有一个实例；测试里每个库各自
// 一个），不跨库复用。

import type { PrismaClient } from '@prisma/client';
import { sharedState } from '@/lib/shared-state';
import { countToolCallErrors, TOOL_CALL_ERROR_QUERY_OR } from '@/lib/tool-call-errors';

interface CacheEntry {
  /** 计算时会话行的 updatedAt（毫秒时间戳） */
  stamp: number;
  count: number;
}

interface Waiter {
  resolve: (count: number | null) => void;
  reject: (error: unknown) => void;
}

/** 一组会话的失败数计算，分步执行：每调用一次 next 走一步 */
interface Computation {
  next: () => Promise<boolean>;
  /** 算完后的结果。没有的会话：库里找不到，或计算期间被改动 */
  result: () => Map<string, CacheEntry>;
}

/** 调度队列里的一项：一个计算，加上等它结果的调用 */
interface Job {
  /** 数字小的先算：页面请求 0，后台预热 1 */
  priority: number;
  /** 已经因为会话中途被改动而重新计算的次数 */
  attempts: number;
  seq: number;
  ids: string[];
  /** 会话编号 → 等它算完的调用 */
  waiters: Map<string, Waiter[]>;
  computation: Computation;
}

interface State {
  cache: Map<string, CacheEntry>;
  jobs: Job[];
  running: boolean;
  seq: number;
}

/** 一个计算最多包含的会话数 */
const BATCH_SESSIONS = 40;
/** 一步最多判断的调用数 */
const CHUNK_CALLS = 1000;
/** 页面请求触发的计算 */
const PRIORITY_REQUEST = 0;
/** 服务启动后的后台预热 */
const PRIORITY_WARM = 1;
/** 计算期间会话被改动时重新计算的最多次数 */
const MAX_ATTEMPTS = 3;
/** 缓存条目上限，超出后整体清空，用到时重算 */
const CACHE_LIMIT = 100_000;

// 放在进程级：每个路由各有一份本模块的代码，启动时的预热要让所有路由都能用
const states = sharedState('session-error-counts', () => new WeakMap<PrismaClient, State>());

function stateOf(prisma: PrismaClient): State {
  let state = states.get(prisma);
  if (!state) {
    state = { cache: new Map(), jobs: [], running: false, seq: 0 };
    states.set(prisma, state);
  }
  return state;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

const CALL_FIELDS = {
  id: true,
  toolName: true,
  argsJson: true,
  resultJson: true,
  state: true,
  errorType: true,
  errorMessage: true,
  turn: { select: { sessionId: true, turnIndex: true } },
} as const;

const SKILL_FIELDS = {
  skillName: true,
  eventType: true,
  success: true,
  errorMessage: true,
  turn: { select: { sessionId: true, turnIndex: true } },
} as const;

async function stampsOf(prisma: PrismaClient, ids: string[]): Promise<Map<string, number>> {
  const rows = await prisma.session.findMany({
    where: { id: { in: ids } },
    select: { id: true, updatedAt: true },
  });
  return new Map(rows.map(r => [r.id, r.updatedAt.getTime()]));
}

function createComputation(prisma: PrismaClient, ids: string[]): Computation {
  let phase: 'stamps' | 'scan' | 'skills' | 'judge' | 'verify' = 'stamps';
  let before = new Map<string, number>();
  let known: string[] = [];
  let candidateIds: string[] = [];
  let judged = 0;
  const counts = new Map<string, number>();
  const result = new Map<string, CacheEntry>();

  const next = async (): Promise<boolean> => {
    switch (phase) {
      case 'stamps': {
        before = await stampsOf(prisma, ids);
        known = ids.filter(id => before.has(id));
        if (known.length === 0) return true;
        phase = 'scan';
        return false;
      }
      case 'scan': {
        candidateIds = (await prisma.toolCall.findMany({
          where: { turn: { sessionId: { in: known } }, OR: TOOL_CALL_ERROR_QUERY_OR },
          select: { id: true },
          orderBy: { id: 'asc' },
        })).map(c => c.id);
        phase = 'skills';
        return false;
      }
      case 'skills': {
        const skillEvents = await prisma.skillEvent.findMany({
          where: { turn: { sessionId: { in: known } }, success: false, errorMessage: { not: null } },
          select: SKILL_FIELDS,
        });
        for (const [sessionId, entry] of countToolCallErrors([], skillEvents)) counts.set(sessionId, entry.count);
        phase = 'judge';
        return false;
      }
      case 'judge': {
        const calls = await prisma.toolCall.findMany({
          where: { id: { in: candidateIds.slice(judged, judged + CHUNK_CALLS) } },
          select: CALL_FIELDS,
        });
        for (const [sessionId, entry] of countToolCallErrors(calls)) {
          counts.set(sessionId, (counts.get(sessionId) ?? 0) + entry.count);
        }
        judged += CHUNK_CALLS;
        if (judged < candidateIds.length) return false;
        phase = 'verify';
        return false;
      }
      case 'verify': {
        const after = await stampsOf(prisma, known);
        for (const id of known) {
          const stamp = before.get(id)!;
          if (after.get(id) === stamp) result.set(id, { stamp, count: counts.get(id) ?? 0 });
        }
        return true;
      }
    }
  };

  return { next, result: () => result };
}

function newJob(prisma: PrismaClient, ids: string[], priority: number, attempts: number): Job {
  return {
    priority,
    attempts,
    seq: -1,
    ids,
    waiters: new Map(),
    computation: createComputation(prisma, ids),
  };
}

/** 把等待这些会话结果的调用登记到任务上 */
function attachWaiters(job: Job, waiterOf: (id: string) => Waiter): void {
  for (const id of job.ids) {
    const list = job.waiters.get(id);
    if (list) list.push(waiterOf(id));
    else job.waiters.set(id, [waiterOf(id)]);
  }
}

/** 任务算完后：写入缓存、通知等待的调用；计算期间被改动的会话重新算 */
function settle(prisma: PrismaClient, state: State, job: Job): void {
  const computed = job.computation.result();
  if (state.cache.size + computed.size > CACHE_LIMIT) state.cache.clear();
  const retry: string[] = [];
  for (const id of job.ids) {
    const entry = computed.get(id);
    const waiters = job.waiters.get(id) ?? [];
    if (entry) {
      state.cache.set(id, entry);
      for (const w of waiters) w.resolve(entry.count);
      job.waiters.delete(id);
    } else if (waiters.length > 0 && job.attempts < MAX_ATTEMPTS) {
      retry.push(id);
    } else {
      for (const w of waiters) w.resolve(null);
      job.waiters.delete(id);
    }
  }
  if (retry.length > 0) {
    const again = newJob(prisma, retry, job.priority, job.attempts + 1);
    for (const id of retry) {
      again.waiters.set(id, job.waiters.get(id)!);
      job.waiters.delete(id);
    }
    state.jobs.push(again);
  }
}

async function runScheduler(prisma: PrismaClient, state: State): Promise<void> {
  while (state.jobs.length > 0) {
    // 页面请求先于后台预热；同一优先级按加入的先后
    let pick = 0;
    for (let i = 1; i < state.jobs.length; i++) {
      const a = state.jobs[i];
      const b = state.jobs[pick];
      if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) pick = i;
    }
    const job = state.jobs[pick];
    let finished = false;
    try {
      finished = await job.computation.next();
      if (!finished) {
        await yieldToEventLoop();
        continue;
      }
    } catch (error) {
      state.jobs.splice(pick, 1);
      for (const waiters of job.waiters.values()) for (const w of waiters) w.reject(error);
      await yieldToEventLoop();
      continue;
    }
    state.jobs.splice(pick, 1);
    settle(prisma, state, job);
    await yieldToEventLoop();
  }
}

function ensureScheduler(prisma: PrismaClient, state: State): void {
  if (state.running) return;
  state.running = true;
  void runScheduler(prisma, state).finally(() => {
    state.running = false;
    if (state.jobs.length > 0) ensureScheduler(prisma, state);
  });
}

/** 取一组会话的失败数（工具调用失败 + 技能失败，疑似失败不计）。有缓存且会话
 *  之后没有改动过的直接用，其余的现算。结果里没有的会话：会话行已不存在。 */
export async function sessionErrorCounts(prisma: PrismaClient, rowIds: string[]): Promise<Map<string, number>> {
  const state = stateOf(prisma);
  const wanted = [...new Set(rowIds)];
  const cached = wanted.filter(id => state.cache.has(id));
  const out = new Map<string, number>();
  const needed = new Set<string>(wanted);

  // 缓存是在会话行的某个 updatedAt 下算的；会话之后又被导入或刷新过就重算
  if (cached.length > 0) {
    const stamps = await stampsOf(prisma, cached);
    for (const id of cached) {
      const entry = state.cache.get(id)!;
      if (stamps.get(id) === entry.stamp) {
        out.set(id, entry.count);
        needed.delete(id);
      } else {
        state.cache.delete(id);
      }
    }
  }
  if (needed.size === 0) return out;

  return new Promise<Map<string, number>>((resolve, reject) => {
    let remaining = needed.size;
    const missing = [...needed];
    for (let i = 0; i < missing.length; i += BATCH_SESSIONS) {
      const job = newJob(prisma, missing.slice(i, i + BATCH_SESSIONS), PRIORITY_REQUEST, 0);
      job.seq = state.seq++;
      attachWaiters(job, id => ({
        resolve: count => {
          if (count != null) out.set(id, count);
          remaining -= 1;
          if (remaining === 0) resolve(out);
        },
        reject: reject,
      }));
      state.jobs.push(job);
    }
    ensureScheduler(prisma, state);
  });
}

/** 服务启动后在后台把全部会话的失败数算一遍，之后首页、会话页第一次打开就能
 *  直接用缓存。页面请求触发的计算排在预热前面。 */
export async function warmSessionErrorCounts(prisma: PrismaClient): Promise<{ warmed: number }> {
  const ids: string[] = [];
  let cursor: string | undefined;
  while (true) {
    const page = await prisma.session.findMany({
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      take: BATCH_SESSIONS,
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    if (page.length === 0) break;
    for (const r of page) ids.push(r.id);
    cursor = ids[ids.length - 1];
    await yieldToEventLoop();
  }
  const state = stateOf(prisma);
  return new Promise<{ warmed: number }>((resolve, reject) => {
    if (ids.length === 0) {
      resolve({ warmed: 0 });
      return;
    }
    let remaining = ids.length;
    for (let i = 0; i < ids.length; i += BATCH_SESSIONS) {
      const job = newJob(prisma, ids.slice(i, i + BATCH_SESSIONS), PRIORITY_WARM, 0);
      job.seq = state.seq++;
      attachWaiters(job, () => ({
        resolve: () => {
          remaining -= 1;
          if (remaining === 0) resolve({ warmed: ids.length });
        },
        reject: reject,
      }));
      state.jobs.push(job);
    }
    ensureScheduler(prisma, state);
  });
}

/** 测试用：清空某个库的缓存 */
export function resetSessionErrorCountCache(prisma: PrismaClient): void {
  states.delete(prisma);
}
