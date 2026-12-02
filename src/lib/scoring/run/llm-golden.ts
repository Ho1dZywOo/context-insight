// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 卡 LLM 评审的金标集与模型验证记录：同一版提示词在一个模型上判金标集的准确率
// 达到 GOLDEN_MIN_ACCURACY，这个模型才算验证过。验证记录不进源码——每个用户用的模型
// 不同，由 `npm run llm:golden`（scripts/run-llm-golden.mts）在本地跑完写进数据目录，
// 评分卡读这份记录决定卡头上盖「已验证」还是「未验证」。没验证过的模型照常出结论，
// 但卡上明说，不冒充验证过的结论。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { LlmClient } from '../core/assembler/types';
import { llmCacheDir } from './llm-cache';
import {
  DEVIATION_SYSTEM, ESCAPE_SYSTEM, RUN_LLM_PROMPT_VERSION,
  deviationUserMessage, escapeUserMessage, parseDeviationOutput, parseEscapeOutput, sampleMajority,
  type EscapeMaterial, type EscapeVerdict,
} from './llm-judge';
import golden from './llm-golden.json';

export const GOLDEN_MIN_ACCURACY = 0.9;

export interface EscapeGoldenCase {
  id: string;
  kind: 'escape';
  /** corpus = 真实运行里取的材料；constructed = 在真实材料上改出来的反例 */
  origin: 'corpus' | 'constructed';
  material: EscapeMaterial;
  expected: EscapeVerdict;
}

export interface DeviationGoldenCase {
  id: string;
  kind: 'deviation';
  origin: 'corpus' | 'constructed';
  material: { deviations: string[]; report: string };
  /** 每条偏差预期的裁决结果（true = 验收报告裁决了） */
  expected: boolean[];
}

export type GoldenCase = EscapeGoldenCase | DeviationGoldenCase;

export function loadGoldenCases(): GoldenCase[] {
  return golden as GoldenCase[];
}

export interface GoldenEvaluation {
  model: string;
  promptVersion: string;
  total: number;
  correct: number;
  accuracy: number;
  passed: boolean;
  misses: Array<{ id: string; expected: string; got: string }>;
}

/** 走与评分器相同的采样路径（三次取多数），逐条比对 */
export async function evaluateGolden(llm: LlmClient): Promise<GoldenEvaluation> {
  const meta = { dimensionId: 'golden', itemId: 'golden', itemName: '金标集' };
  const misses: GoldenEvaluation['misses'] = [];
  let correct = 0;
  for (const c of loadGoldenCases()) {
    if (c.kind === 'escape') {
      const r = await sampleMajority(llm, ESCAPE_SYSTEM, escapeUserMessage(c.material), meta,
        content => parseEscapeOutput(content, c.material.report), (a, b) => a.verdict === b.verdict);
      if (r.value?.verdict === c.expected) correct++;
      else misses.push({ id: c.id, expected: c.expected, got: r.value?.verdict ?? '判不了' });
    } else {
      const n = c.material.deviations.length;
      const r = await sampleMajority(llm, DEVIATION_SYSTEM, deviationUserMessage(c.material), meta,
        content => parseDeviationOutput(content, c.material.report, n), (a, b) => a.every((x, i) => x === b[i]));
      const got = r.value ?? new Array(n).fill(null);
      got.forEach((g, i) => {
        if (g === c.expected[i]) correct++;
        else misses.push({ id: `${c.id}#${i + 1}`, expected: String(c.expected[i]), got: g == null ? '判不了' : String(g) });
      });
    }
  }
  const total = loadGoldenCases().reduce((s, c) => s + (c.kind === 'escape' ? 1 : c.expected.length), 0);
  const accuracy = total === 0 ? 0 : correct / total;
  return { model: llm.model, promptVersion: RUN_LLM_PROMPT_VERSION, total, correct, accuracy, passed: accuracy >= GOLDEN_MIN_ACCURACY, misses };
}

export interface ModelValidation { accuracy: number; at: string; promptVersion: string }

const VALIDATION_FILE = 'golden-validation.json';

function validationFile(): string {
  return path.join(llmCacheDir(), '..', VALIDATION_FILE);
}

/** 全部验证记录：模型名 → 最近一次通过验证的记录（只记通过的） */
export function loadGoldenValidations(): Record<string, ModelValidation> {
  try {
    const parsed = JSON.parse(readFileSync(validationFile(), 'utf8')) as Record<string, ModelValidation>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function isModelValidated(model: string): boolean {
  const v = loadGoldenValidations()[model];
  return v != null && v.promptVersion === RUN_LLM_PROMPT_VERSION && v.accuracy >= GOLDEN_MIN_ACCURACY;
}

/** 通过验证才记录；没通过时清掉这个模型的旧记录 */
export function recordGoldenValidation(result: GoldenEvaluation): void {
  const all = loadGoldenValidations();
  if (result.passed) all[result.model] = { accuracy: result.accuracy, at: new Date().toISOString(), promptVersion: result.promptVersion };
  else delete all[result.model];
  const file = validationFile();
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 2));
  renameSync(tmp, file);
}
