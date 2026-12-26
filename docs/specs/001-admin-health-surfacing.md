# Spec 001 — Platform operational health view

**Stage:** 01 — Requirements analyst (Handoff pipeline pilot)
**Status:** approved 2026-12-26
**Author:** Claude (requirements-analyst role)
**Date:** 2026-12-26

## Problem statement

The platform owner currently has no way to see operational health — stuck AI
jobs, Lambda error rates, cron/EventBridge rule state, invocation trends —
without starting an ad hoc AWS CLI investigation. This happened three times
in one day during the Bedrock EOL incident and the Fluid CPU cost spike: the
owner only found out something was wrong via a Vercel email or an AWS Health
notice, then needed a live Claude Code session to actually see what was
happening.

This spec covers a **read-only** operational health view inside the existing
VayuStudios owner admin area. No remediation actions (re-enable a cron, kill
a stuck job) are in scope for this pass — see Non-goals.

## Where this lives

Existing admin surfaces checked before writing this spec:

- `app/admin/*` — VayuTransfer's own Platform Admin (users, wallets, storage,
  revenue). Pure VayuTransfer business metrics, no Lambda/cron concept exists
  here at all.
- `app/studio/(owner)/admin/studios/*` — VayuStudios owner's studio
  management (business metrics per studio: storage, AI credits, plan,
  suspend/delete). No operational/infra health concept exists here either.

Neither page has anywhere this naturally extends — this is new, not an
extension. **Open question #1 below is about exactly where it should live.**

## User stories

1. As the platform owner, I want to see how many `AI_REEL` jobs are stuck in
   `PROCESSING` beyond a reasonable window, so I know if reel recovery needs
   attention — without opening DynamoDB myself.
2. As the platform owner, I want recent error counts for the four production
   Lambdas (`vayustudio-watermark`, `vayustudio-zip`, `vayustudio-reelgen`,
   `vayustudio-imagegen`), so a regression is visible without opening
   CloudWatch.
3. As the platform owner, I want to see whether the `reel-check` EventBridge
   rules are enabled or disabled, since nothing today reminds me they were
   deliberately disabled on 2026-11-23.
4. As the platform owner, I want a rough Lambda invocation-count trend as a
   proxy for cost/CPU pressure, so a cost spike is visible before it becomes
   a Vercel warning email.

## Acceptance criteria

- New page, OWNER-role gated (same auth boundary as `/studio/admin/studios`).
- Shows: stuck-job count (PROCESSING + older than a configurable threshold,
  default 10 minutes), per-Lambda error count (last 24h), EventBridge rule
  enabled/disabled state for both `vayustudio-reel-check-*` rules, and a
  simple invocation-count trend per Lambda (last 24h vs. prior 24h).
- Entirely read-only. No action buttons in this pass.
- Must answer "is anything stuck or erroring right now" without a live AI
  session — that's the actual point of the feature.

## Non-goals (explicit)

- **No real Vercel Fluid Active CPU/cost API integration.** No public API for
  this was found anywhere this session — the only way this was ever seen was
  the Vercel dashboard UI itself. Lambda invocation count is used as a proxy
  instead, not the real number.
- **No alerting or notifications.** This is a page someone opens, not a push
  notification. The scheduled agentic monitoring routine (Southbound, Track
  B) is a separate, later piece that may eventually read the same data this
  page shows.
- **No remediation actions** — re-enabling a cron, retrying a stuck job,
  etc. View-only for v1.
- **Does not touch VayuTransfer's separate admin** (`app/admin/*`) — that
  product has its own, different operational surface if it ever needs one.

## New dependency this introduces

No CloudWatch or EventBridge client exists anywhere in this codebase today
(`package.json` has Bedrock/DynamoDB/Lambda/S3/SES/SNS AWS SDK clients, not
CloudWatch or EventBridge). This spec requires adding
`@aws-sdk/client-cloudwatch` and `@aws-sdk/client-eventbridge` as new
dependencies — flagged explicitly rather than silently introduced in the
design stage.

## Open questions — resolved 2026-12-26

1. **Where should this page live?** → New page under the VayuStudios owner
   admin area (`/studio/admin/health`), as recommended.
2. **Live per-request AWS calls, or cached?** → Live per-request calls for
   this thin v1, as recommended. Revisit if Track B's scheduled agent later
   writes a cached snapshot this page could read instead.
