/**
 * Unit tests for `getUsage()` and the /commandcode usage command
 * (node:test, zero network — fetch is stubbed).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CommandCodeAdapter, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS } from '../src/adapter.ts'
import { commandDefinition } from '../src/commands.ts'
import type { CommandInvocation } from '@deepseek-ai/dsh-commands'

// Helpers

/** A fetch stub serving canned per-path responses. */
function makeFetch(paths: Record<string, { status: number; body: unknown }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input)
    const path = new URL(url).pathname
    const canned = paths[path]
    if (!canned) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(canned.body), {
      status: canned.status,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
}

function makeAdapter(fetchImpl: typeof fetch): CommandCodeAdapter {
  return new CommandCodeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp',
      modelsCachePath: '/tmp/cache.json',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    }),
    resolveApiKey: async () => 'user_test_key',
    fetchImpl,
  })
}

function invoke(
  def: ReturnType<typeof commandDefinition>,
  rawInput: string,
  _getLocale?: () => 'zh' | 'en',
): Promise<{ kind: string; text: string }> {
  const invocation = {
    commandId: 'c1',
    agent: 'main',
    rawInput,
    signal: new AbortController().signal,
  } as unknown as CommandInvocation
  // The def carries its own locale; `_getLocale` stays for older bare-`def`
  // call sites.
  return def.handler(invocation) as Promise<{ kind: string; text: string }>
}

// getUsage parsing

test('getUsage parses account, usage, and credits', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1', name: 'Mars-Sea', userName: 'mars-sea' }, org: { id: 'org1' } } },
    '/v1/usage/summary': {
      status: 200,
      body: {
        totalCount: 935, totalCost: 1.3187, successRate: 100,
        completedCount: 935, failedCount: 0,
        totalTokensIn: 182721588, totalTokensOut: 790556, totalCredits: 1.3187,
        periodBasis: 'billing-period',
      },
    },
    '/v1/billing/credits': {
      status: 200,
      body: {
        credits: { monthlyCredits: 8.68, purchasedCredits: 0, freeCredits: 0 },
        windowLimits: {
          fiveHour: { used: 0.035, cap: 3, exceeded: false, resetAt: 1786775976124 },
          weekly: { used: 1.32, cap: 6, exceeded: false, resetAt: 1787310657649 },
        },
      },
    },
    '/v1/billing/subscriptions': {
      status: 200,
      body: {
        success: true,
        data: { planId: 'individual-pro', status: 'active', currentPeriodStart: '2026-08-01T00:00:00Z', currentPeriodEnd: '2026-09-01T00:00:00Z' },
      },
    },
  }))

  const report = await adapter.getUsage()
  assert.equal(report.failures.length, 0)
  assert.equal(report.account?.name, 'Mars-Sea')
  assert.equal(report.usage?.totalCount, 935)
  assert.equal(report.usage?.totalCost, 1.3187)
  assert.equal(report.credits?.monthlyCredits, 8.68)
  assert.equal(report.credits?.monthlyReported, true)
  assert.equal(report.credits?.fiveHour?.cap, 3)
  assert.equal(report.credits?.weekly?.used, 1.32)
  assert.equal(report.plan?.name, 'Pro')
  assert.equal(report.plan?.status, 'active')
  assert.equal(report.plan?.monthlyCredits, 30)
  assert.equal(report.plan?.currentPeriodEnd, Date.parse('2026-09-01T00:00:00Z'))
})

test('getUsage resolves the plan id from credits when subscriptions fails', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1', name: 'N', userName: 'n' } } },
    '/v1/billing/credits': { status: 200, body: { credits: { monthlyCredits: 5, planId: 'individual-goat' } } },
    '/v1/billing/subscriptions': { status: 500, body: {} },
  }))

  const report = await adapter.getUsage()
  assert.equal(report.plan?.name, 'GOAT')
  assert.equal(report.plan?.status, '')
  assert.ok(report.failures.some((f) => f.includes('/v1/billing/subscriptions')))
})

test('getUsage reports an empty plan when the subscription has no planId', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1', name: 'N', userName: 'n' } } },
    '/v1/billing/subscriptions': { status: 200, body: { success: true, data: {} } },
  }))

  const report = await adapter.getUsage()
  assert.ok(report.plan)
  assert.equal(report.plan?.name, '')
  assert.equal(report.plan?.monthlyCredits, null)
})

test('subscriptionPlanInfo matches the longest plan-id prefix', async () => {
  const { subscriptionPlanInfo } = await import('../src/capabilities.ts')
  assert.deepEqual(subscriptionPlanInfo('individual-pro-v1'), { name: 'Pro', monthlyCredits: 80, tierWeight: 2 })
  // command-code@1.69.0 added this second Go row alongside `individual-go`
  // (same name and credits); the longest-prefix match has to reach it rather
  // than stopping at the base key, exactly as it does for Pro above.
  assert.deepEqual(subscriptionPlanInfo('individual-go-v1'), { name: 'Go', monthlyCredits: 10, tierWeight: 0 })
  assert.deepEqual(subscriptionPlanInfo('individual-go'), { name: 'Go', monthlyCredits: 10, tierWeight: 0 })
  assert.deepEqual(subscriptionPlanInfo('individual-provider'), { name: 'Provider', monthlyCredits: 15, tierWeight: 3 })
  assert.deepEqual(subscriptionPlanInfo('INDIVIDUAL_GO'), { name: 'Go', monthlyCredits: 10, tierWeight: 0 })
  assert.deepEqual(subscriptionPlanInfo('teams-pro'), { name: 'Teams Pro', monthlyCredits: 40, tierWeight: 2 })
  assert.equal(subscriptionPlanInfo('individual-enterprise'), undefined)
  assert.equal(subscriptionPlanInfo(''), undefined)
})

test('getUsage degrades per endpoint on failure', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1', name: 'N', userName: 'n' } } },
    '/v1/usage/summary': { status: 500, body: {} },
    '/v1/billing/credits': { status: 200, body: { credits: { monthlyCredits: 5 } } },
  }))

  const report = await adapter.getUsage()
  assert.equal(report.account?.name, 'N')          // whoami still parsed
  assert.equal(report.usage, undefined)              // usage failed
  assert.ok(report.credits)                          // credits still parsed
  assert.ok(report.failures.some((f) => f.includes('/v1/usage/summary')))
})

test('getUsage requires a key', async () => {
  const adapter = new CommandCodeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp',
      modelsCachePath: '/tmp/c.json',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    }),
    resolveApiKey: async () => { throw new Error('no key') },
    fetchImpl: makeFetch({}),
  })
  await assert.rejects(adapter.getUsage(), /no key/)
})

// /commandcode command rendering

test('command renders a full usage report in zh', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1', name: 'Mars-Sea', userName: 'mars-sea' } } },
    '/v1/usage/summary': {
      status: 200,
      body: {
        totalCount: 935, totalCost: 1.3187, successRate: 100,
        completedCount: 935, failedCount: 0,
        totalTokensIn: 1000, totalTokensOut: 500, totalCredits: 1.3187,
        periodBasis: 'billing-period',
      },
    },
    '/v1/billing/credits': {
      status: 200,
      body: {
        credits: { monthlyCredits: 8.68, purchasedCredits: 0, freeCredits: 0 },
        windowLimits: {
          fiveHour: { used: 0.035, cap: 3, exceeded: false, resetAt: 0 },
          weekly: { used: 1.32, cap: 6, exceeded: false, resetAt: 0 },
        },
      },
    },
  }))
  const def = commandDefinition({ adapter, getLocale: () => 'zh' })
  const result = await invoke(def, 'status')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /mars-sea/)
  assert.match(result.text, /935 次/)
  assert.match(result.text, /成功率 100%/)
  assert.match(result.text, /\$1\.3187/)
  assert.match(result.text, /\$8\.68/)
  assert.match(result.text, /5 小时/)
  assert.match(result.text, /█/)
})

test('command rounds the success rate to two decimals', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1', name: 'Mars-Sea', userName: 'mars-sea' } } },
    '/v1/usage/summary': {
      status: 200,
      body: {
        totalCount: 935, totalCost: 1.3187, successRate: 99.965552876334,
        completedCount: 935, failedCount: 0,
        totalTokensIn: 1000, totalTokensOut: 500, totalCredits: 1.3187,
        periodBasis: 'billing-period',
      },
    },
    '/v1/billing/credits': {
      status: 200,
      body: {
        credits: { monthlyCredits: 8.68, purchasedCredits: 0, freeCredits: 0 },
        windowLimits: {
          fiveHour: { used: 0.035, cap: 3, exceeded: false, resetAt: 0 },
          weekly: { used: 1.32, cap: 6, exceeded: false, resetAt: 0 },
        },
      },
    },
  }))
  const def = commandDefinition({ adapter, getLocale: () => 'zh' })
  const result = await invoke(def, 'status')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /成功率 99\.97%/)
  assert.doesNotMatch(result.text, /99\.965552876334/)
})

test('command renders a full usage report in en', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/whoami': { status: 200, body: { success: true, user: { id: 'u1', name: 'Mars-Sea', userName: 'mars-sea' } } },
    '/v1/usage/summary': {
      status: 200,
      body: {
        totalCount: 935, totalCost: 1.3187, successRate: 100,
        completedCount: 935, failedCount: 0,
        totalTokensIn: 1000, totalTokensOut: 500, totalCredits: 1.3187,
        periodBasis: 'billing-period',
      },
    },
    '/v1/billing/credits': {
      status: 200,
      body: {
        credits: { monthlyCredits: 8.68, purchasedCredits: 0, freeCredits: 0 },
        windowLimits: {
          fiveHour: { used: 0.035, cap: 3, exceeded: false, resetAt: 0 },
          weekly: { used: 1.32, cap: 6, exceeded: false, resetAt: 0 },
        },
      },
    },
  }))
  const def = commandDefinition({ adapter, getLocale: () => 'en' })
  const result = await invoke(def, 'status')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /mars-sea/)
  assert.match(result.text, /Requests 935/)
  assert.match(result.text, /success rate 100%/)
  assert.match(result.text, /\$1\.3187/)
  assert.match(result.text, /\$8\.68/)
  assert.match(result.text, /5-hour/)
  assert.match(result.text, /█/)
})

test('command reports endpoint failures instead of crashing', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/whoami': { status: 401, body: {} },
    '/v1/usage/summary': { status: 401, body: {} },
    '/v1/billing/credits': { status: 401, body: {} },
  }))
  const def = commandDefinition({ adapter })
  const result = await invoke(def, '')
  assert.equal(result.kind, 'success')
  // Default locale is zh.
  assert.match(result.text, /无数据/)
})

test('command errors when getUsage throws', async () => {
  const adapter = new CommandCodeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp',
      modelsCachePath: '/tmp/c.json',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    }),
    resolveApiKey: async () => { throw new Error('key missing') },
    fetchImpl: makeFetch({}),
  })
  const def = commandDefinition({ adapter })
  const result = await invoke(def, 'status')
  assert.equal(result.kind, 'error')
  assert.match(result.text, /key missing/)
})

test('command renders one section per pool account with rotation badges in zh', async () => {
  const adapter = makeAdapter(makeFetch({}))
  const resetAt = 1_800_000_000_000
  const def = commandDefinition({
    adapter,
    getLocale: () => 'zh',
    reports: async () => ({
      accounts: [
        {
          id: 'default',
          label: 'Default',
          configured: true,
          active: true,
          mark: '',
          cooldownUntil: 0,
          report: {
            account: { id: 'u1', name: 'Mars', userName: 'mars-sea' },
            credits: {
              monthlyCredits: 8.68, purchasedCredits: 0, freeCredits: 0, monthlyReported: true,
              fiveHour: { used: 3, cap: 3, exceeded: true, resetAt },
              weekly: { used: 1.32, cap: 6, exceeded: false, resetAt: 0 },
            },
            failures: [],
          },
        },
        {
          id: 'account-2',
          label: 'Go #2',
          configured: true,
          active: false,
          mark: 'rate-limit',
          cooldownUntil: resetAt,
          report: { failures: [] },
        },
        {
          id: 'account-3',
          label: 'Go #3',
          configured: false,
          active: false,
          mark: '',
          cooldownUntil: 0,
          report: { failures: [] },
        },
      ],
    }),
  })
  const result = await invoke(def, '')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /📊 Default  ✅ 当前使用/)
  assert.match(result.text, /📊 Go #2  ⏳ 限额冷却中，重置/)
  assert.match(result.text, /📊 Go #3/)
  assert.match(result.text, /未配置 API 密钥/)
  assert.match(result.text, /⚠️ 超限!/)
})

test('command renders one section per pool account with rotation badges in en', async () => {
  const adapter = makeAdapter(makeFetch({}))
  const resetAt = 1_800_000_000_000
  const def = commandDefinition({
    adapter,
    getLocale: () => 'en',
    reports: async () => ({
      accounts: [
        {
          id: 'default',
          label: 'Default',
          configured: true,
          active: true,
          mark: '',
          cooldownUntil: 0,
          report: {
            account: { id: 'u1', name: 'Mars', userName: 'mars-sea' },
            credits: {
              monthlyCredits: 8.68, purchasedCredits: 0, freeCredits: 0, monthlyReported: true,
              fiveHour: { used: 3, cap: 3, exceeded: true, resetAt },
              weekly: { used: 1.32, cap: 6, exceeded: false, resetAt: 0 },
            },
            failures: [],
          },
        },
        {
          id: 'account-2',
          label: 'Go #2',
          configured: true,
          active: false,
          mark: 'rate-limit',
          cooldownUntil: resetAt,
          report: { failures: [] },
        },
        {
          id: 'account-3',
          label: 'Go #3',
          configured: false,
          active: false,
          mark: '',
          cooldownUntil: 0,
          report: { failures: [] },
        },
      ],
    }),
  })
  const result = await invoke(def, '')
  assert.equal(result.kind, 'success')
  assert.match(result.text, /📊 Default  ✅ active/)
  assert.match(result.text, /📊 Go #2  ⏳ cooling down, resets/)
  assert.match(result.text, /📊 Go #3/)
  assert.match(result.text, /no API key configured/)
  assert.match(result.text, /⚠️ exceeded!/)
})

test('partial credit payload distinguishes omitted balances from reported zero', async () => {
  const adapter = makeAdapter(makeFetch({
    '/v1/billing/credits': { status: 200, body: { credits: { monthlyCredits: 5, purchasedCredits: 0 } } },
  }))
  const report = await adapter.getUsage()
  assert.equal(report.credits?.monthlyReported, true)
  assert.equal(report.credits?.purchasedReported, true)
  assert.equal(report.credits?.freeReported, false)
  assert.equal(report.credits?.purchasedCredits, 0)
})

test('credit ratios require both balances and print exactly one percent sign', async () => {
  for (const locale of ['en', 'zh'] as const) {
    for (const patch of [
      { purchasedReported: false }, { monthlyReported: false },
      { monthlyCredits: 0, purchasedCredits: 0 }, {},
    ]) {
      const def = commandDefinition({
        adapter: { getUsage: async () => ({ failures: [], credits: {
          monthlyCredits: 5, purchasedCredits: 5, freeCredits: 0,
          monthlyReported: true, purchasedReported: true, freeReported: false, ...patch,
        } }) } as unknown as CommandCodeAdapter,
        getLocale: () => locale,
      })
      const result = await invoke(def, '')
      assert.doesNotMatch(result.text, /%%/)
      if (Object.keys(patch).length === 0) assert.match(result.text, /50%/)
      else assert.doesNotMatch(result.text, /%|[█░]/, 'missing or zero denominator must not render a ratio')
    }
  }
})

test('renders today usage section in zh and en when todayUsage is present', async () => {
  const todayStart = Date.parse('2026-12-09T16:00:00.000Z')
  const report = {
    failures: [],
    todayUsage: {
      totalCount: 6,
      completedCount: 6,
      failedCount: 0,
      totalCost: 0.2631,
      totalCredits: 0.26,
      totalTokensIn: 3_380_000,
      totalTokensOut: 64_000,
      successRate: 100,
      periodBasis: 'billing-period',
      periodStart: todayStart,
    },
    usage: {
      totalCount: 42,
      completedCount: 41,
      failedCount: 1,
      totalCost: 12.5,
      totalCredits: 12.5,
      totalTokensIn: 10_000_000,
      totalTokensOut: 500_000,
      successRate: 97.6,
      periodBasis: 'billing-period',
    },
  }
  for (const [locale, heading] of [['zh', '今日用量'], ['en', 'Today']] as const) {
    const def = commandDefinition({
      adapter: { getUsage: async () => report } as unknown as CommandCodeAdapter,
      getLocale: () => locale,
    })
    const result = await invoke(def, '')
    assert.equal(result.kind, 'success')
    assert.ok(result.text.includes(heading), `expected ${heading} in ${locale} output`) 
    assert.match(result.text, /\$0\.2631/)
    assert.match(result.text, /3\.4M/)
  }
})
