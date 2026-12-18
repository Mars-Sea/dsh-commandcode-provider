import { test } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeAdapter, fetchReturning, fetchRouting, OPENAI_OPTIONS } from './adapter-fixtures.ts'
import { DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS, DEFAULT_API_BASE, CommandCodeAdapter } from '../src/adapter.ts'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { compareByPlan } from '../src/capabilities.ts'

test('resolveModel() and listModels() honor custom context lengths (issue #86)', async () => {
  // A dedicated cache path keeps this test free of any on-disk catalog cache.
  const cachePath = join(tmpdir(), `cc-ctx-${process.pid}-${Date.now()}.json`)
  try {
    const catalog = {
      object: 'list',
      data: [
        { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', context_length: 1_000_000 },
        { id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', context_length: 1_000_000 },
      ],
    }
    const adapter = makeAdapter({
      fetchImpl: fetchReturning(200, JSON.stringify(catalog)),
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        protocol: 'cli' as const,
        // The global custom window, with one model overridden on top of it.
        contextWindow: 64_000,
        contextWindowOverrides: { 'claude-sonnet-5': 32_000 },
      }),
    })
    // The per-model override wins over the global value, both over the catalog.
    const perModel = await adapter.resolveModel('commandcode', 'claude-sonnet-5')
    assert.deepEqual(perModel.context, { contextWindow: 32_000 })
    // The output budget follows the ADVERTISED window the same way the catalog
    // derives it (min(window, published ceiling)) — 32k here, not the family's
    // 128 000-published ceiling.
    assert.equal(perModel.defaultMaxTokens, 32_000)
    assert.ok(perModel.description !== undefined)
    assert.match(perModel.description, /^Pro · Image · 32K$/)
    // The global value covers every model without its own row.
    const global = await adapter.resolveModel('commandcode', 'deepseek/deepseek-v4-flash')
    assert.deepEqual(global.context, { contextWindow: 64_000 })
    // The custom 64 000 clamps this model's 393 216 published ceiling: without
    // the override the budget would be min(393 216, DEFAULT 131 072).
    assert.equal(global.defaultMaxTokens, 64_000)
    // An unknown model has no catalog entry, so it stays without a context
    // advertisement even while a global override is configured.
    const unknown = await adapter.resolveModel('commandcode', 'some-future-model')
    assert.equal(unknown.context, undefined)
    // The picker annotation reports the custom window, not the catalog's 1M.
    const models = await adapter.listModels('commandcode')
    const byId = new Map(models.map((m) => [m.id, m]))
    assert.ok(byId.get('claude-sonnet-5')!.description !== undefined)
    assert.match(byId.get('claude-sonnet-5')!.description!, /· 32K$/)
    assert.ok(byId.get('deepseek/deepseek-v4-flash')!.description !== undefined)
    assert.match(byId.get('deepseek/deepseek-v4-flash')!.description!, /· 64K$/)
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('custom context lengths fall back to the catalog when a value is out of bounds', async () => {
  const cachePath = join(tmpdir(), `cc-ctx-bad-${process.pid}-${Date.now()}.json`)
  try {
    const catalog = {
      object: 'list',
      data: [{ id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', context_length: 1_000_000 }],
    }
    // A programmatically built config can bypass Schemastery; `resolveAdapterOptions`
    // cleans the normal path, and `effectiveContextWindow` re-judges here so a
    // garbage window never reaches the harness.
    const adapter = makeAdapter({
      fetchImpl: fetchReturning(200, JSON.stringify(catalog)),
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        protocol: 'cli' as const,
        contextWindow: 0,
        contextWindowOverrides: { 'deepseek/deepseek-v4-flash': -1 },
      }),
    })
    const resolved = await adapter.resolveModel('commandcode', 'deepseek/deepseek-v4-flash')
    assert.deepEqual(resolved.context, { contextWindow: 1_000_000 })
  } finally {
    rmSync(cachePath, { force: true })
  }
})

/** A fetch stub routing by (API key, path), so a pool of accounts can be scripted. */
function fetchRoutingByKey(byKey: Record<string, Record<string, { status: number; body: unknown }>>): {
  fetchImpl: typeof fetch
  calls: Array<{ key: string; path: string }>
} {
  const calls: Array<{ key: string; path: string }> = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input)
    const path = new URL(url).pathname
    const headers = (init?.headers ?? {}) as Record<string, string>
    const key = (headers.Authorization ?? '').replace(/^Bearer /, '')
    calls.push({ key, path })
    // 目录是匿名读取，不能从另一个用例遗留的磁盘缓存拿数据。
    const canned = path === '/provider/v1/models' ? { status: 200, body: PLAN_FILTER_CATALOG } : byKey[key]?.[path]
    if (!canned) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(canned.body), {
      status: canned.status,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

/** Catalog fixture spanning the Go / Pro / Provider tiers plus an unknown model. */
const PLAN_FILTER_CATALOG = {
  object: 'list',
  data: [
    { id: 'claude-opus-4-8', name: 'Claude Opus 4.8', context_length: 1_000_000 },
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', context_length: 1_000_000 },
    { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro', context_length: 1_000_000 },
    { id: 'some-future-model', name: 'Some Future', context_length: 128_000 },
  ],
}

/** A `/v1/billing/credits` body carrying the given plan and balances. */
function billingBody(planId: string | undefined, purchasedCredits: number, freeCredits: number) {
  return { credits: { monthlyCredits: 5, purchasedCredits, freeCredits, ...(planId === undefined ? {} : { planId }) } }
}

/** The whoami/subscriptions pair for a subscription in the given state. */
function subscriptionStubs(planId: string, status: string) {
  return {
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1' }, org: { id: 'org1' } } },
    '/v1/billing/subscriptions': { status: 200, body: { success: true, data: { planId, status } } },
  }
}

test('listModels() hides models above the account plan tier', async () => {
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    ...subscriptionStubs('individual-go', 'active'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
  })
  const adapter = makeAdapter({ fetchImpl })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.deepEqual(ids.sort(), ['deepseek/deepseek-v4-pro', 'some-future-model'])
})

test('listModels() fails open when the subscription is not active', async () => {
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    ...subscriptionStubs('individual-go', 'canceled'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
  })
  const adapter = makeAdapter({ fetchImpl })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.equal(ids.length, PLAN_FILTER_CATALOG.data.length)
})

test('listModels() falls back to credits.planId when subscriptions fails', async () => {
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1' }, org: { id: 'org1' } } },
    '/v1/billing/subscriptions': { status: 500, body: {} },
    '/v1/billing/credits': { status: 200, body: billingBody('individual-go', 0, 0) },
  })
  const adapter = makeAdapter({ fetchImpl })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.deepEqual(ids.sort(), ['deepseek/deepseek-v4-pro', 'some-future-model'])
})

test('listModels() keeps every model when the account holds on-demand credits', async () => {
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    ...subscriptionStubs('individual-go', 'active'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 5, 0) },
  })
  const adapter = makeAdapter({ fetchImpl })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.equal(ids.length, PLAN_FILTER_CATALOG.data.length)
})

test('allowanceTier() answers the pool\'s highest allowance bracket', async () => {
  // The pricing page publishes per-model allowances for Go, GOAT and Pro, so
  // the settings page needs to know which bracket this pool is in —
  // or that it is in neither.
  const bracket = async (planId: string, status = 'active') => {
    const { fetchImpl } = fetchRouting({
      '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
      ...subscriptionStubs(planId, status),
      '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
    })
    return makeAdapter({ fetchImpl }).allowanceTier()
  }
  assert.equal(await bracket('individual-goat'), 'goat')
  assert.equal(await bracket('individual-pro'), 'pro')
  // Pro v1 is the same bracket as Pro.
  assert.equal(await bracket('individual-pro-v1'), 'pro')
  // Plans with no published allowance must NOT fall back to a neighbour's
  // figure: Go now has its own bracket; other plans must not borrow its number.
  assert.equal(await bracket('individual-go'), 'go')
  assert.equal(await bracket('individual-go-v1'), 'go')
  assert.equal(await bracket('individual-max'), undefined)
  assert.equal(await bracket('individual-provider'), undefined)
  // Fail-open shape, as everywhere else in this plugin: unreadable billing
  // hides the allowance rather than inventing one.
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1' }, org: { id: 'org1' } } },
    '/v1/billing/subscriptions': { status: 500, body: {} },
    '/v1/billing/credits': { status: 500, body: {} },
  })
  assert.equal(await makeAdapter({ fetchImpl }).allowanceTier(), undefined)
})

test('listModels() fails open when the billing endpoint fails', async () => {
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    '/v1/billing/credits': { status: 500, body: {} },
  })
  const adapter = makeAdapter({ fetchImpl })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.equal(ids.length, PLAN_FILTER_CATALOG.data.length)
})

test('listModels() skips the plan filter (and its fetch) when filterModelsByPlan is false', async () => {
  const { fetchImpl, calls } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    '/v1/billing/credits': { status: 200, body: billingBody('individual-go', 0, 0) },
  })
  const adapter = makeAdapter({
    fetchImpl,
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      filterModelsByPlan: false,
    }),
  })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.equal(ids.length, PLAN_FILTER_CATALOG.data.length)
  assert.equal(calls.get('/v1/billing/credits') ?? 0, 0)
})

test('listModels() caches the billing access across picker loads', async () => {
  const { fetchImpl, calls } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    ...subscriptionStubs('individual-pro', 'active'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
  })
  const adapter = makeAdapter({ fetchImpl })
  await adapter.listModels('commandcode')
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.equal(calls.get('/v1/whoami'), 1)
  assert.equal(calls.get('/v1/billing/subscriptions'), 1)
  assert.equal(calls.get('/v1/billing/credits'), 1)
  assert.deepEqual(ids.sort(), ['claude-sonnet-5', 'deepseek/deepseek-v4-pro', 'some-future-model'])
})

test('套餐缓存按网关隔离，同一密钥在新网关重新查询套餐', async (t) => {
  const cachePath = join(tmpdir(), `cc-cross-gateway-billing-${process.pid}.json`)
  t.after(() => rmSync(cachePath, { force: true }))
  let apiBase = 'https://first.invalid'
  const subscriptions: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), apiBase, modelsCachePath: cachePath }),
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/provider/v1/models')) return new Response(JSON.stringify(PLAN_FILTER_CATALOG))
      if (url.endsWith('/v1/whoami')) return new Response(JSON.stringify({ org: { id: 'org1' } }))
      if (url.includes('/v1/billing/subscriptions')) {
        subscriptions.push(new URL(url).origin)
        return new Response(JSON.stringify({ data: { status: 'active', planId: apiBase === 'https://first.invalid' ? 'individual-go' : 'individual-pro' } }))
      }
      if (url.endsWith('/v1/billing/credits')) return new Response(JSON.stringify(billingBody(undefined, 0, 0)))
      throw new Error(`Unexpected request: ${url}`)
    }) as typeof fetch,
  })
  assert.deepEqual((await adapter.listModels('commandcode')).map((model) => model.id).sort(), [
    'deepseek/deepseek-v4-pro', 'some-future-model',
  ])
  apiBase = 'https://second.invalid'
  assert.deepEqual((await adapter.listModels('commandcode')).map((model) => model.id).sort(), [
    'claude-sonnet-5', 'deepseek/deepseek-v4-pro', 'some-future-model',
  ])
  assert.deepEqual(subscriptions, ['https://first.invalid', 'https://second.invalid'])
})

test('listModels() lists a model only another account in the pool includes', async () => {
  // Issue #51's follow-up: keyed on the account that happened to serve, the picker's
  // contents changed as rotation moved between accounts, and a model only the
  // other account could run was hidden outright — which no request could fix.
  const { fetchImpl } = fetchRoutingByKey({
    'key-go': { ...subscriptionStubs('individual-go', 'active'), '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) } },
    'key-pro': { ...subscriptionStubs('individual-pro', 'active'), '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) } },
  })
  const adapter = makeAdapter({
    fetchImpl,
    // The serving account is the Go one; the Pro model still belongs in the
    // list, and the connect loop serves it from the account that has it.
    resolveApiKey: async () => 'key-go',
    resolveAccountKeys: async () => ['key-go', 'key-pro'],
  })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.deepEqual(ids.sort(), ['claude-sonnet-5', 'deepseek/deepseek-v4-pro', 'some-future-model'])
  // The union is the BEST account, not "everything": a Provider-tier model no
  // account reaches stays hidden.
  assert.ok(!ids.includes('claude-opus-4-8'))
})

test('listModels() shows a Provider-tier model once one account reaches that tier', async () => {
  const goOrPro = (planId: string) => ({
    ...subscriptionStubs(planId, 'active'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
  })
  const { fetchImpl } = fetchRoutingByKey({
    'key-go': goOrPro('individual-go'),
    'key-pro': goOrPro('individual-pro'),
    'key-provider': goOrPro('individual-provider'),
  })
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-go',
    resolveAccountKeys: async () => ['key-go', 'key-pro', 'key-provider'],
  })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.deepEqual(ids.sort(), ['claude-opus-4-8', 'claude-sonnet-5', 'deepseek/deepseek-v4-pro', 'some-future-model'])
})

test('listModels() fails open when one account’s billing facts are unknown', async () => {
  // An account whose facts cannot be read counts as "may include it" — the
  // same fail-open rule the single-account filter already follows: hiding a
  // model somebody can run is the one failure this filter must never cause.
  const { fetchImpl } = fetchRoutingByKey({
    'key-go': { ...subscriptionStubs('individual-go', 'active'), '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) } },
    // Every billing endpoint 404s for this key: its access is unknown.
    'key-unknown': {},
  })
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-go',
    resolveAccountKeys: async () => ['key-go', 'key-unknown'],
  })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.equal(ids.length, PLAN_FILTER_CATALOG.data.length)
})

test('listModels() reads each account’s billing facts once per TTL', async () => {
  const plan = (planId: string) => ({
    ...subscriptionStubs(planId, 'active'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
  })
  const { fetchImpl, calls } = fetchRoutingByKey({ 'key-go': plan('individual-go'), 'key-pro': plan('individual-pro') })
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-go',
    resolveAccountKeys: async () => ['key-go', 'key-pro'],
  })
  await adapter.listModels('commandcode')
  await adapter.listModels('commandcode')
  // One whoami per ACCOUNT (not per picker load): the extra accounts cost
  // their three requests once per BILLING_ACCESS_TTL_MS.
  assert.deepEqual(calls.filter((call) => call.path === '/v1/whoami').map((call) => call.key).sort(), ['key-go', 'key-pro'])
})

// Visible-model allowlist (listModels narrows the picker; unfiltered serves the page catalog)
test('listModels() narrows the picker to visibleModels after the plan filter', async () => {
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    ...subscriptionStubs('individual-go', 'active'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
  })
  const adapter = makeAdapter({
    fetchImpl,
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      visibleModels: ['deepseek/deepseek-v4-pro', 'some-future-model', 'not-a-model'],
    }),
  })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.deepEqual(ids.sort(), ['deepseek/deepseek-v4-pro', 'some-future-model'])
})

test('listModels() shows everything when visibleModels is empty or unset', async () => {
  for (const visibleModels of [undefined, []] as const) {
    const { fetchImpl } = fetchRouting({
      '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
      ...subscriptionStubs('individual-go', 'active'),
      '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
    })
    const adapter = makeAdapter({
      fetchImpl,
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: '',
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        ...(visibleModels === undefined ? {} : { visibleModels: [...visibleModels] }),
      }),
    })
    const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
    assert.deepEqual(ids.sort(), ['deepseek/deepseek-v4-pro', 'some-future-model'])
  }
})

test('listModels({ unfiltered: true }) serves the full catalog for the page editor', async () => {
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    ...subscriptionStubs('individual-go', 'active'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
  })
  const adapter = makeAdapter({
    fetchImpl,
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      visibleModels: ['deepseek/deepseek-v4-pro'],
    }),
  })
  const ids = (await adapter.listModels('commandcode', { unfiltered: true })).map((m) => m.id)
  assert.equal(ids.length, PLAN_FILTER_CATALOG.data.length)
})

// Per-model overrides: what the terminal settings page's checkboxes write.
test('listModels() lets a modelVisibility flag decide one model on its own', async () => {
  const catalogue = async (options: Record<string, unknown>): Promise<string[]> => {
    const { fetchImpl } = fetchRouting({
      '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
      ...subscriptionStubs('individual-go', 'active'),
      '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
    })
    const adapter = makeAdapter({
      fetchImpl,
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: '',
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        ...options,
      }),
    })
    return (await adapter.listModels('commandcode')).map((m) => m.id).sort()
  }
  // Baseline (no array, no flags) is the plan-filtered catalog.
  assert.deepEqual(await catalogue({}), ['deepseek/deepseek-v4-pro', 'some-future-model'])
  // A `false` flag hides a model the empty array would have shown…
  assert.deepEqual(await catalogue({ modelVisibility: { 'deepseek/deepseek-v4-pro': false } }), [
    'some-future-model',
  ])
  // …a `true` flag shows a model the array would have hidden…
  assert.deepEqual(await catalogue({
    visibleModels: ['some-future-model'],
    modelVisibility: { 'deepseek/deepseek-v4-pro': true },
  }), ['deepseek/deepseek-v4-pro', 'some-future-model'])
  // …and an id the map does not mention still follows the array exactly.
  assert.deepEqual(await catalogue({ visibleModels: ['some-future-model'] }), ['some-future-model'])
  // The plan filter is not bypassed: a flag can only decide a model the
  // account can actually reach.
  assert.deepEqual(await catalogue({ modelVisibility: { 'claude-sonnet-5': true } }), [
    'deepseek/deepseek-v4-pro',
    'some-future-model',
  ])
})

test('listModels() ignores a non-boolean override instead of hiding the model', async () => {
  const { fetchImpl } = fetchRouting({
    '/provider/v1/models': { status: 200, body: PLAN_FILTER_CATALOG },
    ...subscriptionStubs('individual-go', 'active'),
    '/v1/billing/credits': { status: 200, body: billingBody(undefined, 0, 0) },
  })
  const adapter = makeAdapter({
    fetchImpl,
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      // A hand-edited document can carry anything; the adapter must fall back
      // to the array rather than treat a string as "hidden".
      modelVisibility: { 'deepseek/deepseek-v4-pro': 'yes' } as never,
    }),
  })
  const ids = (await adapter.listModels('commandcode')).map((m) => m.id)
  assert.equal(ids.includes('deepseek/deepseek-v4-pro'), true)
})

test('modelVisibleInPlan() fails open on every uncertainty', async () => {
  const { modelVisibleInPlan } = await import('../src/capabilities.ts')
  assert.equal(modelVisibleInPlan('claude-opus-4-8', undefined), true)
  assert.equal(modelVisibleInPlan('claude-opus-4-8', { tierWeight: 0, onDemandCredits: 1 }), true)
  assert.equal(modelVisibleInPlan('claude-opus-4-8', { tierWeight: undefined, onDemandCredits: 0 }), true)
  assert.equal(modelVisibleInPlan('claude-opus-4-8', { tierWeight: NaN, onDemandCredits: 0 }), true)
  assert.equal(modelVisibleInPlan('some-future-model', { tierWeight: 0, onDemandCredits: 0 }), true)
  assert.equal(modelVisibleInPlan('deepseek/deepseek-v4-pro', { tierWeight: 0, onDemandCredits: 0 }), true)
  assert.equal(modelVisibleInPlan('claude-sonnet-5', { tierWeight: 0, onDemandCredits: 0 }), false)
  assert.equal(modelVisibleInPlan('claude-sonnet-5', { tierWeight: 2, onDemandCredits: 0 }), true)
  // Haiku 5.5 is included from GOAT upward at zero on-demand balance (1.79.2).
  assert.equal(modelVisibleInPlan('claude-haiku-5-5', { tierWeight: 0, onDemandCredits: 0 }), false)
  assert.equal(modelVisibleInPlan('claude-haiku-5-5', { tierWeight: 1, onDemandCredits: 0 }), true)
  assert.equal(modelVisibleInPlan('claude-haiku-5-5', { tierWeight: 2, onDemandCredits: 0 }), true)
  assert.equal(modelVisibleInPlan('claude-opus-4-8', { tierWeight: 4, onDemandCredits: 0 }), true)
})

test('compareByPlan() sorts free models first, then plan tier, then name', () => {
  // Free models (KNOWN_DEALS free: true) lead the list regardless of tier.
  assert.ok(compareByPlan(
    { id: 'recursive/flint-v1.1:free', name: 'Flint 1.1 (CC)' },
    { id: 'claude-opus-5', name: 'Claude Opus 5 (CC)' },
  ) < 0)
  // A paid Go model sorts before a higher tier, but after every free model.
  assert.ok(compareByPlan(
    { id: 'zai-org/GLM-5.2', name: 'GLM-5.2 (CC)' },
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5 (CC)' },
  ) < 0)
  assert.ok(compareByPlan(
    { id: 'recursive/flint-v1.1:free', name: 'Flint 1.1 (CC)' },
    { id: 'zai-org/GLM-5.2', name: 'GLM-5.2 (CC)' },
  ) < 0)
  // Both are Go-tier free models, so the tie falls through to the name: Flint
  // leads Glyph Cluster. (Inkling 2 Small covered this tie until its 2026-11-25
  // retirement took it out of `KNOWN_DEALS`; Crouton Alpha and Beam left earlier.)
  assert.ok(compareByPlan(
    { id: 'recursive/flint-v1.1:free', name: 'Flint 1.1 (CC)' },
    { id: 'stealth/glyph-cluster:free', name: 'Glyph Cluster (CC)' },
  ) < 0)
  assert.ok(compareByPlan(
    { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro (CC)' },
    { id: 'MiniMaxAI/MiniMax-M3', name: 'MiniMax M3 (CC)' },
  ) < 0)
  // Unknown plan sorts after every known tier.
  assert.ok(compareByPlan(
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5 (CC)' },
    { id: 'some-future-model', name: 'Some Future (CC)' },
  ) < 0)
  assert.equal(compareByPlan(
    { id: 'xai/grok-4.5', name: 'Grok 4.5 (CC)' },
    { id: 'xai/grok-4.5', name: 'Grok 4.5 (CC)' },
  ), 0)
})

// ---------------------------------------------------------------------------
// Catalog parsing
// ---------------------------------------------------------------------------

test('listModels() parses the catalog and marks input as text-only', async () => {
  const catalog = {
    object: 'list',
    data: [
      { id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', context_length: 1000000 },
      { id: 'claude-opus-5', name: 'Claude Opus 5', context_length: 1000000 },
    ],
  }
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, JSON.stringify(catalog)) })
  const models = await adapter.listModels('commandcode')
  assert.equal(models.length, 2)
  assert.equal(models[0]!.id, 'deepseek/deepseek-v4-flash')
  assert.equal(models[0]!.name, 'DeepSeek V4 Flash (CC)')
  assert.deepEqual(models[0]!.inputModalities, ['text'])
})

// ---------------------------------------------------------------------------
// Custom model names (issue #121): display text only, never the id/wire/order
// ---------------------------------------------------------------------------

test('listModels() lets modelNames override the display name only', async () => {
  const catalog = {
    object: 'list',
    data: [
      { id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash (latest)', context_length: 1000000 },
      { id: 'claude-opus-5', name: 'Claude Opus 5', context_length: 1000000 },
    ],
  }
  const adapter = makeAdapter({
    fetchImpl: fetchReturning(200, JSON.stringify(catalog)),
    options: () => ({
      apiBase: DEFAULT_API_BASE, workingDir: '/tmp', modelsCachePath: '',
      requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000,
      // 去掉 (CC) 与上游 (latest) 后缀，正是 issue #121 的用法。
      modelNames: { 'deepseek/deepseek-v4-flash': 'DeepSeek V4 Flash' },
    }),
  })
  const models = await adapter.listModels('commandcode')
  assert.equal(models.length, 2)
  assert.equal(models[0]!.id, 'deepseek/deepseek-v4-flash')
  assert.equal(models[0]!.name, 'DeepSeek V4 Flash')
  // 没有条目的模型保持既有名称；id 一律不动。
  assert.equal(models[1]!.name, 'Claude Opus 5 (CC)')
  assert.equal(models[1]!.id, 'claude-opus-5')
})

test('custom names do not reorder the picker: sorting uses the catalog name', async () => {
  const catalog = {
    object: 'list',
    data: [
      { id: 'vendor/alpha', name: 'Alpha', context_length: 1000 },
      { id: 'vendor/beta', name: 'Beta', context_length: 1000 },
    ],
  }
  const adapter = makeAdapter({
    fetchImpl: fetchReturning(200, JSON.stringify(catalog)),
    options: () => ({
      apiBase: DEFAULT_API_BASE, workingDir: '/tmp', modelsCachePath: '',
      requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000,
      modelNames: { 'vendor/alpha': 'Zulu' },
    }),
  })
  const models = await adapter.listModels('commandcode', { unfiltered: true })
  // 'Zulu' 按自定义名会排到 'Beta (CC)' 之后；目录原名 'Alpha' 仍在前。
  assert.deepEqual(models.map((model) => model.id), ['vendor/alpha', 'vendor/beta'])
  assert.deepEqual(models.map((model) => model.name), ['Zulu', 'Beta (CC)'])
})

test('listModels({ catalogNames: true }) serves the upstream name verbatim (issue #121)', async () => {
  const catalog = {
    object: 'list',
    data: [{ id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash (latest)', context_length: 1000000 }],
  }
  const adapter = makeAdapter({
    fetchImpl: fetchReturning(200, JSON.stringify(catalog)),
    options: () => ({
      apiBase: DEFAULT_API_BASE, workingDir: '/tmp', modelsCachePath: '',
      requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000,
      modelNames: { 'deepseek/deepseek-v4-flash': 'My Flash' },
    }),
  })
  // 设置页目录与模型分析用这个开关拿目录原名：既不带 (CC)，也不带自定义名。
  const editors = await adapter.listModels('commandcode', { unfiltered: true, catalogNames: true })
  assert.equal(editors[0]!.name, 'DeepSeek V4 Flash (latest)')
  const picker = await adapter.listModels('commandcode')
  assert.equal(picker[0]!.name, 'My Flash')
})

test('listModels() and resolveModel() disambiguate a free twin that shares the catalog name (issue #149)', async () => {
  const catalog = {
    object: 'list',
    data: [
      { id: 'meta/muse-ember-1.1', name: 'Muse Ember 1.1', context_length: 1048576 },
      { id: 'meta/muse-ember-1.1:free', name: 'Muse Ember 1.1', context_length: 1048576 },
    ],
  }
  const make = (opts: { names?: Record<string, string>; visibleModels?: string[] } = {}) =>
    makeAdapter({
      fetchImpl: fetchReturning(200, JSON.stringify(catalog)),
      options: () => ({
        apiBase: DEFAULT_API_BASE, workingDir: '/tmp', modelsCachePath: '',
        requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000,
        filterModelsByPlan: false,
        ...(opts.names === undefined ? {} : { modelNames: opts.names }),
        ...(opts.visibleModels === undefined ? {} : { visibleModels: opts.visibleModels }),
      }),
    })

  const adapter = make()
  const picker = new Map((await adapter.listModels('commandcode', { unfiltered: true })).map((m) => [m.id, m.name]))
  assert.equal(picker.get('meta/muse-ember-1.1'), 'Muse Ember 1.1 (CC)')
  assert.equal(picker.get('meta/muse-ember-1.1:free'), 'Muse Ember 1.1 (Free) (CC)')

  // 设置页编辑器与模型分析走 `catalogNames`：同一套区分后缀，只是没有 (CC)。
  const editors = new Map((await adapter.listModels('commandcode', { unfiltered: true, catalogNames: true })).map((m) => [m.id, m.name]))
  assert.equal(editors.get('meta/muse-ember-1.1'), 'Muse Ember 1.1')
  assert.equal(editors.get('meta/muse-ember-1.1:free'), 'Muse Ember 1.1 (Free)')

  // `resolveModel()` 热缓存与冷启动都与选择器保持一致。
  assert.equal((await adapter.resolveModel('commandcode', 'meta/muse-ember-1.1')).name, 'Muse Ember 1.1 (CC)')
  assert.equal((await adapter.resolveModel('commandcode', 'meta/muse-ember-1.1:free')).name, 'Muse Ember 1.1 (Free) (CC)')
  const cold = make()
  assert.equal((await cold.resolveModel('commandcode', 'meta/muse-ember-1.1:free')).name, 'Muse Ember 1.1 (Free) (CC)')

  // 隐藏其中一个同名行，不会让另一行改名（按全量目录消歧）。
  const filtered = await make({ visibleModels: ['meta/muse-ember-1.1:free'] }).listModels('commandcode')
  assert.deepEqual(filtered.map((m) => [m.id, m.name]), [['meta/muse-ember-1.1:free', 'Muse Ember 1.1 (Free) (CC)']])

  // 自定义显示名仍按用户原文输出（issue #121）。
  const overridden = make({ names: { 'meta/muse-ember-1.1:free': 'Muse Ember 1.1 Free' } })
  const overriddenPicker = new Map((await overridden.listModels('commandcode', { unfiltered: true })).map((m) => [m.id, m.name]))
  assert.equal(overriddenPicker.get('meta/muse-ember-1.1:free'), 'Muse Ember 1.1 Free')
  assert.equal(overriddenPicker.get('meta/muse-ember-1.1'), 'Muse Ember 1.1 (CC)')
  assert.equal((await overridden.resolveModel('commandcode', 'meta/muse-ember-1.1:free')).name, 'Muse Ember 1.1 Free')
})

test('resolveModel() applies the same override; unknown models keep the bare id', async () => {
  const catalog = {
    object: 'list',
    data: [{ id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash (latest)', context_length: 1000000 }],
  }
  const adapter = makeAdapter({
    fetchImpl: fetchReturning(200, JSON.stringify(catalog)),
    options: () => ({
      apiBase: DEFAULT_API_BASE, workingDir: '/tmp', modelsCachePath: '',
      requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000,
      modelNames: { 'deepseek/deepseek-v4-flash': 'My Flash' },
    }),
  })
  const resolved = await adapter.resolveModel('commandcode', 'deepseek/deepseek-v4-flash')
  assert.equal(resolved.id, 'deepseek/deepseek-v4-flash')
  assert.equal(resolved.name, 'My Flash')
  const unknown = await adapter.resolveModel('commandcode', 'custom/model')
  assert.equal(unknown.name, 'custom/model')
})

test('listModels() 目录已在内存时不再等一次联网刷新', async (t) => {
  // 选择器与设置页的过滤编辑器都只是把目录画出来：本进程手里已经有这些行时，
  // 还让这次打开等一次刷新，纯粹是延迟 —— 行刚刚还是好的，刷新留给下次打开。
  // 进程首次加载则必须照旧等联网，否则没有诚实的行可画。
  const originalNow = Date.now
  let now = originalNow()
  Date.now = () => now
  t.after(() => { Date.now = originalNow })
  let refreshes = 0
  let parked = false
  const catalog = (id: string) => new Response(JSON.stringify({
    object: 'list', data: [{ id, name: id, context_length: 1000, max_output_tokens: 500 }],
  }))
  const adapter = makeAdapter({
    fetchImpl: (async (input: RequestInfo | URL) => {
      if (!String(input).endsWith('/models')) return catalog('unexpected')
      refreshes++
      if (!parked) return catalog(`model-${refreshes}`)
      // 后台刷新明显晚一步：若本次调用蠢到去等它，拿到的就是新行而不是旧行，
      // 断言会直接失败，而不是靠超时。
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
      return catalog(`model-${refreshes}`)
    }) as typeof fetch,
  })
  // 冷进程：没有可画的行，必须等这一次联网。
  assert.equal((await adapter.listModels('commandcode', { unfiltered: true }))[0]?.id, 'model-1')
  assert.equal(refreshes, 1)
  // 目录仍在有效期内：这次调用不产生任何刷新。
  assert.equal((await adapter.listModels('commandcode', { unfiltered: true }))[0]?.id, 'model-1')
  assert.equal(refreshes, 1)
  // 目录过期，且网关此刻不再回包：本次打开必须拿着旧行立刻返回，刷新挂在后台。
  now += 5 * 60_000 + 1
  parked = true
  const listed = await adapter.listModels('commandcode', { unfiltered: true })
  assert.equal(listed[0]?.id, 'model-1', '过期目录也先画出来，不能等后台刷新')
  assert.equal(refreshes, 2, '后台仍要发起刷新，好让下次打开拿到新行')
})
test('listModels() falls back to the on-disk cache when the fetch fails', async () => {
  const cachePath = `/tmp/cc-test-cache-${process.pid}.json`
  const { writeFileSync, rmSync } = await import('node:fs')
  writeFileSync(cachePath, JSON.stringify({
    // Matches MODEL_CACHE_VERSION: a stale version is rejected outright, so the
    // fixture has to carry the current one to exercise the fallback at all.
    version: 3, apiBase: 'https://api.commandcode.ai',
    // No `supportedEndpoints`: a hand-built cache entry may omit it, and the
    // reader must normalize that instead of routing a Claude id wrongly.
    models: [{ id: 'cached-model', name: 'Cached', contextWindow: 1000, maxTokens: 500 }],
  }))
  try {
    const adapter = new CommandCodeAdapter({
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
      resolveApiKey: async () => 'k',
      fetchImpl: (async () => { throw new Error('network down') }) as unknown as typeof fetch,
    })
    const models = await adapter.listModels('commandcode')
    assert.equal(models.length, 1)
    assert.equal(models[0]!.id, 'cached-model')
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('目录缓存拒绝旧格式和其他网关，并在成功刷新后保存来源', async (t) => {
  const cachePath = join(tmpdir(), `cc-catalog-source-${process.pid}.json`)
  t.after(() => rmSync(cachePath, { force: true }))
  const { writeFileSync, readFileSync } = await import('node:fs')
  const models = [{ id: 'model-a', name: 'A', contextWindow: 1000, maxTokens: 500, supportedEndpoints: ['/messages'] }]
  const options = () => ({ ...OPENAI_OPTIONS(), apiBase: 'https://second.invalid', modelsCachePath: cachePath })
  const offline = () => makeAdapter({ options, fetchImpl: (async () => { throw new Error('network down') }) as typeof fetch })
  for (const cache of [
    { version: 2, models },
    { version: 3, apiBase: 'https://first.invalid', models },
  ]) {
    writeFileSync(cachePath, JSON.stringify(cache))
    assert.deepEqual(await offline().listModels('commandcode', { unfiltered: true }), [])
  }
  const online = makeAdapter({
    options,
    fetchImpl: (async () => new Response(JSON.stringify({ object: 'list', data: [
      { id: 'model-b', name: 'B', context_length: 1000, supported_endpoints: ['/chat/completions'] },
    ] }))) as typeof fetch,
  })
  await online.listModels('commandcode', { unfiltered: true })
  const saved = JSON.parse(readFileSync(cachePath, 'utf-8')) as { apiBase: string; version: number }
  assert.equal(saved.apiBase, 'https://second.invalid')
  assert.equal(saved.version, 3)
  assert.equal((await offline().listModels('commandcode', { unfiltered: true }))[0]?.id, 'model-b')
})

test('resolveModel() exposes reasoning efforts only for known models', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, JSON.stringify({ object: 'list', data: [] })) })
  const withEfforts = await adapter.resolveModel('commandcode', 'claude-opus-5')
  assert.ok(withEfforts.reasoning)
  assert.ok(withEfforts.reasoning!.efforts.length > 0)
  const without = await adapter.resolveModel('commandcode', 'unknown-model')
  assert.equal(without.reasoning, undefined)
})

test('resolveModel() advertises the SubQ Savant 1.4 effort picker on both ids', async () => {
  // The user-reported bug: the host builds the effort picker only from
  // `resolveModel().reasoning`, so a model missing from the snapshot gets no
  // selector even though `?view=client` serves `reasoningEfforts`. A dedicated
  // cache path keeps this free of any on-disk catalog.
  const cachePath = join(tmpdir(), `cc-efforts-${process.pid}-${Date.now()}.json`)
  try {
    const adapter = makeAdapter({
      fetchImpl: fetchReturning(200, JSON.stringify({ object: 'list', data: [] })),
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
    })
    // The paid SubQ row and the new Mistral 5 pair serve the same three levels
    // in `?view=client`; all must reach the host, in catalog order.
    for (const id of ['subquadratic/subq-savant-1.4', 'mistral/mistral-5-flash', 'mistral/mistral-5-nano']) {
      const resolved = await adapter.resolveModel('commandcode', id)
      assert.deepEqual(
        resolved.reasoning?.efforts.map((effort) => effort.id),
        ['low', 'high', 'max'],
        `${id} must advertise its three selectable efforts`,
      )
      assert.deepEqual(resolved.reasoning?.efforts.map((effort) => effort.name), ['low', 'high', 'max'])
    }
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('resolveModel() returns no reasoning for a model with no selectable efforts', async () => {
  const cachePath = join(tmpdir(), `cc-no-efforts-${process.pid}-${Date.now()}.json`)
  try {
    const adapter = makeAdapter({
      fetchImpl: fetchReturning(200, JSON.stringify({ object: 'list', data: [] })),
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
    })
    // Flint 1.1 reasons automatically (`reasoning: true`) but the catalog serves
    // `reasoningEfforts: null`, so the host must get NO effort picker: the field
    // stays absent rather than an empty list.
    const resolved = await adapter.resolveModel('commandcode', 'recursive/flint-v1.1:free')
    assert.equal(resolved.reasoning, undefined)
    assert.equal(Object.hasOwn(resolved, 'reasoning'), false)
  } finally {
    rmSync(cachePath, { force: true })
  }
})
