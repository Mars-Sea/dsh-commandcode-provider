/** Shared plan-tier presentation facts; safe to inline into the browser bundle. */

export const PLAN_TIER_ORDER = ['go', 'goat', 'pro', 'provider', 'max'] as const

export type PlanTier = (typeof PLAN_TIER_ORDER)[number]

const LABELS = {
  go: 'Go',
  goat: 'GOAT',
  pro: 'Pro',
  provider: 'Provider',
  max: 'Max',
} as const satisfies Record<PlanTier, string>

export const PLAN_LABELS: Readonly<Record<string, string>> = LABELS

export const PLAN_ORDER: Readonly<Record<string, number>> = Object.fromEntries(
  PLAN_TIER_ORDER.map((tier, index) => [tier, index]),
)
