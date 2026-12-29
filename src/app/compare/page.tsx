"use client"
// Copyright (c) 2025-2026 Huawei Technologies Co., Ltd.
// This program is free software, you can redistribute it and/or modify it under the terms and conditions of
// CANN Open Software License Agreement Version 2.0 (the "License").
// Please refer to the License for details. You may not use this file except in compliance with the License.
// THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND, EITHER EXPRESS OR IMPLIED,
// INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT, MERCHANTABILITY, OR FITNESS FOR A PARTICULAR PURPOSE.
// See LICENSE in the root of the software repository for the full text of the License.

import { useState, useEffect, useMemo, Suspense } from "react"
import { AppLink as Link, usePageStage } from "@/components/layout/navigation"
import { LoadState } from "@/components/ui/loading"
import { useSearchParams } from "next/navigation"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { VERSION_DISPLAY } from "@/lib/version"
import { CompareOverviewCards } from "@/components/compare/CompareOverviewCards"
import { CompareTokenChart } from "@/components/compare/CompareTokenChart"
import { CompareToolTable } from "@/components/compare/CompareToolTable"
import { CompareTurns } from "@/components/compare/CompareTurns"
import { isSoloRunId, soloRunIdOf } from "@/lib/run/identity"
import { agentFrameworkOf, frameworkDisplayName } from "@/lib/shared/session-format"
import type { RunToolStats } from "@/lib/observe/collectors/tool-stats"

interface SessionData {
  taskId: string
  framework: string
  query: string | null
  model: string | null
  totalTokens: number
  totalInputTokens: number
  totalOutputTokens: number
  totalReasoningTokens: number
  totalCacheReadTokens: number
  totalCacheWriteTokens: number
  totalCost: number
  totalLatencyMs: number
  llmActiveMs?: number | null
  startTime: string | null
  endTime: string | null
  totalLlmCallCount: number
  totalToolCallCount: number
  totalSubagentCount: number
  totalSkillLoadCount: number
  skills: Array<{ skillName: string; version: number | null; invocationCount: number }>
}

interface TurnItem {
  turnId: string
  turnIndex: number
  role: string
  content: string | null
  contentSummary: string | null
  totalTokens: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  latencyMs: number
  model: string | null
  toolCalls: Array<{ toolCallId: string; toolName: string; state: string; durationMs: number }>
  skillEvents: Array<{ skillName: string; eventType: string; success: boolean }>
}

/** Overview 工具表的一行：口径与 Perf 工具耗时卡一致——调用数、成功数（调用 −
 *  失败 − 疑似失败；成败由 tool-stats 采集器按 outcomeOfStoredCall 判定，
 *  不看 state 字面量）、疑似失败数 */
interface CompareToolStat {
  count: number
  successCount: number
  suspected: number
}

function toolStatsOf(stats: RunToolStats | null): Record<string, CompareToolStat> {
  const out: Record<string, CompareToolStat> = {}
  for (const t of stats?.tools ?? []) {
    out[t.toolName] = { count: t.calls, successCount: Math.max(t.calls - t.errors - t.suspected, 0), suspected: t.suspected }
  }
  return out
}

type Tab = "overview" | "turns"

/** 两侧徽标里的记录说明：同一个 taskId 可能同时有原生记录和抓取记录两行，光看
 *  taskId 分不出两边各是哪一行，徽标带上框架名，抓取行另外标明 */
function frameworkSuffix(framework: string): string {
  const name = frameworkDisplayName(framework) ?? framework
  return agentFrameworkOf(framework) === framework ? ` · ${name}` : ` · ${name} 抓取记录`
}

export default function ComparePage() {
  return (
    <Suspense fallback={<Loading />}>
      <ComparePageContent />
    </Suspense>
  )
}

function Loading() {
  return (
    <div className="flex h-screen flex-col bg-background">
      <div className="shrink-0 border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-bold tracking-tight">Session Compare</h1>
          <span className="text-xs text-muted-foreground">{VERSION_DISPLAY}</span>
        </div>
      </div>
      <div className="flex-1 min-h-0 px-4 py-6 overflow-y-auto">
        <LoadState />
      </div>
    </div>
  )
}

function ComparePageContent() {
  const stage = usePageStage()
  const searchParams = useSearchParams()
  const sessionsParam = searchParams.get("sessions") ?? ""
  const idsParam = searchParams.get("ids") ?? ""
  const [activeTab, setActiveTab] = useState<Tab>("overview")

  // sessions 参数的每一项是一个会话的身份：新写法就是 solo run id
  // （solo:<taskId>:<framework>，资产列表「对比」按钮生成）；旧链接里是裸 taskId，
  // 按只认 taskId 的旧写法解析。每项单独编码后用逗号连接，taskId 里的逗号不会串项
  const parsedIds = useMemo(() => {
    const raw = idsParam ? idsParam.split(",").filter(Boolean) : sessionsParam.split(",").filter(Boolean)
    return raw.map((id) => (isSoloRunId(id) ? id : soloRunIdOf(id)))
  }, [idsParam, sessionsParam])
  const uniqueIds = useMemo(() => new Set(parsedIds), [parsedIds])
  const hasDuplicates = uniqueIds.size < parsedIds.length
  const paramError = hasDuplicates
    ? "Duplicate session IDs detected — please select two different sessions"
    : parsedIds.length !== 2
      ? "Please select exactly 2 sessions to compare"
      : null

  const [sessionA, setSessionA] = useState<SessionData | null>(null)
  const [sessionB, setSessionB] = useState<SessionData | null>(null)
  const [turnsA, setTurnsA] = useState<TurnItem[]>([])
  const [turnsB, setTurnsB] = useState<TurnItem[]>([])
  // Overview 工具表的数据源：两边的 tool-stats（随详情一起取，不等 Turn-by-Turn）
  const [toolStatsA, setToolStatsA] = useState<Record<string, CompareToolStat>>({})
  const [toolStatsB, setToolStatsB] = useState<Record<string, CompareToolStat>>({})
  const [turnsLoading, setTurnsLoading] = useState(false)
  const [turnsLoaded, setTurnsLoaded] = useState(false)
  const [fetchLoading, setFetchLoading] = useState(parsedIds.length === 2)
  const [fetchError, setFetchError] = useState<string | null>(null)

  useEffect(() => {
    if (parsedIds.length !== 2) return

    async function fetchData() {
      try {
        // run-first 刀J：compare 输入是两个会话的 solo run id（身份 = taskId +
        // framework）——成员详情投影经 run 端点取（member-detail 转发，响应形状与
        // session 详情一致）；同 taskId 的原生行 / 抓取行各取各的。
        // 工具调用成败与 Perf 工具耗时卡同一数据源（tool-stats 采集器按
        // outcomeOfStoredCall 判定，不靠 state 字面量）；取不到时工具表降级为空，
        // 不影响详情
        const statsUrl = (runId: string) => `/api/observe/run/${encodeURIComponent(runId)}/tool-stats`
        const [resA, resB, statsResA, statsResB] = await Promise.all([
          fetch(`/api/observe/run/${encodeURIComponent(parsedIds[0])}/member-detail`),
          fetch(`/api/observe/run/${encodeURIComponent(parsedIds[1])}/member-detail`),
          fetch(statsUrl(parsedIds[0])),
          fetch(statsUrl(parsedIds[1])),
        ])

        if (!resA.ok || !resB.ok) {
          setFetchError("Failed to fetch session data")
          setFetchLoading(false)
          return
        }

        setSessionA(await resA.json())
        setSessionB(await resB.json())
        const [statsA, statsB] = await Promise.all([
          statsResA.ok ? statsResA.json() as Promise<RunToolStats> : Promise.resolve(null),
          statsResB.ok ? statsResB.json() as Promise<RunToolStats> : Promise.resolve(null),
        ])
        setToolStatsA(toolStatsOf(statsA))
        setToolStatsB(toolStatsOf(statsB))
        setFetchLoading(false)
      } catch {
        setFetchError("Error fetching data")
        setFetchLoading(false)
      }
    }

    fetchData()
  }, [parsedIds])

  useEffect(() => {
    if (parsedIds.length !== 2 || activeTab !== "turns") return
    if (turnsLoaded) return

    async function fetchTurns() {
      setTurnsLoading(true)
      try {
        // 对比轮次走同一 solo run 的成员富轮次（framework 由 scope 成员消歧行注入）
        const memberTurnsUrl = (runId: string) =>
          `/api/observe/run/${encodeURIComponent(runId)}/member-turns?includeContent=true&skipOverhead=true&maxContentLen=0`
        const [turnsResA, turnsResB] = await Promise.all([
          fetch(memberTurnsUrl(parsedIds[0])),
          fetch(memberTurnsUrl(parsedIds[1])),
        ])

        if (!turnsResA.ok || !turnsResB.ok) {
          setFetchError("Failed to fetch turn data")
          setTurnsLoading(false)
          return
        }

        const turnsDataA = await turnsResA.json()
        const turnsDataB = await turnsResB.json()

        setTurnsA(turnsDataA.items ?? [])
        setTurnsB(turnsDataB.items ?? [])
        setTurnsLoading(false)
        setTurnsLoaded(true)
      } catch {
        setFetchError("Error fetching turn data")
        setTurnsLoading(false)
      }
    }

    fetchTurns()
  }, [parsedIds, activeTab, turnsLoaded])

  const error = paramError ?? fetchError
  const loading = fetchLoading

  const TABS: Array<{ key: Tab; label: string }> = [
    { key: "overview", label: "Overview" },
    { key: "turns", label: "Turn-by-Turn" },
  ]

  if (loading) {
    return (
      <div className="flex h-screen flex-col bg-background">
        <div className="shrink-0 border-b px-4 py-3">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Session Compare</h1>
            <span className="text-xs text-muted-foreground">{VERSION_DISPLAY}</span>
          </div>
        </div>
        <div className="flex-1 min-h-0 px-4 py-6 overflow-y-auto">
          <LoadState />
        </div>
      </div>
    )
  }

  if (error || !sessionA || !sessionB) {
    return (
      <div className="flex h-screen flex-col bg-background">
        <div className="shrink-0 border-b px-4 py-3">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Session Compare</h1>
            <span className="text-xs text-muted-foreground">{VERSION_DISPLAY}</span>
          </div>
        </div>
        <div className="flex-1 min-h-0 px-4 py-6 overflow-y-auto">
          <p className="text-red-600 dark:text-red-400">{error ?? "Missing session data"}</p>
          <Link href="/">
            <Button variant="outline" size="sm" className="mt-4">← Back to Home</Button>
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-screen flex-col bg-background">
      <div className="shrink-0 border-b px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link href="/">
              <Button variant="ghost" size="sm" className="h-7 px-2">←</Button>
            </Link>
            <h1 className="text-lg font-bold tracking-tight">Session Compare</h1>
            <span className="text-xs text-muted-foreground">{VERSION_DISPLAY}</span>
            <div className="flex items-center gap-2 ml-2">
              <Badge variant="blue" className="text-xs">A: {sessionA.query ?? sessionA.taskId}{frameworkSuffix(sessionA.framework)}</Badge>
              <span className="text-muted-foreground text-xs">vs</span>
              <Badge variant="orange" className="text-xs">B: {sessionB.query ?? sessionB.taskId}{frameworkSuffix(sessionB.framework)}</Badge>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4 text-sm mt-2">
          <span className="text-muted-foreground">Model: <span className="font-medium">{sessionA.model ?? "unknown"}</span></span>
          <span className="text-muted-foreground">Tokens: <span className="font-medium tabular-nums">{sessionA.totalTokens}</span></span>
          <span className="text-muted-foreground">Tools: <span className="font-medium tabular-nums">{sessionA.totalToolCallCount}</span></span>
          <span className="text-muted-foreground">→</span>
          <span className="text-muted-foreground">Model: <span className="font-medium">{sessionB.model ?? "unknown"}</span></span>
          <span className="text-muted-foreground">Tokens: <span className="font-medium tabular-nums">{sessionB.totalTokens}</span></span>
          <span className="text-muted-foreground">Tools: <span className="font-medium tabular-nums">{sessionB.totalToolCallCount}</span></span>
        </div>

        <div className="flex items-center gap-1 border-b -mb-px mt-3">
          {TABS.map(tab => (
            <button
              key={tab.key}
              className={cn(
                "px-3 py-1.5 text-sm font-medium cursor-pointer border-b-2 -mb-px transition-colors",
                activeTab === tab.key
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div {...stage} className="nav-stage flex-1 min-h-0 overflow-y-auto">
        {activeTab === "overview" && (
          <div className="px-6 py-4 space-y-4">
            <CompareOverviewCards sessionA={sessionA} sessionB={sessionB} />
            <CompareTokenChart
              tokenA={{
                inputTokens: sessionA.totalInputTokens,
                outputTokens: sessionA.totalOutputTokens,
                reasoningTokens: sessionA.totalReasoningTokens,
                cacheReadTokens: sessionA.totalCacheReadTokens,
                cacheWriteTokens: sessionA.totalCacheWriteTokens,
              }}
              tokenB={{
                inputTokens: sessionB.totalInputTokens,
                outputTokens: sessionB.totalOutputTokens,
                reasoningTokens: sessionB.totalReasoningTokens,
                cacheReadTokens: sessionB.totalCacheReadTokens,
                cacheWriteTokens: sessionB.totalCacheWriteTokens,
              }}
            />
            <CompareToolTable toolStatsA={toolStatsA} toolStatsB={toolStatsB} />
          </div>
        )}

        <div className={cn("px-4 py-4 h-full", activeTab !== "turns" && "hidden")}>
          {turnsLoading ? (
            <p className="text-muted-foreground">正在获取 turn 数据...</p>
          ) : (
            <CompareTurns turnsA={turnsA} turnsB={turnsB} />
          )}
        </div>
      </div>
    </div>
  )
}
