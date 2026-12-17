import type { CatalogModelOption } from './settings.ts'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'
import type { SettingsCommandCodeKey } from './locales.ts'
import { useState, useEffect, useMemo } from 'react'
import {
  buildModelSelectOptions,
  groupModelSelectOptions,
  tierHeadingFor,
  groupSelectionState,
  toggleModelGroupSelection,
  invertModelSelection,
  toggleModelSelection,
} from './model-select.ts'
import { type MenuEntry, Tag, Menu, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

/**
 * Checkbox multi-select dropdown over `Menu` (with its own `search` field)
 * plus `Tag` primitives.
 */
export function ModelMultiSelect({ id, selected: committed, catalog, disabled, deferCommit = false, ownerOf, showZdr = false, t, onSelect, onEmpty }: {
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
      const original = new Set(committed)
      const changed = draft.length !== committed.length || draft.some((modelId) => !original.has(modelId))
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
  const selectedSet = new Set(selected)
  const visibleState = groupSelectionState(selectedSet, visibleOptionIds)
  const items: MenuEntry[] = groups.flatMap((group) => {
    const groupIds = group.options.map((option) => option.value)
    const groupHeader: MenuEntry[] = []
    if (group.heading !== undefined) {
      const entryId = `${GROUP_ENTRY_PREFIX}${group.heading}`
      groupIdsByEntryId.set(entryId, groupIds)
      const state = groupSelectionState(selectedSet, groupIds)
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
            checked={selectedSet.has(option.value)}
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
          {!selectedSet.has(option.value) && ownerOf?.(option.value) !== undefined ? (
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
