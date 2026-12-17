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

import { Notice, invalidGroups } from './settings-fields.tsx'
import { type AccountActions, AccountsCard } from './settings-accounts.tsx'
import { ModelsCard, ContextSettingsCard, AdvancedSection } from './settings-models.tsx'
export {
  contextGroupInvalid,
  invalidGroups,
  modelsOverriddenCount,
  contextOverriddenCount,
  advancedOverriddenCount,
  stagedSwitch,
  ToggleField,
  type FoldProps,
} from './settings-fields.tsx'
export { accountIssues, balanceLabelText, type AddAccountMode, addAccountPanelView, AccountsCard } from './settings-accounts.tsx'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Modal, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import { settingsWriteNotice, type SettingsCommandCodeKey } from './locales.ts'
import type { SettingsPageState } from './settings.ts'
import type { AccountEnrollmentController } from './enrollment.ts'
import type { LoginPageState } from './login.ts'
import type { UsagePageState } from './usage.ts'
import { PLUGIN_RELEASES_URL, PLUGIN_VERSION } from './version.ts'
import { checkForUpdate, localStorageUpdateStore } from './update.ts'
import type { PluginUpdateState, PluginUpdateTarget } from './plugin-upgrade.ts'
import { expandGroups, localStorageFoldStore, type FoldGroup, type FoldState } from './group-fold.ts'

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
