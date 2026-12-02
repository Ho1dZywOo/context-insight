// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software: you can redistribute it and/or modify it under the terms of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with
// the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

// run 卡 LLM 评审的金标集验证：用指定的模型判一遍金标集，准确率达到门槛则把「这个模型
// 在这版提示词上验证过」写进数据目录，run 卡卡头据此盖章。
// 用法：INSIGHT_LLM_BASE_URL=… INSIGHT_LLM_API_KEY=… INSIGHT_LLM_MODEL=… npm run llm:golden
import { loadGoldenCases, evaluateGolden, recordGoldenValidation, isModelValidated, GOLDEN_MIN_ACCURACY } from '@/lib/scoring/run/llm-golden';
import { CachedLlmClient } from '@/lib/scoring/run/llm-cache';
import { RUN_LLM_PROMPT_VERSION } from '@/lib/scoring/run/llm-judge';
import { TrackedLlmClient } from '@/lib/scoring/core/llm';

const baseUrl = process.env.INSIGHT_LLM_BASE_URL;
const apiKey = process.env.INSIGHT_LLM_API_KEY;
const model = process.env.INSIGHT_LLM_MODEL;
if (!baseUrl || !apiKey || !model) {
  console.error('需要环境变量 INSIGHT_LLM_BASE_URL / INSIGHT_LLM_API_KEY / INSIGHT_LLM_MODEL');
  process.exit(2);
}

const llm = new CachedLlmClient(new TrackedLlmClient({ baseUrl, apiKey, model }), undefined, RUN_LLM_PROMPT_VERSION);
const result = await evaluateGolden(llm);
console.log(`模型 ${result.model} · 提示词 ${result.promptVersion} · 金标集 ${loadGoldenCases().length} 条 / ${result.total} 个判断`);
console.log(`判对 ${result.correct}，准确率 ${(result.accuracy * 100).toFixed(1)}%（门槛 ${(GOLDEN_MIN_ACCURACY * 100)}%）`);
for (const m of result.misses) console.log(`  ✗ ${m.id}: 期望 ${m.expected}，得到 ${m.got}`);
recordGoldenValidation(result);
console.log(result.passed
  ? `已记录：${model} 在 ${result.promptVersion} 上验证通过（isModelValidated=${isModelValidated(model)}）`
  : `未达门槛：${model} 在 ${result.promptVersion} 上不算验证过（旧记录已清除）`);
process.exit(result.passed ? 0 : 1);
