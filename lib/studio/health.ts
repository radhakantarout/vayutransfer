import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch'
import { EventBridgeClient, DescribeRuleCommand } from '@aws-sdk/client-eventbridge'
import { getInFlightAiReelJobs } from '@/lib/studio/reelCheck'
import type { StudioJob } from '@/types/studio'

// Platform operational health view (docs/specs/001-admin-health-surfacing.md,
// docs/adr/0001-admin-health-surfacing.md). Three independently-fallible
// data-fetch functions — the route calls them via Promise.allSettled so one
// source failing (e.g. a CloudWatch hiccup) never blanks out the others.
//
// New AWS SDK clients for this feature (flagged in the spec as new
// dependencies, not already present anywhere in this codebase):
// @aws-sdk/client-cloudwatch, @aws-sdk/client-eventbridge.

const REGION = process.env.AWS_REGION ?? 'ap-south-1'
const cloudwatch = new CloudWatchClient({ region: REGION })
const eventbridge = new EventBridgeClient({ region: REGION })

export interface StuckReelJobsResult {
  count: number
  thresholdMinutes: number
  oldestUpdatedAt: string | null
}

export interface LambdaHealthMetrics {
  functionName: string
  errors24h: number
  invocations24h: number
  invocationsPrior24h: number
}

export interface ReelCheckRuleState {
  name: string
  // UNKNOWN is distinct from DISABLED — a failed lookup (e.g. the rule was
  // renamed/deleted) must not read as "confirmed disabled," which is a real
  // operational state someone might act on.
  state: 'ENABLED' | 'DISABLED' | 'UNKNOWN'
}

export const DEFAULT_STUCK_THRESHOLD_MINUTES = 10

// StudioJob's own type (types/studio.ts) never declared `updatedAt` — but
// lib/studio/reelCheck.ts does write it on every progress/status update via
// `SET ... updatedAt = :now`, so it's real on the actual DynamoDB rows this
// reads. Widened locally rather than touching the shared type for one field
// this feature needs read-only.
type StudioJobWithUpdatedAt = StudioJob & { updatedAt?: string }

// Calls the same in-flight-jobs query cron/reel-check's own sweep uses
// (lib/studio/reelCheck.ts#getInFlightAiReelJobs — one definition of
// "in-flight," not two independent copies), then filters client-side for
// updatedAt (falling back to createdAt for any job that was never touched
// again after creation) older than the threshold. No new table, no new index.
export async function getStuckReelJobs(
  thresholdMinutes: number = DEFAULT_STUCK_THRESHOLD_MINUTES
): Promise<StuckReelJobsResult> {
  const jobs = await getInFlightAiReelJobs() as StudioJobWithUpdatedAt[]

  const cutoffMs = Date.now() - thresholdMinutes * 60 * 1000
  const stuck = jobs.filter((j) => {
    const ts = j.updatedAt ?? j.createdAt
    return !!ts && new Date(ts).getTime() < cutoffMs
  })

  const oldestUpdatedAt = stuck.reduce<string | null>((oldest, j) => {
    const ts = j.updatedAt ?? j.createdAt ?? null
    if (!ts) return oldest
    if (!oldest || new Date(ts).getTime() < new Date(oldest).getTime()) return ts
    return oldest
  }, null)

  return { count: stuck.length, thresholdMinutes, oldestUpdatedAt }
}

// One GetMetricDataCommand across all function names (per the ADR — not one
// call per function). A 48h range with an 86400s (24h) period produces two
// period-aligned buckets, walking backward from EndTime: bucket 0 covers
// [EndTime-24h, EndTime) ("current"), bucket 1 covers [EndTime-48h,
// EndTime-24h) ("prior") — confirmed against real CloudWatch data before
// writing this.
//
// CloudWatch does NOT zero-fill empty buckets — a bucket with zero matching
// datapoints is omitted from Timestamps/Values entirely, not returned as 0.
// Every one of these four Lambdas currently has zero invocations in the past
// week, which is exactly the condition that breaks naive positional indexing
// (Values[0]/Values[1]): whichever bucket happens to be non-empty shifts into
// index 0 regardless of which period it actually represents, which can both
// mislabel a number AND invert the apparent trend direction.
//
// Matching by exact ISO timestamp also doesn't work — verified against real
// CloudWatch data that it rounds the returned bucket timestamp down to a
// coarser boundary (an EndTime of 13:27:42 came back labeled 13:00:00), so an
// exact string match silently fails too. Classified instead by rounding
// "how many whole periods before now" each returned timestamp represents —
// tolerant of CloudWatch's internal rounding since that's only ever a
// fraction of a 24h period, nowhere near enough to flip which day it rounds
// to.
//
// An automated review of this code raised a specific, serious-sounding
// counter-claim: that GetMetricData actually aligns 86400s buckets to UTC
// calendar-day boundaries (00:00 UTC), not to EndTime, which would make this
// rounding scheme misclassify both buckets for roughly half of every day.
// That claim does not hold — disproven directly against real CloudWatch data
// with EndTime deliberately set to 13:27, 18:00, and 23:00 UTC (spanning the
// disputed window), each time returning a bucket timestamp exactly
// EndTime-minus-N-periods (truncated to the hour), never a UTC-midnight
// timestamp. Recorded here, not just in a chat transcript, because the
// review's reasoning was plausible enough that a future reader re-doing this
// investigation from scratch deserves the actual evidence, not just a "this
// was checked" claim.
export async function getLambdaHealthMetrics(functionNames: string[]): Promise<LambdaHealthMetrics[]> {
  const now = new Date()
  const startTime = new Date(now.getTime() - 48 * 60 * 60 * 1000)
  const PERIOD_MS = 86400 * 1000

  const queries = functionNames.flatMap((fn, i) => [
    {
      Id: `f${i}_errors`,
      MetricStat: {
        Metric: {
          Namespace: 'AWS/Lambda',
          MetricName: 'Errors',
          Dimensions: [{ Name: 'FunctionName', Value: fn }],
        },
        Period: 86400,
        Stat: 'Sum',
      },
    },
    {
      Id: `f${i}_invocations`,
      MetricStat: {
        Metric: {
          Namespace: 'AWS/Lambda',
          MetricName: 'Invocations',
          Dimensions: [{ Name: 'FunctionName', Value: fn }],
        },
        Period: 86400,
        Stat: 'Sum',
      },
    },
  ])

  const res = await cloudwatch.send(new GetMetricDataCommand({
    StartTime: startTime,
    EndTime: now,
    MetricDataQueries: queries,
  }))

  const resultById = new Map((res.MetricDataResults ?? []).map((r) => [r.Id, r]))

  // bucketsAgo: 0 = "current" (last 24h), 1 = "prior" (24-48h ago). Rounds
  // rather than requiring an exact match, since CloudWatch's own timestamp
  // rounding means the returned bucket's distance from `now` is only ever
  // approximately a whole multiple of PERIOD_MS, not exact.
  const valueAtBucket = (result: { Timestamps?: Date[]; Values?: number[] } | undefined, bucketsAgo: number): number => {
    if (!result?.Timestamps || !result.Values) return 0
    for (let idx = 0; idx < result.Timestamps.length; idx++) {
      const roundedBucketsAgo = Math.round((now.getTime() - new Date(result.Timestamps[idx]).getTime()) / PERIOD_MS)
      if (roundedBucketsAgo === bucketsAgo) return result.Values[idx] ?? 0
    }
    return 0
  }

  return functionNames.map((fn, i) => {
    const errors = resultById.get(`f${i}_errors`)
    const invocations = resultById.get(`f${i}_invocations`)
    return {
      functionName: fn,
      errors24h: valueAtBucket(errors, 0),
      invocations24h: valueAtBucket(invocations, 0),
      invocationsPrior24h: valueAtBucket(invocations, 1),
    }
  })
}

// Direct mirror of the `aws events describe-rule` calls already run by hand
// this session, for both vayustudio-reel-check-* rules (ap-south-1).
//
// Each rule is looked up independently via its own Promise.allSettled — not
// a sequential loop where one rule throwing (e.g. renamed/deleted) would
// reject the whole function and blank out the other rule's perfectly good
// state too. That would contradict this whole feature's point: one failing
// source must not blank out the others, and here "the two rules" would
// otherwise behave as a single all-or-nothing source instead of two.
export async function getReelCheckRuleStates(ruleNames: string[]): Promise<ReelCheckRuleState[]> {
  const settled = await Promise.allSettled(
    ruleNames.map((name) => eventbridge.send(new DescribeRuleCommand({ Name: name })))
  )
  return settled.map((result, i) => {
    if (result.status === 'rejected') {
      console.error('[health] describe-rule failed', ruleNames[i], result.reason)
      return { name: ruleNames[i], state: 'UNKNOWN' as const }
    }
    return { name: ruleNames[i], state: result.value.State === 'ENABLED' ? 'ENABLED' as const : 'DISABLED' as const }
  })
}
