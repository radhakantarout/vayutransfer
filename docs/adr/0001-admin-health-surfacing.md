# ADR 0001 — Platform operational health view

**Stage:** 02 — Architect (Handoff pipeline pilot)
**Status:** awaiting approval
**Implements:** [`docs/specs/001-admin-health-surfacing.md`](../specs/001-admin-health-surfacing.md)
**Date:** 2026-12-26

## Decision

A new OWNER-gated page at `/studio/admin/health`, backed by one new API
route, following the exact same auth/data-fetch shape as the existing
`/studio/admin/studios` page + `GET /studio/api/owner/stats` route — no new
pattern invented, the established one reused.

## API contract

`GET /studio/api/owner/health`

Auth: `verifyStudioJWT(req)`, `auth.role !== 'OWNER'` → 403. Identical gate
to `owner/stats`.

```ts
{
  success: true,
  data: {
    stuckReelJobs: {
      count: number            // AI_REEL jobs, status=PROCESSING, updatedAt older than threshold
      thresholdMinutes: 10
      oldestUpdatedAt: string | null
    }
    lambdas: {
      functionName: string      // vayustudio-watermark | -zip | -reelgen | -imagegen
      errors24h: number
      invocations24h: number
      invocationsPrior24h: number   // for the trend comparison
    }[]
    reelCheckRules: {
      name: string               // vayustudio-reel-check-prod | -test
      state: 'ENABLED' | 'DISABLED'
    }[]
    generatedAt: string
  }
}
```

## Data sources, concretely

- **Stuck jobs** — reuses the identical query `cron/reel-check/route.ts`
  already runs: `studioQueryByIndex<StudioJob>(TABLES.jobs,
  'jobType-status-index', 'jobType = :t AND #s = :s', { ':t': 'AI_REEL', ':s':
  'PROCESSING' }, { '#s': 'status' })`, then filters client-side for
  `updatedAt` older than 10 minutes. No new table, no new index.
- **Lambda errors/invocations** — `CloudWatchClient` (new dependency, see
  spec), `GetMetricDataCommand` against the `AWS/Lambda` namespace,
  dimension `FunctionName`, metrics `Errors` and `Invocations`, two 24h
  windows (today vs. prior day) for the trend comparison. One call across
  all four function names via `MetricDataQueries`, not four separate calls.
- **Rule state** — `EventBridgeClient` (new dependency),
  `DescribeRuleCommand` for `vayustudio-reel-check-prod` and
  `vayustudio-reel-check-test`, both in `ap-south-1`. Direct mirror of the
  exact `aws events describe-rule` calls already run by hand this session.

## New files

- `lib/studio/health.ts` — the three data-fetch functions above, each
  independently fallible (`Promise.allSettled`, not `Promise.all` — a
  CloudWatch hiccup must not blank out the stuck-job count, which comes from
  DynamoDB and has nothing to do with CloudWatch's availability).
- `app/studio/api/owner/health/route.ts` — thin route, same shape as
  `owner/stats/route.ts`.
- `app/studio/(owner)/admin/health/page.tsx` — thin page, same shape as
  `owner/stats`'s consuming page: stat-card grid for stuck jobs + rule
  state, a small table for the four Lambdas' error/trend numbers.
- Nav entry added next to the existing "Studios" link in the owner admin
  layout.

## IAM

The existing AWS credentials already used throughout this codebase
(`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`) need
`cloudwatch:GetMetricData` and `events:DescribeRule` added to whatever IAM
policy governs them — both read-only, both trivially low-risk to grant.
Flagged for the human gate below, not applied silently.

## Why not a bigger design

Deliberately not doing, in this pass (ties back to the spec's Non-goals):

- No caching layer, no scheduled writer — straight per-request calls, per
  the approved open question.
- No shared "ops client" abstraction — `lib/studio/health.ts` is three
  plain functions, not a class or provider pattern. Three call sites don't
  justify one yet.
- No new DynamoDB GSI — the stuck-job query reuses the index `reel-check`
  already has.

## Gate

This ADR needs your approval before Stage 03 (Development) starts. Two
things in it are worth you looking at specifically: the new IAM permissions,
and the `Promise.allSettled` choice (a CloudWatch outage degrades this page
gracefully rather than taking the whole thing down).
