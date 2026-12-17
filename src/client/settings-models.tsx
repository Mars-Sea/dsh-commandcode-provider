import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { SettingsCommandCodeKey } from './locales.ts'
import type { SettingsPageState } from './settings.ts'
import { staleModelIds, catalogIsReady, allowlistedModels } from './model-select.ts'
import {
  SettingRow,
  type FormCardProps,
  type FoldProps,
  FoldableGroup,
  GroupSummary,
  overriddenText,
  modelsOverriddenCount,
  ToggleField,
  HelpToastButton,
  contextOverriddenCount,
  InvalidBadge,
  contextGroupInvalid,
  invalidCopy,
  advancedOverriddenCount,
} from './settings-fields.tsx'
import { Button, IconPlusOutlineRegular, IconChevronDownOutlineRegular, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { ModelMultiSelect } from './model-multi-select.tsx'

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

/** 模型显示配置: the plan filter, the custom visible range and the custom display names. */
export function ModelsCard({ state, disabled, t, onEdit, onReset, onSelect, onClear, onHideAll, onNames, expanded, onToggle }: FormCardProps & FoldProps & {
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
export function ContextSettingsCard({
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
export function AdvancedSection({ state, disabled, t, onEdit, onReset, expanded, onToggle, onZdrOverrides }: FormCardProps & FoldProps & {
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
