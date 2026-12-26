'use client'

import { useEffect, useState } from 'react'
// Type-only import — erased at compile time, never bundled into the client
// (the module itself, lib/studio/health.ts, is server-only AWS SDK code and
// must never actually ship to the browser; only its type shapes are reused
// here, not its code). Importing these instead of hand-duplicating a second,
// parallel copy of the same three shapes means a field renamed on the server
// side is a compile error here, not a silent `undefined` in the UI.
import type { StuckReelJobsResult, LambdaHealthMetrics, ReelCheckRuleState } from '@/lib/studio/health'

interface HealthData {
  stuckReelJobs: StuckReelJobsResult
  lambdas: LambdaHealthMetrics[]
  reelCheckRules: ReelCheckRuleState[]
  generatedAt: string
}

// Short label for the small table — keeps the vayustudio- prefix off every row.
function shortName(functionName: string) {
  return functionName.replace(/^vayustudio-/, '')
}

function trendLabel(current: number, prior: number) {
  if (prior === 0 && current === 0) return '—'
  if (prior === 0) return `+${current}`
  const pct = Math.round(((current - prior) / prior) * 100)
  if (pct === 0) return '±0%'
  return pct > 0 ? `+${pct}%` : `${pct}%`
}

export default function OwnerHealthPage() {
  const [data, setData]       = useState<HealthData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState<string | null>(null)

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/studio/api/owner/health').then((r) => r.json())
      if (res.success) setData(res.data)
      else setError(res.error ?? 'Failed to load health data')
    } catch {
      setError('Failed to load health data')
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  return (
    <div className="max-w-5xl mx-auto px-6 py-10 space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-text-primary">Platform Health</h1>
          <p className="text-xs text-muted mt-1">
            Read-only operational view — stuck AI jobs, Lambda errors, and cron rule state.
            {data && (
              <> Last refreshed {new Date(data.generatedAt).toLocaleTimeString('en-IN')}.</>
            )}
          </p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="text-xs border border-border text-muted hover:text-text-primary hover:border-accent/40 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div className="bg-danger/10 border border-danger/30 rounded-xl px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="flex justify-center py-16">
          <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
        </div>
      ) : data ? (
        <>
          {/* Stat cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            <div className="bg-card border border-border rounded-xl px-4 py-3">
              <div className={`text-xl font-bold ${data.stuckReelJobs.count > 0 ? 'text-danger' : 'text-text-primary'}`}>
                {data.stuckReelJobs.count}
              </div>
              <div className="text-xs text-muted mt-0.5">Stuck AI_REEL jobs</div>
              <div className="text-xs text-muted/60 mt-0.5">
                PROCESSING &gt; {data.stuckReelJobs.thresholdMinutes}m
              </div>
            </div>

            {data.reelCheckRules.length === 0 && (
              <div className="bg-card border border-border rounded-xl px-4 py-3 col-span-2 sm:col-span-1">
                <div className="text-xl font-bold text-muted">—</div>
                <div className="text-xs text-muted mt-0.5">EventBridge rule state unavailable</div>
              </div>
            )}
            {data.reelCheckRules.map((rule) => (
              <div key={rule.name} className="bg-card border border-border rounded-xl px-4 py-3">
                <div className={`text-xl font-bold ${
                  rule.state === 'ENABLED' ? 'text-success' : rule.state === 'UNKNOWN' ? 'text-muted' : 'text-danger'
                }`}>
                  {rule.state === 'UNKNOWN' ? 'Unknown' : rule.state}
                </div>
                <div className="text-xs text-muted mt-0.5 break-all">{rule.name}</div>
                {rule.state === 'UNKNOWN' && (
                  <div className="text-xs text-muted/60 mt-0.5">Lookup failed — not confirmed disabled</div>
                )}
              </div>
            ))}
          </div>

          {data.stuckReelJobs.oldestUpdatedAt && (
            <p className="text-xs text-muted -mt-4">
              Oldest stuck job last updated {new Date(data.stuckReelJobs.oldestUpdatedAt).toLocaleString('en-IN')}.
            </p>
          )}

          {/* Lambda table */}
          <div>
            <h2 className="font-semibold text-text-primary text-sm mb-3">Lambda functions</h2>
            {data.lambdas.length === 0 ? (
              <div className="bg-card border border-border rounded-xl px-4 py-6 text-center text-sm text-muted">
                CloudWatch metrics unavailable right now.
              </div>
            ) : (
              <div className="bg-card border border-border rounded-2xl overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs text-muted">
                      <th className="text-left font-medium px-4 py-2.5">Function</th>
                      <th className="text-right font-medium px-4 py-2.5">Errors (24h)</th>
                      <th className="text-right font-medium px-4 py-2.5">Invocations (24h)</th>
                      <th className="text-right font-medium px-4 py-2.5">Prior 24h</th>
                      <th className="text-right font-medium px-4 py-2.5">Trend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.lambdas.map((lambda) => (
                      <tr key={lambda.functionName} className="border-b border-border last:border-0">
                        <td className="px-4 py-2.5 font-medium text-text-primary">{shortName(lambda.functionName)}</td>
                        <td className={`px-4 py-2.5 text-right ${lambda.errors24h > 0 ? 'text-danger font-semibold' : 'text-muted'}`}>
                          {lambda.errors24h}
                        </td>
                        <td className="px-4 py-2.5 text-right text-text-primary">{lambda.invocations24h}</td>
                        <td className="px-4 py-2.5 text-right text-muted">{lambda.invocationsPrior24h}</td>
                        <td className="px-4 py-2.5 text-right text-muted">
                          {trendLabel(lambda.invocations24h, lambda.invocationsPrior24h)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  )
}
