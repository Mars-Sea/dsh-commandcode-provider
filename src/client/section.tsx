/**
 * React component for the "Command Code" settings page (browser half).
 *
 * Variant A (native DSH alignment): renders as a `settings.section` entry with
 * the same typography, flat `0.5px` group dividers, `20px` entity cards and
 * `16px` inline module panels as DSH's own `ModelsSection` and
 * `PluginInventorySettingsTab`. Standard UI atoms — `Button`, `Switch`, `Tag`,
 * `StateDot`, `SegmentedControl`, `Input`, `Menu`, `Modal`, `Toast`, and the
 * `Icon*Outline*` glyph set — come directly from the seeded
 * `@deepseek-ai/dsh-client-ui-primitives` package rather than local copies.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Button,
  IconCheckCircleOutlineRegular,
  IconChevronDownOutlineRegular,
  IconEllipsisOutlineRegular,
  IconInfoOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconRightUpOutlineRegular,
  IconShieldOutlineRegular,
  IconTrashOutlineRegular,
  IconWarningOutlineRegular,
  IconWarningTriangleOutlineRegular,
  Input,
  Menu,
  Modal,
  SegmentedControl,
  StateDot,
  Switch,
  Tag,
  Toast,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry, StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { CommandCodeCredits } from '../adapter.ts'
import type { CommandCodeAccountUsage, CommandCodeUsageReport } from '../usage-wire.ts'
import { settingsWriteNotice, type SettingsCommandCodeKey } from './locales.ts'
import type { CatalogModelOption, SettingsPageState, StagedField } from './settings.ts'
import type { AccountEnrollmentController, EnrollmentPageState } from './enrollment.ts'
import type { LoginPageState } from './login.ts'
import { loginHint, loginStateForTarget } from './login.ts'
import {
  allowlistedModels,
  buildModelSelectOptions,
  catalogIsReady,
  groupModelSelectOptions,
  groupSelectionState,
  invertModelSelection,
  staleModelIds,
  tierHeadingFor,
  toggleModelGroupSelection,
  toggleModelSelection,
} from './model-select.ts'
import type { UsagePageState } from './usage.ts'
import { USAGE_AUTO_RETRY_LIMIT, USAGE_AUTO_RETRY_MS, usageCardState } from './usage.ts'
import {
  compactCountTitle,
  formatCompactCount,
  formatMoney,
  formatMoneyExact,
  formatResetAtShort,
  formatSuccessRate,
  formatTokensCompact,
  formatUsageBillingPeriod,
  windowRatio,
} from '../display-format.ts'
import { PLUGIN_RELEASES_URL, PLUGIN_VERSION } from './version.ts'
import { checkForUpdate, localStorageUpdateStore } from './update.ts'
import type { PluginUpdateState, PluginUpdateTarget } from './plugin-upgrade.ts'
import { expandGroups, localStorageFoldStore, type FoldGroup, type FoldState } from './group-fold.ts'

type NoticeTone = 'neutral' | 'success' | 'warn' | 'error'
type NoticeIconKind = 'info' | 'check' | 'warn' | 'error' | 'lock'
const NOTICE_DEFAULT_ICON: Record<NoticeTone, NoticeIconKind> = {
  neutral: 'info',
  success: 'check',
  warn: 'warn',
  error: 'error',
}
const NOTICE_CLASS: Record<NoticeTone, string> = {
  neutral: 'cc-notice',
  success: 'cc-notice cc-noticeSuccess',
  warn: 'cc-notice cc-noticeWarn',
  error: 'cc-notice cc-noticeError',
}

function NoticeGlyph({ kind }: { kind: NoticeIconKind }) {
  if (kind === 'check') return <IconCheckCircleOutlineRegular size={16} />
  if (kind === 'warn') return <IconWarningTriangleOutlineRegular size={16} />
  if (kind === 'error') return <IconWarningOutlineRegular size={16} />
  if (kind === 'lock') return <IconShieldOutlineRegular size={16} />
  return <IconInfoOutlineRegular size={16} />
}

/**
 * Quiet module-platform callout for inline status, warnings and recovery actions,
 * using DSH product icons instead of custom SVG paths.
 */
function Notice({ tone = 'neutral', icon, title, actions, role = 'status', label, children }: {
  tone?: NoticeTone
  icon?: NoticeIconKind
  title?: string
  actions?: ReactNode
  role?: 'status' | 'alert'
  label?: string
  children?: ReactNode
}) {
  return (
    <div className={NOTICE_CLASS[tone]} role={role} aria-label={label}>
      <span className="cc-noticeIcon" aria-hidden="true">
        <NoticeGlyph kind={icon ?? NOTICE_DEFAULT_ICON[tone]} />
      </span>
      <div className="cc-noticeBody">
        {title !== undefined ? <p className="cc-noticeTitle">{title}</p> : null}
        {children}
        {actions !== undefined ? <div className="cc-noticeActions">{actions}</div> : null}
      </div>
    </div>
  )
}

/** Props composed by the slot registration: owner, locale seat, and injected face. */
export interface CommandCodeSettingsProps {
  t: Translate<SettingsCommandCodeKey>
  close?(): void
  useCommandCodeSettings<T>(selector: (state: SettingsPageState) => T): T
  useCommandCodeUsage<T>(selector: (state: UsagePageState) => T): T
  useCommandCodeLogin<T>(selector: (state: LoginPageState) => T): T
  edit(field: string, text: string): void
  resetField(field: string): void
  save(): void
  discard(): void
  refreshUsage(): void
  refreshUsageAuto(): void
  /**
   * Re-read the Host settings document. The page opens with one, because the
   * controller and its mirror outlive the panel: a change that landed while the
   * page was closed (another tab, a Host-side account write) is invisible until
   * something re-reads, and a forwarded update that never arrived leaves the
   * panel showing the previous document.
   */
  refreshSettings?(): void
  openAnalytics?(): boolean
  useCommandCodePluginNavigation<T>(selector: (available: boolean) => T): T
  useCommandCodePluginUpdate<T>(selector: (update: PluginUpdateState) => T): T
  useRemoteAccess?(action: 'pluginManager/updateBundle'): boolean
  openPluginDetails(): boolean
  findPluginUpdate(signal: AbortSignal): Promise<PluginUpdateTarget | undefined>
  applyPluginUpdate(target: PluginUpdateTarget): boolean
  refreshCredentials(): void
  beginLogin(targetRef?: string): void
  cancelLogin(): void
  createEnrollment(): AccountEnrollmentController
  renameAccount(ref: string, label: string): Promise<boolean>
  removeAccount(ref: string): Promise<boolean>
  retryCredentialCleanup(ref: string): Promise<boolean>
  setAccountKey(target: string, key: string): Promise<boolean>
  clearAccountKey(target: string): Promise<boolean>
  setActiveAccount(id: string): Promise<boolean>
  setAccountModels(target: string, ids: string[]): Promise<boolean>
  editVisibleModels(ids: string[]): void
  clearVisibleModels(): void
  hideAllVisibleModels(): void
  editContextWindowOverrides(next: Record<string, string>): void
  editModelNames(next: Record<string, string>): void
  /** 按模型 ZDR 例外（issue #155）：stage the full exception model-id list. */
  editZdrOverrides(ids: string[]): void
}

type AdvancedField = 'zdr' | 'webSearch' | 'showSidebarQuota' | 'offloadSeenImagesForCache'
const ADVANCED_FIELDS: readonly AdvancedField[] = [
  'zdr',
  'webSearch',
  'showSidebarQuota',
  'offloadSeenImagesForCache',
]

type ModelsField = 'filterModelsByPlan'
const MODELS_FIELDS: readonly ModelsField[] = ['filterModelsByPlan']

type ContextField = 'contextWindow' | 'maxOutputTokens'
const CONTEXT_FIELDS: readonly ContextField[] = ['contextWindow', 'maxOutputTokens']

export function contextGroupInvalid(
  state: Pick<SettingsPageState, ContextField | 'contextWindowOverrides'>,
): boolean {
  return CONTEXT_FIELDS.some((field) => state[field].invalid)
    || state.contextWindowOverrides.some((row) => row.invalid)
}

export function invalidGroups(state: Pick<SettingsPageState, ContextField | 'contextWindowOverrides'>): FoldGroup[] {
  return contextGroupInvalid(state) ? ['context'] : []
}

export function modelsOverriddenCount(state: Pick<SettingsPageState, ModelsField | 'modelNames'>): number {
  return MODELS_FIELDS.filter((field) => state[field].overridden).length
    + state.modelNames.length
}

export function contextOverriddenCount(state: Pick<SettingsPageState, ContextField | 'contextWindowOverrides'>): number {
  return CONTEXT_FIELDS.filter((field) => state[field].overridden).length
    + state.contextWindowOverrides.length
}

export function advancedOverriddenCount(state: Pick<SettingsPageState, AdvancedField | 'zdrOverrides'>): number {
  return ADVANCED_FIELDS.filter((field) => state[field].overridden).length
    + state.zdrOverrides.length
}

export function stagedSwitch(field: StagedField, defaultValue: boolean): boolean {
  return field.text === '' ? defaultValue : field.text === 'true'
}

export function accountIssues(entries: readonly (Pick<CommandCodeAccountUsage, 'mark' | 'cooldownUntil'> | undefined)[]): { count: number; severe: boolean } {
  let count = 0
  let severe = false
  for (const entry of entries) {
    if (entry === undefined) continue
    if (entry.mark === 'invalid-credential') {
      count += 1
      severe = true
    } else if (entry.mark !== '' || entry.cooldownUntil > 0) {
      count += 1
    }
  }
  return { count, severe }
}

/** One horizontal setting row (GeneralSection / WebSearchCard geometry). */
function SettingRow({ title, titleFor, titleId, tag, description, error, errorId, control, className }: {
  title: string
  titleFor?: string
  titleId?: string
  tag?: ReactNode
  description?: ReactNode
  error?: string | undefined
  /** `id` on the error line, so the control can name it in `aria-describedby`. */
  errorId?: string | undefined
  control?: ReactNode
  className?: string | undefined
}) {
  return (
    <div className={className === undefined ? 'cc-row' : `cc-row ${className}`}>
      <div className="cc-rowText">
        <div className="cc-rowTitleLine">
          {titleFor !== undefined
            ? <label className="cc-rowTitle" id={titleId} htmlFor={titleFor}>{title}</label>
            : <span className="cc-rowTitle" id={titleId}>{title}</span>}
          {tag}
        </div>
        {error !== undefined ? <p className="cc-rowError" id={errorId}>{error}</p> : null}
        {error === undefined && description !== undefined ? <div className="cc-rowDesc">{description}</div> : null}
      </div>
      {control !== undefined ? <div className="cc-rowControl">{control}</div> : null}
    </div>
  )
}

/**
 * Reset control for non-text rows (`ToggleField`). The reset IS the overridden
 * marker: it appears only while the row carries a draft, so the row no longer
 * also paints an `已自定义` chip beside its label — that chip put a
 * variable-width element in the middle of every row and left the control
 * alone at the far edge (2026-11-15 layout pass).
 */
function OverrideTag({ label, state, disabled, t, onReset }: {
  label: string
  state: StagedField
  disabled: boolean
  t: Translate<SettingsCommandCodeKey>
  onReset(): void
}) {
  if (!state.overridden && !state.clear) return null
  return (
    <span className="cc-overrideTag">
      <button
        type="button"
        className="cc-resetLink"
        disabled={disabled}
        onClick={onReset}
        aria-label={`${label} — ${t('reset')}`}
      >
        {t('reset')}
      </button>
    </span>
  )
}

/**
 * Info glyph that explains a setting in a transient toast instead of expanding
 * a block of copy inside the row. The accessible name names the help action and
 * the setting it belongs to; the visible copy stays four glyphs wide.
 */
function HelpToastButton({ help, helpLabel }: { help: string; helpLabel: string }) {
  const [shown, setShown] = useState(0)
  const helpId = useId()
  return (
    <>
      <button
        type="button"
        className="cc-helpButton"
        aria-label={helpLabel}
        aria-describedby={helpId}
        title={helpLabel}
        onClick={() => setShown((count) => count + 1)}
      >
        <IconInfoOutlineRegular size={12} />
      </button>
      {/* Keeps the explanation reachable in browse mode after the toast fades. */}
      <span id={helpId} className="cc-visuallyHidden">{help}</span>
      {shown > 0 ? (
        <Toast key={shown} text={help} holdMs={7000} onDone={() => setShown(0)} />
      ) : null}
    </>
  )
}

function invalidCopy(
  reason: StagedField['invalidReason'],
  t: Translate<SettingsCommandCodeKey>,
  mode: 'number' | 'duration' | 'context' | 'output' = 'number',
): string {
  if (mode === 'duration') {
    if (reason === 'tooSmall') return t('durationTooSmall')
    if (reason === 'tooLarge') return t('durationTooLarge')
    return t('durationInvalid')
  }
  if (mode === 'context') {
    if (reason === 'tooSmall') return t('contextWindowTooSmall')
    if (reason === 'tooLarge') return t('contextWindowTooLarge')
    return t('contextWindowInvalid')
  }
  if (mode === 'output') {
    if (reason === 'tooSmall') return t('maxOutputTokensTooSmall')
    if (reason === 'tooLarge') return t('maxOutputTokensTooLarge')
    return t('maxOutputTokensInvalid')
  }
  if (reason === 'tooSmall') return t('numberTooSmall')
  if (reason === 'tooLarge') return t('numberTooLarge')
  return t('invalidNumber')
}

/** Boolean setting row backed by the platform `Switch` primitive (issue #108). */
export function ToggleField({
  id,
  label,
  hint,
  state,
  disabled,
  defaultChecked,
  onEdit,
  onReset,
  t,
}: {
  id: string
  label: string
  hint?: string
  state: StagedField
  disabled: boolean
  defaultChecked: boolean
  onEdit(text: string): void
  onReset(): void
  t: Translate<SettingsCommandCodeKey>
}) {
  const checked = state.text === '' ? defaultChecked : state.text === 'true'
  return (
    <SettingRow
      title={label}
      titleId={id}
      tag={
        hint !== undefined && hint !== '' ? (
          <HelpToastButton help={hint} helpLabel={t('helpShowFor', { label })} />
        ) : undefined
      }
      control={
        <>
          {/* The reset sits in the control column, immediately beside the
              control it resets: one label column, one control edge. */}
          <OverrideTag label={label} state={state} disabled={disabled} t={t} onReset={onReset} />
          <Switch
            className="cc-switch"
            checked={checked}
            label={label}
            disabled={disabled}
            onChange={(next) => onEdit(next ? 'true' : 'false')}
          />
        </>
      }
    />
  )
}

/** GPU-composited `translateX` window-limit progress bar. */
function UsageWindow({
  label,
  limit,
  t,
}: {
  label: string
  limit: NonNullable<CommandCodeCredits['fiveHour']>
  t: Translate<SettingsCommandCodeKey>
}) {
  const { used, cap, exceeded, resetAt } = limit
  const ratio = windowRatio(used, cap)
  const reset = formatResetAtShort(resetAt)
  return (
    <div className="cc-usageWindow">
      <div className="cc-usageWindowHead">
        <span className="cc-usageWindowLabel">{label}</span>
        {exceeded ? <span className="cc-usageExceeded">{t('usageExceeded')}</span> : null}
        <span className="cc-usageWindowValue">{cap > 0 ? `${formatMoney(used)} / ${formatMoney(cap)}` : formatMoney(used)}</span>
      </div>
      <div className="cc-usageBar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}>
        <div className={exceeded ? 'cc-usageBarFill cc-usageBarFillWarn' : 'cc-usageBarFill'} style={{ transform: `translateX(${(ratio - 1) * 100}%)` }} />
      </div>
      {reset !== '' ? <p className="cc-usageWindowReset">{t('usageReset')} {reset}</p> : null}
    </div>
  )
}

export function balanceLabelText(
  report: Pick<CommandCodeUsageReport, 'credits' | 'plan' | 'usage'>,
  t: Translate<SettingsCommandCodeKey>,
): string {
  const plan = report.plan
  const usagePeriod = formatUsageBillingPeriod(report.usage?.periodStart, plan?.currentPeriodStart, plan?.currentPeriodEnd)
  const periodText = usagePeriod !== ''
    ? usagePeriod
    : plan !== undefined && plan.currentPeriodEnd > 0
      ? `${t('usagePeriodEnd')} ${new Date(plan.currentPeriodEnd).toLocaleDateString()}`
      : ''
  if (report.credits !== undefined) return periodText !== '' ? `${t('usageMonthlyLeft')} · ${periodText}` : t('usageMonthlyLeft')
  return usagePeriod !== '' ? `${t('usageBillingPeriod')} ${usagePeriod}` : periodText
}

/**
 * One pool account's expanded facts inside one concentric `R10` `.cc-usageSurface`
 * (balance + window meters + hairline telemetry strip — zero nested bordered boxes).
 */
function AccountReport({ entry, fetchedAt, t, headless = false }: {
  entry: CommandCodeAccountUsage
  fetchedAt?: number | undefined
  t: Translate<SettingsCommandCodeKey>
  headless?: boolean
}) {
  const [usageScope, setUsageScope] = useState<'today' | 'period'>('today')
  const report = entry.report
  const account = report.account
  const accountName = account === undefined ? '' : account.userName || account.name
  const credits = report.credits
  const plan = report.plan
  const planName = plan?.name ?? ''
  const planStatus = plan !== undefined && plan.status !== '' && plan.status !== 'active' ? plan.status : ''
  const showPartial = report.failures.length > 0 && report.blocked === undefined
  const label = balanceLabelText(report, t)
  const updatedText = fetchedAt === undefined
    ? ''
    : `${t('usageUpdated')} ${new Date(fetchedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
  const monthlyKnown = credits !== undefined && credits.monthlyReported !== false
  const depleted = credits !== undefined && monthlyKnown && credits.monthlyCredits <= 0
  const hasBalance = label !== '' || updatedText !== ''
  const hasWindows = credits?.fiveHour !== undefined || credits?.weekly !== undefined
  const hasStats = report.usage !== undefined || report.todayUsage !== undefined
  const hasBothUsage = report.todayUsage !== undefined && report.usage !== undefined
  const activeScope = report.todayUsage !== undefined && (usageScope === 'today' || report.usage === undefined) ? 'today' : 'period'
  const activeUsage = activeScope === 'today' ? report.todayUsage : report.usage
  const hasBothHero = hasBalance && activeUsage !== undefined
  const usageTitle = activeUsage === undefined ? undefined : compactCountTitle([
    [t('usageRequests'), activeUsage.totalCount],
    [t('usageCompleted'), activeUsage.completedCount],
    [t('usageFailed'), activeUsage.failedCount],
  ] as const)

  return (
    <div className="cc-accountReport">
      {!headless ? (
        <div className="cc-usageHead">
          <h4 className="cc-usageTitle">{entry.label}</h4>
          {accountName !== '' ? <span className="cc-usageAccount">{accountName}</span> : null}
          {planName !== '' ? <Tag tone="neutral">{planName}</Tag> : null}
        </div>
      ) : null}
      {planStatus !== '' ? <p className="cc-usagePlanStatus">{planStatus}</p> : null}

      {!entry.configured ? <p className="cc-usageHint">{t('usageUnconfigured')}</p> : null}

      {report.blocked !== undefined ? (
        <Notice tone="error" role="alert" title={blockedTitle(report.blocked, t)}>
          <p>{blockedHint(report.blocked, t)}</p>
          {report.failures.length > 0 ? (
            <p className="cc-noticeDetail" title={report.failures.join('; ')}>
              {report.failures.join(' · ')}
            </p>
          ) : null}
        </Notice>
      ) : null}

      {hasBalance || hasWindows || hasStats ? (
        <div className="cc-usageSurface">
          {hasBalance || activeUsage !== undefined ? (
            <div className={hasBothHero ? 'cc-usageHero' : 'cc-usageHero cc-usageHeroSingle'}>
              {hasBalance ? (
                <div className={depleted ? 'cc-balance cc-balanceEmpty' : 'cc-balance'}>
                  <div className="cc-balanceRow">
                    <span className="cc-balanceLabel">{label}</span>
                    {updatedText !== '' && !hasBothHero ? <span className="cc-balanceLabel">{updatedText}</span> : null}
                  </div>
                  {credits !== undefined ? (
                    <>
                      <span className="cc-balanceValue">{monthlyKnown ? formatMoney(Math.max(0, credits.monthlyCredits)) : '—'}</span>
                      <span className="cc-balanceSub">
                        {`${t('usagePurchased')} ${credits.purchasedReported === false ? '—' : formatMoney(credits.purchasedCredits)} · ${t('usageFree')} ${credits.freeReported === false ? '—' : formatMoney(credits.freeCredits)}`}
                      </span>
                    </>
                  ) : null}
                  {depleted ? <p className="cc-balanceNote" role="status">{t('usageMonthlyDepleted')}</p> : null}
                </div>
              ) : null}

              {activeUsage !== undefined ? (
                <div className="cc-usageHeroSpend">
                  <div className="cc-usageStatsHead">
                    <span className="cc-balanceLabel">{activeScope === 'today' ? t('usageTodaySpend') : t('usageCost')}</span>
                    {hasBothUsage ? (
                      <div className="cc-usageSeg" role="group" aria-label={t('usageToday')}>
                        <button
                          type="button"
                          className={activeScope === 'today' ? 'cc-usageSegBtn cc-usageSegBtnActive' : 'cc-usageSegBtn'}
                          aria-pressed={activeScope === 'today'}
                          onClick={() => setUsageScope('today')}
                        >
                          {t('usageToday')}
                        </button>
                        <button
                          type="button"
                          className={activeScope === 'period' ? 'cc-usageSegBtn cc-usageSegBtnActive' : 'cc-usageSegBtn'}
                          aria-pressed={activeScope === 'period'}
                          onClick={() => setUsageScope('period')}
                        >
                          {t('usagePeriodSection')}
                        </button>
                      </div>
                    ) : updatedText !== '' ? <span className="cc-balanceLabel">{updatedText}</span> : null}
                  </div>
                  <div className="cc-usageHeroValueRow">
                    <span
                      className="cc-balanceValue"
                      title={Number(activeUsage.totalCost.toFixed(2)) !== Number(activeUsage.totalCost.toFixed(4)) ? formatMoneyExact(activeUsage.totalCost) : undefined}
                    >
                      {formatMoney(activeUsage.totalCost)}
                    </span>
                    <span className="cc-balanceSub">{formatTokensCompact(activeUsage.totalTokensIn + activeUsage.totalTokensOut)} tok</span>
                  </div>
                  <span className="cc-usageHeroMeta" title={usageTitle}>
                    {`${formatCompactCount(activeUsage.totalCount)} ${t('usageRequests')} · ${formatSuccessRate(activeUsage.successRate)}% · ${formatTokensCompact(activeUsage.totalTokensIn)} ${t('usageTokensIn')} / ${formatTokensCompact(activeUsage.totalTokensOut)} ${t('usageTokensOut')}`}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}

          {hasWindows && credits !== undefined ? (
            <div className={hasBalance || activeUsage !== undefined ? 'cc-usageWindows cc-usageWindowsSplit' : 'cc-usageWindows'}>
              {credits.fiveHour !== undefined ? (
                <UsageWindow label={t('usageFiveHour')} limit={credits.fiveHour} t={t} />
              ) : null}
              {credits.weekly !== undefined ? (
                <UsageWindow label={t('usageWeekly')} limit={credits.weekly} t={t} />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {showPartial ? (
        <p className="cc-usagePartial" title={report.failures.join('; ')}>{t('usagePartial')}</p>
      ) : null}
    </div>
  )
}

function blockedTitle(reason: CommandCodeUsageReport['blocked'], t: Translate<SettingsCommandCodeKey>): string {
  if (reason === 'invalid-key') return t('usageKeyInvalid')
  if (reason === 'service-unavailable') return t('usageServiceUnavailable')
  if (reason === 'invalid-response') return t('usageInvalidResponse')
  return t('usageNetworkError')
}

function blockedHint(reason: CommandCodeUsageReport['blocked'], t: Translate<SettingsCommandCodeKey>): string {
  if (reason === 'invalid-key') return t('usageKeyInvalidHint')
  if (reason === 'service-unavailable') return t('usageServiceUnavailableHint')
  if (reason === 'invalid-response') return t('usageInvalidResponseHint')
  return t('usageNetworkHint')
}

/**
 * Checkbox multi-select dropdown over `Menu` (with its own `search` field)
 * plus `Tag` primitives.
 */
function ModelMultiSelect({ id, selected: committed, catalog, disabled, deferCommit = false, ownerOf, showZdr = false, t, onSelect, onEmpty }: {
  id: string
  selected: string[]
  catalog: CatalogModelOption[]
  disabled: boolean
  deferCommit?: boolean
  ownerOf?: (modelId: string) => string | undefined
  /** Label each option with the snapshot's ZDR capability (issue #155). */
  showZdr?: boolean
  t: Translate<SettingsCommandCodeKey>
  onSelect(ids: string[]): void
  /**
   * Called instead of `onSelect` when the last selected model is deselected by
   * a row, group or batch action. Only the visible-models card passes it: there
   * an empty allowlist means "show all", so "nothing selected" has to be staged
   * as its own state or the dropdown would re-check everything on the spot.
   */
  onEmpty?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<string[] | undefined>(undefined)
  const selected = draft ?? committed
  useEffect(() => {
    if (open) setQuery('')
  }, [open])
  /**
   * Land a selection and drop the search text with it: the query is a way to
   * find a row, not a filter the user has to clear by hand before the next
   * pick. An empty result means the deselected end of the card (`onEmpty`),
   * never an empty allowlist — see `hideAllVisibleModels`.
   */
  const commit = (ids: string[]) => {
    setQuery('')
    if (ids.length === 0 && onEmpty !== undefined) onEmpty()
    else onSelect(ids)
  }
  const close = () => {
    setOpen(false)
    if (draft !== undefined) {
      setDraft(undefined)
      const changed = draft.length !== committed.length || draft.some((modelId) => !committed.includes(modelId))
      if (changed) commit(draft)
    }
  }
  const tiers = useMemo(
    () => Object.fromEntries(
      catalog.flatMap((model) => model.tier === undefined ? [] : [[model.id, model.tier] as const]),
    ),
    [catalog],
  )
  const options = buildModelSelectOptions(catalog, selected, query)
  const groups = groupModelSelectOptions(options, (modelId) => tierHeadingFor(modelId, tiers))
  const GROUP_ENTRY_PREFIX = '__cc-group:'
  const BATCH_TOGGLE_ALL_ID = '__cc-batch:toggle-all'
  const BATCH_INVERT_ID = '__cc-batch:invert'
  const groupIdsByEntryId = new Map<string, string[]>()
  const visibleOptionIds = options.map((option) => option.value)
  const visibleState = groupSelectionState(selected, visibleOptionIds)
  const selectedSet = new Set(selected)
  const items: MenuEntry[] = groups.flatMap((group) => {
    const groupIds = group.options.map((option) => option.value)
    const groupHeader: MenuEntry[] = []
    if (group.heading !== undefined) {
      const entryId = `${GROUP_ENTRY_PREFIX}${group.heading}`
      groupIdsByEntryId.set(entryId, groupIds)
      const state = groupSelectionState(selected, groupIds)
      const selectedInGroup = groupIds.reduce((sum, id) => sum + (selectedSet.has(id) ? 1 : 0), 0)
      groupHeader.push({
        id: entryId,
        label: (
          <span className="cc-groupToggleRow">
            <span className="cc-groupToggleMain">
              <input
                type="checkbox"
                className="cc-check"
                checked={state === 'all'}
                data-indeterminate={state === 'partial' ? 'true' : undefined}
                readOnly
                tabIndex={-1}
              />
              <span>{group.heading}</span>
            </span>
            <span className="cc-groupToggleMeta">
              <span>{selectedInGroup}/{groupIds.length}</span>
              <span>{state === 'all' ? t('modelGroupToggleNone') : t('modelGroupToggleAll')}</span>
            </span>
          </span>
        ),
      })
    }
    return [
      ...groupHeader,
    ...group.options.map((option) => ({
      id: option.value,
      label: (
        <span className="cc-checkRow">
          <input
            type="checkbox"
            className="cc-check"
            checked={selected.includes(option.value)}
            readOnly
            tabIndex={-1}
          />
          <span className="cc-checkName">{option.label}</span>
          {option.stale ? <Tag tone="warning">{t('modelStale')}</Tag> : null}
          {showZdr && option.zdr !== undefined ? (
            <Tag tone={option.zdr ? 'success' : 'warning'}>
              {option.zdr ? t('zdrSupportedTag') : t('zdrUnsupportedTag')}
            </Tag>
          ) : null}
          {option.allowance !== undefined ? (
            <span title={t('modelAllowanceTitle')}>
              <Tag tone="outline">{t('modelAllowance', { amount: option.allowance })}</Tag>
            </span>
          ) : null}
          {!selected.includes(option.value) && ownerOf?.(option.value) !== undefined ? (
            <Tag tone="outline">{t('accountModelOwner', { name: ownerOf(option.value)! })}</Tag>
          ) : null}
        </span>
      ),
    })),
    ]
  })
  const footer: MenuEntry[] = options.length === 0
    ? []
    : [
        {
          id: BATCH_TOGGLE_ALL_ID,
          label: (
            <span className="cc-batchAction">
              {visibleState === 'all'
                ? t('modelDeselectAll', { count: visibleOptionIds.length })
                : t('modelSelectAll', { count: visibleOptionIds.length })}
            </span>
          ),
        },
        {
          id: BATCH_INVERT_ID,
          label: (
            <span className="cc-batchAction">
              {t('modelInvertSelection', { count: visibleOptionIds.length })}
            </span>
          ),
        },
      ]
  return (
    <Menu
      open={open}
      onClose={close}
      search={{
        label: t('modelSearchPlaceholder'),
        // The primitive draws a bare X for this label; show it only while
        // there IS text to clear, and style it as the localized "clear search"
        // text instead (page-styles `.cc-modelMenu`), so an idle menu has no
        // top-right X that reads like a dialog close button.
        clearLabel: query === '' ? undefined : t('modelSearchClear'),
        value: query,
        onChange: setQuery,
        emptyMessage: t('modelSearchEmpty'),
      }}
      listClassName="cc-modelMenu"
      onSelect={(entryId) => {
        const next = entryId === BATCH_TOGGLE_ALL_ID
          ? toggleModelGroupSelection(selected, visibleOptionIds)
          : entryId === BATCH_INVERT_ID
            ? invertModelSelection(selected, visibleOptionIds)
            : groupIdsByEntryId.has(entryId)
              ? toggleModelGroupSelection(selected, groupIdsByEntryId.get(entryId)!)
              : toggleModelSelection(selected, entryId)
        if (deferCommit) setDraft(next)
        else commit(next)
      }}
      selectedIds={selected}
      items={items}
      footer={footer}
      portal
      anchor={
        <span className="cc-modelSelectAnchor">
          <button
            id={id}
            type="button"
            className="cc-selector"
            disabled={disabled || catalog.length === 0}
            onClick={() => (open ? close() : setOpen(true))}
          >
            <span className="cc-selectorText">
              {selected.length === 0 ? t('modelPick') : t('modelCount', { count: selected.length })}
            </span>
            <IconChevronDownOutlineRegular size={12} className="cc-selectorChevron" />
          </button>
        </span>
      }
    />
  )
}

/** Visible-model allowlist row. */
function VisibleModelsRow({ t, state, disabled, onSelect, onClear, onHideAll }: {
  t: Translate<SettingsCommandCodeKey>
  state: SettingsPageState
  disabled: boolean
  onSelect(ids: string[]): void
  onClear(): void
  onHideAll(): void
}) {
  const count = state.visibleModels.length
  const total = state.catalogModels.length
  const pickT: Translate<SettingsCommandCodeKey> = (key, params) => {
    if (key === 'modelPick' || key === 'modelCount') {
      if (state.visibleModelsAll) return t('visibleModelsShowAll')
      if (total > 0 && count <= total) return t('visibleModelsCountOf', { count, total })
      return t('visibleModelsCount', { count })
    }
    return t(key, params)
  }
  const readiness = { catalogIds: state.catalogModels.map((model) => model.id), catalogFailed: state.catalogFailed }
  const staleIds = staleModelIds(state.visibleModels, readiness)
  const catalogReady = catalogIsReady(readiness)
  return (
    <SettingRow
      title={t('visibleModelsTitle')}
      titleFor="cc-visible-models"
      description={
        staleIds.length > 0 && catalogReady ? <p>{t('visibleModelsStaleHint', { count: staleIds.length })}</p> : undefined
      }
      error={state.catalogFailed ? t('modelCatalogFailed') : undefined}
      control={
        <>
          {catalogReady && staleIds.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="cc-press"
              disabled={disabled}
              onClick={() => onSelect(state.visibleModels.filter((id) => !staleIds.includes(id)))}
            >
              {t('visibleModelsCleanStale', { count: staleIds.length })}
            </Button>
          ) : null}
          {!state.visibleModelsAll ? (
            <Button variant="ghost" size="sm" className="cc-press" disabled={disabled} onClick={onClear}>
              {t('visibleModelsShowAll')}
            </Button>
          ) : null}
          <ModelMultiSelect
            id="cc-visible-models"
            selected={state.visibleModels}
            catalog={state.catalogModels}
            disabled={disabled}
            t={pickT}
            onSelect={onSelect}
            onEmpty={onHideAll}
          />
        </>
      }
    />
  )
}

/**
 * Native flat group (`PluginInventorySettingsTab.group` geometry): `0.5px`
 * hairline divider between groups, instant `hidden` toggle, `160ms` chevron.
 *
 * `bodyClassName` is the group body's escape hatch for the one place whose
 * geometry is not the default gutter — the accounts block renders surface
 * cards, not text rows (see `.cc-accountGroupBody` in `page-styles`).
 */
function FoldableGroup({ id, title, expanded, onToggle, badges, action, bodyClassName, children }: {
  id: FoldGroup
  title: string
  expanded: boolean
  onToggle(): void
  badges?: ReactNode
  action?: ReactNode
  bodyClassName?: string
  children: ReactNode
}) {
  const titleId = `cc-group-${id}-title`
  const bodyId = `cc-group-${id}-body`
  return (
    <section className="cc-group" aria-labelledby={titleId}>
      <div className="cc-groupHead">
        <h3 className="cc-groupHeading">
          <button type="button" className="cc-disclosure" aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle}>
            <IconChevronDownOutlineRegular
              size={14}
              className={expanded ? 'cc-foldChevron' : 'cc-foldChevron cc-foldChevronClosed'}
            />
            <span id={titleId} className="cc-groupTitle">{title}</span>
            {badges}
          </button>
        </h3>
        {action}
      </div>
      <div id={bodyId} className={bodyClassName === undefined ? 'cc-groupBody' : `cc-groupBody ${bodyClassName}`} hidden={!expanded}>
        {children}
      </div>
    </section>
  )
}

function GroupSummary({ parts }: { parts: readonly (string | undefined)[] }) {
  const text = parts.filter((part): part is string => part !== undefined && part !== '').join(' · ')
  return text === '' ? null : <span className="cc-groupSummary">{text}</span>
}

function overriddenText(count: number, t: Translate<SettingsCommandCodeKey>): string | undefined {
  if (count === 0) return undefined
  return count === 1 ? t('groupOverriddenOne') : t('groupOverriddenMany', { count })
}

function InvalidBadge({ show, t }: { show: boolean; t: Translate<SettingsCommandCodeKey> }) {
  return show ? <Tag tone="danger">{t('groupInvalid')}</Tag> : null
}

interface FormCardProps {
  state: SettingsPageState
  disabled: boolean
  t: Translate<SettingsCommandCodeKey>
  onEdit(field: string, text: string): void
  onReset(field: string): void
}

export interface FoldProps {
  expanded: boolean
  onToggle(): void
}

/** 模型显示配置: the plan filter, the custom visible range and the custom display names. */
function ModelsCard({ state, disabled, t, onEdit, onReset, onSelect, onClear, onHideAll, onNames, expanded, onToggle }: FormCardProps & FoldProps & {
  onSelect(ids: string[]): void
  onClear(): void
  onHideAll(): void
  onNames(next: Record<string, string>): void
}) {
  return (
    <FoldableGroup
      id="models"
      title={t('modelsTitle')}
      expanded={expanded}
      onToggle={onToggle}
      badges={
        <>
          <GroupSummary
            parts={[
              state.visibleModelsAll ? t('visibleModelsSummaryAll') : t('visibleModelsSummary', { count: state.visibleModels.length }),
              overriddenText(modelsOverriddenCount(state), t),
            ]}
          />
        </>
      }
    >
      <div className="cc-rows">
        <ToggleField
          id="cc-filter-models-by-plan"
          label={t('filterModelsByPlan')}
          state={state.filterModelsByPlan}
          disabled={disabled}
          defaultChecked
          onEdit={(text) => onEdit('filterModelsByPlan', text)}
          onReset={() => onReset('filterModelsByPlan')}
          t={t}
        />
        <VisibleModelsRow t={t} state={state} disabled={disabled} onSelect={onSelect} onClear={onClear} onHideAll={onHideAll} />
      </div>
      <ModelNamesCard state={state} disabled={disabled} t={t} onNames={onNames} />
    </FoldableGroup>
  )
}

/**
 * Header of one per-model list: title, how many entries it holds, and the add
 * button pinned to the control edge. Reading the count here means an empty
 * list still looks like a table with nothing in it rather than like a heading
 * (the empty line under it says what "nothing" means).
 */
function ModelListHead({ title, count, addLabel, addDisabled, onAdd, t }: {
  title: string
  count: number
  addLabel: string
  addDisabled: boolean
  onAdd(): void
  t: Translate<SettingsCommandCodeKey>
}) {
  return (
    <div className="cc-listHead">
      <span className="cc-listTitle">{title}</span>
      <span className="cc-listCount">{count === 1 ? t('listCountOne') : t('listCountMany', { count })}</span>
      <Button
        variant="ghost"
        size="sm"
        className="cc-press cc-listAdd"
        icon={<IconPlusOutlineRegular size={13} />}
        disabled={addDisabled}
        onClick={onAdd}
      >
        {addLabel}
      </Button>
    </div>
  )
}

/**
 * One-line staged value row — `标签 ⓘ ……… 重置 [ 输入框 ]`.
 *
 * The host's `SettingsValueField` stacks its input under the label; that shape
 * made the two model defaults the heaviest object in the group (two half-page
 * boxes for values like `200K`), and it was the one part of the models redesign
 * that did not land. These two rows borrow the switch row's anatomy instead, so
 * every row in the group ends on the same control edge. Everything the
 * primitive gave us is kept: `<label for>`, the ⓘ toast help, `aria-invalid`,
 * `aria-describedby`, the reset, `inputMode="numeric"`.
 */
function SettingsRowField({ id, label, hint, text, overridden, invalid, invalidLabel, resetLabel, placeholder, disabled, numeric, t, onEdit, onReset }: {
  id: string
  label: string
  hint?: string | undefined
  text: string
  overridden: boolean
  invalid: boolean
  invalidLabel: string
  resetLabel: string
  placeholder?: string | undefined
  disabled: boolean
  numeric?: boolean
  t: Translate<SettingsCommandCodeKey>
  onEdit(text: string): void
  onReset(): void
}) {
  const messageId = `${id}-message`
  const describedBy = invalid ? messageId : undefined
  return (
    <SettingRow
      title={label}
      titleFor={id}
      tag={hint === undefined || hint === '' ? undefined : (
        <HelpToastButton help={hint} helpLabel={t('helpShowFor', { label })} />
      )}
      error={invalid ? invalidLabel : undefined}
      errorId={invalid ? messageId : undefined}
      control={
        <>
          {overridden ? (
            <button type="button" className="cc-resetLink" disabled={disabled} onClick={onReset}>
              {resetLabel}
            </button>
          ) : null}
          <input
            id={id}
            className="cc-fieldInput cc-fieldRowInput"
            type="text"
            inputMode={numeric === true ? 'numeric' : undefined}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            placeholder={placeholder ?? ''}
            value={text}
            disabled={disabled}
            onChange={(event) => onEdit(event.target.value)}
          />
        </>
      }
    />
  )
}

/**
 * 上下文配置: the global window first, then the dedicated per-model windows
 * directly below it, and the single-turn output ceiling last. The two per-model
 * tables keep the shared column tracks, so the context group reads as one
 * table even though the output field sits below it.
 */
function ContextSettingsCard({
  state, disabled, t, onEdit, onReset, onOverrides, expanded, onToggle,
}: FormCardProps & FoldProps & {
  onOverrides(next: Record<string, string>): void
}) {
  const rows = state.contextWindowOverrides
  const used = new Set(rows.map((row) => row.model))
  const available = allowlistedModels(state.catalogModels, state.visibleModels, state.visibleModelsAll)
    .filter((model) => !used.has(model.id))
  const asMap = (): Record<string, string> => Object.fromEntries(rows.map((row) => [row.model, row.text]))
  const setText = (model: string, text: string) => onOverrides({ ...asMap(), [model]: text })
  const setModel = (from: string, to: string) => {
    if (to === '' || to === from || used.has(to)) return
    const next: Record<string, string> = {}
    for (const row of rows) next[row.model === from ? to : row.model] = row.text
    onOverrides(next)
  }
  const removeRow = (model: string) => {
    const next = asMap()
    delete next[model]
    onOverrides(next)
  }
  const addRow = () => {
    const model = available[0]
    if (model === undefined) return
    onOverrides({ ...asMap(), [model.id]: '' })
  }
  const labelOf = (model: string): string => {
    const entry = state.catalogModels.find((candidate) => candidate.id === model)
    return entry === undefined ? `${model} · ${t('modelStale')}` : `${entry.name} (${model})`
  }
  return (
    <FoldableGroup
      id="context"
      title={t('contextTitle')}
      expanded={expanded}
      onToggle={onToggle}
      badges={
        <>
          <GroupSummary parts={[overriddenText(contextOverriddenCount(state), t)]} />
          <InvalidBadge show={!expanded && contextGroupInvalid(state)} t={t} />
        </>
      }
    >
      <div className="cc-block cc-blockRows">
        <SettingsRowField
          id="cc-context-window"
          label={t('contextWindow')}
          hint={t('contextWindowHint')}
          placeholder={t('placeholderCatalog')}
          resetLabel={t('reset')}
          invalidLabel={invalidCopy(state.contextWindow.invalidReason, t, 'context')}
          disabled={disabled}
          numeric
          t={t}
          {...state.contextWindow}
          onEdit={(text) => onEdit('contextWindow', text)}
          onReset={() => onReset('contextWindow')}
        />
      </div>

      <div className="cc-block cc-list">
        <ModelListHead
          title={t('contextOverridesTitle')}
          count={rows.length}
          addLabel={t('contextOverrideAdd')}
          addDisabled={disabled || available.length === 0}
          onAdd={addRow}
          t={t}
        />
        {state.catalogFailed ? (
          <p className="cc-listHint">{t('contextOverrideNoCatalog')}</p>
        ) : rows.length === 0 ? (
          <p className="cc-listHint">{t('contextOverrideEmpty')}</p>
        ) : null}
        {rows.length > 0 ? (
          <>
            <div className="cc-overrideCols">
              <span className="cc-listColName">{t('contextOverrideModel')}</span>
              <span className="cc-listColValue">{t('contextOverrideValue')}</span>
              <span aria-hidden="true" />
            </div>
            <div className="cc-listRows">
              {rows.map((row) => (
                <div className="cc-modelEntry" key={row.model}>
                  <span className="cc-contextSelect">
                    <select
                      className="cc-fieldInput cc-contextModel"
                      value={row.model}
                      aria-label={t('contextOverrideModel')}
                      disabled={disabled}
                      onChange={(event) => setModel(row.model, event.target.value)}
                    >
                      <option value={row.model}>{labelOf(row.model)}</option>
                      {available.map((model) => (
                        <option key={model.id} value={model.id}>{labelOf(model.id)}</option>
                      ))}
                    </select>
                    <IconChevronDownOutlineRegular size={12} className="cc-contextCaret" />
                  </span>
                  <input
                    className={row.invalid ? 'cc-fieldInput cc-fieldInputNum cc-fieldInputInvalid' : 'cc-fieldInput cc-fieldInputNum'}
                    type="text"
                    aria-label={t('contextOverrideValue')}
                    aria-invalid={row.invalid || undefined}
                    placeholder={t('unitTokens')}
                    value={row.text}
                    disabled={disabled}
                    onChange={(event) => setText(row.model, event.target.value)}
                  />
                  <button
                    type="button"
                    className="cc-iconButton cc-iconButtonDanger"
                    aria-label={t('contextOverrideRemove')}
                    disabled={disabled}
                    onClick={() => removeRow(row.model)}
                  >
                    <IconTrashOutlineRegular size={14} />
                  </button>
                  {row.invalid ? <p className="cc-rowError cc-contextError">{invalidCopy(row.invalidReason, t, 'context')}</p> : null}
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>

      <div className="cc-block cc-blockRows">
        <SettingsRowField
          id="cc-max-output-tokens"
          label={t('maxOutputTokens')}
          hint={t('maxOutputTokensHint')}
          placeholder={t('placeholderAuto')}
          resetLabel={t('reset')}
          invalidLabel={invalidCopy(state.maxOutputTokens.invalidReason, t, 'output')}
          disabled={disabled}
          numeric
          t={t}
          {...state.maxOutputTokens}
          onEdit={(text) => onEdit('maxOutputTokens', text)}
          onReset={() => onReset('maxOutputTokens')}
        />
      </div>
    </FoldableGroup>
  )
}

/** Per-model custom display names (issue #121), sharing the concentric `cc-modelEntry` row shape. */
function ModelNamesCard({ state, disabled, t, onNames }: Pick<FormCardProps, 'state' | 'disabled' | 't'> & {
  onNames(next: Record<string, string>): void
}) {
  const rows = state.modelNames
  const used = new Set(rows.map((row) => row.model))
  const available = allowlistedModels(state.catalogModels, state.visibleModels, state.visibleModelsAll)
    .filter((model) => !used.has(model.id))
  const asMap = (): Record<string, string> => Object.fromEntries(rows.map((row) => [row.model, row.text]))
  const setText = (model: string, text: string) => onNames({ ...asMap(), [model]: text })
  const setModel = (from: string, to: string) => {
    if (to === '' || to === from || used.has(to)) return
    const next: Record<string, string> = {}
    for (const row of rows) next[row.model === from ? to : row.model] = row.text
    onNames(next)
  }
  const removeRow = (model: string) => {
    const next = asMap()
    delete next[model]
    onNames(next)
  }
  const addRow = () => {
    const model = available[0]
    if (model === undefined) return
    onNames({ ...asMap(), [model.id]: '' })
  }
  const labelOf = (model: string): string => {
    const entry = state.catalogModels.find((candidate) => candidate.id === model)
    return entry === undefined ? `${model} · ${t('modelStale')}` : `${entry.name} (${model})`
  }
  return (
    <div className="cc-block cc-list">
      <ModelListHead
        title={t('modelNamesTitle')}
        count={rows.length}
        addLabel={t('modelNamesAdd')}
        addDisabled={disabled || available.length === 0}
        onAdd={addRow}
        t={t}
      />
      {state.catalogFailed ? (
        <p className="cc-listHint">{t('modelNamesNoCatalog')}</p>
      ) : rows.length === 0 ? (
        <p className="cc-listHint">{t('modelNamesEmpty')}</p>
      ) : null}
      {rows.length > 0 ? (
        <>
          <div className="cc-overrideCols">
            <span className="cc-listColName">{t('modelNamesModel')}</span>
            <span className="cc-listColValue cc-listColValueStart">{t('modelNamesValue')}</span>
            <span aria-hidden="true" />
          </div>
          <div className="cc-listRows">
            {rows.map((row) => (
              <div className="cc-modelEntry" key={row.model}>
                <span className="cc-contextSelect">
                  <select
                    className="cc-fieldInput cc-contextModel"
                    value={row.model}
                    aria-label={t('modelNamesModel')}
                    disabled={disabled}
                    onChange={(event) => setModel(row.model, event.target.value)}
                  >
                    <option value={row.model}>{labelOf(row.model)}</option>
                    {available.map((model) => (
                      <option key={model.id} value={model.id}>{labelOf(model.id)}</option>
                    ))}
                  </select>
                  <IconChevronDownOutlineRegular size={12} className="cc-contextCaret" />
                </span>
                <input
                  className="cc-fieldInput"
                  type="text"
                  aria-label={t('modelNamesValue')}
                  value={row.text}
                  disabled={disabled}
                  onChange={(event) => setText(row.model, event.target.value)}
                />
                <button
                  type="button"
                  className="cc-iconButton cc-iconButtonDanger"
                  aria-label={t('modelNamesRemove')}
                  disabled={disabled}
                  onClick={() => removeRow(row.model)}
                >
                  <IconTrashOutlineRegular size={14} />
                </button>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}

/**
 * 高级设置: the privacy, web-search and display switches that used to live in
 * the removed 集成与显示 group, followed by the image-cache switch. The API
 * base and the three network limits are deliberately not rendered here; the
 * stored values keep working.
 */
function AdvancedSection({ state, disabled, t, onEdit, onReset, expanded, onToggle, onZdrOverrides }: FormCardProps & FoldProps & {
  onZdrOverrides(ids: string[]): void
}) {
  return (
    <FoldableGroup
      id="advanced"
      title={t('advancedSettings')}
      expanded={expanded}
      onToggle={onToggle}
      badges={<GroupSummary parts={[overriddenText(advancedOverriddenCount(state), t)]} />}
    >
      <div className="cc-rows">
        <ToggleField
          id="cc-zdr"
          label={t('zdr')}
          hint={t('zdrHint')}
          state={state.zdr}
          disabled={disabled}
          defaultChecked={false}
          onEdit={(text) => onEdit('zdr', text)}
          onReset={() => onReset('zdr')}
          t={t}
        />
        {/* Issue #155: the global switch's per-model exceptions. The picker
            editor is the same multi-select the model visibility row uses;
            the hint makes clear an exception removes the ZDR protection. */}
        <SettingRow
          title={t('zdrOverridesTitle')}
          titleFor="cc-zdr-overrides"
          description={t('zdrOverridesHint')}
          control={
            <ModelMultiSelect
              id="cc-zdr-overrides"
              selected={state.zdrOverrides}
              catalog={state.catalogModels}
              disabled={disabled}
              t={t}
              onSelect={onZdrOverrides}
              showZdr
            />
          }
        />
        <ToggleField
          id="cc-web-search"
          label={t('webSearch')}
          hint={t('webSearchHint')}
          state={state.webSearch}
          disabled={disabled}
          defaultChecked
          onEdit={(text) => onEdit('webSearch', text)}
          onReset={() => onReset('webSearch')}
          t={t}
        />
        <ToggleField
          id="cc-show-sidebar-quota"
          label={t('showSidebarQuota')}
          state={state.showSidebarQuota}
          disabled={disabled}
          defaultChecked={false}
          onEdit={(text) => onEdit('showSidebarQuota', text)}
          onReset={() => onReset('showSidebarQuota')}
          t={t}
        />
        <ToggleField
          id="cc-offload-seen-images-for-cache"
          label={t('offloadSeenImagesForCache')}
          hint={t('offloadSeenImagesForCacheHint')}
          state={state.offloadSeenImagesForCache}
          disabled={disabled}
          defaultChecked={false}
          onEdit={(text) => onEdit('offloadSeenImagesForCache', text)}
          onReset={() => onReset('offloadSeenImagesForCache')}
          t={t}
        />
      </div>
    </FoldableGroup>
  )
}

interface AccountRowModel {
  id: string
  label: string
  ref: string | undefined
  isDefault: boolean
  managed: boolean
  configured: boolean
  storedKey: boolean
  credentialKnown: boolean
  keyWritable: boolean
  usage: CommandCodeAccountUsage | undefined
}

/**
 * The slot id the Host gives an account that has a literal key and no reference
 * name (`src/index.ts` `slots()`: `refName ?? `account-${index + 2}``). Those are
 * the only accounts the settings document cannot express as a row of its own.
 */
const POSITIONAL_ACCOUNT_ID = /^account-\d+$/

function accountRows(state: SettingsPageState, usage: UsagePageState, t: Translate<SettingsCommandCodeKey>): AccountRowModel[] {
  const report = new Map((usage.report?.accounts ?? []).map((entry) => [entry.id, entry]))
  const defaultUsage = report.get('default')
  const rows: AccountRowModel[] = [{
    id: 'default',
    label: t('accountDefault'),
    ref: undefined,
    isDefault: true,
    managed: true,
    configured: state.apiKeyConfigured || defaultUsage?.configured === true,
    storedKey: state.apiKeyConfigured,
    credentialKnown: state.apiKeyKnown || typeof defaultUsage?.configured === 'boolean',
    keyWritable: state.apiKeyWritable,
    usage: defaultUsage,
  }]
  for (const account of state.accounts) {
    const entry = report.get(account.id)
    rows.push({
      id: account.id,
      label: account.label,
      ref: account.ref,
      isDefault: false,
      managed: true,
      configured: account.configured || entry?.configured === true,
      storedKey: account.configured,
      credentialKnown: account.credentialKnown || typeof entry?.configured === 'boolean',
      keyWritable: account.writable,
      usage: entry,
    })
  }
  const known = new Set(rows.map((row) => row.id))
  for (const entry of usage.report?.accounts ?? []) {
    if (known.has(entry.id)) continue
    // 设置文档里一定有「按引用名」的账号；报告里带了引用名却对不上的条目只能是旧
    // 快照（删除之前发出的报告，或镜像还没收到变更）。把它画成没有操作入口的一行
    // 只会让用户以为账号还在——设置已经确认的事实优先。宿主给没有引用名的字面量
    // 账号编号为 `account-N`，那才是设置页无法表达、只能靠报告展示的行。
    // 当前选中的账户始终保留：它的「取消固定」入口必须可达，否则页面会锁在一个
    // 用户看不见的行上。
    if (state.available && entry.id !== state.activeAccount && !POSITIONAL_ACCOUNT_ID.test(entry.id)) continue
    known.add(entry.id)
    rows.push({
      id: entry.id,
      label: entry.label,
      ref: undefined,
      isDefault: false,
      managed: false,
      configured: entry.configured,
      storedKey: false,
      credentialKnown: true,
      keyWritable: false,
      usage: entry,
    })
  }
  return rows
}

/** Semantic `StateDot` state for an account row; undefined on quiet standby rows. */
function accountDotState(row: AccountRowModel): StateDotState | undefined {
  const entry = row.usage
  if (entry?.mark === 'invalid-credential') return 'error'
  if (entry !== undefined && (entry.mark !== '' || entry.cooldownUntil > 0)) return 'warning'
  if (row.configured && entry?.active === true) return 'done'
  return undefined
}

function statusDotTitle(row: AccountRowModel, t: Translate<SettingsCommandCodeKey>): string | undefined {
  const entry = row.usage
  if (entry?.mark === 'invalid-credential') return t('usageInvalidKey')
  if (entry !== undefined && (entry.mark !== '' || entry.cooldownUntil > 0)) return t('usageCooldown')
  if (!row.credentialKnown) return t('writeStateUnknown')
  if (!row.configured) return t('apiKeyUnset')
  return entry?.active === true ? t('usageActive') : undefined
}

function MiniMeter({ label, limit }: { label: string; limit: NonNullable<CommandCodeCredits['fiveHour']> }) {
  const ratio = windowRatio(limit.used, limit.cap)
  const percent = limit.cap > 0 ? `${Math.round(ratio * 100)}%` : formatMoney(limit.used)
  return (
    <span className="cc-miniMeter" title={limit.cap > 0 ? `${formatMoney(limit.used)} / ${formatMoney(limit.cap)}` : undefined}>
      <span className="cc-miniMeterLabel">{label}</span>
      <span className="cc-miniMeterTrack" aria-hidden="true">
        <span className={limit.exceeded ? 'cc-miniMeterFill cc-usageBarFillWarn' : 'cc-miniMeterFill'} style={{ transform: `translateX(${(ratio - 1) * 100}%)` }} />
      </span>
      <span className="cc-miniMeterValue">{percent}</span>
    </span>
  )
}

function MonthlyBalance({ label, remaining }: { label: string; remaining: number }) {
  return (
    <span className="cc-miniMeterPlain">
      <span className="cc-miniMeterLabel">{label}</span>
      <span className="cc-miniMeterValue">{formatMoney(Math.max(0, remaining))}</span>
    </span>
  )
}

/** Single-input inline form over `Input` + `Button` primitives. */
function InlineInput({ id, label, secret, initial, placeholder, confirmLabel, disabled, t, onSubmit, onCancel }: {
  id: string
  label: string
  secret?: boolean
  initial?: string
  placeholder?: string
  confirmLabel: string
  disabled: boolean
  t: Translate<SettingsCommandCodeKey>
  onSubmit(value: string): void
  onCancel(): void
}) {
  const [value, setValue] = useState(initial ?? '')
  const [visible, setVisible] = useState(false)
  const ready = value.trim() !== ''
  return (
    <form
      className="cc-inlineForm"
      onSubmit={(event) => {
        event.preventDefault()
        if (ready && !disabled) onSubmit(value)
      }}
    >
      <Input
        id={id}
        className="cc-panelInput"
        type={secret && !visible ? 'password' : 'text'}
        aria-label={label}
        autoComplete="new-password"
        spellCheck={false}
        autoFocus
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
        }}
      />
      <div className="cc-inlineActions">
        {secret && value !== '' ? (
          <Button variant="ghost" size="sm" className="cc-press" type="button" onClick={() => setVisible((shown) => !shown)}>
            {visible ? t('hide') : t('show')}
          </Button>
        ) : null}
        <span className="cc-spacer" />
        <Button variant="outline" size="sm" className="cc-press" type="button" onClick={onCancel}>{t('cancel')}</Button>
        <Button variant="primary" size="sm" className="cc-press" type="submit" disabled={!ready || disabled}>{confirmLabel}</Button>
      </div>
    </form>
  )
}

type RowMode = 'key' | 'rename' | 'remove' | 'clearKey' | undefined

/** Entity account card (`ModelsSection.rowCard` `R20` + concentric `R10` details + `Modal` confirm). */
function AccountItem({ row, rows, state, usage, login, disabled, pinned, t, actions }: {
  row: AccountRowModel
  rows: readonly AccountRowModel[]
  state: SettingsPageState
  usage: UsagePageState
  login: LoginPageState
  disabled: boolean
  pinned: boolean
  t: Translate<SettingsCommandCodeKey>
  actions: AccountActions
}) {
  const entry = row.usage
  // The serving account is the one to open; a pinned account that is cooling
  // down must not open a second panel beside the account actually serving.
  const inUse = entry?.active === true || (pinned && !rows.some((candidate) => candidate.usage?.active === true))
  const [expanded, setExpanded] = useState(inUse)
  const [menuOpen, setMenuOpen] = useState(false)
  const [mode, setMode] = useState<RowMode>(undefined)
  const userToggled = useRef(false)
  useEffect(() => {
    if (!userToggled.current && inUse) setExpanded(true)
  }, [inUse])
  const toggleExpanded = () => {
    userToggled.current = true
    setExpanded((value) => !value)
  }
  const report = entry?.report
  const accountName = report?.account === undefined ? '' : report.account.userName || report.account.name
  const planName = report?.plan?.name ?? ''
  const credits = report?.credits
  const monthlyReported = credits !== undefined && credits.monthlyReported !== false
  const multi = rows.length > 1
  const loginTarget = row.ref
  const { visible: loginState, busyElsewhere } = loginStateForTarget(login, loginTarget)
  const loginBusy = loginState.phase === 'starting' || loginState.phase === 'waiting'
  const showLogin = loginState.phase !== 'idle'
  const locked = disabled || !row.managed
  const keyActions = !locked && row.keyWritable

  const items: MenuEntry[] = []
  if (row.managed && multi) {
    items.push(pinned
      ? { id: 'unpin', label: t('accountActionUnpin'), disabled: locked }
      : { id: 'pin', label: t('accountActionPin'), disabled: locked || !row.configured })
  }
  if (row.managed) {
    if (items.length > 0) items.push({ type: 'separator', id: 'sep-key' })
    items.push(
      { id: 'login', label: t('accountActionLogin'), disabled: !keyActions || loginBusy || busyElsewhere },
      { id: 'key', label: t('accountActionKey'), disabled: !keyActions },
    )
    if (!row.isDefault) items.push({ id: 'rename', label: t('accountActionRename'), disabled: locked })
    if (row.isDefault && row.storedKey) {
      items.push(
        { type: 'separator', id: 'sep-danger' },
        { id: 'clearKey', label: t('accountActionClearKey'), disabled: !keyActions, danger: true },
      )
    }
    if (!row.isDefault) {
      items.push(
        { type: 'separator', id: 'sep-danger' },
        { id: 'remove', label: t('accountActionRemove'), disabled: locked, danger: true },
      )
    }
  }

  const onAction = (id: string) => {
    setMenuOpen(false)
    if (id === 'pin') void actions.setActive(row.id)
    else if (id === 'unpin') void actions.setActive('')
    else if (id === 'login') actions.beginLogin(loginTarget)
    else if (id === 'key' || id === 'rename' || id === 'remove' || id === 'clearKey') setMode(id)
  }

  const models = state.accountModels[row.id] ?? []
  const ownerOf = (modelId: string): string | undefined => {
    for (const [account, list] of Object.entries(state.accountModels)) {
      if (account === row.id || !list.includes(modelId)) continue
      return rows.find((candidate) => candidate.id === account)?.label ?? account
    }
    return undefined
  }

  const dot = accountDotState(row)
  const itemClass = entry?.mark === 'invalid-credential'
    ? 'cc-accountItem cc-accountItemInvalid'
    : entry?.active
      ? 'cc-accountItem cc-accountItemActive'
      : 'cc-accountItem'

  return (
    <div className={itemClass}>
      <div className="cc-accountHead">
        <button
          type="button"
          className="cc-accountToggle"
          aria-expanded={expanded}
          aria-controls={`cc-account-${row.id}-details`}
          onClick={toggleExpanded}
        >
          {dot !== undefined ? (
            <span title={statusDotTitle(row, t)} style={{ display: 'inline-flex' }}>
              <StateDot state={dot} />
            </span>
          ) : (
            <span className="cc-dotSpacer" aria-hidden="true" />
          )}
          <span className="cc-accountName">{row.label}</span>
          <span className="cc-accountTags">
            {accountName !== '' && accountName !== row.label ? <span className="cc-usageAccount">{accountName}</span> : null}
            {planName !== '' ? <Tag tone="neutral">{planName}</Tag> : null}
            {entry?.active && multi ? <Tag tone="success">{t('usageActive')}</Tag> : null}
            {pinned ? <Tag tone="solid">{t('accountStatusPinned')}</Tag> : null}
            {!row.credentialKnown || !row.configured ? <Tag tone="outline">{t(row.credentialKnown ? 'apiKeyUnset' : 'writeStateUnknown')}</Tag> : null}
            {entry?.mark === 'invalid-credential' ? <Tag tone="danger">{t('usageInvalidKey')}</Tag> : null}
            {entry !== undefined && entry.mark !== 'invalid-credential' && (entry.cooldownUntil > 0 || entry.mark === 'rate-limit') ? (
              <Tag tone="warning">
                {t('usageCooldown')}{entry.cooldownUntil > 0 ? ` ${formatResetAtShort(entry.cooldownUntil)}` : ''}
              </Tag>
            ) : null}
          </span>
        </button>
        {/* Unpinning is a settings write, so it stays reachable even for a
            composition account the page cannot rename or remove. It reads as
            quiet text rather than a second outlined button, so the header keeps
            one visual weight and one right edge. */}
        {multi && pinned ? (
          <Button
            variant="ghost"
            size="sm"
            className="cc-press cc-unpin"
            disabled={disabled || state.accountBusy}
            onClick={() => void actions.setActive('')}
          >
            {t('accountActionUnpin')}
          </Button>
        ) : null}
        {/* The chevron closes the head as an icon pair with the ⋯ menu, so the
            card that carries the unpin action keeps it in the SAME column as a
            card without one — before this, the text button pushed the chevron
            left and the two cards' headers no longer lined up (2026-11-15).
            The name toggle owns the disclosure semantics (aria-expanded /
            aria-controls); this duplicate stays out of the a11y tree and the
            tab order and only serves the pointer. */}
        <button
          type="button"
          className="cc-iconButton"
          aria-hidden="true"
          tabIndex={-1}
          onClick={toggleExpanded}
        >
          <IconChevronDownOutlineRegular size={14} className={expanded ? 'cc-chevronOpen' : undefined} />
        </button>
        {items.length > 0 ? (
          <Menu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            onSelect={onAction}
            items={items}
            align="end"
            portal
            anchor={
              <button
                type="button"
                className="cc-iconButton"
                aria-label={`${row.label} — ${t('accountActions')}`}
                title={t('accountActions')}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((value) => !value)}
              >
                <IconEllipsisOutlineRegular size={16} />
              </button>
            }
          />
        ) : null}
      </div>

      {!expanded && credits !== undefined && (credits.fiveHour !== undefined || credits.weekly !== undefined || monthlyReported) ? (
        <div className="cc-accountMeters">
          {credits.fiveHour !== undefined ? <MiniMeter label={t('usageFiveHour')} limit={credits.fiveHour} /> : null}
          {credits.weekly !== undefined ? <MiniMeter label={t('usageWeekly')} limit={credits.weekly} /> : null}
          {monthlyReported ? (
            <MonthlyBalance label={t('usageMonthlyLeft')} remaining={credits.monthlyCredits} />
          ) : null}
        </div>
      ) : null}

      {row.credentialKnown && !row.configured && row.managed && mode === undefined && !showLogin ? (
        <Notice
          icon={row.keyWritable ? 'info' : 'lock'}
          actions={keyActions ? (
            <>
              <Button variant="primary" size="sm" className="cc-press" disabled={loginBusy || busyElsewhere} onClick={() => actions.beginLogin(loginTarget)}>
                {t('accountAddLogin')}
              </Button>
              <Button variant="outline" size="sm" className="cc-press" onClick={() => setMode('key')}>{t('accountAddPaste')}</Button>
            </>
          ) : undefined}
        >
          <p>{row.keyWritable ? t('accountNoKeyHint') : t('apiKeyLocked')}</p>
        </Notice>
      ) : null}

      {showLogin ? <LoginStatus state={loginState} t={t} onCancel={actions.cancelLogin} /> : null}

      {mode === 'key' ? (
        <div className="cc-panel">
          <InlineInput
            id={`cc-account-${row.id}-key`}
            label={t('accountKeyPlaceholder')}
            secret
            placeholder={t('accountKeyPlaceholder')}
            confirmLabel={t('accountApply')}
            disabled={disabled || state.accountBusy}
            t={t}
            onCancel={() => setMode(undefined)}
            onSubmit={(value) => {
              void actions.setKey(row.id, value).then((ok) => {
                if (ok) setMode(undefined)
              })
            }}
          />
        </div>
      ) : null}
      {mode === 'rename' && row.ref !== undefined ? (
        <div className="cc-panel">
          <InlineInput
            id={`cc-account-${row.id}-rename`}
            label={t('accountActionRename')}
            initial={row.label}
            confirmLabel={t('accountApply')}
            disabled={disabled || state.accountBusy}
            t={t}
            onCancel={() => setMode(undefined)}
            onSubmit={(value) => {
              void actions.rename(row.ref!, value).then((ok) => {
                if (ok) setMode(undefined)
              })
            }}
          />
        </div>
      ) : null}

      {/* Centered native Modal for destructive confirmations (replaces custom inline ConfirmBar). */}
      <Modal
        open={mode === 'remove' && row.ref !== undefined}
        onClose={() => setMode(undefined)}
        title={t('accountActionRemove')}
        closeLabel={t('cancel')}
        description={t('accountRemoveConfirm', { name: row.label })}
        footer={
          <div className="cc-modalActions">
            <Button variant="outline" size="md" className="cc-press" onClick={() => setMode(undefined)}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              size="md"
              className="cc-press cc-dangerButton"
              disabled={disabled || state.accountBusy}
              onClick={() => {
                if (row.ref === undefined) return
                void actions.remove(row.ref).then((ok) => {
                  if (ok) setMode(undefined)
                })
              }}
            >
              {t('accountConfirmRemove')}
            </Button>
          </div>
        }
      />
      <Modal
        open={mode === 'clearKey'}
        onClose={() => setMode(undefined)}
        title={t('accountActionClearKey')}
        closeLabel={t('cancel')}
        description={t('accountClearKeyConfirm')}
        footer={
          <div className="cc-modalActions">
            <Button variant="outline" size="md" className="cc-press" onClick={() => setMode(undefined)}>
              {t('cancel')}
            </Button>
            <Button
              variant="outline"
              size="md"
              className="cc-press cc-dangerButton"
              disabled={disabled || state.accountBusy}
              onClick={() => {
                void actions.clearKey(row.id).then((ok) => {
                  if (ok) setMode(undefined)
                })
              }}
            >
              {t('accountConfirmClear')}
            </Button>
          </div>
        }
      />

      {/* The region stays mounted (hidden while collapsed) so the toggle's
          `aria-controls` never points at a missing id; its content is deferred. */}
      <div id={`cc-account-${row.id}-details`} className="cc-accountDetails" hidden={!expanded}>
        {expanded && entry !== undefined ? (
          <AccountReport entry={entry} fetchedAt={usage.fetchedAt} t={t} headless />
        ) : expanded ? (
          <p className="cc-usageHint">{usage.status === 'loading' ? t('usageLoading') : t('usageUnconfigured')}</p>
        ) : null}
        {expanded && multi && row.managed ? (
          <SettingRow
            className="cc-rowFlush"
            title={t('accountModels')}
            titleFor={`cc-account-${row.id}-models`}
            tag={
              <HelpToastButton
                help={t('accountModelsHint')}
                helpLabel={t('helpShowFor', { label: t('accountModels') })}
              />
            }
            error={state.catalogFailed ? t('modelCatalogFailed') : undefined}
            control={
              <ModelMultiSelect
                id={`cc-account-${row.id}-models`}
                selected={models}
                catalog={state.catalogModels}
                disabled={disabled || state.accountBusy}
                deferCommit
                ownerOf={ownerOf}
                t={t}
                onSelect={(ids) => void actions.setModels(row.id, ids)}
              />
            }
          />
        ) : null}
      </div>
    </div>
  )
}

function LoginStatus({ state, t, onCancel }: {
  state: LoginPageState
  t: Translate<SettingsCommandCodeKey>
  onCancel(): void
}) {
  const hint = loginHint(state, t)
  const busy = state.phase === 'starting' || state.phase === 'waiting'
  const tone: NoticeTone = hint.className === 'cc-loginError' ? 'error' : hint.className === 'cc-loginDone' ? 'success' : 'neutral'
  const link = state.authUrl !== undefined ? (
    <a className="cc-loginLink" href={state.authUrl} target="_blank" rel="noreferrer">
      {t('loginOpenLink')}
      <IconRightUpOutlineRegular size={12} />
    </a>
  ) : null
  return (
    <Notice
      tone={tone}
      actions={link !== null || busy ? <>{link}{busy ? <Button variant="ghost" size="sm" className="cc-press" onClick={onCancel}>{t('loginCancel')}</Button> : null}</> : undefined}
    >
      <p title={hint.title}>{hint.text}</p>
    </Notice>
  )
}

interface AccountActions {
  refreshCredentials(): void
  cleanup(ref: string): Promise<boolean>
  rename(ref: string, label: string): Promise<boolean>
  remove(ref: string): Promise<boolean>
  setKey(target: string, key: string): Promise<boolean>
  clearKey(target: string): Promise<boolean>
  setActive(id: string): Promise<boolean>
  setModels(target: string, ids: string[]): Promise<boolean>
  beginLogin(targetRef?: string): void
  cancelLogin(): void
}

export type AddAccountMode = 'browser' | 'paste'
const ENROLLMENT_BUSY_PHASES: readonly string[] = ['creating', 'waiting', 'writing', 'cancelling']

export function addAccountPanelView({ phase, mode, keyReady, disabled }: {
  phase: string | undefined
  mode: AddAccountMode
  keyReady: boolean
  disabled: boolean
}): { actions: 'naming' | 'cancelSetup' | 'start'; locked: boolean; canSubmit: boolean } {
  if (phase === 'naming') return { actions: 'naming', locked: true, canSubmit: false }
  if (phase !== undefined && ENROLLMENT_BUSY_PHASES.includes(phase)) return { actions: 'cancelSetup', locked: true, canSubmit: false }
  return { actions: 'start', locked: disabled, canSubmit: !disabled && (mode === 'browser' || keyReady) }
}

/**
 * Add-account inline panel (`ModelsSection.addCard` surface) powered by the
 * platform `SegmentedControl`, `Input` and `Button` primitives.
 */
function AddAccountPanel({ state, disabled, t, enrollment, snapshot, onClose }: {
  state: SettingsPageState
  disabled: boolean
  t: Translate<SettingsCommandCodeKey>
  enrollment: AccountEnrollmentController
  snapshot: EnrollmentPageState
  onClose(): void
}) {
  const [label, setLabel] = useState('')
  const [mode, setMode] = useState<AddAccountMode>('browser')
  const [key, setKey] = useState('')
  const [keyVisible, setKeyVisible] = useState(false)
  const active = snapshot.active
  const view = addAccountPanelView({ phase: active?.phase, mode, keyReady: key.trim() !== '', disabled })
  const fallbackName = t('accountNameN', { n: state.accounts.length + 2 })
  useEffect(() => { if (active?.phase === 'finished') onClose() }, [active?.phase, onClose])
  const start = () => enrollment.begin({
    mode: mode === 'browser' ? 'browser' : 'manual',
    label: label.trim() || fallbackName,
    automaticName: label.trim() === '',
    ...(mode === 'browser' ? {} : { key }),
  })
  const close = () => { enrollment.cancel(); onClose() }
  const pick = (next: AddAccountMode) => {
    setMode(next)
    if (next === 'browser') {
      setKey('')
      setKeyVisible(false)
    }
  }
  const waitingLink = active?.authUrl && active.phase === 'waiting' ? active.authUrl : undefined
  const modeOptions = useMemo(() => [
    { value: 'browser' as const, label: t('accountAddLogin') },
    { value: 'paste' as const, label: t('accountAddPaste') },
  ], [t])

  return (
    <form
      className="cc-panel"
      aria-label={t('accountAdd')}
      onSubmit={(event) => {
        event.preventDefault()
        if (view.canSubmit) void start()
      }}
    >
      <div className="cc-panelHead">
        <span className="cc-panelTitle">{t('accountAdd')}</span>
        <SegmentedControl
          id="cc-add-account-mode"
          value={mode}
          options={modeOptions}
          onChange={pick}
          label={t('accountAddMethod')}
          disabled={view.locked}
        />
      </div>
      <Input
        className="cc-panelInput"
        type="text"
        aria-label={t('accountNamePlaceholder')}
        placeholder={t('accountNamePlaceholder')}
        value={label}
        disabled={view.locked}
        onChange={(event) => setLabel(event.target.value)}
      />
      {mode === 'paste' ? (
        <div className="cc-keyField">
          <Input
            id="cc-add-account-key"
            className="cc-panelInput"
            type={keyVisible ? 'text' : 'password'}
            aria-label={t('accountKeyPlaceholder')}
            placeholder={t('accountKeyPlaceholder')}
            autoComplete="new-password"
            spellCheck={false}
            autoFocus
            value={key}
            disabled={view.locked}
            onChange={(event) => setKey(event.target.value)}
          />
          {key !== '' ? (
            <Button variant="ghost" size="sm" className="cc-press" disabled={view.locked} onClick={() => setKeyVisible((shown) => !shown)}>
              {keyVisible ? t('hide') : t('show')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {active ? (
        <Notice
          actions={waitingLink !== undefined ? (
            <a className="cc-loginLink" href={waitingLink} target="_blank" rel="noreferrer">
              {t('accountAddOpenLink')}
              <IconRightUpOutlineRegular size={12} />
            </a>
          ) : undefined}
        >
          <p>{t(active.messageKey)}</p>
          {waitingLink !== undefined ? <p>{t('accountAddLinkHint')}</p> : null}
        </Notice>
      ) : null}
      {snapshot.error ? <Notice tone="error"><p>{t(snapshot.error)}</p></Notice> : null}
      <div className="cc-panelActions">
        {view.actions === 'naming' && active !== undefined ? (
          <>
            <Button variant="ghost" size="md" className="cc-press" onClick={close}>{t('cancel')}</Button>
            <Button variant="outline" size="md" className="cc-press" disabled={disabled} onClick={() => void enrollment.name()}>{t('accountNameAcceptExisting')}</Button>
            <Button variant="primary" size="md" className="cc-press" disabled={disabled} onClick={() => void enrollment.name(active.suggestedName || label || fallbackName)}>{t('accountNameSaveRetry')}</Button>
          </>
        ) : view.actions === 'cancelSetup' ? (
          <Button variant="outline" size="md" className="cc-press" onClick={close}>{t('accountAddCancel')}</Button>
        ) : (
          <>
            <Button variant="outline" size="md" className="cc-press" onClick={close}>{t('cancel')}</Button>
            <Button variant="primary" size="md" className="cc-press" type="submit" disabled={!view.canSubmit}>
              {mode === 'browser' ? t('accountAddStart') : t('accountAddConfirm')}
            </Button>
          </>
        )}
      </div>
    </form>
  )
}

export function AccountsCard({ t, state, usage, login, disabled, actions, onRefresh, onRefreshAuto, openAnalytics, createEnrollment, expanded, onToggle }: FoldProps & {
  t: Translate<SettingsCommandCodeKey>
  state: SettingsPageState
  usage: UsagePageState
  login: LoginPageState
  disabled: boolean
  actions: AccountActions
  onRefresh(): void
  onRefreshAuto(): void
  openAnalytics?: (() => void) | undefined
  createEnrollment(): AccountEnrollmentController
}) {
  const [adding, setAdding] = useState(false)
  const [enrollment] = useState(createEnrollment)
  const snapshot = useSyncExternalStore(enrollment.store.subscribe, enrollment.store.getSnapshot)
  useEffect(() => { enrollment.activate(); return () => enrollment.dispose() }, [enrollment])
  const closeAdd = useCallback(() => setAdding(false), [])
  const { loading, shouldRefresh } = usageCardState(usage)
  const refreshAuto = useRef(onRefreshAuto)
  useEffect(() => { refreshAuto.current = onRefreshAuto })
  const autoAttempts = useRef(0)
  useEffect(() => {
    if (!shouldRefresh) {
      autoAttempts.current = 0
      return
    }
    if (autoAttempts.current >= USAGE_AUTO_RETRY_LIMIT) return
    autoAttempts.current += 1
    refreshAuto.current()
    const timer = setInterval(() => {
      if (autoAttempts.current >= USAGE_AUTO_RETRY_LIMIT) {
        clearInterval(timer)
        return
      }
      autoAttempts.current += 1
      refreshAuto.current()
    }, USAGE_AUTO_RETRY_MS)
    return () => clearInterval(timer)
  }, [shouldRefresh])
  const rows = accountRows(state, usage, t).filter((row) => row.ref === undefined || !state.accountEnrollmentRefs.includes(row.ref))
  const multi = rows.length > 1
  const pinnedRow = rows.find((row) => row.id === state.activeAccount)
  const issues = accountIssues(rows.map((row) => row.usage))
  return (
    <FoldableGroup
      id="accounts"
      title={t('accountsTitle')}
      expanded={expanded}
      onToggle={onToggle}
      bodyClassName="cc-accountGroupBody"
      badges={
        <>
          <GroupSummary
            parts={[
              rows.length === 1 ? t('accountsSummaryOne') : t('accountsSummaryMany', { count: rows.length }),
              multi
                ? (pinnedRow !== undefined ? t('accountModePinned', { name: pinnedRow.label }) : t('accountModeAuto'))
                : undefined,
            ]}
          />
          {issues.count > 0 ? (
            <Tag tone={issues.severe ? 'danger' : 'warning'}>
              {t('accountsSummaryIssues', { count: issues.count })}
            </Tag>
          ) : null}
        </>
      }
      action={
        <Button
          variant="ghost"
          size="sm"
          className="cc-press"
          icon={<IconRefreshOutlineRegular size={14} />}
          disabled={loading}
          onClick={() => { onRefresh(); void enrollment.refresh() }}
        >
          {loading ? t('usageRefreshing') : t('usageRefresh')}
        </Button>
      }
    >
      {(() => {
        const writeNotice = settingsWriteNotice(state.accountResult, t)
        const notices: ReactNode[] = []
        if (usage.status === 'error') {
          notices.push(
            <Notice key="usage" tone="error">
              <p>{t('usageError')}{usage.error !== undefined && usage.error !== '' ? ` — ${usage.error}` : ''}</p>
            </Notice>,
          )
        }
        if (writeNotice || state.accountFailed !== undefined) {
          notices.push(<Notice key="op" tone="error"><p>{writeNotice || t('accountOpFailed')}</p></Notice>)
        }
        if (state.credentialRefreshFailed || state.accountResult?.refreshFailed || state.saveResult?.refreshFailed) {
          notices.push(
            <Notice key="refresh" tone="warn" actions={<Button variant="outline" size="sm" className="cc-press" onClick={actions.refreshCredentials}>{t('writeRefreshRetry')}</Button>}>
              <p>{t('writeRefreshFailed')}</p>
            </Notice>,
          )
        }
        if (!adding && snapshot.error) {
          notices.push(<Notice key="enroll" tone="error"><p>{t(snapshot.error)}</p></Notice>)
        }
        if (state.pendingCredentialCleanup.length > 0) {
          notices.push(
            <Notice
              key="cleanup"
              tone="warn"
              actions={
                <Button variant="outline" size="sm" className="cc-press" disabled={disabled || state.accountBusy}
                  onClick={() => { for (const ref of state.pendingCredentialCleanup) void actions.cleanup(ref) }}>
                  {t('accountCleanupRetry')}
                </Button>
              }
            >
              <p>{t('accountCleanupPending')}</p>
            </Notice>,
          )
        }
        for (const record of snapshot.pending.filter((candidate) => candidate.id !== snapshot.active?.id)) {
          notices.push(
            <Notice
              key={record.id}
              tone="warn"
              actions={
                <>
                  {record.phase === 'naming' && record.suggestedName ? (
                    <Button variant="outline" size="sm" className="cc-press" disabled={disabled} onClick={() => void enrollment.recover(record, record.suggestedName)}>{t('accountNameSaveRetry')}</Button>
                  ) : null}
                  <Button variant="outline" size="sm" className="cc-press" disabled={disabled} onClick={() => void enrollment.recover(record)}>
                    {record.phase === 'naming' ? t('accountNameAcceptExisting') : t('accountEnrollmentCleanupRetry')}
                  </Button>
                </>
              }
            >
              <p>{record.ref}{t('accountRefSeparator')}{t(record.messageKey)}</p>
            </Notice>,
          )
        }
        if (snapshot.active?.phase === 'cleanup-needed') {
          notices.push(
            <Notice
              key="active-cleanup"
              tone="warn"
              actions={<Button variant="outline" size="sm" className="cc-press" disabled={disabled} onClick={() => void enrollment.recover(snapshot.active!)}>{t('accountEnrollmentCleanupRetry')}</Button>}
            >
              <p>{t(snapshot.active.messageKey)}</p>
            </Notice>,
          )
        }
        return notices.length > 0 ? <div className="cc-notices">{notices}</div> : null
      })()}
      <div className="cc-accountList">
        {rows.map((row) => (
          <AccountItem
            key={row.id}
            row={row}
            rows={rows}
            state={state}
            usage={usage}
            login={login}
            disabled={disabled}
            pinned={state.activeAccount === row.id}
            t={t}
            actions={actions}
          />
        ))}
      </div>
      {adding ? (
        <AddAccountPanel
          state={state}
          disabled={disabled}
          t={t}
          enrollment={enrollment}
          snapshot={snapshot}
          onClose={closeAdd}
        />
      ) : null}
      {!adding || openAnalytics ? (
        <div className="cc-accountActions">
          {!adding ? (
            <Button
              variant="ghost"
              size="md"
              className="cc-press"
              disabled={disabled}
              onClick={() => { enrollment.reset(); setAdding(true) }}
            >
              {t('accountAdd')}
            </Button>
          ) : null}
          <span className="cc-spacer" />
          {openAnalytics ? (
            <Button variant="ghost" size="md" className="cc-press" onClick={openAnalytics}>
              {t('openAnalytics')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </FoldableGroup>
  )
}

function useSavedFlash(tick: number): boolean {
  const [visible, setVisible] = useState(false)
  const seen = useRef(tick)
  useEffect(() => {
    if (tick === seen.current) return
    seen.current = tick
    setVisible(true)
    const timer = setTimeout(() => setVisible(false), 2500)
    return () => clearTimeout(timer)
  }, [tick])
  return visible
}

type PluginUpdateOffer = { kind: 'native'; target: PluginUpdateTarget } | { kind: 'release'; version: string }

function usePluginUpdateOffer(
  native: boolean, allowed: boolean, update: PluginUpdateState, findPluginUpdate: CommandCodeSettingsProps['findPluginUpdate'],
): PluginUpdateOffer | undefined {
  const [offer, setOffer] = useState<PluginUpdateOffer>()
  const running = update.phase === 'running'
  useEffect(() => {
    setOffer(undefined)
    if (running || (native && !allowed)) return
    const request = new AbortController()
    const lookup = async (): Promise<PluginUpdateOffer | undefined> => {
      if (native) {
        const target = await findPluginUpdate(request.signal)
        return target === undefined ? undefined : { kind: 'native', target }
      }
      const version = await checkForUpdate({ currentVersion: PLUGIN_VERSION, now: Date.now(), store: localStorageUpdateStore() })
      return version === undefined ? undefined : { kind: 'release', version }
    }
    void lookup().then((next) => {
      if (!request.signal.aborted) setOffer(next)
    }, () => {})
    return () => request.abort()
  }, [native, allowed, running, findPluginUpdate])
  if (running || (native && !allowed)) return undefined
  return offer?.kind === (native ? 'native' : 'release') ? offer : undefined
}

const PLUGIN_UPDATE_STEPS = {
  checking: 'pluginUpdateChecking', removing: 'pluginUpdateRemoving',
  installing: 'pluginUpdateInstalling', restoring: 'pluginUpdateRestoring',
} as const

const PLUGIN_UPDATE_OUTCOMES = {
  applied: 'pluginUpdateApplied', 'restart-required': 'pluginUpdateRestart', overridden: 'pluginUpdateOverridden', restored: 'pluginUpdateRestored',
  'restore-failed': 'pluginUpdateRestoreFailed', failed: 'pluginUpdateFailed', unknown: 'pluginUpdateUnknown',
} as const

function PluginUpdateNotice({ update, t }: { update: PluginUpdateState; t: Translate<SettingsCommandCodeKey> }) {
  if (update.phase === 'idle') return null
  if (update.phase === 'running') {
    return <Notice>{t(PLUGIN_UPDATE_STEPS[update.step], { version: update.target.version })}</Notice>
  }
  const tone = update.outcome === 'applied' ? 'success' : update.outcome === 'restore-failed' || update.outcome === 'failed' ? 'error' : 'warn'
  const { from, version } = update.target
  return <Notice tone={tone}>{t(PLUGIN_UPDATE_OUTCOMES[update.outcome], { from, version })}</Notice>
}

function updateRegistryLabel(registry: string | null, t: Translate<SettingsCommandCodeKey>): string {
  if (registry === null) return t('pluginUpdateDefaultRegistry')
  try { return new URL(registry).host } catch { return t('pluginUpdateDefaultRegistry') }
}

function useGroupFold(): [FoldState, (next: FoldState) => void] {
  const [store] = useState(localStorageFoldStore)
  const [fold, setFoldState] = useState<FoldState>(() => store.read())
  const setFold = useCallback((next: FoldState) => {
    setFoldState(next)
    store.write(next)
  }, [store])
  return [fold, setFold]
}

type SaveBarTone = 'pending' | 'error' | 'success'

interface SaveBarView {
  visible: boolean
  tone: SaveBarTone
  message: string
  actions: boolean
}

function saveBarView(state: SettingsPageState, savedVisible: boolean, t: Translate<SettingsCommandCodeKey>): SaveBarView {
  const notice = settingsWriteNotice(state.saveResult, t)
  if (notice) return { visible: true, tone: state.failed ? 'error' : 'pending', message: notice, actions: state.dirty || state.failed }
  if (state.failed) return { visible: true, tone: 'error', message: t('saveFailed'), actions: state.dirty || state.failed }
  if (state.dirty || state.saving) {
    return state.invalid
      ? { visible: true, tone: 'error', message: t('saveInvalid'), actions: true }
      : { visible: true, tone: 'pending', message: t('unsavedChanges'), actions: true }
  }
  if (savedVisible) return { visible: true, tone: 'success', message: t('saved'), actions: false }
  return { visible: false, tone: 'success', message: '', actions: false }
}

/**
 * Native `SettingsForm`-aligned sticky footer bar using `StateDot` and `Button`
 * (`md`: H36/R12) instead of a custom floating capsule bar.
 */
function SaveFooter({ view, state, t, onDiscard, onSave, onLocate }: {
  view: SaveBarView
  state: SettingsPageState
  t: Translate<SettingsCommandCodeKey>
  onDiscard(): void
  onSave(): void
  onLocate(): void
}) {
  if (!view.visible) return null
  const dotState: StateDotState = state.saving
    ? 'ongoing'
    : view.tone === 'error'
      ? 'error'
      : view.tone === 'success'
        ? 'done'
        : 'warning'
  return (
    <div className="cc-saveFooter" role="region" aria-label={t('save')}>
      <span className="cc-saveStatus">
        <StateDot state={dotState} />
        <p className={view.tone === 'error' ? 'cc-saveText cc-saveTextError' : 'cc-saveText'} role="status" aria-live="polite" title={view.message}>
          {view.message}
        </p>
      </span>
      {view.actions ? (
        <div className="cc-saveActions">
          {state.invalid ? (
            <Button variant="ghost" size="md" className="cc-press" onClick={onLocate}>
              {t('saveLocate')}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="md"
            className="cc-press"
            disabled={(!state.dirty && !state.failed) || state.saving}
            onClick={onDiscard}
          >
            {t('discard')}
          </Button>
          <Button
            variant="primary"
            size="md"
            className="cc-press"
            disabled={!state.dirty || state.invalid || state.saving}
            onClick={onSave}
          >
            {t(state.saving ? 'saving' : 'save')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** The settings page body (Variant A): native header + 4 flat groups + sticky `SettingsForm` footer. */
export function CommandCodeSettingsPage(props: CommandCodeSettingsProps) {
  const { t } = props
  // Read the Host document once per opening, never on every render: the slot's
  // injected face can be a fresh object each render, which would otherwise turn
  // this into a read loop.
  const refreshSettings = useRef(props.refreshSettings)
  useEffect(() => { refreshSettings.current = props.refreshSettings })
  useEffect(() => { refreshSettings.current?.() }, [])
  const state = props.useCommandCodeSettings((snapshot) => snapshot)
  const usage = props.useCommandCodeUsage((snapshot) => snapshot)
  const login = props.useCommandCodeLogin((snapshot) => snapshot)
  const savedVisible = useSavedFlash(state.savedCount)
  const canOpenPlugin = props.useCommandCodePluginNavigation(available => available)
  const update = props.useCommandCodePluginUpdate(current => current)
  const disabled = !state.writable || update.phase === 'running'
  const updateAllowed = props.useRemoteAccess?.('pluginManager/updateBundle') ?? true
  const offer = usePluginUpdateOffer(canOpenPlugin, updateAllowed, update, props.findPluginUpdate)
  const [updateConfirmation, setUpdateConfirmation] = useState<PluginUpdateTarget>()
  const [pluginNavigationFailed, setPluginNavigationFailed] = useState(false)
  const [updateStartFailed, setUpdateStartFailed] = useState(false)
  const [enrollment] = useState(props.createEnrollment)
  const enrollmentPhase = useSyncExternalStore(enrollment.store.subscribe, enrollment.store.getSnapshot).active?.phase
  const accountBusy = state.accountBusy || login.phase === 'starting' || login.phase === 'waiting'
    || enrollmentPhase === 'creating' || enrollmentPhase === 'waiting' || enrollmentPhase === 'writing'
    || enrollmentPhase === 'naming' || enrollmentPhase === 'cancelling'
  const saveBeforeUpdate = state.dirty || state.saving
  const updateBlocked = saveBeforeUpdate || accountBusy
  const confirmUpdate = () => {
    if (updateConfirmation === undefined || !updateAllowed || updateBlocked) return
    const started = props.applyPluginUpdate(updateConfirmation)
    setUpdateStartFailed(!started)
    setUpdateConfirmation(undefined)
  }
  const openPluginDetails = () => {
    const opened = props.openPluginDetails()
    setPluginNavigationFailed(!opened)
    if (opened) props.close?.()
  }
  const {
    renameAccount, removeAccount, retryCredentialCleanup, setAccountKey, clearAccountKey,
    setActiveAccount, setAccountModels, beginLogin, cancelLogin, refreshCredentials,
  } = props
  const actions = useMemo<AccountActions>(() => ({
    rename: renameAccount,
    remove: removeAccount,
    cleanup: retryCredentialCleanup,
    refreshCredentials,
    setKey: setAccountKey,
    clearKey: clearAccountKey,
    setActive: setActiveAccount,
    setModels: setAccountModels,
    beginLogin,
    cancelLogin,
  }), [renameAccount, removeAccount, retryCredentialCleanup, setAccountKey, clearAccountKey, setActiveAccount, setAccountModels, beginLogin, cancelLogin, refreshCredentials])
  const bar = saveBarView(state, savedVisible, t)
  const form = { state, disabled, t, onEdit: props.edit, onReset: props.resetField }
  const [fold, setFold] = useGroupFold()
  const foldProps = (group: FoldGroup) => ({ expanded: fold[group], onToggle: () => setFold({ ...fold, [group]: !fold[group] }) })
  const sectionRef = useRef<HTMLElement>(null)
  const [locateTick, setLocateTick] = useState(0)
  useEffect(() => {
    if (locateTick === 0) return
    const target = sectionRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    if (target === null || target === undefined) return
    target.scrollIntoView({ block: 'center' })
    target.focus({ preventScroll: true })
  }, [locateTick])
  const locate = () => {
    setFold(expandGroups(fold, invalidGroups(state)))
    setLocateTick((tick) => tick + 1)
  }
  return (
    <section ref={sectionRef} className="cc-section" aria-label={t('title')}>
      <div className="cc-header">
        <div className="cc-titleRow">
          <h2 className="cc-title">{t('title')}</h2>
          <div className="cc-pluginActions">
            <Tag tone="neutral">v{PLUGIN_VERSION}</Tag>
            {canOpenPlugin ? (
              <Button variant="ghost" size="sm" className="cc-press" onClick={openPluginDetails}>{t('pluginDetails')}</Button>
            ) : null}
            {offer?.kind === 'native' ? (
              <Button variant="outline" size="sm" className="cc-press" disabled={updateBlocked} onClick={() => setUpdateConfirmation(offer.target)}>
                {t('pluginUpdateTo', { version: offer.target.version })}
              </Button>
            ) : offer?.kind === 'release' ? (
              <a className="cc-versionLink" href={PLUGIN_RELEASES_URL} target="_blank" rel="noreferrer">
                <Tag tone="warning">{t('pluginReleaseNotes', { version: offer.version })}</Tag>
              </a>
            ) : null}
          </div>
        </div>
      </div>
      {offer?.kind === 'native' && updateBlocked ? (
        <Notice>{t(saveBeforeUpdate ? 'pluginSaveBeforeUpdate' : 'pluginAccountBusyBeforeUpdate')}</Notice>
      ) : null}
      <PluginUpdateNotice update={update} t={t} />
      {updateStartFailed ? <Notice tone="error" role="alert">{t('pluginUpdateStartFailed')}</Notice> : null}
      {pluginNavigationFailed ? <Notice tone="error" role="alert">{t('pluginNavigationFailed')}</Notice> : null}
      {updateConfirmation === undefined ? null : (
        <Modal
          open
          title={t('pluginUpdateTitle', { from: updateConfirmation.from, version: updateConfirmation.version })}
          description={t('pluginUpdateDescription', { registry: updateRegistryLabel(updateConfirmation.registry, t) })}
          onClose={() => setUpdateConfirmation(undefined)}
          closeLabel={t('cancel')}
          footer={(
            <div className="cc-modalActions">
              <Button variant="outline" size="md" onClick={() => setUpdateConfirmation(undefined)}>{t('cancel')}</Button>
              <Button variant="primary" size="md" disabled={updateBlocked || !updateAllowed || update.phase === 'running'} onClick={confirmUpdate}>
                {t('pluginUpdateConfirm')}
              </Button>
            </div>
          )}
        />
      )}
      {!state.writable ? <Notice icon="lock"><p>{t('readOnly')}</p></Notice> : null}
      <AccountsCard
        t={t}
        state={state}
        usage={usage}
        login={login}
        disabled={disabled}
        actions={actions}
        onRefresh={props.refreshUsage}
        onRefreshAuto={props.refreshUsageAuto}
        openAnalytics={props.openAnalytics === undefined ? undefined : () => {
          if (props.openAnalytics?.()) props.close?.()
        }}
        createEnrollment={() => enrollment}
        {...foldProps('accounts')}
      />
      <ModelsCard
        {...form}
        {...foldProps('models')}
        onSelect={props.editVisibleModels}
        onClear={props.clearVisibleModels}
        onHideAll={props.hideAllVisibleModels}
        onNames={props.editModelNames}
      />
      <ContextSettingsCard
        {...form}
        {...foldProps('context')}
        onOverrides={props.editContextWindowOverrides}
      />
      <AdvancedSection {...form} {...foldProps('advanced')} onZdrOverrides={props.editZdrOverrides} />
      <SaveFooter view={bar} state={state} t={t} onDiscard={props.discard} onSave={props.save} onLocate={locate} />
    </section>
  )
}
