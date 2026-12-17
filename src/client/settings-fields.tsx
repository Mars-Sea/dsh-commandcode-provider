import {
  IconCheckCircleOutlineRegular,
  IconWarningTriangleOutlineRegular,
  IconWarningOutlineRegular,
  IconShieldOutlineRegular,
  IconInfoOutlineRegular,
  Toast,
  Switch,
  IconChevronDownOutlineRegular,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { type ReactNode, useState, useId } from 'react'
import type { SettingsPageState, StagedField } from './settings.ts'
import type { FoldGroup } from './group-fold.ts'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { SettingsCommandCodeKey } from './locales.ts'

export type NoticeTone = 'neutral' | 'success' | 'warn' | 'error'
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
export function Notice({ tone = 'neutral', icon, title, actions, role = 'status', label, children }: {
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

/** One horizontal setting row (GeneralSection / WebSearchCard geometry). */
export function SettingRow({ title, titleFor, titleId, tag, description, error, errorId, control, className }: {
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
export function HelpToastButton({ help, helpLabel }: { help: string; helpLabel: string }) {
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

export function invalidCopy(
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

/**
 * Native flat group (`PluginInventorySettingsTab.group` geometry): `0.5px`
 * hairline divider between groups, instant `hidden` toggle, `160ms` chevron.
 *
 * `bodyClassName` is the group body's escape hatch for the one place whose
 * geometry is not the default gutter — the accounts block renders surface
 * cards, not text rows (see `.cc-accountGroupBody` in `page-styles`).
 */
export function FoldableGroup({ id, title, expanded, onToggle, badges, action, bodyClassName, children }: {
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

export function GroupSummary({ parts }: { parts: readonly (string | undefined)[] }) {
  const text = parts.filter((part): part is string => part !== undefined && part !== '').join(' · ')
  return text === '' ? null : <span className="cc-groupSummary">{text}</span>
}

export function overriddenText(count: number, t: Translate<SettingsCommandCodeKey>): string | undefined {
  if (count === 0) return undefined
  return count === 1 ? t('groupOverriddenOne') : t('groupOverriddenMany', { count })
}

export function InvalidBadge({ show, t }: { show: boolean; t: Translate<SettingsCommandCodeKey> }) {
  return show ? <Tag tone="danger">{t('groupInvalid')}</Tag> : null
}

export interface FormCardProps {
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
