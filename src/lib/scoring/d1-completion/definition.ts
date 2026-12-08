// D1 完成度（未完成→一票否决，总分 0；维度分照常出供诊断，并按 10% 计入总分）。
// 判定只看证据的确凿程度，分三层：有确凿的「没做完」证据就是未完成（报错退出、输出被截断、
// 最后一次测试没通过、待办清单里还有没做的）；没有，再看有没有「做完了」的证据（测试通过、
// 验收条件满足、目标都覆盖）；两边都没有才是无法判定。
// 评审模型的验收与目标覆盖只能把「无法判定」救成「完成」，不能推翻前一层已经确认的未完成。
// 这里只放规则能直接判断的事实；agent 列的待办清单有没有逐项做完，要看操作内容才知道，
// 归目标覆盖（评审模型）核对。输出读不出数量的测试运行同样交评审模型（D3.testResults）。
// 未完成 → 总分 ≤ 50 × 完成度分（completionScoreOf 子项均值：自述 / 测试验证 / 验收 / 目标覆盖）。
import type { DimensionDefinition, ScoreItemSchema } from '../core/schema';

const items: ScoreItemSchema[] = [
  { id: 'D1.stopReason', dimension: 'D1', name: '结束原因', scorerKind: 'rule', fold: 'root', note: '任务是正常结束还是中途断掉。中途中断或报错退出按未完成处理' },
  { id: 'D1.selfReport', dimension: 'D1', name: '完成情况自述', scorerKind: 'rule', fold: 'root', note: 'agent 自己报告做完了没有。只作参考，做没做成要看验证结果' },
  { id: 'D1.verifiedRun', dimension: 'D1', name: '测试验证', scorerKind: 'rule', note: '改完代码后有没有运行测试，测试是否全部通过。只认输出里写明通过、失败数量的测试运行；其余测试和验证由「测试结果」一项判断' },
  {
    id: 'D1.acceptance', dimension: 'D1', name: '验收条件核对', scorerKind: 'llm',
    fold: 'merged-root-ask',
    note: '你提的验收条件逐条核对是否满足（由评审模型判断）；没有提出验收条件时不评',
  },
  {
    id: 'D1.goalCoverage', dimension: 'D1', name: '目标覆盖情况', scorerKind: 'llm',
    fold: 'merged-root-ask',
    note: '把你最初的要求和 agent 自己列的待办清单拆成几项目标，逐项看是否完成（由评审模型判断）',
  },
];

export const d1Completion: DimensionDefinition = {
  id: 'D1',
  name: '完成度',
  english: 'Completion',
  role: 'veto',
  weightInTotal: 0.10,
  completionInTotal: true,
  items,
  aggregation: {
    kind: 'three-state',
    completionScoreOf: ['D1.selfReport', 'D1.verifiedRun', 'D1.acceptance', 'D1.goalCoverage'],
    rules: [
      { when: { 'D1.stopReason': 'error' }, then: '未完成', disclose: '任务因为报错而中断' },
      { when: { 'D1.stopReason': 'truncated' }, then: '未完成', disclose: '任务的输出被截断，没有正常做完' },
      { when: { 'D1.selfReport': 'incomplete' }, then: '未完成', disclose: '待办清单里还有没做完的项，之后也没有再继续' },
      { when: { 'D1.verifiedRun': 'failed' }, then: '未完成', disclose: '最后一次测试没有通过' },
      { when: { 'D1.verifiedRun': 'passed' }, then: '完成' },
      { when: { 'D1.acceptance': 'met' }, then: '完成' },
      { when: { 'D1.goalCoverage': 'covered' }, then: '完成' },
    ],
    fallback: '无法判定',
  },
};
