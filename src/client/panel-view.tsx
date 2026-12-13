/**
 * React components for the Command Code plans & quota panel: the sidebar footer
 * card and the dashboard it opens in the center column.
 *
 * Both render one {@link PanelView} projected by `./panel.ts` — no fact is
 * derived here. Strings arrive already localized in `view.text`: the slots
 * declare the `panel.commandcode` locale namespace, so the renderer hands this
 * component a `t` seat that is passed into `buildPanelView`, and a language
 * switch mints a new `t` identity, which re-renders both surfaces.
 *
 * The footer card is the panel's home — the shell renders it in the foot area
 * directly above the Settings seat, and unlike a `sidebar.panellist` row (whose
 * chrome and label the SHELL owns) this entry owns its whole surface and
 * therefore calls `open()` itself. Styles ride the stylesheet
 * `./panel-styles.ts` returns; classes are `ccp-` prefixed.
 *
 * @module dsh-commandcode-provider/client/panel-view
 */

import { Component, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { SnapshotStore } from './snapshot-store.ts'
import type { UsagePageState } from './usage.ts'
import type { SettingsPageState } from './settings.ts'
import { buildPanelView, footerPricingPeriod } from './panel.ts'
import type { PanelAccountView, PanelFootRow, PanelView, PanelWindowView } from './panel.ts'
import { panelTextEN } from './panel-copy.ts'
import type { PanelKey } from './panel-copy.ts'
import { ServiceStatusPill } from './service-status-pill.tsx'
import type { ServiceProbeMethod } from './use-service-status.ts'
// SlotMap merge for `main` / `sidebar.footer.action` (load-bearing: the slots
// this file's components register into are typed only by that augmentation).
import './panel-slots.ts'
import { AnalyticsView } from './analytics-view.tsx'
import type { AnalyticsState } from './analytics.ts'
import type { AnalyticsQuery } from '../analytics-wire.ts'
import type { CommandCodePriceTable } from '../usage-wire.ts'
import type { SessionCostPricesState } from './prices.ts'

/**
 * Owner share of the sidebar-foot action hole: the shell renders the foot area
 * and hands each action only the column fold state. There is no button chrome
 * and no `label` seat — the entry is the whole surface.
 */
export interface SidebarFooterActionOwnerProps {
  /** Whether the sidebar renders wide content (false = 56px rail). */
  wide: boolean
}

/**
 * The injected face both panel slots carry. Bound by the client entry so the
 * components stay unaware of the settings controller, the login controller, the
 * layout service and the module-level auto-refresh loop.
 *
 * NOTE the split from {@link PanelComponentProps}: this is what the
 * registration's `inject` factory RETURNS, and the renderer does not hand it to
 * the component verbatim — `bindInjectSources` destructures the `hooks`
 * compartment OUT and re-exposes each member as a `use<Name>` prop
 * (`commandCodeUsage` → `useCommandCodeUsage`). A component that reads
 * `props.hooks.*` finds `undefined` at runtime and crashes on render, which the
 * slot renderer contains by ABDICATING the entry, so the surface vanishes with
 * no visible error.
 */
export interface PanelInjected {
  hooks: {
    commandCodeUsage: SnapshotStore<UsagePageState>
    commandCodeSettings: SnapshotStore<SettingsPageState>
    commandCodePrices: SnapshotStore<SessionCostPricesState>
    commandCodeAnalytics?: SnapshotStore<AnalyticsState>
    commandCodePanelMode?: SnapshotStore<'quota' | 'analysis'>
  }
  /** Live Host probe of the configured API base, for the header status pill. */
  probeService?: ServiceProbeMethod
  /** Fetch the report now (the dashboard's Refresh action). */
  refresh(): void
  /**
   * Leave the dashboard and show the Conversation again
   * (`ctx.layout.selectPanel(null)`; the current Session is untouched).
   */
  close(): void
  /** Start the shared background poll for this mount; returns its disposer. */
  startAutoRefresh(): () => void
  /** Select this panel in the center column (`ctx.layout.selectPanel`). */
  open(): void
  refreshAnalytics?(query?: AnalyticsQuery): void
  selectPanelMode?(mode: 'quota' | 'analysis'): void
}

/**
 * The props a panel component actually receives: the bound `useX` seats (what
 * {@link PanelInjected}'s `hooks` compartment becomes), the pass-through
 * actions, and no raw `hooks` key.
 *
 * `buildPanelView` is cheap (one pass over the account list) and recomputing it
 * per notification is what keeps a store update from ever rendering a stale
 * quota, so the selector is deliberately the whole snapshot.
 */
export interface PanelComponentProps {
  useCommandCodeAnalytics?<T>(selector: (state: AnalyticsState) => T): T
  useCommandCodePanelMode?<T>(selector: (state: 'quota' | 'analysis') => T): T
  refreshAnalytics?(query?: AnalyticsQuery): void
  selectPanelMode?(mode: 'quota' | 'analysis'): void
  useCommandCodeUsage<T>(selector: (state: UsagePageState) => T): T
  useCommandCodeSettings<T>(selector: (state: SettingsPageState) => T): T
  /** Live Host probe injected for the header status pill (older Hosts omit it). */
  probeService?: ServiceProbeMethod
  /**
   * Locale seat for the `panel.commandcode` namespace, bound by the
   * registration's own `locale` declaration. Optional so a missing locale face
   * degrades to English instead of crashing the surface.
   */
  t?: Translate<PanelKey>
  refresh(): void
  close(): void
  startAutoRefresh(): () => void
  open(): void
}

/** Props of the sidebar footer card: the panel face plus the shell's fold state. */
export interface CommandCodeFooterEntryProps extends PanelComponentProps, SidebarFooterActionOwnerProps {
  useCommandCodePrices<T>(selector: (state: SessionCostPricesState) => T): T
}

/** The panel's view, recomputed from both seats on every notification. */
function usePanelView(props: PanelComponentProps): PanelView {
  const usage = props.useCommandCodeUsage((state) => state)
  const settings = props.useCommandCodeSettings((state) => state)
  return buildPanelView({
    usage,
    apiKeyConfigured: settings.anyAccountConfigured,
    t: props.t ?? panelTextEN,
  })
}

/**
 * The quota ring. One glyph serves the rail button, the footer card's top row
 * and the dashboard header: a faint track plus an arc whose sweep is the
 * consumption, drawn from 12 o'clock. Circumference 2πr = 45.55 at r = 7.25.
 */
function Ring({ percent, warn, caution = false, dashed = false, size }: {
  percent: number
  warn: boolean
  caution?: boolean
  dashed?: boolean
  size: number
}) {
  const clamped = Math.min(100, Math.max(0, percent))
  const circumference = 45.55
  // Rounded to three decimals: the raw product lands on floats like
  // 34.162499999999994, which is a needless DOM diff churn.
  const dashoffset = Math.round(circumference * (1 - clamped / 100) * 1000) / 1000
  const stroke = warn
    ? 'var(--dsw-alias-state-error-primary)'
    : caution
      ? 'var(--dsw-alias-state-warn-primary, var(--dsw-alias-brand-primary))'
      : 'currentColor'
  return (
    <span className="ccp-glyph" aria-hidden="true">
      <svg viewBox="0 0 20 20" width={size} height={size} focusable="false">
        <circle
          cx="10"
          cy="10"
          r="7.25"
          fill="none"
          stroke="currentColor"
          strokeWidth={dashed ? '1.8' : '2'}
          strokeDasharray={dashed ? '3 3' : undefined}
          opacity={dashed ? '0.3' : '0.16'}
        />
        {!dashed && clamped > 0 ? (
          <circle
            cx="10"
            cy="10"
            r="7.25"
            fill="none"
            stroke={stroke}
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray={String(circumference)}
            strokeDashoffset={String(dashoffset)}
            transform="rotate(-90 10 10)"
          />
        ) : null}
      </svg>
    </span>
  )
}

/** One labelled bar. `compact` drops the reset line; the footer draws its own. */
function QuotaBar({ label, value, percent, barPercent, warn, resetsAt, resetsLabel }: {
  label: string
  value: string
  percent: string
  barPercent: number
  warn: string
  resetsAt: string
  resetsLabel: string
}) {
  const clamped = Math.min(100, Math.max(0, barPercent))
  return (
    <div className="ccp-window">
      <div className="ccp-windowHead">
        <span className="ccp-windowLabel">{label}</span>
        {warn !== '' ? <span className="ccp-warnTag">{warn}</span> : null}
        <span className="ccp-spacer" />
        {value !== '' ? <span className="ccp-windowValue">{value}</span> : null}
        <span className="ccp-windowPct">{percent}</span>
      </div>
      <div className="ccp-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={clamped}>
        <div className={warn !== '' ? 'ccp-barFill ccp-barFillWarn' : 'ccp-barFill'} style={{ width: `${clamped}%` }} />
      </div>
      {resetsAt !== '' ? <p className="ccp-windowReset">{resetsLabel} {resetsAt}</p> : null}
    </div>
  )
}

/** A labelled figure. */
/** The rotation/credential badge line for one account. */
function markText(account: PanelAccountView, text: (key: PanelKey) => string): string {
  if (account.mark === undefined) return ''
  if (account.mark === 'coolingDown' && account.cooldownUntil !== '') {
    return `${text('coolingDown')} · ${account.cooldownUntil}`
  }
  return text(account.mark)
}

/** `Default account` → `D`; used for the card's monogram chip. */
function initial(label: string): string {
  const trimmed = label.trim()
  return trimmed === '' ? '?' : trimmed[0]!.toUpperCase()
}

/**
 * One account's full report: the monthly limit/usage bar, the two quota
 * windows, then the credit and usage totals.
 */
function AccountCard({ account, view }: { account: PanelAccountView; view: PanelView }) {
  const [usageScope, setUsageScope] = useState<'today' | 'period'>('today')
  const text = (key: PanelKey): string => view.text[key] ?? key
  const mark = markText(account, text)
  const monthly = account.monthly
  const hasToday = account.todayStats.length > 0
  const hasPeriod = account.stats.length > 0
  const activeScope = hasToday && (usageScope === 'today' || !hasPeriod) ? 'today' : 'period'
  const activeStats = activeScope === 'today' ? account.todayStats : account.stats
  const activePeriod = activeScope === 'today' ? account.todayPeriod : account.usagePeriod
  const hasUsage = hasToday || hasPeriod
  const statBy = (label: PanelKey) => activeStats.find((stat) => stat.label === label)
  const spendStat = statBy('spend')
  const tokensStat = statBy('tokens')
  const requestsStat = statBy('requests')
  const rateStat = statBy('successRate')
  const hasHero = hasUsage || monthly !== undefined

  return (
    <section className="ccp-card" aria-label={account.label}>
      <header className="ccp-cardHead">
        <span className="ccp-avatar" aria-hidden="true">{initial(account.label)}</span>
        <span className="ccp-cardIdentity">
          <span className="ccp-cardTitle">{account.label}</span>
          {account.owner !== '' ? <span className="ccp-cardOwner">{account.owner}</span> : null}
        </span>
        <span className="ccp-spacer" />
        {account.planName !== '' ? <span className="ccp-badge">{account.planName}</span> : null}
        {account.planStatus !== '' ? <span className="ccp-badge ccp-badgeWarn">{account.planStatus}</span> : null}
        {mark !== '' ? (
          <span className={account.mark === 'invalidKey' ? 'ccp-badge ccp-badgeError' : 'ccp-badgeMuted'}>{mark}</span>
        ) : null}
        {account.periodEnds !== '' ? (
          <span className="ccp-meta">{text('periodEnds')} {account.periodEnds}</span>
        ) : null}
      </header>

      {account.unconfigured ? <p className="ccp-hint">{text('unconfigured')}</p> : null}

      {hasHero ? (
        <div className={hasUsage && monthly !== undefined ? 'ccp-hero' : 'ccp-hero ccp-heroSingle'}>
          {hasUsage ? (
            <div className="ccp-heroUsage">
              <div className="ccp-heroHead">
                <span className="ccp-heroLabel">{text(activeScope === 'today' ? 'todayUsage' : 'usage')}</span>
                {hasToday && hasPeriod ? (
                  <div className="ccp-seg" role="group" aria-label={text('usage')}>
                    <button
                      type="button"
                      className={activeScope === 'today' ? 'ccp-segBtn ccp-segBtnActive' : 'ccp-segBtn'}
                      aria-pressed={activeScope === 'today'}
                      onClick={() => setUsageScope('today')}
                    >
                      {text('today')}
                    </button>
                    <button
                      type="button"
                      className={activeScope === 'period' ? 'ccp-segBtn ccp-segBtnActive' : 'ccp-segBtn'}
                      aria-pressed={activeScope === 'period'}
                      onClick={() => setUsageScope('period')}
                    >
                      {text('billingPeriodShort')}
                    </button>
                  </div>
                ) : null}
              </div>
              {spendStat !== undefined ? (
                <div className="ccp-heroValueRow">
                  <span className="ccp-heroValue">{spendStat.value}</span>
                  {spendStat.sub !== '' ? <span className="ccp-heroSub">{spendStat.sub}</span> : null}
                </div>
              ) : null}
              {tokensStat !== undefined ? (
                <div className="ccp-heroTokens">
                  <strong className="ccp-heroStrong">{tokensStat.value}</strong>
                  <span>{text('tokens')}</span>
                  {tokensStat.sub !== '' ? <span className="ccp-heroMuted">({tokensStat.sub})</span> : null}
                </div>
              ) : null}
              <div className="ccp-heroMeta">
                {requestsStat !== undefined ? (
                  <span title={requestsStat.title}>{requestsStat.value} {text('requests')}</span>
                ) : null}
                {rateStat !== undefined ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{text('successRate')} {rateStat.value}</span>
                  </>
                ) : null}
                {activePeriod !== '' ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{activePeriod}</span>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}

          {monthly !== undefined ? (
            <div className="ccp-heroCredits">
              <div className="ccp-heroHead">
                <span className="ccp-heroLabel">{text('remaining')}</span>
                {monthly.exhausted ? (
                  <span className="ccp-warnTag">{text('exhausted')}</span>
                ) : monthly.known ? (
                  <span className="ccp-heroPct">{monthly.percent}%</span>
                ) : null}
              </div>
              <div className="ccp-heroValueRow">
                <span className={monthly.exhausted ? 'ccp-heroValue ccp-heroValueWarn' : 'ccp-heroValue'}>{monthly.remaining}</span>
                {monthly.known ? <span className="ccp-heroSub">/ {monthly.limit}</span> : null}
              </div>
              {monthly.known ? (
                <div
                  className="ccp-bar"
                  role="progressbar"
                  aria-label={text('monthly')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.min(100, Math.max(0, monthly.barPercent))}
                >
                  <div
                    className={monthly.exhausted ? 'ccp-barFill ccp-barFillWarn' : 'ccp-barFill'}
                    style={{ width: `${Math.min(100, Math.max(0, monthly.barPercent))}%` }}
                  />
                </div>
              ) : null}
              <div className="ccp-heroMeta ccp-heroMetaSplit">
                {monthly.known ? <span>{text('monthlyUsed')} {monthly.used}</span> : <span>{account.planName !== '' ? account.planName : text('unavailable')}</span>}
                <span>{text('purchased')} {monthly.purchased} · {text('free')} {monthly.free}</span>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="ccp-planRow">
          <span className="ccp-fieldLabel">{text('plan')}</span>
          <span className="ccp-planName">{account.planName !== '' ? account.planName : text('unavailable')}</span>
        </div>
      )}

      {account.windows.length > 0 ? (
        <div className="ccp-windows">
          {account.windows.map((window: PanelWindowView) => (
            <QuotaBar
              key={window.label}
              label={text(window.label)}
              value={window.value}
              percent={window.capped ? `${window.percent}%` : text('windowUnlimited')}
              barPercent={window.barPercent}
              warn={window.exceeded ? text('exceeded') : ''}
              resetsAt={window.resetsAt}
              resetsLabel={text('resets')}
            />
          ))}
        </div>
      ) : null}
    </section>
  )
}

function ClosePanelButton({ text, close }: { text: (key: PanelKey) => string; close: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="ccp-close"
      aria-label={text('close')}
      title={text('closeHint')}
      onClick={close}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
    </Button>
  )
}

/** Keep a usable exit before a render error reaches the host's slot boundary. */
class PanelBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

/** The selected `main` slot retains a return action even if the panel crashes. */
export function CommandCodePanel(props: PanelComponentProps) {
  const text = (key: PanelKey) => props.t?.(key) ?? panelTextEN(key)
  return (
    <PanelBoundary fallback={
      <div className="ccp-main" role="region" aria-label={text('nav')}>
        <div className="ccp-mainInner">
          <header className="ccp-header">
            <h2 className="ccp-title">{text('nav')}</h2>
            <span className="ccp-spacer" />
            <ClosePanelButton text={text} close={props.close} />
          </header>
          <div className="ccp-notice ccp-noticeError" role="alert">{text('panelRenderFailed')}</div>
        </div>
      </div>
    }>
      <CommandCodePanelContent {...props} />
    </PanelBoundary>
  )
}

function CommandCodePanelContent(props: PanelComponentProps) {
  const view = usePanelView(props)
  const [fallbackMode, setFallbackMode] = useState<'quota' | 'analysis'>('quota')
  const mode = props.useCommandCodePanelMode?.(s => s) ?? fallbackMode
  const analyticsBusy = props.useCommandCodeAnalytics?.(s => s.status === 'loading') ?? false
  const selectMode = (next: 'quota' | 'analysis') => { setFallbackMode(next); props.selectPanelMode?.(next) }
  const text = (key: PanelKey): string => view.text[key] ?? key
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)

  const startAutoRefresh = props.startAutoRefresh
  useEffect(() => mode === 'quota' ? startAutoRefresh() : undefined, [startAutoRefresh, mode])

  const accounts = view.accounts
  const selected = accounts.find((account) => account.id === selectedId)
    ?? view.selected
    ?? accounts[0]

  return (
    <div className="ccp-main" role="region" aria-label={text('nav')}>
      <div className={`ccp-mainInner${mode === 'analysis' ? ' ccp-mainInnerAnalysis' : ''}`}>
        <header className="ccp-header">
          <div className="ccp-headerText">
            <div className="ccp-titleRow">
              <h2 className="ccp-title">{mode === 'analysis' ? `Command Code · ${text('analyticsNav')}` : text('nav')}</h2>
              <ServiceStatusPill probeService={props.probeService} t={props.t} />
            </div>
            <p className="ccp-subtitle">{text(mode === 'quota' ? 'subtitle' : 'analysisIntro')}</p>
          </div>
          <span className="ccp-spacer" />
          {mode === 'quota' && view.updatedAt !== '' ? <span className="ccp-meta">{text('updated')} {view.updatedAt}</span> : null}
          <Button
            variant="ghost"
            size="sm"
            disabled={mode === 'quota' ? view.loading : analyticsBusy}
            onClick={() => mode === 'quota' ? props.refresh() : props.refreshAnalytics?.()}
          >
            {mode === 'quota' && view.loading ? text('refreshing') : text('refresh')}
          </Button>
          <ClosePanelButton text={text} close={props.close} />
        </header>

        <nav className="ccp-tabs" aria-label={text('nav')}>
          <button className={mode === 'quota' ? 'ccp-tab ccp-tabActive' : 'ccp-tab'} type="button" aria-pressed={mode === 'quota'} onClick={() => selectMode('quota')}>{text('quotaNav')}</button>
          <button className={mode === 'analysis' ? 'ccp-tab ccp-tabActive' : 'ccp-tab'} type="button" aria-pressed={mode === 'analysis'} onClick={() => selectMode('analysis')}>{text('analyticsNav')}</button>
        </nav>
        {mode === 'analysis' ? props.useCommandCodeAnalytics && props.refreshAnalytics ? <AnalyticsView useCommandCodeAnalytics={props.useCommandCodeAnalytics} refreshAnalytics={props.refreshAnalytics} text={text} /> : <p className="ccp-hint">{text('analysisUnavailable')}</p> : <>

        {view.noKey ? (
          <div className="ccp-notice">
            <p className="ccp-noticeTitle">{text('noKey')}</p>
            <p className="ccp-noticeHint">{text('noKeyHint')}</p>
          </div>
        ) : null}

        {view.failure !== undefined ? (
          <div className="ccp-notice ccp-noticeError" role="alert">
            <p className="ccp-noticeTitle">{text(view.failure.title)}</p>
            <p className="ccp-noticeHint">{text(view.failure.hint)}</p>
            {view.failure.detail !== '' ? <p className="ccp-noticeDetail">{view.failure.detail}</p> : null}
          </div>
        ) : null}

        {!view.noKey && view.failure === undefined && accounts.length === 0 && view.loading ? (
          <p className="ccp-hint">{text('loading')}</p>
        ) : null}

        {view.staleError !== undefined && view.staleError !== '' ? (
          <p className="ccp-hint" role="status">{text('errorGeneric')} — {view.staleError}</p>
        ) : null}

        {accounts.length > 1 ? (
          <div className="ccp-tabs" role="tablist" aria-label={text('nav')}>
            {accounts.map((account) => (
              <button
                key={account.id}
                type="button"
                role="tab"
                aria-selected={selected?.id === account.id}
                className={selected?.id === account.id ? 'ccp-tab ccp-tabActive' : 'ccp-tab'}
                onClick={() => setSelectedId(account.id)}
              >
                {account.label}
              </button>
            ))}
          </div>
        ) : null}

        {selected !== undefined ? <AccountCard account={selected} view={view} /> : null}

        {view.partial !== undefined ? <p className="ccp-hint">{text(view.partial)}</p> : null}
        </>}
      </div>
    </div>
  )
}

const CAUTION_THRESHOLD = 80

function useFooterPricing(windows: CommandCodePriceTable['peakHours'] | undefined, active: boolean, t: Translate<PanelKey>) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active || windows === undefined || windows.length === 0) return undefined
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const time = Date.now()
      setNow(time)
      timer = setTimeout(tick, 60_000 - time % 60_000)
    }
    tick()
    return () => clearTimeout(timer)
  }, [active, windows])

  if (!active || windows === undefined || windows.length === 0) return undefined
  const period = footerPricingPeriod(windows, now)
  if (period === undefined) return undefined
  const rate = t(period.peak ? 'pricingPeak' : 'pricingOffPeak')
  const nextRate = t(period.peak ? 'pricingOffPeak' : 'pricingPeak')
  const time = new Date(period.switchesAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  const hours = Math.floor(period.minutesLeft / 60)
  const minutes = period.minutesLeft % 60
  const duration = hours > 0 ? t('pricingHoursMinutes', { hours, minutes }) : t('pricingMinutes', { minutes })
  const switchText = t('pricingSwitch', { rate: nextRate, time, duration })
  return { peak: period.peak, rate, switchText }
}

undefined
/**
 * The hover panel behind the footer card. A native `title` cannot be laid out —
 * the browser wraps one string wherever it likes, so a card with three windows
 * becomes two dense lines nobody scans. This draws the same figures as ROWS
 * (label left, value right-aligned in tabular figures) in a themed popover,
 * placed above the card, which sits at the bottom of the sidebar.
 */
function FooterHint({ rows, anchor }: { rows: PanelFootRow[]; anchor: HTMLElement | null }) {
  const panelRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (anchor === null || panel === null) return
    const margin = 12
    const gap = 8
    const rect = anchor.getBoundingClientRect()
    const above = Math.max(0, rect.top - gap - margin)
    const below = Math.max(0, window.innerHeight - margin - rect.bottom - gap)
    // The room ABOVE a bottom-pinned card is almost always the generous side;
    // drop below it only when that is cramped and the other is not.
    const contentHeight = panel.offsetHeight
    const showAbove = contentHeight > below && above > below
    const maxHeight = Math.max(120, showAbove ? above : below)
    const leftLimit = Math.max(margin, window.innerWidth - margin - panel.offsetWidth)
    const top = showAbove
      ? Math.max(margin, rect.top - gap - Math.min(contentHeight, maxHeight))
      : Math.min(rect.bottom + gap, window.innerHeight - margin - 40)
    panel.style.left = `${Math.min(Math.max(margin, rect.left), leftLimit)}px`
    panel.style.top = `${top}px`
    panel.style.maxHeight = `${maxHeight}px`
  }, [anchor, rows])

  return (
    <div ref={panelRef} className="ccp-hintPop" role="tooltip">
      {rows.map((row) => (
        <div className="ccp-hintRow" key={row.label}>
          <span className="ccp-hintLabel">{row.labelText}</span>
          <span className={row.warn ? 'ccp-hintValue ccp-hintValueWarn' : 'ccp-hintValue'}>{row.value}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * The sidebar footer card, registered into `sidebar.footer.action` — the list
 * the shell renders in the foot area directly ABOVE the Settings seat, so the
 * panel reads as a bottom-pinned sibling of Settings rather than a global panel
 * icon at the top of the column.
 *
 * The shell wraps nothing here, so this component owns the surface: the button,
 * its chrome and its accessible name. Expanded, it draws the known quota
 * windows followed by the current pricing interval. In the 56px rail it
 * collapses to a 36px icon button carrying the ring,
 * matching the shell's own rail geometry; `wide` comes from the shell.
 *
 * Rendering is gated on the settings page's `showSidebarQuota` toggle, which
 * defaults OFF: a fresh install shows no quota surface in the sidebar and runs
 * no background poll. The gate reads the STORED document (the settings
 * controller's `sidebarQuota` fact), so an unsaved draft cannot show the card
 * while a landed save flips it live. The entry stays REGISTERED — this is a
 * render decision, so nothing churns the slot ledger.
 */
export function CommandCodeFooterEntry(props: CommandCodeFooterEntryProps) {
  // While hidden this component renders NOTHING — no expanded card, no rail
  // icon — and starts no background usage poll; the dashboard cell stays
  // registered but has no trigger, which is exactly what "hide the quota
  // display" means.
  const visible = props.useCommandCodeSettings((snapshot) => snapshot.sidebarQuota)
  const view = usePanelView(props)
  const windows = props.useCommandCodePrices((state) => state.table?.peakHours)
  const pricingId = useId()
  const t = props.t ?? panelTextEN
  const pricing = useFooterPricing(windows, visible, t)

  const startAutoRefresh = props.startAutoRefresh
  useEffect(() => {
    if (!visible) return undefined
    return startAutoRefresh()
  }, [visible, startAutoRefresh])

  // Every hook runs before ANY early return. The card returns null while the
  // quota surface is hidden, so a hook below that return exists on one render
  // and not the next: hiding the card then showing it again changed the hook
  // count and React threw #310 (`Rendered more hooks than during the previous
  // render`). The slot shell contains that crash by dropping the entry, which
  // is why the card vanished for good instead of blinking — the auto refresh
  // re-rendered it every 2 minutes until one render crossed the boundary.
  //
  // The visible card is the whole trigger, so its figures cannot ride a
  // native `title`: that string is one paragraph the browser wraps as it
  // likes. The hover panel instead lays every window out as its own row.
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const attachAnchor = useCallback((node: HTMLButtonElement | null) => { setAnchor(node) }, [])
  const hintId = useId()

  if (!visible) return null

  const text = (key: PanelKey): string => view.text[key] ?? key
  // The ring represents the account's overall monthly credit pool whenever
  // known (avoiding duplication with the 5-hour bar below and letting the
  // footer drop the extra monthly row). Rolling windows (5-hour, weekly) live
  // in the 2-column grid; if no rolling windows exist, monthly falls back into
  // the grid as a single bar.
  const monthlyBar = view.footerBars.find((bar) => bar.label === 'monthly')
  const windowBars = view.footerBars.filter((bar) => bar.label !== 'monthly')
  const gridBars = windowBars.length > 0 ? windowBars : (monthlyBar !== undefined ? [monthlyBar] : [])
  const ringBar = monthlyBar ?? windowBars[0]
  const ringWarn = ringBar?.warn ?? false
  const ringCaution = !ringWarn && (ringBar?.barPercent ?? 0) >= CAUTION_THRESHOLD
  const anyWarn = view.footerBars.some((bar) => bar.warn)
  const anyCaution = !anyWarn && view.footerBars.some((bar) => bar.barPercent >= CAUTION_THRESHOLD)
  const isInvalidKey = view.selected?.mark === 'invalidKey'
  const isCoolingDown = view.selected?.mark === 'coolingDown'
  // The panel is a sidebar surface: on the 56px rail there is no room for it.
  const showHint = visible && props.wide && (hovered || focused)
  // The accessible name still carries every figure — AT text, not a layout.
  const ariaLabel = pricing !== undefined ? `${view.footTitle} · ${pricing.rate} · ${pricing.switchText}` : view.footTitle

  if (!props.wide) {
    const railDotClass = anyWarn || isInvalidKey
      ? 'ccp-railDot ccp-railDotError'
      : pricing !== undefined
        ? (pricing.peak ? 'ccp-railDot ccp-railDotPeak' : 'ccp-railDot ccp-railDotOffPeak')
        : undefined
    return (
      <button
        type="button"
        className="ccp-railButton"
        aria-label={ariaLabel}
        title={ariaLabel}
        onClick={() => props.open()}
      >
        <Ring percent={ringBar?.barPercent ?? 0} warn={ringWarn || isInvalidKey} caution={ringCaution || isCoolingDown} dashed={view.noKey} size={18} />
        {railDotClass !== undefined ? <span className={railDotClass} aria-hidden="true" /> : null}
      </button>
    )
  }

  const showPricing = pricing !== undefined
  const showPlanBadge = view.planName !== '' && view.planName !== text('nav')
  const blockingStatus = view.noKey || isInvalidKey || isCoolingDown
  const showErrorStatus = anyWarn && !blockingStatus
  const showRateVisible = showPricing && !blockingStatus && !showErrorStatus
  const cardClass = anyWarn || isInvalidKey
    ? 'ccp-foot ccp-footError'
    : anyCaution || isCoolingDown
      ? 'ccp-foot ccp-footCaution'
      : view.noKey
        ? 'ccp-foot ccp-footUnconfigured'
        : 'ccp-foot'
  const hasSpanRow = gridBars.length === 1
  // The hero leads with the balance left, so it exists whenever EITHER figure
  // does: an account whose billing balance never arrived still gets the dash
  // plus today's spend rather than losing the row altogether.
  const hasHero = view.remaining !== '' || view.todayCost !== ''

  return (
    <>
    <button
      type="button"
      className={cardClass}
      aria-label={ariaLabel}
      aria-describedby={[showPricing ? pricingId : '', view.footRows.length > 0 ? hintId : ''].filter(Boolean).join(' ') || undefined}
      ref={attachAnchor}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onClick={() => props.open()}
    >
      <span className="ccp-footTop">
        <Ring percent={ringBar?.barPercent ?? 0} warn={ringWarn || isInvalidKey} caution={ringCaution || isCoolingDown} dashed={view.noKey} size={15} />
        <span className="ccp-footName">{text('nav')}</span>
        {showPlanBadge ? <span className="ccp-footPlan">{view.planName}</span> : null}
        <span className="ccp-spacer" />
        {blockingStatus ? (
          <span className={isInvalidKey ? 'ccp-footStatus ccp-footStatusError' : isCoolingDown ? 'ccp-footStatus ccp-footStatusWarn' : 'ccp-footStatus'}>{view.status}</span>
        ) : showErrorStatus ? (
          <span className="ccp-footStatus ccp-footStatusError">{text('exceeded')}</span>
        ) : showRateVisible ? (
          <span className={pricing.peak ? 'ccp-footRate ccp-footRatePeak' : 'ccp-footRate'} id={pricingId}>
            <span className="ccp-footRateDot" aria-hidden="true" />
            <span className="ccp-footRateLabel">{pricing.rate}</span>
            <span className="ccp-footSrOnly"> {pricing.switchText}</span>
          </span>
        ) : view.status !== '' ? (
          <span className="ccp-footStatus">{view.status}</span>
        ) : null}
        {showPricing && !showRateVisible ? (
          <span className="ccp-footSrOnly" id={pricingId}>
            <span className="ccp-footRateLabel">{pricing.rate}</span>
            <span> {pricing.switchText}</span>
          </span>
        ) : null}
      </span>

      {/* Two figures, one line: what is LEFT leads at full size, today's spend
          follows a size down. Tokens left the card for the hover panel, so the
          row no longer competes for the right edge. */}
      {hasHero ? (
        <span className="ccp-footHero">
          {view.remaining !== '' ? (
            <span className="ccp-footHeroMain">
              <span className={view.remainingReported ? 'ccp-footHeroCost' : 'ccp-footHeroCost ccp-footHeroCostMuted'}>{view.remaining}</span>
              <span className="ccp-footHeroTag">{text('remainingSpend')}</span>
            </span>
          ) : null}
          {view.todayCost !== '' ? (
            <span className="ccp-footHeroToday">
              <span className="ccp-footHeroTodayCost">{view.todayCost}</span>
              <span className="ccp-footHeroTag">{text('todaySpend')}</span>
            </span>
          ) : null}
        </span>
      ) : null}

      {gridBars.length > 0 ? (
        <span className="ccp-footGrid">
          {gridBars.map((bar) => {
            const barCaution = !bar.warn && bar.barPercent >= CAUTION_THRESHOLD
            const spanFull = hasSpanRow
            const fillClass = bar.warn
              ? 'ccp-footFill ccp-footFillWarn'
              : barCaution
                ? 'ccp-footFill ccp-footFillCaution'
                : 'ccp-footFill'
            const pctClass = bar.warn
              ? 'ccp-footPct ccp-footPctWarn'
              : barCaution
                ? 'ccp-footPct ccp-footPctCaution'
                : 'ccp-footPct'
            const scale = Math.round((bar.barPercent / 100) * 1000) / 1000
            return (
              <span className={spanFull ? 'ccp-footCell ccp-footCellSpan' : 'ccp-footCell'} key={bar.label}>
                <span className="ccp-footHead">
                  <span className="ccp-footLabel">{text(bar.label)}</span>
                  {spanFull && bar.detail !== '' ? <span className="ccp-footAmount ccp-footAmountInline">{bar.detail}</span> : null}
                  <span className={pctClass}>{bar.percent}</span>
                </span>
                <span className="ccp-footBar">
                  <span className={fillClass} style={{ transform: `scaleX(${scale})` }} />
                </span>
                {/* With a hero row present, keep the 2-col bars cleanly to 2
                    lines (label/pct + bar); remaining dollars stay in the
                    hover panel so the card keeps generous breathing room. */}
                {!hasHero ? (
                  bar.remaining !== '' ? (
                    <span className={spanFull ? 'ccp-footAmount ccp-footRemaining' : 'ccp-footAmount'}>{bar.remaining}</span>
                  ) : !spanFull && bar.detail !== '' ? (
                    <span className="ccp-footAmount">{bar.detail}</span>
                  ) : null
                ) : null}
              </span>
            )
          })}
        </span>
      ) : null}
    </button>
    {showHint ? <FooterHint rows={view.footRows} anchor={anchor} /> : null}
    </>
  )
}
