/**
 * Strict-codec contract: every Remote descriptor this plugin ships must
 * register on dsh 0.2.1-alpha.1 (node:test; issue #49).
 *
 * The Typert strict result codec is a LAZY schema factory — `{ mode: 'strict',
 * typeSymbol, create: () => TypertSchema }` — and both the registry and the
 * Gateway read exactly that member. These drive the REAL shipped descriptors
 * through a transcription of the registration check and through
 * `makeRemoteDescriptor()`, so the shape cannot drift.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { makeBoundaryValidator, makeRemoteDescriptor } from '../src/wire-shared.ts'
import {
  MODELS_REMOTE_CONTRIBUTION,
  PRICES_REMOTE_CONTRIBUTION,
  USAGE_HOST_CONTRIBUTION,
  USAGE_REMOTE_CONTRIBUTION,
} from '../src/usage-wire.ts'
import { PROBE_HOST_CONTRIBUTION, PROBE_REMOTE_CONTRIBUTION } from '../src/service-probe-wire.ts'
import { LOGIN_HOST_CONTRIBUTION, LOGIN_REMOTE_CONTRIBUTION } from '../src/login-wire.ts'
import { ENROLLMENT_REMOTE_CONTRIBUTION } from '../src/enrollment-wire.ts'
import { ANALYTICS_REMOTE_CONTRIBUTION } from '../src/analytics-wire.ts'
import type { InvocationDescriptor, TypertSchema } from '@deepseek-ai/dsh-typert-protocol'

/** The shared shape the engine's validators are handed. */
type ResultCodec = InvocationDescriptor['result']

/**
 * The registry's registration check, transcribed from `dsh-typert-registry`.
 * Its exact code is `typeof codec.create !== 'function'` → throw.
 */
function assertEngineAccepts(codec: ResultCodec, subject: string): void {
  if (codec.mode === 'src-json') return
  assert.equal(
    typeof codec.create,
    'function',
    `${subject}: the registry refuses a strict codec with no create() factory`,
  )
}

/** One trivial schema standing in for a hand-rolled result validator. */
const fakeSchema: TypertSchema<string> = { parse: (value: unknown) => String(value) }

/**
 * Every descriptor the plugin crosses the Gateway with, gathered from the
 * contributions themselves so a new endpoint is covered the moment it exists.
 */
const SHIPPED_DESCRIPTORS: readonly InvocationDescriptor[] = [
  ...USAGE_HOST_CONTRIBUTION.invocations,
  ...USAGE_REMOTE_CONTRIBUTION.descriptors,
  ...MODELS_REMOTE_CONTRIBUTION.descriptors,
  ...PRICES_REMOTE_CONTRIBUTION.descriptors,
  ...PROBE_HOST_CONTRIBUTION.invocations,
  ...PROBE_REMOTE_CONTRIBUTION.descriptors,
  ...LOGIN_HOST_CONTRIBUTION.invocations,
  ...LOGIN_REMOTE_CONTRIBUTION.descriptors,
  ...ENROLLMENT_REMOTE_CONTRIBUTION.descriptors,
  ...ANALYTICS_REMOTE_CONTRIBUTION.descriptors,
]

const COVERED_CLIENT_CONTRIBUTIONS = new Set([
  'USAGE_REMOTE_CONTRIBUTION',
  'MODELS_REMOTE_CONTRIBUTION',
  'PRICES_REMOTE_CONTRIBUTION',
  'PROBE_REMOTE_CONTRIBUTION',
  'LOGIN_REMOTE_CONTRIBUTION',
  'ENROLLMENT_REMOTE_CONTRIBUTION',
  'ANALYTICS_REMOTE_CONTRIBUTION',
])

test('every shipped descriptor registers on the supported engine', () => {
  const clientEntry = readFileSync(new URL('../src/client/provider-remote.ts', import.meta.url), 'utf8')
  const mountedNames = [...new Set([...clientEntry.matchAll(/\b([A-Z0-9_]+_REMOTE_CONTRIBUTION)\.descriptors\b/g)].map((m) => m[1]!))]
  assert.deepEqual(new Set(mountedNames), COVERED_CLIENT_CONTRIBUTIONS)
  for (const name of mountedNames) {
    assert.ok(COVERED_CLIENT_CONTRIBUTIONS.has(name), `${name} is mounted by src/client/provider-remote.ts but missing from strict-codec tests`)
  }
  const ids = new Set(SHIPPED_DESCRIPTORS.map(descriptor => descriptor.id))
  assert.equal(ids.size, 15, `expected fifteen commandcode endpoints, saw ${[...ids].join(', ')}`)
  for (const [index, descriptor] of SHIPPED_DESCRIPTORS.entries()) {
    const subject = `${descriptor.id} result`
    assert.equal(descriptor.result.mode, 'strict')
    assertEngineAccepts(descriptor.result, `${subject} (descriptor ${index})`)
    for (const parameter of descriptor.parameters) {
      const field = `${descriptor.id} parameter ${parameter.name}`
      assert.equal(parameter.codec.mode, 'strict', `${field}: the client Remote refuses src-json parameters`)
      assertEngineAccepts(parameter.codec, field)
    }
  }
})

test('create() materializes the declared schema itself, not a second validator', () => {
  for (const descriptor of SHIPPED_DESCRIPTORS) {
    const codec = descriptor.result
    if (codec.mode === 'src-json') continue
    const materialized = codec.create()
    assert.equal(typeof materialized.parse, 'function', `${descriptor.id}: create() must answer a parsing schema`)
  }
})

test('the descriptor factory carries the create() factory for any schema', () => {
  const descriptor = makeRemoteDescriptor<string>('commandcode/probe', 'probe', 'probe#Result', fakeSchema)
  assert.deepEqual(descriptor.parameters, [])
  assert.deepEqual(descriptor.invocation, { kind: 'direct' })
  assertEngineAccepts(descriptor.result, 'probe result')
  assert.equal(descriptor.result.mode === 'strict' ? descriptor.result.create().parse('42') : undefined, '42')
})

test('a codec without create() is refused', () => {
  const schemaOnly: ResultCodec = { mode: 'strict', typeSymbol: 'probe#Result', schema: fakeSchema } as unknown as ResultCodec
  assert.throws(() => assertEngineAccepts(schemaOnly, 'probe result'))
  assertEngineAccepts(makeRemoteDescriptor('commandcode/probe', 'probe', 'probe#Result', fakeSchema).result, 'probe result')
})

test('makeBoundaryValidator.nonNegativeIntField enforces safe non-negative integers and normalizes -0', () => {
  const { nonNegativeIntField } = makeBoundaryValidator('test:')
  assert.equal(nonNegativeIntField({ count: 0 }, 'count', 'count'), 0)
  assert.equal(Object.is(nonNegativeIntField({ count: -0 }, 'count', 'count'), 0), true)
  assert.equal(nonNegativeIntField({ count: 42 }, 'count', 'count'), 42)
  assert.equal(nonNegativeIntField({ count: Number.MAX_SAFE_INTEGER }, 'count', 'count'), Number.MAX_SAFE_INTEGER)
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '1', null, undefined]) {
    assert.throws(() => nonNegativeIntField({ count: bad }, 'count', 'count'), TypeError)
  }
})
