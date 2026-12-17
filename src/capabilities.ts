/** 模型展示、套餐和路由规则。数据由 model-snapshot.ts 维护，保留原导出。 */
import {
  KNOWN_NON_ZDR_MODELS,
  MESSAGES_ONLY_MODELS,
  PINNED_TEMPERATURE_MODELS,
  KNOWN_DEALS,
  KNOWN_PLANS,
  KNOWN_SUBSCRIPTION_PLANS,
  PEAK_HOUR_RANGES,
  KNOWN_PEAK_PRICING,
  KNOWN_IMAGE_MODELS,
} from './model-snapshot.ts'
export {
  KNOWN_EFFORTS,
  KNOWN_IMAGE_MODELS,
  KNOWN_NON_ZDR_MODELS,
  KNOWN_THINKING_MODELS,
  MESSAGES_ONLY_MODELS,
  PINNED_TEMPERATURE_MODELS,
  MODEL_OUTPUT_TOKEN_LIMITS,
  DEFAULT_MESSAGES_MAX_TOKENS,
  KNOWN_PLANS,
  KNOWN_SUBSCRIPTION_PLANS,
  type KnownDeal,
  KNOWN_DEALS,
  KNOWN_PEAK_PRICING,
  PEAK_HOUR_RANGES,
} from './model-snapshot.ts'
import { peakHour } from './cost-facts.ts'
import { PLAN_LABELS, PLAN_ORDER } from './plan-tiers.ts'
export { PLAN_LABELS, PLAN_ORDER } from './plan-tiers.ts'

/**
 * Whether the CLI snapshot lists a ZDR-capable upstream for `modelId`. This is
 * informational, never a reason to omit the header when ZDR is enabled: the
 * provider may add coverage or lack capacity after this snapshot was taken.
 */
export function supportsZeroDataRetention(modelId: string): boolean {
  return !KNOWN_NON_ZDR_MODELS.has(modelId)
}

/** True when the Provider API will only serve `modelId` via `/provider/v1/messages`. */
export function requiresMessagesEndpoint(modelId: string): boolean {
  return MESSAGES_ONLY_MODELS.has(modelId) || modelId.startsWith('claude-')
}

/** True when the model's own endpoint pins `temperature` to 1 (send none). */
export function pinsTemperature(modelId: string): boolean {
  return PINNED_TEMPERATURE_MODELS.has(modelId)
}

/**
 * Whether a model is free (requests cost no credits), per the pricing page's
 * deals (`KNOWN_DEALS` `free: true`). Free models lead the picker regardless
 * of tier — they are usable by every account, so they are the best default
 * candidates.
 */
export function isFreeModel(modelId: string): boolean {
  return KNOWN_DEALS[modelId]?.free === true
}

/**
 * Comparator for the model picker: free models first (zero credit cost, usable
 * by every account), then by plan tier (lowest first), then by model name,
 * then by id as a tiebreak. Models with no known plan sort last.
 */
export function compareByPlan(
  a: { id: string; name: string },
  b: { id: string; name: string },
): number {
  const freeDelta = Number(isFreeModel(b.id)) - Number(isFreeModel(a.id))
  if (freeDelta !== 0) return freeDelta
  const pa = PLAN_ORDER[KNOWN_PLANS[a.id] ?? ''] ?? Number.MAX_SAFE_INTEGER
  const pb = PLAN_ORDER[KNOWN_PLANS[b.id] ?? ''] ?? Number.MAX_SAFE_INTEGER
  if (pa !== pb) return pa - pb
  const nameDiff = a.name.localeCompare(b.name)
  if (nameDiff !== 0) return nameDiff
  return a.id.localeCompare(b.id)
}

/** Plan-id prefixes, longest first — the CLI's prefix-match order. */
const SUBSCRIPTION_PLAN_PREFIXES = Object.keys(KNOWN_SUBSCRIPTION_PLANS).sort((a, b) => b.length - a.length)

/**
 * Resolve a subscription `planId` (e.g. `individual-pro-v1`) to its display
 * name and monthly credit total, mirroring the CLI's `getPlanInfo`:
 * normalize (lowercase, `_` → `-`), then longest-prefix match so
 * `individual-pro-v1` wins over `individual-pro`. Unknown ids return
 * `undefined`.
 */
export function subscriptionPlanInfo(planId: string): { name: string; monthlyCredits: number; tierWeight: number } | undefined {
  const normalized = planId.toLowerCase().replace(/_/g, '-')
  const prefix = SUBSCRIPTION_PLAN_PREFIXES.find((candidate) => normalized.startsWith(candidate))
  return prefix === undefined ? undefined : KNOWN_SUBSCRIPTION_PLANS[prefix]
}

/**
 * The billing facts the picker's plan filter needs, fetched by mirroring the
 * CLI's `createBilling` flow (whoami → orgId, then `/alpha/billing/subscriptions`
 * for the plan id and `/alpha/billing/credits` for the on-demand balances).
 */
export interface CommandCodeBillingAccess {
  /** Account plan tier weight on the {@link PLAN_ORDER} scale; undefined when the plan is unknown. */
  tierWeight: number | undefined
  /**
   * Purchased + free on-demand credit balance. The official access model
   * (`evaluateModelAccess` in the CLI) allows every model when the account
   * holds any on-demand credits — the plan gate only applies at zero balance.
   */
  onDemandCredits: number
}

/**
 * Whether the picker lists `modelId` for an account with the given billing
 * access. Fails open at every uncertainty: no billing data, an unknown plan,
 * a non-finite weight (corrupt billing fact), or a model outside
 * {@link KNOWN_PLANS} all keep the model visible — the server remains the
 * final gate (`403 MODEL_NOT_IN_PLAN`).
 */
export function modelVisibleInPlan(modelId: string, access: CommandCodeBillingAccess | undefined): boolean {
  if (access === undefined) return true
  if (access.onDemandCredits > 0) return true
  if (access.tierWeight === undefined || !Number.isFinite(access.tierWeight)) return true
  const tier = KNOWN_PLANS[modelId]
  if (tier === undefined) return true
  const weight = PLAN_ORDER[tier]
  if (weight === undefined) return true
  return weight <= access.tierWeight
}

/**
 * Whether the picker lists `modelId` for a whole POOL of accounts: true when
 * at least one of them includes it. The picker's plan filter is asked this
 * rather than {@link modelVisibleInPlan} for a single account because the pool
 * — not any one account — is what serves a request: keying the list on
 * whichever account rotation happened to reach made models appear and vanish
 * as accounts rotated, and hid models the user's other accounts could run.
 *
 * An account whose facts are unknown counts as "may include it" (the same
 * fail-open rule `modelVisibleInPlan` applies one level down), and an empty
 * pool is "show everything": hiding a model somebody can run is the one
 * failure this filter must never cause.
 */
export function modelVisibleForAnyAccount(
  modelId: string,
  accounts: readonly (CommandCodeBillingAccess | undefined)[] | undefined,
): boolean {
  if (accounts === undefined || accounts.length === 0) return true
  return accounts.some((access) => modelVisibleInPlan(modelId, access))
}

/**
 * Whether `now` (defaults to `Date.now()`) falls inside a peak-pricing window,
 * ignoring which model is asking. Peak rates apply Monday–Friday (UTC) only,
 * so a weekend timestamp is off-peak even inside {@link PEAK_HOUR_RANGES}.
 *
 * Model-independent on purpose: `peakPricingState()` adds the membership test
 * on top for the picker's label, while the price table selects peak rates from
 * a row's own `peak` block — so a model whose catalog id spelling differs from
 * the one in {@link KNOWN_PEAK_PRICING} still gets the right half of the day.
 */
export function isPeakPricingHour(now: number = Date.now()): boolean {
  return peakHour(now, PEAK_HOUR_RANGES)
}

/**
 * As {@link isPeakPricingHour}, plus the {@link KNOWN_PEAK_PRICING} membership
 * test; `undefined` for models outside the snapshot.
 */
export function peakPricingState(
  modelId: string,
  now: number = Date.now(),
): 'peak' | 'off-peak' | undefined {
  if (!KNOWN_PEAK_PRICING.has(modelId)) return undefined
  return isPeakPricingHour(now) ? 'peak' : 'off-peak'
}

/**
 * Compact label for the current peak/off-peak state: `Peak` (full price) or
 * `Half` (off-peak, half price). These English nouns match the picker's other
 * markers (`Go`, `Image`, `FREE`), and since they appear only on time-of-day
 * priced models they double as a "priced by the hour" signal. Returns undefined
 * for models without time-of-day pricing.
 */
export function peakPricingLabel(
  modelId: string,
  now: number = Date.now(),
): string | undefined {
  const state = peakPricingState(modelId, now)
  if (state === undefined) return undefined
  return state === 'peak' ? 'Peak' : 'Half'
}

/**
 * Official display label for a model's minimum plan, or undefined for models
 * outside the snapshot (e.g. future catalog additions).
 */
export function planLabel(modelId: string): string | undefined {
  const plan = KNOWN_PLANS[modelId]
  return plan === undefined ? undefined : PLAN_LABELS[plan]
}

/**
 * The active deal label for a model, or undefined when the model has no deal
 * or the deal has expired. Expiry is judged against `now` (defaults to
 * `Date.now()`), so a snapshot that has gone stale stops showing its discount
 * the moment the official end date passes — the user never believes a lapsed
 * deal is still live. Permanent deals (no `expiresAt`) never lapse.
 */
export function dealLabel(modelId: string, now: number = Date.now()): string | undefined {
  const deal = KNOWN_DEALS[modelId]
  if (deal === undefined) return undefined
  if (deal.expiresAt !== undefined && now >= Date.parse(deal.expiresAt)) return undefined
  return deal.label
}

/**
 * A model selector badge text: a literal, or translations DSH resolves against
 * the active UI language. DSH requires `en`; the other key is the lowercase
 * locale id (`zh` here, the only shipped language besides English).
 */
export type ProviderModelBadgeText = string | { readonly en: string; readonly zh: string }

/** DSH's badge emphasis. `success` tints the Tag green (benefit or enabled). */
export type ProviderModelBadgeTone = 'neutral' | 'info' | 'success' | 'warning'

/**
 * One selector badge, structurally DSH's `LlmModelBadge` (`@deepseek-ai/dsh-llm`
 * 0.2.1-rc.4+; the installed dev types predate the field, so this module owns
 * the shape instead of importing it).
 */
export interface ProviderModelBadge {
  /** Short label shown beside the model name. */
  readonly text: ProviderModelBadgeText
  /** Emphasis; promo badges use `success` and release markers use `info`. */
  readonly tone: ProviderModelBadgeTone
}

/**
 * Release markers for models whose revision the live catalog does not expose:
 * the routing view still names the row `DeepSeek V4.1 Flash (latest)`.
 *
 * The selector accepts one badge per model and active deals already own that
 * slot. `modelBadge()` therefore lets a live deal win and falls back to this
 * table only when the model has no active promotion. Update the label here
 * when Command Code ships the next revision (it needs a plugin release, since
 * no upstream field carries the build number).
 */
export const KNOWN_RELEASE_BADGES: Readonly<Record<string, ProviderModelBadge>> = {
  // 2026-12-15: Command Code's latest V4.1 Flash is build 1214.
  'deepseek/deepseek-v4.1-flash': { text: '1214', tone: 'info' },
}

/**
 * Chinese/English badge copy for the deal labels the pricing page publishes.
 *
 * Keyed by the DEAL LABEL, because that is what the sync snapshot carries. An
 * unmapped label falls back to its English literal (`dealBadgeText`), so a new
 * upstream label still renders — add a row here when one appears so Chinese
 * users get a translated badge too.
 */
const DEAL_BADGE_TEXT: Readonly<Record<string, ProviderModelBadgeText>> = {
  FREE: { en: 'FREE', zh: '免费' },
  '50% off': { en: '50% off', zh: '5折' },
}

/**
 * Short badge copy for one deal label, resolved through {@link DEAL_BADGE_TEXT}.
 * Exported for the tests that pin the unmapped-label fallback.
 */
export function dealBadgeText(label: string): ProviderModelBadgeText {
  return DEAL_BADGE_TEXT[label] ?? label
}

/**
 * The selector badge for one model: its ACTIVE deal as a short Tag, or —
 * when no deal is live — a maintained release marker such as the `1214`
 * badge on `deepseek/deepseek-v4.1-flash`.
 *
 * DSH's model selector renders `LlmModelInfo.badge` as a Tag — BEFORE the name
 * in the composer trigger, AFTER it in the menu rows — through the host locale,
 * so localized deal text follows the UI language. Expiry uses the same clock as
 * {@link dealLabel}: the same instant that hides the description marker also
 * drops the deal badge and lets the release marker show through. Plan tier,
 * peak state, Image support and context length stay in the model `description`
 * (they are sentences, not labels); this is the badge slot only.
 *
 * The tone is `success` for every promo: a free row and a discounted row are
 * both benefits, and the text already distinguishes them. Release markers use
 * `info`, keeping them distinct from promotions.
 */
export function modelBadge(modelId: string, now: number = Date.now()): ProviderModelBadge | undefined {
  const label = dealLabel(modelId, now)
  if (label !== undefined) return { text: dealBadgeText(label), tone: 'success' }
  return KNOWN_RELEASE_BADGES[modelId]
}

/**
 * Compact human-readable context window, e.g. `1_000_000 -> "1M"`,
 * `256_000 -> "256K"`, `262_144 -> "262K"` (floor to the nearest K).
 * Returns undefined for unknown/absent sizes; values under 1K render raw.
 */
export function formatContext(contextWindow: number | undefined): string | undefined {
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return undefined
  }
  if (contextWindow >= 1_000_000) {
    const m = contextWindow / 1_000_000
    // Round to one decimal only when it adds information: 1_048_576 -> "1M",
    // 1_050_000 -> "1.1M".
    const rounded = Math.round(m * 10) / 10
    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}M`
  }
  if (contextWindow < 1_000) return String(Math.floor(contextWindow))
  return `${Math.floor(contextWindow / 1_000)}K`
}

/**
 * Compact one-line summary for the model picker: plan tier, then any active
 * deal (discount or FREE), then the current peak/off-peak state (`Peak`/`Half`)
 * for time-of-day-priced models, then `Image` for Vision-capable models, then
 * the context window. Text-only models simply omit the Image marker — "Text
 * only" adds nothing the picker needs to show.
 */
export function capabilityDescription(
  modelId: string,
  contextWindow?: number,
  now: number = Date.now(),
): string {
  const parts: string[] = []
  const plan = planLabel(modelId)
  if (plan !== undefined) parts.push(plan)
  const deal = dealLabel(modelId, now)
  if (deal !== undefined) parts.push(deal)
  const peak = peakPricingLabel(modelId, now)
  if (peak !== undefined) parts.push(peak)
  if (KNOWN_IMAGE_MODELS.has(modelId)) parts.push('Image')
  const ctx = formatContext(contextWindow)
  if (ctx !== undefined) parts.push(ctx)
  return parts.join(' · ')
}
