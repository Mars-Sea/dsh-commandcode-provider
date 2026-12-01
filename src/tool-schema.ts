/** 工具参数 JSON Schema 兼容清洗：剥离代理对正则 pattern、为 Google/Gemini 内联非根 $ref。 */
import { isRecord } from './wire-guards.ts'

const SCHEMA_MAPS = ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'] as const
const SCHEMA_ONE = [
  'items', 'additionalProperties', 'contains', 'propertyNames', 'not',
  'if', 'then', 'else', 'unevaluatedProperties', 'unevaluatedItems',
  'contentSchema', 'additionalItems',
] as const
const SCHEMA_LISTS = ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const

type SchemaSlotKind = 'map' | 'one' | 'list'
const SCHEMA_KIND: ReadonlyMap<string, SchemaSlotKind> = new Map([
  ...SCHEMA_MAPS.map((k): [string, SchemaSlotKind] => [k, 'map']),
  ...SCHEMA_ONE.map((k): [string, SchemaSlotKind] => [k, 'one']),
  ...SCHEMA_LISTS.map((k): [string, SchemaSlotKind] => [k, 'list']),
])

/** Command Code 拒绝包含 UTF-16 代理对范围的正则（如 `^[^\uD800-\uDFFF]*$`）；需跳过转义反斜杠 `\\`。 */
const SURROGATE_REGEX = /\\\\|\\u(?:[dD][89a-fA-F][0-9a-fA-F]{2}|\{0*[dD][89a-fA-F][0-9a-fA-F]{2}\})|\\x\{0*[dD][89a-fA-F][0-9a-fA-F]{2}\}|[\uD800-\uDFFF]/gu
const MAYBE_SURROGATE = /\\[ux]|[\uD800-\uDFFF]/u

/** 仅匹配指向根 `$defs` / `definitions` 直接子项的本地 `$ref`（Google/Vertex 原生支持）。 */
const ROOT_DEF_REF = /^#\/(?:\$defs|definitions)\/[^/]+$/
const MAX_GOOGLE_REF_DEPTH = 32

/** 识别需要走 Google/Vertex schema 转换的模型。 */
export function isGoogleModel(model: string | undefined): boolean {
  return /^google\/|(?:^|\/)gemini/i.test(model ?? '')
}

/** 判断正则字符串是否引用了 UTF-16 代理对码点。 */
export function patternNamesSurrogate(pattern: string): boolean {
  if (!MAYBE_SURROGATE.test(pattern)) return false
  for (const match of pattern.matchAll(SURROGATE_REGEX)) {
    if (match[0] !== '\\\\') return true
  }
  return false
}

/** 按 JSON Schema 结构位置递归剥离含代理对的 `pattern`；不误伤名为 `pattern` 的属性字段。 */
export function stripSurrogatePatterns<T>(schema: T): T {
  if (!isRecord(schema)) return schema
  let out: Record<string, unknown> | undefined
  if (typeof schema.pattern === 'string' && patternNamesSurrogate(schema.pattern)) {
    out = { ...schema }
    delete out.pattern
  }
  for (const [key, value] of Object.entries(schema)) {
    const kind = SCHEMA_KIND.get(key)
    if (kind === undefined) continue
    if (kind === 'one') {
      const next = stripSurrogatePatterns(value)
      if (next !== value) {
        out ??= { ...schema }
        out[key] = next
      }
    } else if (kind === 'list') {
      if (!Array.isArray(value)) continue
      let listChanged = false
      const nextList = value.map((item) => {
        const next = stripSurrogatePatterns(item)
        if (next !== item) listChanged = true
        return next
      })
      if (listChanged) {
        out ??= { ...schema }
        out[key] = nextList
      }
    } else {
      if (!isRecord(value)) continue
      let mapChanged = false
      const nextMap: Record<string, unknown> = {}
      for (const [prop, sub] of Object.entries(value)) {
        const next = stripSurrogatePatterns(sub)
        if (next !== sub) mapChanged = true
        nextMap[prop] = next
      }
      if (mapChanged) {
        out ??= { ...schema }
        out[key] = nextMap
      }
    }
  }
  return (out ?? schema) as T
}

/** 解析本地 JSON Pointer（`#` 或 `#/...`），按 RFC 6901 反转义 `~1` / `~0`。 */
function resolveJsonPointer(root: Record<string, unknown>, ref: string): unknown {
  if (ref === '#') return root
  if (!ref.startsWith('#/')) return undefined
  let cur: unknown = root
  for (const raw of ref.slice(2).split('/')) {
    let token = raw
    try { token = decodeURIComponent(raw) } catch { /* 保持原段名 */ }
    token = token.replace(/~1/g, '/').replace(/~0/g, '~')
    if (Array.isArray(cur)) {
      const idx = Number(token)
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined
      cur = cur[idx]
    } else if (isRecord(cur) && Object.prototype.hasOwnProperty.call(cur, token)) {
      cur = cur[token]
    } else {
      return undefined
    }
  }
  return cur
}

function inlineGoogleNode(
  root: Record<string, unknown>,
  node: unknown,
  seen: ReadonlySet<string>,
  depth: number,
): unknown {
  if (!isRecord(node)) return node
  if (typeof node.$ref === 'string' && !ROOT_DEF_REF.test(node.$ref)) {
    const ref = node.$ref
    const target = resolveJsonPointer(root, ref)
    if (isRecord(target)) {
      const { $ref: _drop, ...siblings } = node
      if (seen.has(ref) || depth >= MAX_GOOGLE_REF_DEPTH) {
        const base = typeof target.type === 'string' ? { type: target.type } : {}
        return { ...base, ...siblings }
      }
      const nextSeen = new Set(seen)
      nextSeen.add(ref)
      const inlinedTarget = inlineGoogleNode(root, target, nextSeen, depth + 1)
      const merged = isRecord(inlinedTarget) ? { ...inlinedTarget, ...siblings } : { ...siblings }
      return inlineGoogleChildren(root, merged, nextSeen, depth + 1)
    }
  }
  return inlineGoogleChildren(root, node, seen, depth)
}

function inlineGoogleChildren(
  root: Record<string, unknown>,
  node: Record<string, unknown>,
  seen: ReadonlySet<string>,
  depth: number,
): Record<string, unknown> {
  let out: Record<string, unknown> | undefined
  for (const [key, value] of Object.entries(node)) {
    const kind = SCHEMA_KIND.get(key)
    if (kind === undefined) continue
    if (kind === 'one') {
      const next = inlineGoogleNode(root, value, seen, depth + 1)
      if (next !== value) {
        out ??= { ...node }
        out[key] = next
      }
    } else if (kind === 'list') {
      if (!Array.isArray(value)) continue
      let listChanged = false
      const nextList = value.map((item) => {
        const next = inlineGoogleNode(root, item, seen, depth + 1)
        if (next !== item) listChanged = true
        return next
      })
      if (listChanged) {
        out ??= { ...node }
        out[key] = nextList
      }
    } else {
      if (!isRecord(value)) continue
      let mapChanged = false
      const nextMap: Record<string, unknown> = {}
      for (const [prop, sub] of Object.entries(value)) {
        const next = inlineGoogleNode(root, sub, seen, depth + 1)
        if (next !== sub) mapChanged = true
        nextMap[prop] = next
      }
      if (mapChanged) {
        out ??= { ...node }
        out[key] = nextMap
      }
    }
  }
  return out ?? node
}

/** 为 Google/Gemini 模型原地展开指向非根 `$defs`/`definitions` 的本地 `$ref`（带环与深度保护）。 */
export function inlineGoogleSchemaRefs<T>(schema: T): T {
  if (!isRecord(schema)) return schema
  return inlineGoogleNode(schema, schema, new Set(), 0) as T
}
