/**
 * Per-model zero-data-retention (ZDR) policy (issue #155).
 *
 * `zdr` is the global opt-in: when it is off no request carries
 * `x-cmd-zdr: 1`, whatever the overrides say. `zdrOverrides` is keyed by
 * catalog model id and lets one model opt OUT of a global ZDR opt-in
 * (`false` = do not send the header for that model). An explicit `true` entry
 * is inert — opting in stays a global decision, so the table can only remove
 * the header, never turn it on by itself.
 *
 * Kept dependency-free so the browser settings page and the adapter read the
 * same rule.
 *
 * @module dsh-commandcode-provider/zdr
 */

/**
 * The header decision for one request:
 * - `on`: global ZDR applies to this model → send `x-cmd-zdr: 1`;
 * - `exempt`: global ZDR is on but `zdrOverrides[model] === false` → omit the header;
 * - `off`: the global switch is off → omit the header regardless of the table.
 */
export type ZdrMode = 'on' | 'exempt' | 'off'

/** The connection facts the per-model decision needs. */
export interface ZdrChoice {
  readonly zdr?: boolean | undefined
  readonly zdrOverrides?: Readonly<Record<string, boolean>> | undefined
}

/** Resolve the ZDR decision for one catalog model id. */
export function zdrModeFor(settings: ZdrChoice, model: string): ZdrMode {
  if (settings.zdr !== true) return 'off'
  return settings.zdrOverrides?.[model] === false ? 'exempt' : 'on'
}

/**
 * Clean a raw `zdrOverrides` value for the adapter: only a plain object's
 * non-empty-id → boolean entries survive, and an empty result reads as unset.
 * A programmatic config may bypass Schemastery, so the resolve step calls this
 * instead of trusting the declared type.
 */
export function readZdrOverrides(raw: unknown): Readonly<Record<string, boolean>> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const entries = Object.entries(raw).filter(
    (entry): entry is [string, boolean] => entry[0] !== '' && typeof entry[1] === 'boolean',
  )
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

/**
 * The model ids explicitly exempted from ZDR — the `false` entries of the
 * stored override map, which is what the settings page edits as a list.
 */
export function zdrExemptModels(raw: unknown): string[] {
  const overrides = readZdrOverrides(raw)
  if (overrides === undefined) return []
  return Object.entries(overrides)
    .filter(([, value]) => value === false)
    .map(([model]) => model)
}
