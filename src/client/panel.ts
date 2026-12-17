/**
 * View model for the Command Code plans & quota panel (the sidebar footer card
 * and the dashboard it opens).
 *
 * JSX-free and React-free, mirroring `./settings.ts` / `./usage.ts`: it turns
 * the shared usage snapshot into one presentation tree both components render,
 * and owns the one shared side effect (the throttled auto refresh below). Node
 * tests drive everything here without a DOM.
 *
 * Every displayed string is decided here, as a `PanelKey` plus a `text` record
 * resolved through the injected translator, so the components carry no copy of
 * their own and the panel follows the harness's active language
 * (`./panel-copy.ts` owns both dictionaries and the `panel.commandcode` locale
 * namespace; the slots hand the translator in).
 *
 * @module dsh-commandcode-provider/client/panel
 */

import type { CommandCodeUsageReport } from '../usage-types.ts'
import type { CommandCodeAccountUsage } from '../usage-wire.ts'
import { peakHour } from '../cost-facts.ts'
import type { UsagePageState } from './usage.ts'
import { compactCountTitle, formatCompactCount, formatMoney, formatMoneyExact, formatSuccessRate, formatTokensCompact, formatResetAt, formatUsageBillingPeriod } from '../display-format.ts'
import { PANEL_KEYS, panelTextEN } from './panel-copy.ts'
import type { PanelKey, PanelTranslator } from './panel-copy.ts'

/** One quota window (5-hour or weekly) in display form. */
export interface PanelWindowView {
  /** Row-label key into the view's `text` record. */
  label: PanelKey
  /** `used / cap`, or just `used` when the window is uncapped. */
  value: string
  /** The window reports a cap, so `percent` is meaningful. */
  capped: boolean
  /** Percentage actually consumed (may exceed 100 when over the cap). */
  percent: number
  /** Fill width for the bar, clamped to [0, 100]. */
  barPercent: number
  /** Window is over its cap. */
  exceeded: boolean
  /** Local reset time, empty when the endpoint reported none. */
  resetsAt: string
}

/**
 * Monthly credit state. Consumption is derived the way the official CLI derives
 * it (`getCreditDepletionPct`): the plan's credit total is the LIMIT and the
 * billing endpoint's `credits.monthlyCredits` is the REMAINING balance, so
 * consumption is `limit - remaining`. Purchased and free credits are separate
 * balances that extend what an account can spend, so they are their own tiles.
 */
export interface PanelMonthlyView {
  /**
   * A ratio is meaningful — the plan published a credit total AND the billing
   * endpoint published the balance left of it. When false the view draws no bar:
   * a percentage needs both halves, and inventing either is how a failed billing
   * call becomes a confident "100% used".
   */
  known: boolean
  /** Plan credit total for the period (the limit); a dash when unreported. */
  limit: string
  /** Consumed this period (`limit - remaining`); a dash until both are known. */
  used: string
  /** Credits still available; a dash when the balance was not reported. */
  remaining: string
  /** Purchased top-up balance. */
  purchased: string
  /** Promotional balance. */
  free: string
  /** Consumption as a percentage of the limit; 0 when there is no ratio. */
  percent: number
  /** Fill width for the bar, clamped to [0, 100]. */
  barPercent: number
  /** The plan's credits are used up. */
  exhausted: boolean
  /** Billing period end, local date; empty when unreported. */
  periodEnds: string
}

/** One compact bar in the sidebar footer card. */
export interface PanelFooterBar {
  /** Row label key (short forms: `Monthly`, `5-hour`, `Weekly`). */
  label: PanelKey
  /** Printed right-hand percentage, e.g. `32%`; empty when there is no ratio. */
  percent: string
  /** Fill width, clamped to [0, 100]. */
  barPercent: number
  /** Render in the warning colour. */
  warn: boolean
  /**
   * What is LEFT of this window's limit, e.g. `$4.68`. RENDERED, not just a
   * tooltip: the card opens on questions about how much is left, so this is
   * the figure the row leads with.
   */
  remaining: string
  /**
   * This window's own spend against its limit, e.g. `$1.32 / $6.00`. RENDERED
   * beside `remaining` (inline in the full-width row, on its own line in the
   * two-column grid): the card exists to show these figures, and the
   * magnitudes are small dollar amounts.
   */
  detail: string
  /**
   * The limit alone, e.g. `$6.00`: the one half of `detail` the card never
   * draws, so the tooltip can state the denominator without re-parsing a
   * formatted string. Empty when there is no ratio.
   */
  limit: string
}

/** One usage tile. */
export interface PanelStatView {
  label: PanelKey
  value: string
  /** Secondary line, empty when there is none. */
  sub: string
  /** 精确值悬停提示；只在紧凑显示确实丢掉信息时才有，否则省略。 */
  title?: string | undefined
}

/** One pool account's report, ready to render. */
export interface PanelAccountView {
  id: string
  label: string
  /** The account's display name (user name, else account name); empty when unreported. */
  owner: string
  /** Subscription display name; empty when unreported. */
  planName: string
  /** Subscription status when it is not a plain `active`; empty otherwise. */
  planStatus: string
  /** Rotation/credential state ('invalidKey' / 'coolingDown'); undefined when plain. */
  mark: PanelKey | undefined
  /** Known cooldown end, appended to the cooling-down badge; empty otherwise. */
  cooldownUntil: string
  /** No credential resolved for this slot. */
  unconfigured: boolean
  /** Billing period end, empty when unreported. */
  periodEnds: string
  /** Whether the account currently serves requests. */
  active: boolean
  /** Monthly credit state; undefined when neither endpoint reported it. */
  monthly: PanelMonthlyView | undefined
  windows: PanelWindowView[]
  /** Official today-so-far stats; empty when unavailable or unconfirmed. */
  todayStats: PanelStatView[]
  /** Official today-so-far period caption; empty when `todayStats` is empty. */
  todayPeriod: string
  stats: PanelStatView[]
  /** 官方统计周期；与订阅未对齐时显示未知，不能用账期截止日单独推断。 */
  usagePeriod: string
}

/** What actually went wrong, once — for the alert box. */
export interface PanelFailureView {
  title: PanelKey
  /** The actionable line under the title. */
  hint: PanelKey
  /** The underlying transport message, shown small; empty when there is none. */
  detail: string
}

/** One label/value line in the footer card's hover panel. */
export interface PanelFootRow {
  /** Row label key (`Monthly`, `Today`, …). */
  label: PanelKey
  /** The same label already localized, for the rendered panel. */
  labelText: string
  /** Figures, right-aligned; already formatted. */
  value: string
  /** Render the value in the warning colour (an exhausted window). */
  warn: boolean
}

/** The whole panel, in render order. */
export interface PanelView {
  /** Every localized string this view references, by key. */
  text: Partial<Record<PanelKey, string>>
  /** Footer-card plan text (`Go`, `Pro`, …), or a state word. */
  planName: string
  /** Footer-card rotation/credential state line; empty when nothing to say. */
  status: string
  /**
   * Capped windows in sidebar order: 5-hour, weekly and monthly when both
   * the plan's monthly total and the remaining balance are known.
   */
  footerBars: PanelFooterBar[]
  /**
   * This period's spend in dollars; empty when the usage endpoint reported
   * nothing. Neither the card nor its hover panel draws it as a row — a
   * billing-period total listed under the monthly remainder reads like one more
   * limit — so it rides the accessible name only.
   */
  cost: string
  /**
   * Monthly credits still available (`$35.39`) — the hero's LEADING figure.
   * The card exists to answer "how much is left", so the period balance leads
   * and today's spend follows it. Empty when the account carries no billing
   * data at all, which keeps an unconfigured card free of a hero row.
   */
  remaining: string
  /**
   * `remaining` is a reported balance rather than the {@link UNREPORTED} dash.
   * The card prints the dash muted instead of dressing a missing figure up as
   * a number.
   */
  remainingReported: boolean
  /** Today's spend plus tokens for the hover row (`$0.26 · 3.4M tok`); empty when unavailable. */
  todaySummary: string
  /** Today's short dollar spend (`$0.26`), the hero's trailing figure; empty when unavailable. */
  todayCost: string
  /**
   * The footer card's accessible name: the visible title plus every window's
   * figures in one line, so a screen reader states the whole card.
   */
  footTitle: string
  /**
   * The same figures as ROWS for the visible hover panel. A native `title`
   * wraps one long string over two paragraphs of text; these rows give each
   * window its own line with the label on the left and the figures right-
   * aligned, which is what makes the figures scannable.
   */
  footRows: PanelFootRow[]
  /** Every account, in rotation order (empty when there is nothing to show). */
  accounts: PanelAccountView[]
  /** Id of the account the panel opens on (the serving one), if any. */
  selectedId: string | undefined
  /** That account's view, for the footer card; undefined with no accounts. */
  selected: PanelAccountView | undefined
  /** A fetch is in flight and no data has landed for this paint. */
  loading: boolean
  /** No credential is configured at all. */
  noKey: boolean
  /** Report-level failure box; undefined when the report is usable. */
  failure: PanelFailureView | undefined
  /** A fetch failed while data is still on screen. */
  staleError: string | undefined
  /** Endpoint-level partial failure note; undefined when every endpoint answered. */
  partial: PanelKey | undefined
  /** Freshness line, empty when nothing has been fetched. */
  updatedAt: string
}

/** Inputs {@link buildPanelView} needs beyond the usage snapshot. */
export interface PanelViewInput {
  usage: UsagePageState
  /** Whether any account holds a credential (the settings controller's fact). */
  apiKeyConfigured: boolean
  /**
   * Locale translator for every label the view composes. The panel slots bind
   * their `t` seat to the `panel.commandcode` namespace and pass it here; an
   * omitted one falls back to English (the tests' default, and the defensive
   * path when no locale face is installed).
   */
  t?: PanelTranslator
}

/** A quota window's state as the wire carries it. */
interface WindowInput {
  used: number
  cap: number
  exceeded: boolean
  resetAt: number
}

/** `$1.23`, and `$0.0123` only when the amount is too small for cents to show it. */
function money(value: number): string {
  if (value === 0) return formatMoney(0)
  return Math.abs(value) < 0.01 ? formatMoneyExact(value) : formatMoney(value)
}

/**
 * What a figure shows when the endpoint that carries it did not report one. A
 * dash, never a zero: the panel exists to state what the account has spent, so
 * "we were not told" has to look different from "nothing".
 */
const UNREPORTED = '—'

/** Local reset time; empty when the endpoint reported none. */
function resetText(ms: number): string {
  return formatResetAt(ms)
}

/** Local short date; empty when unset. */
function dateText(ms: number): string {
  if (ms <= 0) return ''
  return new Date(ms).toLocaleDateString()
}

/** Local time-of-day; empty when unset. */
function timeText(ms: number): string {
  if (ms <= 0) return ''
  return new Date(ms).toLocaleTimeString()
}

/**
 * Consumption as a percentage, NOT clamped at 100 — an over-quota window
 * reports its real overshoot (150%), which is what the printed figure should
 * say. Bar widths clamp separately via {@link barPercent}.
 */
function rawPercent(used: number, cap: number): number {
  if (cap <= 0) return 0
  return Math.round((used / cap) * 100)
}

/** A percentage usable as a CSS width, clamped into [0, 100]. */
function barPercent(percent: number): number {
  return Math.min(100, Math.max(0, percent))
}

/** Build one quota-window view. */
function windowView(label: PanelKey, limit: WindowInput): PanelWindowView {
  const percent = rawPercent(limit.used, limit.cap)
  const capped = limit.cap > 0
  return {
    label,
    // Spend only: an uncapped window has no denominator, so its row pairs this
    // figure with the "unlimited" label instead of a `used / cap` it lacks.
    value: capped ? `${money(limit.used)} / ${money(limit.cap)}` : money(limit.used),
    capped,
    percent,
    barPercent: barPercent(percent),
    exceeded: limit.exceeded,
    resetsAt: resetText(limit.resetAt),
  }
}

/**
 * Build the monthly credit view from the two endpoints that carry it.
 *
 * The limit is the PLAN's credit total, not the billing endpoint's
 * `monthlyCredits` (that field is a remaining balance — see
 * {@link PanelMonthlyView}), so a plan that publishes no total still shows its
 * balances, just without a ratio.
 *
 * The trap this guards: a MISSING balance is not a consumed one. The billing
 * endpoint is one of four the report fetches in parallel, so it fails on its
 * own while the plan still arrives, and reading the absent balance as 0 turns
 * that partial failure into `limit - 0 = limit` — a confident "100% used" for
 * an account that may have spent nothing. The official CLI draws no meter unless
 * the credits payload is present at all (`hasCreditsInfo`); every derived figure
 * here stays a placeholder until the balance reported.
 */
function monthlyView(report: CommandCodeUsageReport): PanelMonthlyView | undefined {
  const credits = report.credits
  const plan = report.plan
  if (credits === undefined && plan === undefined) return undefined

  const limitValue = plan?.monthlyCredits ?? null
  // Only an EXPLICIT `false` means the balance was omitted. An unset flag comes
  // from a Host half older than the field, which always sent a real number.
  const remainingReported = credits !== undefined && credits.monthlyReported !== false
  const remaining = remainingReported ? Math.max(0, credits.monthlyCredits) : 0
  // A ratio needs BOTH halves: the plan's total and the balance left of it.
  const known = limitValue !== null && limitValue > 0 && remainingReported
  const used = known ? Math.max(0, limitValue - remaining) : 0
  const percent = known ? rawPercent(used, limitValue) : 0

  return {
    known,
    limit: limitValue !== null ? money(limitValue) : UNREPORTED,
    used: known ? money(used) : UNREPORTED,
    remaining: remainingReported ? money(remaining) : UNREPORTED,
    purchased: credits !== undefined && credits.purchasedReported !== false ? money(Math.max(0, credits.purchasedCredits)) : UNREPORTED,
    free: credits !== undefined && credits.freeReported !== false ? money(Math.max(0, credits.freeCredits)) : UNREPORTED,
    percent,
    barPercent: barPercent(percent),
    exhausted: known && remaining <= 0,
    periodEnds: dateText(plan?.currentPeriodEnd ?? 0),
  }
}

/** Build one account's view. */
function buildUsageStats(
  usage: NonNullable<CommandCodeUsageReport['usage']>,
  t: PanelTranslator,
): PanelStatView[] {
  return [
    {
      label: 'requests',
      // 与设置页同一套紧凑规则：这里是同一份用量的另一个展示面，
      // 两边必须给出同一个数字的同一个写法。
      value: formatCompactCount(usage.totalCount),
      sub: `${formatCompactCount(usage.completedCount)} ${t('completed')} / ${formatCompactCount(usage.failedCount)} ${t('failed')}`,
      title: compactCountTitle([
        [t('requests'), usage.totalCount],
        [t('completed'), usage.completedCount],
        [t('failed'), usage.failedCount],
      ] as const),
    },
    { label: 'successRate', value: `${formatSuccessRate(usage.successRate)}%`, sub: '' },
    {
      label: 'spend',
      value: formatMoneyExact(usage.totalCost),
      sub: `${formatMoney(usage.totalCredits)} credits`,
    },
    {
      label: 'tokens',
      value: formatTokensCompact(usage.totalTokensIn + usage.totalTokensOut),
      sub: `${formatTokensCompact(usage.totalTokensIn)} ${t('tokensIn')} / ${formatTokensCompact(usage.totalTokensOut)} ${t('tokensOut')}`,
    },
  ]
}

/** Local month/day + hour/minute for today's confirmed `periodStart`, or empty when absent. */
function todayStartText(ms: number | undefined): string {
  if (ms === undefined || ms <= 0 || !Number.isFinite(ms)) return ''
  return new Date(ms).toLocaleString(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function accountView(entry: CommandCodeAccountUsage, t: PanelTranslator): PanelAccountView {
  const { report } = entry
  const account = report.account
  const plan = report.plan
  const credits = report.credits
  const usage = report.usage
  const todayUsage = report.todayUsage
  const usageRange = formatUsageBillingPeriod(usage?.periodStart, plan?.currentPeriodStart, plan?.currentPeriodEnd)

  const stats: PanelStatView[] = usage !== undefined ? buildUsageStats(usage, t) : []
  const todayStats: PanelStatView[] = todayUsage !== undefined ? buildUsageStats(todayUsage, t) : []
  const todayStart = todayStartText(todayUsage?.periodStart)
  const todayPeriod = todayUsage === undefined ? '' : todayStart !== ''
    ? `${t('todayUsagePeriod')} · ${todayStart} –`
    : t('todayUsagePeriod')

  const windows: PanelWindowView[] = []
  // One row per window the endpoint actually REPORTED: an unlimited plan
  // reports none, and drawing two zero-cap rows would invent a limit it does not
  // have. A window reporting `cap === 0` is uncapped spend and does get a row.
  if (credits?.fiveHour !== undefined) windows.push(windowView('fiveHour', credits.fiveHour))
  if (credits?.weekly !== undefined) windows.push(windowView('weekly', credits.weekly))

  // Rotation/credential state: the serving account first, then the two marks
  // the pool can carry, then a cooldown whose end time is known.
  let mark: PanelKey | undefined
  if (entry.active) mark = 'active'
  else if (entry.mark === 'invalid-credential') mark = 'invalidKey'
  else if (entry.cooldownUntil > 0 || entry.mark === 'rate-limit') mark = 'coolingDown'

  return {
    id: entry.id,
    label: entry.label,
    owner: account === undefined ? '' : account.userName || account.name,
    planName: plan?.name ?? '',
    planStatus: plan !== undefined && plan.status !== '' && plan.status !== 'active' ? plan.status : '',
    mark,
    cooldownUntil: entry.cooldownUntil > 0 ? resetText(entry.cooldownUntil) : '',
    unconfigured: !entry.configured,
    periodEnds: dateText(plan?.currentPeriodEnd ?? 0),
    active: entry.active,
    monthly: monthlyView(report),
    windows,
    todayStats,
    todayPeriod,
    stats,
    usagePeriod: usage === undefined ? '' : usageRange
      ? `${t('usageBillingPeriod')} ${usageRange}`
      : t('usagePeriodUnknown'),
  }
}

/** The report-level failure box, or undefined when the report is usable. */
function failureView(state: UsagePageState): PanelFailureView | undefined {
  const blockedEntry = state.report?.accounts.find((entry) => entry.report.blocked !== undefined)
  const blocked = blockedEntry?.report.blocked
  // Preserve each endpoint's status or transport error beside the summary.
  const detail = (blockedEntry?.report.failures ?? []).join(' · ')
  if (blocked === 'invalid-key') {
    return { title: 'errorInvalidKey', hint: 'errorInvalidKeyHint', detail }
  }
  if (blocked === 'service-unavailable') {
    return { title: 'errorServiceUnavailable', hint: 'errorServiceUnavailableHint', detail }
  }
  if (blocked === 'network') {
    return { title: 'errorNetwork', hint: 'errorNetworkHint', detail }
  }
  if (blocked === 'invalid-response') {
    return { title: 'errorInvalidResponse', hint: 'errorInvalidResponseHint', detail }
  }
  // A transport-level failure (unmounted Remote, offline browser) arrives as
  // the controller's own error rather than as a blocked report.
  if (state.status === 'error' && state.report === undefined) {
    return { title: 'errorGeneric', hint: 'errorGeneric', detail: state.error ?? '' }
  }
  return undefined
}

/**
 * Every panel string, resolved once per projection through the translator. One
 * object with all keys (rather than per-field lookups in the components) keeps
 * the copy table and the render sites in lockstep: a key cannot be read from
 * `text` unless {@link PANEL_KEYS} declares it.
 */
function panelStrings(t: PanelTranslator): Record<PanelKey, string> {
  const out = {} as Record<PanelKey, string>
  for (const key of PANEL_KEYS) out[key] = t(key)
  return out
}

/**
 * Project the shared usage snapshot into the panel's render tree.
 *
 * Deduplication matches the settings card: hand-edited settings can name one
 * credential twice.
 */
export function buildPanelView(input: PanelViewInput): PanelView {
  const { usage } = input
  const t = input.t ?? panelTextEN
  const seen = new Set<string>()
  const entries = (usage.report?.accounts ?? []).filter((entry) => {
    if (seen.has(entry.id)) return false
    seen.add(entry.id)
    return true
  })
  const accounts = entries.map((entry) => accountView(entry, t))
  const selectedEntry = entries.find((entry) => entry.active) ?? entries[0]
  const selectedView = accounts.find((view) => view.id === selectedEntry?.id)

  // The footer card stacks BOTH quota windows — the two limits an account
  // actually runs into — 5-hour first (the tighter and nearer one), then
  // weekly. `barPercent` clamps the fill; the printed percentage keeps the true
  // consumption, so an over-cap window still reads 150%.
  const footerBars: PanelFooterBar[] = []
  const windowBars: Array<[PanelKey, WindowInput | undefined]> = [
    ['fiveHourShort', selectedEntry?.report.credits?.fiveHour],
    ['weeklyShort', selectedEntry?.report.credits?.weekly],
  ]
  for (const [label, window] of windowBars) {
    if (window === undefined || window.cap <= 0) continue
    const percent = rawPercent(window.used, window.cap)
    footerBars.push({
      label,
      percent: `${percent}%`,
      barPercent: barPercent(percent),
      warn: window.exceeded,
      // Clamped at zero: a window past its cap has nothing left, and a
      // negative "remaining" reads as a refund rather than an overrun.
      remaining: money(Math.max(0, window.cap - window.used)),
      detail: `${money(window.used)} / ${money(window.cap)}`,
      limit: money(window.cap),
    })
  }
  const monthly = selectedView?.monthly
  if (monthly?.known) {
    footerBars.push({
      label: 'monthly',
      percent: `${monthly.percent}%`,
      barPercent: monthly.barPercent,
      warn: monthly.exhausted,
      remaining: monthly.remaining,
      detail: `${monthly.used} / ${monthly.limit}`,
      limit: monthly.limit,
    })
  }

  // The period total: the one figure that never becomes a row (see below).
  const totalCost = selectedEntry?.report.usage?.totalCost
  const cost = totalCost === undefined ? '' : money(totalCost)
  const todayUsage = selectedEntry?.report.todayUsage
  const todayCost = todayUsage === undefined ? '' : money(todayUsage.totalCost)
  const todayTokenCount = todayUsage === undefined
    ? ''
    : formatTokensCompact(todayUsage.totalTokensIn + todayUsage.totalTokensOut)
  const todayTokens = todayTokenCount === '' ? '' : `${todayTokenCount} tok`
  // Tokens left the card for the hover panel, so this row is the only place
  // they are printed: it has to carry the unit, and a day with no recorded
  // tokens must not leave a dangling " · " behind.
  const todaySummary = todayUsage === undefined
    ? ''
    : todayTokens === ''
      ? todayCost
      : `${todayCost} · ${todayTokens}`

  let status = ''
  if (entries.length > 0 && !entries.some(entry => entry.configured)) status = t('unconfigured')
  else if (selectedView?.mark !== undefined && selectedView.mark !== 'active') status = t(selectedView.mark)
  else if (selectedEntry === undefined) status = t('unavailable')

  const planName = selectedView !== undefined && selectedView.planName !== '' ? selectedView.planName : t('nav')
  // `planName` falls back to the panel name, so it is only a second part when it
  // actually names a plan — otherwise the title would read `Command Code ·
  // Command Code`.
  const titleParts = planName === t('nav') ? [planName] : [t('nav'), planName]
  // ONE figure per row: what is LEFT, and nothing else. The card itself draws
  // the bar (the share consumed) and the percentage, so a denominator here only
  // repeats a number already on screen and buries the answer the panel exists
  // to give — how much is left. A window with no ratio falls back to its
  // percentage, the only figure it has.
  const footRows: PanelFootRow[] = []
  for (const bar of footerBars) {
    const left = bar.remaining === '' ? bar.percent : bar.remaining
    titleParts.push(`${t(bar.label)} ${left}`)
    footRows.push({ label: bar.label, labelText: t(bar.label), value: left, warn: bar.warn })
  }
  // The hero leads with the balance, so the name must state it too — unless the
  // monthly bar above already carries that same figure (`monthlyCredits` is
  // both), which would read it out twice.
  const remaining = monthly?.remaining ?? ''
  const remainingReported = remaining !== '' && remaining !== UNREPORTED
  if (remainingReported && monthly?.known !== true) {
    titleParts.push(`${t('remainingSpend')} ${remaining}`)
  }
  if (todaySummary !== '') {
    // Spend only: the tokens ride the hover rows the card is described by.
    titleParts.push(`${t('todaySpend')} ${todayCost}`)
    footRows.push({ label: 'today', labelText: t('todaySpend'), value: todaySummary, warn: false })
  }
  // Spend is the one figure neither the card nor its hover panel draws: a
  // billing-period total listed under the monthly remainder reads like one
  // more limit, so it rides the accessible name only.
  if (cost !== '') {
    titleParts.push(`${t('spend')} ${cost}`)
  }

  return {
    text: panelStrings(t),
    planName,
    status,
    footerBars,
    cost,
    remaining,
    remainingReported,
    todaySummary,
    todayCost,
    footTitle: titleParts.join(' · '),
    footRows,
    accounts,
    selectedId: selectedEntry?.id,
    selected: selectedView,
    loading: usage.status === 'loading' && usage.report === undefined,
    noKey: entries.length > 0 && !entries.some(entry => entry.configured),
    failure: failureView(usage),
    staleError: usage.status === 'error' && usage.report !== undefined ? usage.error ?? '' : undefined,
    partial: (usage.report?.accounts.some((entry) => entry.report.failures.length > 0 && entry.report.blocked === undefined) ?? false)
      ? 'partial'
      : undefined,
    updatedAt: timeText(usage.fetchedAt ?? 0),
  }
}

const HOUR_MS = 60 * 60 * 1000
const WEEK_HOURS = 7 * 24

/** Progress through the current pricing interval and its next switch. */
export function footerPricingPeriod(windows: ReadonlyArray<readonly [number, number]>, now: number) {
  if (windows.length === 0 || !Number.isFinite(now)) return undefined
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS
  const peak = peakHour(now, windows)
  let switchesAt = hour + HOUR_MS
  while (switchesAt <= hour + WEEK_HOURS * HOUR_MS && peakHour(switchesAt, windows) === peak) {
    switchesAt += HOUR_MS
  }
  if (switchesAt > hour + WEEK_HOURS * HOUR_MS) return undefined

  let start = hour
  while (peakHour(start - 1, windows) === peak) start -= HOUR_MS
  return {
    peak,
    switchesAt,
    minutesLeft: Math.ceil((switchesAt - now) / 60_000),
    elapsedPercent: 100 * ((now - start) / (switchesAt - start)),
  }
}

// --- Auto refresh (one shared loop, started by whichever surface mounts first)

/**
 * How often the panel re-reads the report while a surface is mounted. The quota
 * windows move slowly and one report costs five upstream calls, so this is a
 * background freshness tick, not a live meter.
 */
export const PANEL_AUTO_REFRESH_MS = 120_000

/** The narrow face of `CommandCodeUsageController` this module drives. */
export interface RefreshSource {
  state(): UsagePageState
  /** `auto` marks a refresh nobody asked for; see `CommandCodeUsageController.refresh`. */
  refresh(options?: { auto?: boolean }): Promise<void>
}

/** Timer seam: injectable so tests never wait on real time. */
export interface AutoRefreshTimer {
  set(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

/** The default timer (the client bundle runs in a browser; node tests inject one). */
const REAL_TIMER: AutoRefreshTimer = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * Whether a tick should bother the Host.
 *
 * A background tab keeps its React tree mounted, so without this the loop goes
 * on fetching a four-call report every {@link PANEL_AUTO_REFRESH_MS} for a page
 * nobody is looking at. The seam is injectable so node tests can drive it; the
 * default asks the browser, and a non-browser (or a browser without
 * `document`) is treated as always visible rather than never refreshing.
 */
export interface AutoRefreshVisibility {
  isVisible(): boolean
  /** Notified when visibility changes; returns the unsubscribe. */
  subscribe?(onChange: () => void): () => void
}

const DOCUMENT_VISIBILITY: AutoRefreshVisibility = {
  isVisible: () => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'),
  subscribe: (onChange) => {
    if (typeof document === 'undefined') return () => undefined
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  },
}

/** Live mount count of {@link startPanelAutoRefresh}. */
let references = 0
/** Owner ticket of the running loop, if any. */
let activeTicket: number | undefined
/** Ticket handed to the next starter. */
let ticketSeq = 0
/** Pending timer handle of the running loop. */
let handle: unknown
/**
 * Unsubscribe of the visibility listener owned by the RUNNING loop.
 *
 * Module-level on purpose: only the surface that started the loop receives the
 * subscribe handle, but that surface is not necessarily the last to unmount.
 * Keeping the handle on the same layer as `activeTicket`/`handle` lets any
 * teardown order release it; a function-local handle leaked the listener
 * whenever the starter unmounted first.
 */
let visibilityUnsubscribe: (() => void) | undefined

/**
 * Start the shared auto refresh. One fetch when the surface appears (the sidebar
 * row is the point of the panel — it must be current, not wait for a click), then
 * a tick every {@link PANEL_AUTO_REFRESH_MS} while a surface stays mounted.
 *
 * Reference-counted: the sidebar entry and the dashboard can be mounted at once,
 * so only the first start fetches and only the last stop halts the loop. Every
 * tick goes through `usage.refresh()`, which collapses a concurrent fetch onto
 * the in-flight one. Returns the disposer that drops this surface's reference.
 *
 * A hidden document is still mounted, so its ticks are SKIPPED: a background
 * tab must not keep paying for a four-call report nobody reads. The tick is
 * rescheduled either way, so the loop survives, and becoming visible again
 * fetches at once — the data on screen is by then older than a tick would have
 * left it. The first paint still fetches unconditionally: it is the moment the
 * row appears, and there is nothing to show without it.
 *
 * @param usage - the shared usage controller.
 * @param isConfigured - whether a credential exists right now (re-read per tick).
 * @param timer - timer seam for tests.
 * @param visibility - visibility seam; see {@link AutoRefreshVisibility}.
 */
export function startPanelAutoRefresh(
  usage: RefreshSource,
  isConfigured: () => boolean,
  timer: AutoRefreshTimer = REAL_TIMER,
  visibility: AutoRefreshVisibility = DOCUMENT_VISIBILITY,
): () => void {
  references += 1
  const ticket = ++ticketSeq
  const fetch = (): void => {
    if (isConfigured()) void usage.refresh({ auto: true })
  }
  const tick = (): void => {
    if (activeTicket !== ticket) return
    // `auto`: nobody clicked anything, so a result fetched a moment ago (by the
    // settings page's card, or by the tick that just ran) is the same answer.
    if (visibility.isVisible()) fetch()
    handle = timer.set(tick, PANEL_AUTO_REFRESH_MS)
  }

  if (activeTicket === undefined) {
    activeTicket = ticket
    handle = timer.set(tick, PANEL_AUTO_REFRESH_MS)
    // First paint: refresh immediately so the row is never blank on arrival.
    // `auto` for the same reason: the account card is very likely mounting in
    // the same tick and asking the identical question.
    fetch()
    // Coming back into view is the one moment the visible data is KNOWN to be
    // stale, so it is also the one moment worth fetching outside the tick.
    visibilityUnsubscribe = visibility.subscribe?.(() => {
      if (activeTicket !== ticket || !visibility.isVisible()) return
      fetch()
    })
  }

  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    references -= 1
    // Still mounted elsewhere: drop this reference only. The check is the
    // REFCOUNT, not this surface's ticket — the surface that started the loop
    // is not necessarily the last to unmount.
    if (references > 0) return
    activeTicket = undefined
    // The handle lives on the module layer, so this teardown releases it no
    // matter which surface started the loop.
    visibilityUnsubscribe?.()
    visibilityUnsubscribe = undefined
    if (handle !== undefined) {
      timer.clear(handle)
      handle = undefined
    }
  }
}

/**
 * Drop every live reference and halt the loop without a timer.
 *
 * Exported for tests only: the loop's state is module-level on purpose (two
 * surfaces, one upstream poll). Production code releases through the disposer
 * {@link startPanelAutoRefresh} returns.
 */
export function resetPanelAutoRefresh(): void {
  references = 0
  activeTicket = undefined
  visibilityUnsubscribe?.()
  visibilityUnsubscribe = undefined
  handle = undefined
}
