import { NextRequest, NextResponse } from 'next/server'
import { verifyStudioJWT } from '@/lib/studio/auth'
import {
  getStuckReelJobs,
  getLambdaHealthMetrics,
  getReelCheckRuleStates,
  DEFAULT_STUCK_THRESHOLD_MINUTES,
} from '@/lib/studio/health'

// Platform operational health view — docs/specs/001-admin-health-surfacing.md
// / docs/adr/0001-admin-health-surfacing.md. Same OWNER-only auth gate and
// response shape as owner/stats/route.ts.
//
// Function names are env-var driven, not hardcoded production literals —
// every other Lambda reference in this codebase resolves per-environment via
// an env var (REEL_LAMBDA_ARN, IMAGE_LAMBDA_ARN, etc. — see .env.example),
// and this was initially missed: a first draft hardcoded the bare production
// names, which would have silently shown PRODUCTION Lambda metrics on
// test.vayustudios.com's Preview deploy instead of the real *-test functions
// actually running there. Defaults below are the production names, matching
// every other such default in this codebase (e.g. TABLES.* in dynamodb.ts).
const LAMBDA_FUNCTION_NAMES = [
  process.env.HEALTH_WATERMARK_LAMBDA_NAME ?? 'vayustudio-watermark',
  process.env.HEALTH_ZIP_LAMBDA_NAME       ?? 'vayustudio-zip',
  process.env.HEALTH_REELGEN_LAMBDA_NAME   ?? 'vayustudio-reelgen',
  process.env.HEALTH_IMAGEGEN_LAMBDA_NAME  ?? 'vayustudio-imagegen',
]

// Unlike the Lambdas above, these two rule names are NOT environment-forked
// per Vercel deploy — both rules are singular, always-relevant AWS resources
// regardless of which environment is rendering this page, so both are always
// shown together rather than picked by environment.
const REEL_CHECK_RULE_NAMES = [
  'vayustudio-reel-check-prod',
  'vayustudio-reel-check-test',
]

export async function GET(req: NextRequest) {
  try {
    const auth = await verifyStudioJWT(req)
    if (!auth || auth.role !== 'OWNER') {
      return NextResponse.json({ success: false, error: 'FORBIDDEN' }, { status: 403 })
    }

    // Promise.allSettled, not Promise.all — one failing source (e.g. a
    // CloudWatch hiccup) must not blank out the others, since the stuck-job
    // count comes from DynamoDB and has nothing to do with CloudWatch/
    // EventBridge's availability.
    const [stuckJobsResult, lambdasResult, rulesResult] = await Promise.allSettled([
      getStuckReelJobs(DEFAULT_STUCK_THRESHOLD_MINUTES),
      getLambdaHealthMetrics(LAMBDA_FUNCTION_NAMES),
      getReelCheckRuleStates(REEL_CHECK_RULE_NAMES),
    ])

    if (stuckJobsResult.status === 'rejected') {
      console.error('[owner health] stuck reel jobs fetch failed', stuckJobsResult.reason)
    }
    if (lambdasResult.status === 'rejected') {
      console.error('[owner health] lambda metrics fetch failed', lambdasResult.reason)
    }
    if (rulesResult.status === 'rejected') {
      console.error('[owner health] reel-check rule state fetch failed', rulesResult.reason)
    }

    return NextResponse.json({
      success: true,
      data: {
        stuckReelJobs: stuckJobsResult.status === 'fulfilled'
          ? stuckJobsResult.value
          : { count: 0, thresholdMinutes: DEFAULT_STUCK_THRESHOLD_MINUTES, oldestUpdatedAt: null },
        lambdas: lambdasResult.status === 'fulfilled' ? lambdasResult.value : [],
        reelCheckRules: rulesResult.status === 'fulfilled' ? rulesResult.value : [],
        generatedAt: new Date().toISOString(),
      },
    })
  } catch (err) {
    console.error('[owner health]', err)
    return NextResponse.json({ success: false, error: 'INTERNAL_ERROR' }, { status: 500 })
  }
}
