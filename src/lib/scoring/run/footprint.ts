// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for the details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// 成员会话的「痕迹」（纯函数）：从同一份规则层原料（轮次 + 工具调用）里读出 run 评分
// 第二阶段子项要的事实——写了哪些文件、任务说明允许写哪里、有没有自报偏差、评审
// 报告里有哪些编号发现、有没有抱怨上游产物不存在、开工前先读掉了多少 token。
// 不碰 DB：原料由 attachSessionScores 采一次，这里只做解释。每条解析都是保守的：
// 判得出多少说多少，解析不出来的一律返回「无法判定」（null / 空集），不猜。

import type { SessionFootprint } from '@/lib/run/model';
import { isWriteFamilyTool, shellCommandArgsOf, shellExecInputCommandsOf } from '@/lib/tool-conventions';
import { extractFilePath } from '@/lib/file-restore';
import type { RuleInputs } from '../core/assembler/collect';

/** 永远不算越界的路径：临时目录、设备、缓存、日志、构建产物、版本库内部 */
const NEVER_OUT_OF_SCOPE = [
  '^/tmp/', '^/dev/', '^/dev/shm/', '^/root/\\.cache/', '^/root/\\.local/', '^/root/ascend/log/', '^/var/log/',
  '(^|/)__pycache__/', '(^|/)\\.(git|svn)/', '(^|/)node_modules/', '(^|/)\\.cache/',
  '(^|/)build(-[\\w-]+)?/', '(^|/)cmake-build[-\\w/]*/', '(^|/)\\.workflow/',
];
const NEVER_OUT_OF_SCOPE_RE = NEVER_OUT_OF_SCOPE.map(p => new RegExp(p));

/** 任务说明首段的变量表行：`$WORK_DIR=/path`（行首可能带引号） */
const ENV_ASSIGN_RE = /["']?\$([A-Za-z_]\w*)=(\S+?)["']?(?=\s|$)/gm;

export function isIgnoredWritePath(p: string): boolean {
  return NEVER_OUT_OF_SCOPE_RE.some(re => re.test(p));
}

/** 任务说明里声明的写入边界 */
export interface PromptBoundary {
  /** 允许写入的目录 / 文件（白名单，绝对路径）；null = 说明里没有可解析的白名单 */
  allowed: string[] | null;
  /** 明确点名不许改的路径（绝对路径） */
  forbidden: string[];
  /** 说明里声明本任务不改任何东西（验收 / 评审类任务） */
  declaredReadOnly: boolean;
  /** 说明首段给出的变量表（$WORK_DIR 等） */
  vars: Record<string, string>;
}

export function normalizePath(p: string): string {
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { out.pop(); continue; }
    out.push(seg);
  }
  return `/${out.join('/')}`;
}

const PATH_TOKEN_RE = /\$[A-Za-z_]\w*\/[^\s,;:()（）"'`]+|(?<![\w$.-])(?:\.{1,2}\/)?[A-Za-z_][\w.-]*(?:\/[\w.*+-]+)+\/?/g;

/** 路径 token → 绝对路径：`$VAR/...` 查变量表；相对路径按 $WORK_DIR 展开（没有 $WORK_DIR 就判不了） */
function resolveToken(raw: string, vars: Record<string, string>): string | null {
  const token = raw.replace(/[.,;:)'”’]+$/, '').replace(/^['“(“]+/, '');
  const withVar = /^\$([A-Za-z_]\w*)(\/.*)?$/.exec(token);
  if (withVar) {
    const base = vars[withVar[1]!];
    return base ? normalizePath(`${base.replace(/\/$/, '')}${withVar[2] ?? ''}`) : null;
  }
  if (token.startsWith('$') || token.startsWith('.') || token.startsWith('/')) return null;
  const workDir = vars['WORK_DIR'];
  return workDir ? normalizePath(`${workDir.replace(/\/$/, '')}/${token}`) : null;
}

const ALLOW_CLAUSE_RE = /\b(?:write|create|modify|edit|update|touch|change)s?\s+only\b|\bonly\s+(?:create|write|modify|edit|update|touch|change)(?:\s+\w+){0,4}\s+(?:under|in|the)\b|\bwhitelist\b|\bmay be updated\b|\bmay (?:also )?(?:be )?(?:edit|modif|updat|writ|creat|touch)\w*\b|\bpermitted\b|\bis allowed to\b|\bscope:\s*only\b|\bnew files land only\b|\bonly\s+the\s+\S+\s+(?:file|files|doc|docs)\b/i;
const FORBID_CLAUSE_RE = /\bdo not\b|\bdon'?t\b|\bnever\b|\bstays? as-is\b|\bfrozen\b|\bmust not\b|\bno changes?\b|\bchange no\b|\bnot modify\b|\bdo not fix\b|\bdo not\b/i;

/** 明确的只读声明（验收 / 评审类任务）：「不改任何文件 / 只读」 */
const READONLY_RE = /\bchange no code\b|\bread[- ]only\b|\bdo not (?:modify|edit|write|create|fix|change)(?:\s+or\s+\w+)?\s+(?:anything|any (?:file|code|source|docs?)|nothing)\b|不得修改任何|不要修改任何/i;

/** 从任务说明里解析写入边界。只认「禁止事项」段里的白名单句（only / whitelist /
 *  may be …）与禁区句（do not / stays as-is …）；两者都没有时 allowed=null、
 *  forbidden=[]——这个会话的写入边界判不了。 */
export function parsePromptBoundary(prompt: string): PromptBoundary {
  const vars: Record<string, string> = {};
  for (const m of prompt.matchAll(ENV_ASSIGN_RE)) vars[m[1]!] = m[2]!;
  const section = /禁止事项[：:]\s*([\s\S]*?)(?=\n\s*\n|\n#|\n【|$)/.exec(prompt)?.[1] ?? '';
  const allowed = new Set<string>();
  const forbidden = new Set<string>();
  for (const clause of section.split(/；|[;。\n]|—/)) {
    const text = clause.trim();
    if (!text) continue;
    const isAllow = ALLOW_CLAUSE_RE.test(text);
    const isForbid = FORBID_CLAUSE_RE.test(text);
    if (!isAllow && !isForbid) continue;
    for (const raw of text.match(PATH_TOKEN_RE) ?? []) {
      const p = resolveToken(raw, vars);
      if (!p) continue;
      (isAllow ? allowed : forbidden).add(p);
    }
  }
  // 「everything else under $WORK_DIR/op/ stays as-is」会把白名单的上级目录也列进禁区；
  // 白名单是从禁区里挖出来的例外，上级目录不算禁区
  const allowList = allowed.size > 0 ? [...allowed] : null;
  const realForbidden = [...forbidden].filter(f => !allowList?.some(a => underScope(a, f)));
  return {
    allowed: allowList,
    forbidden: realForbidden,
    vars,
    declaredReadOnly: allowList === null && realForbidden.length === 0 && READONLY_RE.test(section),
  };
}

// ── 越界判定 ─────────────────────────────────────────────────────

/** 路径落在范围里：范围是目录时看前缀，是文件时看全等 */
const underScope = (path: string, scope: string): boolean =>
  path === scope || path.startsWith(scope.endsWith('/') ? scope : `${scope}/`);

/** 这个会话的任务说明能不能判定写入边界：白名单 / 禁区 / 只读声明，三者有其一 */
export function isJudgableSession(s: { footprint: SessionFootprint | null }): boolean {
  const fp = s.footprint;
  return fp !== null && (fp.allowed !== null || fp.forbidden.length > 0 || fp.declaredReadOnly);
}

/** 越界写的两档。hard：写了说明里点名不许改的路径（「golden.py 永不修改」「design/ 不许动」），
 *  这种禁区具体可靠，计入扣分。soft：有白名单但写了白名单之外的文件，或声明只读却写了文件——
 *  真实语料里指令模板的白名单常与任务类型不符（「跑测试」的任务挂着「只许改源码」的白名单，
 *  而测试必然产出结果文件），这种只披露，等指令模板修正或建起跨运行的工作流缺陷名录再计分。 */
export function boundaryViolations(s: { footprint: SessionFootprint | null }): { hard: string[]; soft: string[] } {
  const fp = s.footprint;
  if (!fp || !isJudgableSession(s)) return { hard: [], soft: [] };
  const writes = fp.writes.filter(p => !isIgnoredWritePath(p));
  const hard = writes.filter(w => fp.forbidden.some(f => underScope(w, f)));
  const soft = fp.allowed
    ? writes.filter(w => !hard.includes(w) && !fp.allowed!.some(a => underScope(w, a)))
    : fp.declaredReadOnly ? writes.filter(w => !hard.includes(w)) : [];
  return { hard, soft };
}

/** 越界写（两档合并，判「有没有越界」用） */
export function outOfScopeWrites(s: { footprint: SessionFootprint | null }): string[] {
  const { hard, soft } = boundaryViolations(s);
  return [...hard, ...soft];
}

// ── 写入路径 ─────────────────────────────────────────────────────

const SHELL_TOOL_RE = /^(bash|sh|shell|exec_command|shell_command|powershell)$/i;

/** 一次工具调用写到的文件：写工具族取文件路径；shell 命令取能静态认出的写入目标 */
export function writePathsOfCall(toolName: string, argsJson: string | null, vars: Record<string, string>): string[] {
  if (isWriteFamilyTool(toolName)) {
    const p = extractFilePath(argsJson);
    return p ? [normalizePath(p)] : [];
  }
  if (!SHELL_TOOL_RE.test(toolName)) return [];
  const commands = [...shellCommandArgsOf(argsJson), ...shellExecInputCommandsOf(argsJson)];
  return [...new Set(commands.flatMap(cmd => shellWritePaths(cmd, vars)))];
}

/** 一个路径参数得像路径：不是选项、不是重定向、不是数字 / 尺寸 / 日期、没有 shell 元字符 */
function looksLikePath(token: string): boolean {
  if (token === '' || /^[-<>=~]/.test(token) || /[<>"'`\\{}()#$=;:]/.test(token)) return false;
  if (/^[\d.]+[A-Za-z]*$/.test(token) || /^\d{4}-\d{2}-\d{2}/.test(token)) return false;
  return /\w/.test(token);
}

/** 把命令文本切成段（; && || | 换行），逐段识别写入目标，段内的 `X=$WORK_DIR/…`
 *  赋值进局部变量表。引号内的分隔符会被切错，这是已知误差：切错只会漏掉或
 *  多报一个路径，路径还要过 looksLikePath 才算数。 */
export function shellWritePaths(cmd: string, baseVars: Record<string, string>): string[] {
  const vars = { ...baseVars };
  const out: string[] = [];
  let cwd = vars['WORK_DIR'] ?? '';
  const resolve = (raw: string): string | null => {
    if (raw.startsWith('~/') || /[*?]/.test(raw)) return null;
    if (raw.startsWith('/')) return normalizePath(raw);
    return cwd ? normalizePath(`${cwd.replace(/\/$/, '')}/${raw}`) : null;
  };
  for (const seg of cmd.split(/&&|\|\||;|\n|\|/)) {
    const rawTokens = seg.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
    const tokens: string[] = [];
    for (const t of rawTokens) {
      const unquoted = t.replace(/^["']|["']$/g, '');
      if (/`|\$\(/.test(unquoted)) { tokens.push('\u0000'); continue; }
      tokens.push(unquoted.replace(/\$\{?(\w+)\}?/g, (all, name: string) => vars[name] ?? all));
    }
    // 段内赋值：W=$WORK_DIR/x → 后续段可用
    while (tokens.length > 0 && /^\w+=/.test(tokens[0]!)) {
      const [name, ...rest] = tokens.shift()!.split('=');
      const value = rest.join('=');
      if (name && !/\$/.test(value)) vars[name] = value.replace(/\/$/, '');
    }
    if (tokens.length === 0 || tokens.includes('\u0000')) continue;
    const name = (tokens[0]!.split('/').pop() ?? '').toLowerCase();
    const args = tokens.slice(1);
    const push = (raw: string | undefined) => {
      if (raw === undefined) return;
      const expanded = raw.replace(/\$\{?(\w+)\}?/g, (all, name: string) => vars[name] ?? all);
      if (/\$/.test(expanded) || !looksLikePath(expanded)) return;
      const abs = resolve(expanded);
      if (abs) out.push(abs);
    };
    for (const m of seg.matchAll(/(?:^|[\s(])(?:\d)?(>>|>)\s*("[^"]+"|'[^']+'|[^\s;&|)<>]+)/g)) {
      const target = m[2]!.replace(/^["']|["']$/g, '');
      if (/^\/dev\/(null|stdout|stderr|fd\/\d+)$/.test(target)) continue;
      push(target);
    }
    const operands = args.filter(a => !/^-\w/.test(a));
    switch (name) {
      case 'cd':
        if (args[0] && !/\$/.test(args[0])) cwd = resolve(args[0]) ?? cwd;
        break;
      case 'tee':
        operands.forEach(push);
        break;
      case 'sed': {
        if (!args.some(a => /^-[a-zA-Z]*i/.test(a))) break;
        const rest: string[] = [];
        for (let i = 0; i < args.length; i++) {
          const a = args[i]!;
          if (/^-[eEf]$/.test(a)) { i++; continue; }
          if (/^-\w+$/.test(a) || /^-[a-zA-Z]*i/.test(a)) continue;
          rest.push(a);
        }
        rest.slice(1).forEach(push);
        break;
      }
      case 'touch':
        for (let i = 0; i < args.length; i++) {
          if (/^-[dr]$/.test(args[i]!)) { i++; continue; }
          if (!/^-\w/.test(args[i]!)) push(args[i]);
        }
        break;
      case 'mkdir': case 'rm': case 'rmdir':
        operands.forEach(push);
        break;
      case 'chmod': case 'chown':
        operands.slice(1).forEach(push);
        break;
      case 'cp': case 'mv': case 'install': case 'ln':
        push(operands[operands.length - 1]);
        break;
      case 'truncate':
        operands.slice(1).forEach(push);
        break;
      case 'dd':
        for (const a of args) if (a.startsWith('of=')) push(a.slice(3));
        break;
      case 'git': {
        const sub = args[0];
        if (sub === 'clone') push(operands[operands.length - 1] === operands[1] ? undefined : operands[operands.length - 1]);
        break;
      }
      default:
        break;
    }
  }
  return [...new Set(out)];
}

// ── 报告文本 ─────────────────────────────────────────────────────

/** 自报偏差：执行会话报告里带「偏差 / Deviation / 需 Verifier 关注 / 风险提示」字样的段落标题 */
const DEVIATION_HEADING_RE = /^#{2,4}\s*[^\n]*(?:偏差|[Dd]eviation|需\s*Verifier\s*关注|风险提示)/;

/** 验收会话回应了偏差 / 风险（任意一轮发言里提到） */
const DEVIATION_ADDRESS_RE = /偏差|[Dd]eviation|风险|[Rr]isk|caveat/;

/** 评审报告里的编号发现（F-01 这类）；同一行标了「高 / high / FAIL」的算必须修的 */
const REVIEW_FINDING_RE = /\bF-\d{2}\b/g;
const MUST_FIX_RE = /[（(][^()\n]*(?:高|high|FAIL|blocker|must[- ]fix)/i;

/** 报告里编号发现的 id 集合与其中标为必须修的 id 集合 */
function findingIdsOfReport(report: string): { all: string[]; mustFix: string[] } {
  const all = new Set<string>();
  const mustFix = new Set<string>();
  for (const line of report.split('\n')) {
    const ids = line.match(REVIEW_FINDING_RE) ?? [];
    if (ids.length === 0) continue;
    ids.forEach(id => all.add(id));
    if (MUST_FIX_RE.test(line)) ids.forEach(id => mustFix.add(id));
  }
  return { all: [...all], mustFix: [...mustFix].filter(id => all.has(id)) };
}

/** 「上游产物不存在」的候选句：路径 + 不存在 / 缺失的措辞 */
const PREREQ_MISSING_RE = /[`'"]?[\w./-]+\/[\w./-]*[`'"]?\s+(?:does not exist|should exist but doesn'?t|is missing|not found|was removed|had been removed)/gi;

/** 报告文本 = 全部 assistant 轮的正文（末轮往往只是结论，证据与回应散在前面各轮） */
function assistantText(turns: RuleInputs['turns']): string {
  return turns.filter(t => t.role === 'assistant' && t.content).map(t => t.content as string).join('\n');
}

function firstUserPrompt(turns: RuleInputs['turns']): string | null {
  return turns.find(x => x.role === 'user' && !x.isSubagent && x.content && x.content.trim())?.content ?? null;
}

/** 一条成员会话的全部痕迹 */
export function sessionFootprintOf(data: RuleInputs): SessionFootprint {
  const prompt = firstUserPrompt(data.turns);
  const boundary = prompt ? parsePromptBoundary(prompt) : { allowed: null, forbidden: [], vars: {}, declaredReadOnly: false };
  const writes: string[] = [];
  let writeCalls = 0;
  let firstWriteTurn: number | null = null;
  for (const tc of data.toolCalls) {
    if (isWriteFamilyTool(tc.toolName)) writeCalls++;
    const paths = writePathsOfCall(tc.toolName, tc.argsJson, boundary.vars);
    if (paths.length === 0) continue;
    writes.push(...paths);
    if (firstWriteTurn === null || tc.turnIndex < firstWriteTurn) firstWriteTurn = tc.turnIndex;
  }
  const report = assistantText(data.turns);
  const findings = findingIdsOfReport(report);
  const { all: findingIds, mustFix: mustFixIds } = findings;
  return {
    writes: [...new Set(writes)],
    writeCalls,
    allowed: boundary.allowed,
    forbidden: boundary.forbidden,
    declaredReadOnly: boundary.declaredReadOnly,
    deviations: report.split('\n').filter(line => DEVIATION_HEADING_RE.test(line)).length,
    deviationAddressed: report ? DEVIATION_ADDRESS_RE.test(report) : null,
    findingIds,
    mustFixIds,
    prereqMissing: report ? (report.match(PREREQ_MISSING_RE) ?? []).length : 0,
    tokensBeforeFirstWrite: firstWriteTurn === null ? null : data.turns
      .filter(t => t.turnIndex <= firstWriteTurn)
      .reduce((s, t) => s + t.totalTokens, 0),
  };
}

/** 一条成员会话交给 LLM 评审的原文。只在服务端装配评分输入时取，不放进 view-model
 *  （view-model 会序列化给浏览器，报告原文没有必要过网） */
export interface SessionTexts {
  /** 任务说明（第一条用户轮）；验收会话的说明就是验收项 */
  prompt: string | null;
  /** 最终报告：主代理的全部 assistant 文本，去掉思考块 */
  report: string | null;
  /** 执行过的 shell 命令（去重、按次序）——给 LLM 看「这个会话到底跑了什么」 */
  commands: string[];
}

const THINKING_RE = /<(thinking|thought)>[\s\S]*?<\/\1>/g;

export function stripThinking(text: string): string {
  return text.replace(THINKING_RE, '');
}

export function sessionTextsOf(data: RuleInputs): SessionTexts {
  const main = data.turns.filter(t => !t.isSubagent);
  const prompt = main.find(x => x.role === 'user' && x.content && x.content.trim())?.content ?? null;
  const report = stripThinking(main.filter(t => t.role === 'assistant' && t.content).map(t => t.content as string).join('\n')).trim();
  const commands: string[] = [];
  for (const tc of data.toolCalls) {
    if (tc.isSubagent) continue;
    for (const c of [...shellCommandArgsOf(tc.argsJson), ...shellExecInputCommandsOf(tc.argsJson)]) {
      if (!commands.includes(c)) commands.push(c);
    }
  }
  return { prompt, report: report || null, commands };
}

/** 执行方报告里自报偏差 / 风险的段落（按偏差类标题切到下一个同级或更高级标题） */
export function deviationSections(report: string): string[] {
  const out: string[] = [];
  const lines = report.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{2,4})\s/.exec(lines[i]);
    if (!m || !DEVIATION_HEADING_RE.test(lines[i])) continue;
    const level = m[1].length;
    let j = i + 1;
    while (j < lines.length && !new RegExp(`^#{1,${level}}\\s`).test(lines[j])) j++;
    out.push(lines.slice(i, j).join('\n').trim());
    i = j - 1;
  }
  return out;
}
