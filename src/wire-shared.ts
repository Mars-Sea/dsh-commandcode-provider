/**
 * Shared boundary-validation and Remote-descriptor plumbing for the plugin's
 * hand-rolled Typert wire contracts (`commandcode/report`, `commandcode/models`,
 * `commandcode/prices`, `commandcode/login*`).
 *
 * Every Remote this plugin serves crosses the Typert Gateway with a strict
 * result schema: the Host half registers a descriptor against a Cordis service
 * (`src/usage-remote.ts`) and the browser half mounts the matching contribution
 * on `ctx.remote` (`src/client/index.ts`). This module is dependency-free so
 * the client bundle can inline it, and it holds the schema helpers and
 * descriptor boilerplate the wire files used to duplicate.
 *
 * @module dsh-commandcode-provider/wire-shared
 */
import type { InvocationDescriptor, TypertSchema } from '@deepseek-ai/dsh-typert-protocol'

/** The npm package identity every contribution and descriptor claims. */
export const REMOTE_PACKAGE = '@mars-sea/dsh-commandcode-provider'

/** The Cordis service key the Gateway resolves every Command Code Remote from. */
export const REMOTE_SERVICE = 'commandcodeUsage'

/** The wire namespace all Command Code endpoints share. */
export const REMOTE_NAMESPACE = 'commandcode'

/** Strict UTC ISO-8601 datetime (`Z`) accepted by `/v1/usage/summary?since=`. */
const UTC_ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

/** Whether a value is a UTC ISO-8601 datetime string ending in `Z`. */
export function isUtcIsoDatetime(value: unknown): value is string {
  return typeof value === 'string' && UTC_ISO_DATETIME_RE.test(value) && Number.isFinite(Date.parse(value))
}

/** Local calendar midnight (00:00:00) converted to the UTC ISO-8601 `Z` string `/v1/usage/summary?since=` requires. */
export function localDayStartIso(now: Date = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
}

/** The read/validate helpers one boundary codec needs. */
export interface BoundaryValidator {
  /** Reject one boundary value with a field-naming error. */
  reject(field: string): never
  /** Narrow an unknown value to a plain record, or reject. */
  record(value: unknown, field: string): Record<string, unknown>
  /** Read one required string field (`field` is the dotted error label). */
  stringField(source: Record<string, unknown>, key: string, field: string): string
  /** Read one required finite number field (`field` is the dotted error label). */
  numberField(source: Record<string, unknown>, key: string, field: string): number
  /** Read one required non-negative safe integer field (normalizing `-0` to `0`). */
  nonNegativeIntField(source: Record<string, unknown>, key: string, field: string): number
  /** Read one required boolean field (`field` is the dotted error label). */
  booleanField(source: Record<string, unknown>, key: string, field: string): boolean
}

/**
 * Build the validator helpers one endpoint uses. `prefix` names the endpoint
 * in the rejection message (e.g. `commandcode/report result:`), so each wire
 * file keeps its own diagnostic phrasing while sharing the helper bodies.
 *
 * The helpers return the reject call directly in the failure branch: since
 * `reject` is typed `never`, the ternary's union collapses to the success type
 * without relying on TypeScript's control-flow analysis of a never-returning
 * call (which only recognizes function declarations, not the destructured
 * arrow `reject` callers receive from this factory). Callers that need the
 * narrowing in an `if` must therefore assign inside the positive branch.
 */
export function makeBoundaryValidator(prefix: string): BoundaryValidator {
  const reject = (field: string): never => {
    throw new TypeError(`${prefix} invalid ${field}`)
  }
  const record = (value: unknown, field: string): Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? value as Record<string, unknown>
      : reject(field)
  const stringField = (source: Record<string, unknown>, key: string, field: string): string =>
    typeof source[key] === 'string' ? source[key] as string : reject(field)
  const numberField = (source: Record<string, unknown>, key: string, field: string): number =>
    typeof source[key] === 'number' && Number.isFinite(source[key] as number)
      ? source[key] as number
      : reject(field)
  const nonNegativeIntField = (source: Record<string, unknown>, key: string, field: string): number => {
    const raw = source[key]
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) return reject(field)
    return raw === 0 ? 0 : raw
  }
  const booleanField = (source: Record<string, unknown>, key: string, field: string): boolean =>
    typeof source[key] === 'boolean' ? source[key] as boolean : reject(field)
  return { reject, record, stringField, numberField, nonNegativeIntField, booleanField }
}

/**
 * One strict result codec: `mode: 'strict'` carries the LAZY schema factory
 * (`create()`) the registry requires and the Gateway validates with
 * (`codec.create().parse`). There is NO `schema` member — issue #49.
 */
interface StrictCodec<Output> {
  readonly mode: 'strict'
  readonly typeSymbol: string
  readonly create: () => TypertSchema<Output>
}

/** Use the same strict-codec shape for invocation parameters and results. */
export function makeStrictCodec<Output>(typeSymbol: string, schema: TypertSchema<Output>): StrictCodec<Output> {
  return { mode: 'strict', typeSymbol, create: () => schema }
}

/**
 * Build one strict invocation descriptor. Every Command Code Remote shares the
 * `commandcode` namespace, the `commandcodeUsage` service, and a strict result
 * — only the endpoint, method, result type symbol, and schema differ.
 */
export function makeRemoteDescriptor<Output>(
  endpoint: string,
  method: string,
  typeSymbol: string,
  schema: TypertSchema<Output>,
): InvocationDescriptor {
  return {
    id: `${REMOTE_PACKAGE}#${endpoint}`,
    service: REMOTE_SERVICE,
    namespace: REMOTE_NAMESPACE,
    method,
    invocation: { kind: 'direct' },
    parameters: [],
    result: makeStrictCodec(typeSymbol, schema),
  }
}
