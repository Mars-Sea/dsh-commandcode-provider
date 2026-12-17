import { isRecord } from './wire-guards.ts'
import { isGoogleModel, stripSurrogatePatterns, inlineGoogleSchemaRefs } from './tool-schema.ts'

// ---------------------------------------------------------------------------
// Tool-schema normalization (issue #35). The gateway validates every function
// schema's ROOT as an object schema and rejects the whole request otherwise.
// Tool schemas do not always come from the harness's own typed builder: a
// third-party plugin or an MCP bridge can register a hand-written schema, and
// a generator can emit a root `$ref`. Neither is this plugin's to correct, but
// the request is the plugin's to send, so every schema leaving here is
// normalized to the object root the provider requires.
// ---------------------------------------------------------------------------

/** How deep a root `$ref` / combinator chain is followed while normalizing. */
const SCHEMA_NORMALIZE_MAX_DEPTH = 4

/**
 * Depth-0 normalization results, keyed by the caller's own `parameters` object.
 *
 * {@link toolParametersSchema} only ever reads the root, so a schema that has
 * already been normalized returns the identical answer however many times it is
 * asked. The tool list is rebuilt for EVERY attempt — a rotation or a protocol
 * fallback rebuilds it again — and the objects come from the harness, so they
 * stay identical for the life of a turn: identity is an exact key.
 */
const TOOL_SCHEMA_CACHE = new WeakMap<object, Record<string, unknown>>()
const GOOGLE_TOOL_SCHEMA_CACHE = new WeakMap<object, Record<string, unknown>>()

/**
 * Whether a type-less node is object-shaped enough to be one with the type
 * declared: `properties`/`required`/`additionalProperties` only make sense on
 * an object, and a schema carrying them was meant to be one.
 */
function isObjectShaped(node: Record<string, unknown>): boolean {
  return (
    isRecord(node.properties) ||
    isRecord(node.patternProperties) ||
    Array.isArray(node.required) ||
    node.additionalProperties !== undefined
  )
}

/** The `required` names of one schema node, ignoring malformed entries. */
function requiredNames(node: Record<string, unknown>): string[] {
  return Array.isArray(node.required) ? node.required.filter((name): name is string => typeof name === 'string') : []
}

/** Resolve a local `#/...` pointer inside the schema that carried it. */
function resolveLocalRef(root: Record<string, unknown>, ref: string): Record<string, unknown> | undefined {
  if (!ref.startsWith('#/')) return undefined
  let node: unknown = root
  for (const rawSegment of ref.slice(2).split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!isRecord(node)) return undefined
    node = node[segment]
  }
  return isRecord(node) ? node : undefined
}

/**
 * Flatten a type-less combinator node into one object schema, so the model
 * still sees the branch fields instead of an argument-free tool. `allOf`
 * branches must all hold, so their `required` entries are all kept; `anyOf` /
 * `oneOf` branches are alternatives, so only a name required by every branch
 * survives. Returns undefined when no branch describes an object.
 */
function mergeCombinatorBranches(
  node: Record<string, unknown>,
  depth: number,
): Record<string, unknown> | undefined {
  // A plugin can hand over a self-referential schema object; the bound keeps
  // the walk finite (JSON-parsed schemas are acyclic, JS ones need not be).
  if (depth >= SCHEMA_NORMALIZE_MAX_DEPTH) return undefined
  const properties: Record<string, unknown> = {}
  const required = new Set<string>()
  const alternatives: string[][] = []
  let sawBranch = false

  for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
    const branches = node[key]
    if (!Array.isArray(branches)) continue
    const objectBranches: Record<string, unknown>[] = []
    for (const branch of branches) {
      if (!isRecord(branch)) continue
      objectBranches.push(normalizeToolParameters(branch, depth + 1))
    }
    if (objectBranches.length === 0) continue
    sawBranch = true
    // An `anyOf`/`oneOf` group contributes the intersection of its branches;
    // an `allOf` group contributes the union.
    const names = objectBranches.map(requiredNames)
    if (key === 'allOf') for (const name of names.flat()) required.add(name)
    else if (names.length > 0) {
      alternatives.push(names[0]!.filter((name) => names.every((list) => list.includes(name))))
    }
    for (const branch of objectBranches) {
      const branchProperties = isRecord(branch.properties) ? branch.properties : {}
      for (const [name, schema] of Object.entries(branchProperties)) {
        if (!(name in properties)) properties[name] = schema
      }
    }
  }
  if (!sawBranch) return undefined
  // A name must satisfy every group, so each group's intersection joins the
  // union: an allOf-required field and an anyOf-common field are both required.
  for (const group of alternatives) for (const name of group) required.add(name)

  const merged: Record<string, unknown> = { type: 'object', properties }
  if (required.size > 0) merged.required = [...required]
  // The merged schema is a superset of the alternatives it replaced, so it
  // stays open unless the node itself closed it.
  if (node.additionalProperties !== undefined) merged.additionalProperties = node.additionalProperties
  for (const key of ['description', 'title'] as const) {
    if (node[key] !== undefined) merged[key] = node[key]
  }
  return merged
}

/**
 * Normalize one tool's parameters schema to an object-rooted JSON Schema.
 * A schema that already declares an object root is passed through untouched;
 * a type-less object-shaped one gains the type; a root `$ref` or combinator is
 * resolved/merged; anything else (an array/scalar root, or no schema at all)
 * degrades to a permissive free-form object, because a request the provider
 * refuses helps no one and the tool's own description is still in the prompt.
 *
 * Only the ROOT is touched. The object-root fast path deliberately returns the
 * caller's own object: an already-normalized schema is the common case, the
 * function has always answered with that same identity, and callers rely on it
 * to get the same frozen schema they handed in. Everything this function
 * CONSTRUCTS is a fresh object, so no caller can mutate another's schema.
 *
 * The ROOT is memoized per `parameters` object, because every transport rebuilds
 * its tool list on every attempt — on a rotating or downshifting request the
 * same handful of tool schemas is walked four, five, six times for an answer
 * that cannot have changed. The tool objects come from the harness and are
 * stable for the life of a turn, so a WeakMap keyed on identity is exact: a
 * genuinely different schema is a different object and misses. Nested
 * `$ref`/combinator branches are reached through {@link normalizeToolParameters}
 * and are not memoized; only the root is asked for on a hot path.
 */
export function toolParametersSchema(parameters: unknown, model?: string): Record<string, unknown> {
  const google = isGoogleModel(model)
  const sanitize = (root: Record<string, unknown>): Record<string, unknown> =>
    stripSurrogatePatterns(google ? inlineGoogleSchemaRefs(root) : root)
  if (!isRecord(parameters)) return sanitize(normalizeToolParameters(parameters, 0))
  const cache = google ? GOOGLE_TOOL_SCHEMA_CACHE : TOOL_SCHEMA_CACHE
  const cached = cache.get(parameters)
  if (cached !== undefined) return cached
  const normalized = sanitize(normalizeToolParameters(parameters, 0))
  cache.set(parameters, normalized)
  return normalized
}

/** Depth-0 normalization of {@link toolParametersSchema}; see its memo there. */
function normalizeToolParameters(parameters: unknown, depth: number): Record<string, unknown> {
  if (!isRecord(parameters)) return { type: 'object', properties: {}, additionalProperties: true }
  if (parameters.type === 'object') return parameters
  // `["object", "null"]` is accepted by JSON Schema but not by the provider's
  // validator, which compares the root `type` against the string "object".
  if (Array.isArray(parameters.type) && parameters.type.includes('object')) {
    return { ...parameters, type: 'object' }
  }

  if (parameters.type === undefined || parameters.type === null) {
    if (typeof parameters.$ref === 'string' && depth < SCHEMA_NORMALIZE_MAX_DEPTH) {
      const target = resolveLocalRef(parameters, parameters.$ref)
      if (target !== undefined) {
        const { $ref: _ref, ...rest } = parameters
        return normalizeToolParameters({ ...target, ...rest }, depth + 1)
      }
    }
    if (isObjectShaped(parameters)) return { ...parameters, type: 'object' }
    const merged = mergeCombinatorBranches(parameters, depth)
    if (merged !== undefined) return merged
    // A root `$ref` this plugin cannot resolve still gets the declared type:
    // that is what the provider validates for, and an object is what every
    // schema generator emits one for.
    if (typeof parameters.$ref === 'string') return { ...parameters, type: 'object' }
  }

  return { type: 'object', properties: {}, additionalProperties: true }
}
