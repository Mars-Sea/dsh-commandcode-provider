import type { CommandCodeAccountUsage, CommandCodeUsageReport } from '../usage-wire.ts'
import type { CommandCodeCredits } from '../usage-types.ts'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import { type SettingsCommandCodeKey, settingsWriteNotice } from './locales.ts'
import {
  windowRatio,
  formatResetAtShort,
  formatMoney,
  formatUsageBillingPeriod,
  compactCountTitle,
  formatMoneyExact,
  formatTokensCompact,
  formatCompactCount,
  formatSuccessRate,
} from '../display-format.ts'
import { useState, useRef, useEffect, useMemo, useSyncExternalStore, useCallback, type ReactNode } from 'react'
import {
  Tag,
  type StateDotState,
  Input,
  Button,
  type MenuEntry,
  StateDot,
  IconChevronDownOutlineRegular,
  Menu,
  IconEllipsisOutlineRegular,
  Modal,
  IconRightUpOutlineRegular,
  SegmentedControl,
  IconRefreshOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { Notice, SettingRow, HelpToastButton, type NoticeTone, type FoldProps, FoldableGroup, GroupSummary } from './settings-fields.tsx'
import type { SettingsPageState } from './settings.ts'
import { type UsagePageState, usageCardState, USAGE_AUTO_RETRY_LIMIT, USAGE_AUTO_RETRY_MS } from './usage.ts'
import { type LoginPageState, loginStateForTarget, loginHint } from './login.ts'
import { ModelMultiSelect } from './model-multi-select.tsx'
import type { AccountEnrollmentController, EnrollmentPageState } from './enrollment.ts'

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

export interface AccountActions {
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
  // 一次自动刷新也会短暂进入 loading。只有完整成功才能结束当前失败周期。
  const retryPending = shouldRefresh || loading
  const [manualRetry, setManualRetry] = useState(0)
  const lastRetry = useRef(manualRetry)
  const canRefresh = useRef(shouldRefresh)
  useEffect(() => { canRefresh.current = shouldRefresh })
  useEffect(() => {
    // 手动刷新本身已发起一次读取，新一轮自动复检从下一个周期开始。
    const manual = lastRetry.current !== manualRetry
    lastRetry.current = manualRetry
    if (!retryPending) return
    let attempts = 0
    if (!manual && canRefresh.current) {
      attempts++
      refreshAuto.current()
    }
    const timer = setInterval(() => {
      if (attempts >= USAGE_AUTO_RETRY_LIMIT) {
        clearInterval(timer)
        return
      }
      if (!canRefresh.current) return
      attempts++
      refreshAuto.current()
    }, USAGE_AUTO_RETRY_MS)
    return () => clearInterval(timer)
  }, [retryPending, manualRetry, state.defaultCredentialRef])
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
          onClick={() => { setManualRetry(value => value + 1); onRefresh(); void enrollment.refresh() }}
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
            key={row.id === 'default' ? JSON.stringify([row.id, state.defaultCredentialRef]) : row.id}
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
