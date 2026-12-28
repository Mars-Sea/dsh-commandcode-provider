import { numberValue, stringValue, isRecord } from './wire-guards.ts'
import type { CommandCodeUsage, CommandCodeCredits, CommandCodeAccount, UsageBlockReason } from './usage-types.ts'
import { MAX_TRUSTED_RESET_MS } from './provider-errors.ts'

/**
 * Subscription statuses the CLI treats as live (`Mr` in command-code's
 * cli.mjs): the plan gate applies only under one of these.
 */
export const ACTIVE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['active', 'trialing', 'past_due'])

/**
 * Whether the report's subscription facts say the account can still serve.
 *
 * `undefined` when the report carries no subscription evidence at all (the
 * subscriptions endpoint failed and only `credits.planId` was available, or
 * the payload omitted both status and period end): an unknown must never
 * demote an account. `false` when the subscription is explicitly not live
 * (a non-active status) or its billing period has ended (`currentPeriodEnd`
 * in the past). `true` otherwise.
 */
export function subscriptionActive(
  plan: { status: string; currentPeriodEnd: number } | undefined,
  now: number = Date.now(),
): boolean | undefined {
  if (plan === undefined) return undefined
  const status = plan.status.trim().toLowerCase()
  const end = plan.currentPeriodEnd
  if (status === '' && !(end > 0)) return undefined
  if (status !== '' && !ACTIVE_SUBSCRIPTION_STATUSES.has(status)) return false
  if (end > 0 && end <= now) return false
  return true
}

/** Parse a billing-period timestamp (ISO string or millis) into millis; 0 when absent/invalid. */
export function periodTimestampValue(value: unknown): number {
  const asNumber = numberValue(value)
  if (asNumber !== undefined) return asNumber
  const asString = stringValue(value)
  if (asString === undefined) return 0
  const parsed = Date.parse(asString)
  return Number.isNaN(parsed) ? 0 : parsed
}

/** Account endpoints fetched by one `getUsage()` run (see the classification there). */
const USAGE_ENDPOINT_COUNT = 5

/**
 * Parse one usage/summary payload into the report's usage section.
 * Returns undefined when the endpoint answered nothing usable.
 */
export function parseUsageTotals(usage: Record<string, unknown> | undefined): CommandCodeUsage | undefined {
  // Note: `getUsage` always answers `usage` (200 with `{}` parses to zeros)
  // — undefined here means the endpoint failed or answered non-JSON, which
  // the caller already booked into `failures`.
  if (usage === undefined) return undefined
  const result: CommandCodeUsage = {
    totalCount: numberValue(usage.totalCount) ?? 0,
    totalCost: numberValue(usage.totalCost) ?? 0,
    successRate: numberValue(usage.successRate) ?? 0,
    completedCount: numberValue(usage.completedCount) ?? 0,
    failedCount: numberValue(usage.failedCount) ?? 0,
    totalTokensIn: numberValue(usage.totalTokensIn) ?? 0,
    totalTokensOut: numberValue(usage.totalTokensOut) ?? 0,
    totalCredits: numberValue(usage.totalCredits) ?? 0,
    // 未上报统计口径不能默认写成账期，客户端必须明确显示周期未确认。
    periodBasis: stringValue(usage.periodBasis) ?? 'unreported',
  }
  const start = periodTimestampValue(usage.periodStart)
  if (start > 0 && Number.isFinite(new Date(start).getTime())) result.periodStart = start
  return result
}

/**
 * Parse one window block into a window limit, or undefined when the endpoint
 * reported no such window.
 *
 * Returning undefined (rather than a zeroed window) is load-bearing: the panel
 * must not draw a quota row for a window the account never reported, and a
 * zeroed window is indistinguishable from a genuinely uncapped one.
 */
export function parseWindowLimit(value: unknown): CommandCodeCredits['fiveHour'] {
  const block = isRecord(value) ? value : undefined
  if (block === undefined) return undefined
  return {
    used: numberValue(block.used) ?? 0,
    cap: numberValue(block.cap) ?? 0,
    exceeded: block.exceeded === true,
    resetAt: numberValue(block.resetAt) ?? 0,
  }
}

/**
 * 把已解析的用量窗口归结为账号池能用的结论：任一窗口超限即 `exceeded`，
 * `resetAt` 取超限窗口里最晚的重置时刻（真正卡住账号的那个）。
 *
 * 职责：`probeWindowLimits()`（池的探测）与用量报告（设置页卡片、`/commandcode`）
 * 读的是同一个 `/v1/billing/credits`，两条路径必须得出同一结论，否则卡片显示
 * 「每周 100%」而池仍把它当可用（issue #105）。
 *
 * 一个窗口都没报告时返回 undefined：无从判断，调用方保持原标记不动。
 */
export function windowVerdict(
  windows: readonly (CommandCodeCredits['fiveHour'])[],
  now: number = Date.now(),
): { exceeded: boolean; resetAt: number } | undefined {
  let reported = false
  let exceeded = false
  let resetAt = 0
  for (const window of windows) {
    if (window === undefined) continue
    reported = true
    if (!window.exceeded) continue
    exceeded = true
    // Same untrusted-magnitude rule as the rejection body's reset: a value
    // beyond the horizon is not a reset this route can act on, and pinning
    // a cooldown to it would keep the account out of rotation for the life
    // of the process (nothing probes a `cooldown`). Dropping it leaves the
    // mark `unknown`, which the next probe pass re-checks.
    if (window.resetAt > 0 && window.resetAt - now <= MAX_TRUSTED_RESET_MS) {
      resetAt = Math.max(resetAt, window.resetAt)
    }
  }
  // No window in the payload at all: nothing can be concluded, so the
  // caller keeps the mark (fail-safe, exactly like a failed probe).
  if (!reported) return undefined
  return { exceeded, resetAt: exceeded ? resetAt : 0 }
}

/**
 * Parse one billing/credits payload into the report's credits section.
 * Returns undefined when the endpoint answered nothing usable.
 */
export function parseCreditLimits(credits: Record<string, unknown> | undefined): CommandCodeCredits | undefined {
  if (credits === undefined) return undefined
  const creditsData = isRecord(credits.credits) ? credits.credits : undefined
  const windowLimits = isRecord(credits.windowLimits) ? credits.windowLimits : undefined
  const fiveHour = windowLimits !== undefined && isRecord(windowLimits.fiveHour) ? windowLimits.fiveHour : undefined
  const weekly = windowLimits !== undefined && isRecord(windowLimits.weekly) ? windowLimits.weekly : undefined
  if (creditsData === undefined && fiveHour === undefined && weekly === undefined) return undefined
  const parsed: CommandCodeCredits = {
    monthlyCredits: numberValue(creditsData?.monthlyCredits) ?? 0,
    purchasedCredits: numberValue(creditsData?.purchasedCredits) ?? 0,
    freeCredits: numberValue(creditsData?.freeCredits) ?? 0,
    // Recorded separately from the scalar: the panel must not report an
    // omitted balance as a consumed one.
    monthlyReported: numberValue(creditsData?.monthlyCredits) !== undefined,
    purchasedReported: numberValue(creditsData?.purchasedCredits) !== undefined,
    freeReported: numberValue(creditsData?.freeCredits) !== undefined,
  }
  // Optional members are only present when reported, never present-but-undefined
  // (`exactOptionalPropertyTypes`), so an absent window cannot be mistaken for a
  // parsed one with zeroed numbers.
  const fiveHourLimit = parseWindowLimit(fiveHour)
  const weeklyLimit = parseWindowLimit(weekly)
  if (fiveHourLimit !== undefined) parsed.fiveHour = fiveHourLimit
  if (weeklyLimit !== undefined) parsed.weekly = weeklyLimit
  return parsed
}

/**
 * Read the account identity and organization scope from whoami. Every billing
 * and usage request must use this same organization, so getUsage reads it first.
 */
export function parseAccountIdentity(whoami: Record<string, unknown> | undefined): {
  account: CommandCodeAccount | undefined
  orgId: string | undefined
} {
  const whoamiData = whoami !== undefined && isRecord(whoami.user) ? whoami.user : undefined
  const orgData = whoami !== undefined && isRecord(whoami.org) ? whoami.org : undefined
  return {
    account: whoamiData === undefined ? undefined : {
      id: stringValue(whoamiData.id) ?? '',
      name: stringValue(whoamiData.name) ?? '',
      userName: stringValue(whoamiData.userName) ?? '',
    },
    orgId: orgData === undefined ? undefined : stringValue(orgData.id),
  }
}

/**
 * Classify a TOTAL failure: when every endpoint failed with one class of
 * error, name the root cause instead of letting the degraded per-endpoint
 * view hide it behind a generic "partial data" note.
 */
export type UsageEndpointFailure =
  | { kind: 'http'; status: number }
  | { kind: 'invalid-response'; status: number }
  | { kind: 'transport' }

export function classifyTotalFailure(
  failures: readonly string[],
  failed: readonly UsageEndpointFailure[],
): UsageBlockReason | undefined {
  // Five endpoints are fetched (whoami, billing/credits, billing/subscriptions,
  // billing-period usage/summary, and today's usage/summary; queries vary, so
  // the classification counts endpoints, not paths).
  if (failures.length !== USAGE_ENDPOINT_COUNT) return undefined
  if (failed.every((item) => item.kind === 'http' && item.status === 401)) {
    return 'invalid-key'
  }
  if (failed.every((item) => item.kind === 'http' && item.status >= 500)) {
    return 'service-unavailable'
  }
  if (failed.every((item) => item.kind === 'invalid-response')) return 'invalid-response'
  if (failed.every((item) => item.kind === 'transport')) return 'network'
  return undefined
}
