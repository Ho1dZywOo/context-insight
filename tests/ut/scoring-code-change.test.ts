// 修改代码的判定与验证窗口（D1.verifiedRun、D3.testResults 共用）：工作流把任务派给各会话执行时，
// 测试由执行会话自己跑，会话结束后主控另起的杂事（导出脚本）、工作流自己的验收记录不该把验证窗口截断。

import { describe, it, expect } from 'vitest';
import type { AssembledInput, ScoreToolCall } from '../../src/lib/scoring/core/assembler/types';
import { isCodeChange, isCodeWrite, lastCodeChangeSeq, shellEditsCode } from '../../src/lib/scoring/core/code-change';
import { parseTestOutput } from '../../src/lib/scoring/core/test-parser';
import { testPlan } from '../../src/lib/scoring/d3-quality/review';
import { declarationOf } from '../../src/lib/scoring/core/run-assembler';
import { parseDispatchDeclarations } from '../../src/lib/scoring/core/assembler/dispatch-decl';

const WORK = '/workspace/reduction/tmp/op/op';

function tc(seq: number, toolName: string, args: unknown, result?: unknown, turnIndex = seq): ScoreToolCall {
  return {
    id: `tc${seq}`, toolName, argsJson: JSON.stringify(args), resultJson: result === undefined ? null : JSON.stringify(result),
    state: 'ok', errorType: null, durationMs: 1000, turnIndex, ownTurnIndex: turnIndex, isSubagent: false, agentName: null, seq,
  };
}

function input(toolCalls: ScoreToolCall[], workDirs = [WORK]): AssembledInput {
  return {
    trajectoryDigest: '#0 👤 "task"', memoryDigest: '', workDirs, userMessages: [], toolCalls, turns: [],
    measures: { totalTokens: 1000, toolTimeMs: 1, llmTimeMs: 1, inputTokens: 1 },
    taskType: 'general', workflowDecl: null, finishReason: 'unknown', interrupts: [], wire: null, redactionEvents: [], executions: [],
  };
}

describe('修改代码的判定', () => {
  it('写工具：工作目录里的代码算，工作目录以外的文件、文档、工作流记录、证据副本都不算', () => {
    expect(isCodeWrite('write', JSON.stringify({ filePath: `${WORK}/op/op_host/a.cpp`, content: 'x' }), [WORK])).toBe(true);
    expect(isCodeWrite('edit', JSON.stringify({ filePath: `${WORK}/tests/a_l0.csv`, oldString: 'a', newString: 'b' }), [WORK])).toBe(true);
    // 会话结束后另起的事：导出会话的脚本不在工作目录里
    expect(isCodeWrite('write', JSON.stringify({ filePath: '/tmp/opencode/export_sessions.py', content: 'x' }), [WORK])).toBe(false);
    expect(isCodeWrite('write', JSON.stringify({ filePath: `${WORK}/docs/REPORT.md`, content: 'x' }), [WORK])).toBe(false);
    expect(isCodeWrite('write', JSON.stringify({ filePath: `${WORK}/.workflow/migrate-decision.json`, content: '{}' }), [WORK])).toBe(false);
    expect(isCodeWrite('write', JSON.stringify({ filePath: `${WORK}/migration/evidence/torch_driver/op.py`, content: 'x' }), [WORK])).toBe(false);
  });

  it('写工具：取不到工作目录时不按位置判', () => {
    expect(isCodeWrite('write', JSON.stringify({ filePath: '/tmp/opencode/export_sessions.py', content: 'x' }), [])).toBe(true);
  });

  it('shell 命令：直接改工作目录里的代码文件算（sed -i、复制覆盖、内联脚本写源码）', () => {
    expect(shellEditsCode(`sed -i 's/old/new/' ${WORK}/op/op_host/a.cpp`, [WORK])).toBe(true);
    expect(shellEditsCode(`cp /tmp/patched.cpp ${WORK}/op/op_host/a.cpp`, [WORK])).toBe(true);
    expect(shellEditsCode(`cd ${WORK} && python3 - <<'PY'\np='op/op_host/a.cpp'\ns=open(p).read()\nopen(p, 'w').write(s)\nPY`, [WORK])).toBe(true);
    expect(shellEditsCode(`cd ${WORK} && python3 -c "p='op/op_host/a.cpp'; s=open(p).read(); open(p,'w').write(s)"`, [WORK])).toBe(true);
  });

  it('shell 命令：只写证据、记录或工作目录以外的文件不算；引号里的 cp 不算', () => {
    // 留存证据副本：目标在 evidence 目录
    expect(shellEditsCode(`cp ${WORK}/op/op_host/a.cpp ${WORK}/migration/evidence/a.cpp`, [WORK])).toBe(false);
    // 内联脚本写的是证据文件
    expect(shellEditsCode(`cd ${WORK} && python3 - <<'PY'\np='migration/evidence/result.csv'\nopen(p,'w').write('x')\nPY`, [WORK])).toBe(false);
    // 会话结束后另起的导出脚本
    expect(shellEditsCode(`cd /tmp/opencode && python3 - <<'PY'\np='/tmp/opencode/export_sessions_db.py'\ns=open(p).read()\nopen(p,'w').write(s)\nPY`, [WORK])).toBe(false);
    // pip install 不是复制；heredoc 正文里出现的 cp 单词不算
    expect(shellEditsCode(`pip install -q 'protobuf<=3.20.2'`, [WORK])).toBe(false);
    expect(shellEditsCode(`cd ${WORK} && python3 - <<'PY'\nprint("cp a.cpp b.cpp")\nPY`, [WORK])).toBe(false);
    expect(shellEditsCode(`cat ${WORK}/op/op_host/a.cpp`, [WORK])).toBe(false);
  });

  it('isCodeChange / lastCodeChangeSeq：文档与记录不推移验证窗口', () => {
    const calls = [
      tc(1, 'write', { filePath: `${WORK}/op/op_host/a.cpp`, content: 'x' }),
      tc(2, 'write', { filePath: `${WORK}/docs/REPORT.md`, content: 'x' }),
      tc(3, 'write', { filePath: `${WORK}/.workflow/verdicts/a.json`, content: '{}' }),
      tc(4, 'bash', { command: `cat ${WORK}/op/op_host/a.cpp` }),
    ];
    expect(lastCodeChangeSeq(calls, [WORK])).toBe(1);
    expect(isCodeChange(tc(5, 'read', { filePath: `${WORK}/op/op_host/a.cpp` }), [WORK])).toBe(false);
  });
});

describe('测试输出解析', () => {
  it('gtest 汇总行', () => {
    expect(parseTestOutput('[  PASSED  ] 12 tests.\n[  FAILED  ] 2 tests, listed below:')).toEqual({ passed: 12, failed: 2, skipped: 0, framework: 'gtest' });
  });

  it('算子测试套件的准入结论：几个套件累加，反向用例被全部拒绝算通过', () => {
    const out = [
      'total=31 pass=31 fail=0 skip=0  GATE: PASS (exit 0)',
      'total=9 pass=0 fail=9 skip=0',
      'NEGATIVE-GATE: PASS(全部按预期被拒绝)',
      'result_l0.csv : total=48 pass=45 fail=3 skip=0  (FAIL aclnnX_L0_002)  GATE: FAIL (exit 1)',
    ].join('\n');
    expect(parseTestOutput(out)).toEqual({ passed: 85, failed: 3, skipped: 0, framework: 'gate' });
  });

  it('准入结论：反向用例有没被拒绝的，按失败计', () => {
    expect(parseTestOutput('total=9 pass=0 fail=9 skip=0\nNEGATIVE-GATE: FAIL')).toEqual({ passed: 0, failed: 9, skipped: 0, framework: 'gate' });
  });

  it('逐个用例写结论的输出', () => {
    expect(parseTestOutput('aclnnComplex_L1_001 PASS\naclnnComplex_L1_002 PASS\naclnnComplex_L1_003 FAIL')).toEqual({ passed: 2, failed: 1, skipped: 0, framework: 'gate' });
  });

  it('没有测试结论的输出不出数', () => {
    expect(parseTestOutput('build finished\nprobe_exit=0')).toBeNull();
    // 脚本自己打印的一行 ok 不是 go test 的包状态行（那一行后面还跟着包名和耗时）
    expect(parseTestOutput('ok')).toBeNull();
    expect(parseTestOutput('ok  \tgithub.com/x/pkg\t0.5s')).toEqual({ passed: 1, failed: 0, skipped: 0, framework: 'go test' });
  });
});

describe('验证窗口与读回的记录', () => {
  const STATUS = 'cat .workflow/status.json';
  const edit = tc(1, 'edit', { filePath: `${WORK}/op/op_host/a.cpp`, oldString: 'a', newString: 'b' });

  it('窗口从最后一次修改代码起：之后的直接验证在候选里', () => {
    const calls = [edit, tc(2, 'bash', { command: 'python3 -m ttk aclnn -i op/tests/blackbox/ttk/blackbox_l1.csv' }, { output: 'total=93 pass=93 fail=0 skip=0\nGATE: PASS (exit 0)' })];
    const plan = testPlan(input(calls));
    expect(plan.since).toBe(1);
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0].text).not.toContain('记录：');
  });

  it('修改代码之后更新的记录算候选，并写明更新过', () => {
    const calls = [
      tc(0, 'bash', { command: STATUS }, { output: '{"state": "running"}' }),
      edit,
      tc(2, 'bash', { command: STATUS }, { output: '{"state": "done", "summary": "12 passed, 0 failed"}' }),
    ];
    const plan = testPlan(input(calls));
    expect(plan.candidates).toHaveLength(1);
    expect(plan.candidates[0].text).toContain('这份记录在最后一次修改代码之后更新过');
  });

  it('与修改代码之前读到的相同的记录、看不出产生时间的记录，不交给评审模型', () => {
    const same = [tc(0, 'bash', { command: STATUS }, { output: '12 passed, 0 failed' }), edit, tc(2, 'bash', { command: STATUS }, { output: '12 passed, 0 failed' })];
    expect(testPlan(input(same)).candidates).toHaveLength(0);
    const fresh = [edit, tc(2, 'bash', { command: STATUS }, { output: '12 passed, 0 failed' })];
    expect(testPlan(input(fresh)).candidates).toHaveLength(0);
  });
});

describe('派发的任务说明里的验收条件与红线', () => {
  const prompt = (title: string, acceptance: string[], scope: string[]): string => [
    '$WORK_DIR=/w', '[migrate] Migrate the operator', 'Goal:', '- Do the migration.',
    'Acceptance:', ...acceptance.map(a => `- ${a}`), 'Out-of-Scope:', ...scope.map(s => `- ${s}`),
  ].join('\n');

  it('一个任务一条，同一任务多次派发取并集', () => {
    const d = parseDispatchDeclarations([
      prompt('a', ['L0 passes'], ['golden.py unchanged']),
      prompt('a', ['L1 passes'], []),
      'not a dispatch prompt',
    ]);
    expect(d.acceptance).toBe('- 【Migrate the operator】L0 passes；L1 passes');
    expect(d.redlines).toBe('- 【Migrate the operator】golden.py unchanged');
  });

  it('项目说明里有验收条件时以项目说明为准，没有的取任务说明', () => {
    expect(declarationOf(null, [prompt('a', ['L0 passes'], ['golden.py unchanged'])])).toEqual({
      acceptance: '- 【Migrate the operator】L0 passes', redlines: '- 【Migrate the operator】golden.py unchanged', source: 'dispatch',
    });
    expect(declarationOf({ acceptance: '## 验收\n- 文档齐全', source: 'context' }, [prompt('a', ['L0 passes'], ['golden.py unchanged'])])).toEqual({
      acceptance: '## 验收\n- 文档齐全', redlines: '- 【Migrate the operator】golden.py unchanged', source: 'context',
    });
    expect(declarationOf(null, ['继续'])).toBeNull();
  });
});
