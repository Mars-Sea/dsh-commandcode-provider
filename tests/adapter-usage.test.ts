import { test } from 'node:test'
import { fetchRouting, makeAdapter, fetchReturning, collect, userMessage, OPENAI_OPTIONS } from './adapter-fixtures.ts'
import assert from 'node:assert/strict'
import { windowVerdict } from '../src/adapter.ts'
import { subscriptionActive } from '../src/usage-parser.ts'
import { brotliCompressSync } from 'node:zlib'

/**
 * Plausible window resets for the probe fixtures, relative to now: the pool trusts a
 * published `resetAt` only while it lies inside a real metering horizon
 * (`MAX_TRUSTED_RESET_MS`), so a fixed far-future stamp would be dropped as
 * implausible, which is not what these tests are about.
 */
const FIVE_HOUR_RESET = Date.now() + 3 * 60 * 60 * 1000
const WEEKLY_RESET = Date.now() + 4 * 24 * 60 * 60 * 1000

test('probeWindowLimits() reports the five-hour window when it is the only one exceeded', async () => {
  const { fetchImpl } = fetchRouting({
    '/v1/billing/credits': {
      status: 200,
      body: {
        windowLimits: {
          fiveHour: { used: 5, cap: 5, exceeded: true, resetAt: FIVE_HOUR_RESET },
          weekly: { used: 1, cap: 6, exceeded: false, resetAt: WEEKLY_RESET },
        },
      },
    },
  })
  const adapter = makeAdapter({ fetchImpl })
  assert.deepEqual(await adapter.probeWindowLimits('key-1'), { exceeded: true, resetAt: FIVE_HOUR_RESET })
})

test('probeWindowLimits() treats an exhausted weekly quota as limiting while the five-hour window is open', async () => {
  // Issue #51's follow-up: the two windows are metered separately, and reading only
  // `fiveHour` revived an account whose WEEKLY quota was spent — the pool handed it
  // out, the provider rejected the request, and the next all-marked pass revived it
  // again.
  const weeklyReset = WEEKLY_RESET
  const { fetchImpl } = fetchRouting({
    '/v1/billing/credits': {
      status: 200,
      body: {
        windowLimits: {
          fiveHour: { used: 0.2, cap: 3, exceeded: false, resetAt: FIVE_HOUR_RESET - 60_000 },
          weekly: { used: 6, cap: 6, exceeded: true, resetAt: weeklyReset },
        },
      },
    },
  })
  const adapter = makeAdapter({ fetchImpl })
  // The binding reset is the weekly one: the open five-hour window buys
  // nothing while the weekly quota is spent.
  assert.deepEqual(await adapter.probeWindowLimits('key-1'), { exceeded: true, resetAt: weeklyReset })
})

test('probeWindowLimits() reports the latest reset when every window is exceeded', async () => {
  const { fetchImpl } = fetchRouting({
    '/v1/billing/credits': {
      status: 200,
      body: {
        windowLimits: {
          fiveHour: { used: 9, cap: 5, exceeded: true, resetAt: FIVE_HOUR_RESET },
          weekly: { used: 9, cap: 6, exceeded: true, resetAt: WEEKLY_RESET },
        },
      },
    },
  })
  const adapter = makeAdapter({ fetchImpl })
  assert.deepEqual(await adapter.probeWindowLimits('key-1'), { exceeded: true, resetAt: WEEKLY_RESET })
})

test('probeWindowLimits() reports a clear account when no window is exceeded', async () => {
  const { fetchImpl } = fetchRouting({
    '/v1/billing/credits': {
      status: 200,
      body: {
        windowLimits: {
          fiveHour: { used: 0.1, cap: 3, exceeded: false, resetAt: FIVE_HOUR_RESET },
          weekly: { used: 1, cap: 6, exceeded: false, resetAt: WEEKLY_RESET },
        },
      },
    },
  })
  const adapter = makeAdapter({ fetchImpl })
  assert.deepEqual(await adapter.probeWindowLimits('key-1'), { exceeded: false, resetAt: 0 })
})

test('probeWindowLimits() uses a weekly-only payload', async () => {
  // The endpoint need not publish both windows; a report of one is still an
  // answer, and the other simply does not constrain the account.
  const { fetchImpl } = fetchRouting({
    '/v1/billing/credits': {
      status: 200,
      body: { windowLimits: { weekly: { used: 6, cap: 6, exceeded: true, resetAt: WEEKLY_RESET } } },
    },
  })
  const adapter = makeAdapter({ fetchImpl })
  assert.deepEqual(await adapter.probeWindowLimits('key-1'), { exceeded: true, resetAt: WEEKLY_RESET })
})

test('probeWindowLimits() degrades to undefined on endpoint or shape failure', async () => {
  const failing = makeAdapter({ fetchImpl: fetchReturning(500, 'boom') })
  assert.equal(await failing.probeWindowLimits('key-1'), undefined)
  const shapeless = makeAdapter({ fetchImpl: fetchReturning(200, JSON.stringify({ credits: {} })) })
  assert.equal(await shapeless.probeWindowLimits('key-1'), undefined)
  // Window limits present but empty: nothing can be concluded, so the caller
  // keeps its mark (a fail-safe, never a revival).
  const emptyWindows = makeAdapter({ fetchImpl: fetchReturning(200, JSON.stringify({ windowLimits: {} })) })
  assert.equal(await emptyWindows.probeWindowLimits('key-1'), undefined)
})

test('windowVerdict() gives the usage report the same answer the pool probe reads (issue #105)', async () => {
  // The settings card and the probe read the same endpoint; the report's parsed
  // windows must yield the verdict the probe would, or the card shows a spent
  // weekly window while auto selection still treats the account as usable.
  const body = {
    windowLimits: {
      fiveHour: { used: 0, cap: 5, exceeded: false, resetAt: FIVE_HOUR_RESET },
      weekly: { used: 6, cap: 6, exceeded: true, resetAt: WEEKLY_RESET },
    },
  }
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, JSON.stringify(body)) })
  const report = await adapter.getUsage('key-1')
  const verdict = windowVerdict([report.credits?.fiveHour, report.credits?.weekly])
  assert.deepEqual(verdict, { exceeded: true, resetAt: WEEKLY_RESET })
  assert.deepEqual(await adapter.probeWindowLimits('key-1'), verdict)
  // An untrusted reset (beyond the 30-day horizon) is dropped, never pinned.
  const far = { used: 6, cap: 6, exceeded: true, resetAt: Date.now() + 60 * 86_400_000 }
  assert.deepEqual(windowVerdict([far]), { exceeded: true, resetAt: 0 })
  assert.equal(windowVerdict([undefined, undefined]), undefined)
})

test('subscriptionActive() reads status and period end, and stays unknown without evidence', () => {
  const now = Date.parse('2026-12-25T00:00:00Z')
  assert.equal(subscriptionActive(undefined, now), undefined)
  assert.equal(subscriptionActive({ status: '', currentPeriodEnd: 0 }, now), undefined)
  assert.equal(subscriptionActive({ status: 'active', currentPeriodEnd: 0 }, now), true)
  assert.equal(subscriptionActive({ status: 'active', currentPeriodEnd: now + 1 }, now), true)
  assert.equal(subscriptionActive({ status: 'active', currentPeriodEnd: now }, now), false)
  assert.equal(subscriptionActive({ status: 'canceled', currentPeriodEnd: now + 1 }, now), false)
  assert.equal(subscriptionActive({ status: 'trialing', currentPeriodEnd: now + 1 }, now), true)
  assert.equal(subscriptionActive({ status: 'past_due', currentPeriodEnd: now + 1 }, now), true)
  assert.equal(subscriptionActive({ status: 'past_due', currentPeriodEnd: now - 1 }, now), false)
})

test('providerRetryPolicy() pins the near-unbounded transient-only retry policy', () => {
  // dsh-llm-retry executes this at the agent-step boundary: normal mode with an
  // explicit 1000-attempt cap retries the transient codes (failing fast on
  // permanent errors such as INVALID_CREDENTIAL), waits double from 500 ms capped at
  // 15 minutes with ±10% jitter, and honors an attached providerRetryAfterMs at or
  // below the cap.
  //
  // REASONING_LIMIT joins the whitelist: it reports a generation the upstream
  // ended before any answer text or tool call, below the budget we sent — a
  // sampling loop, which a fresh attempt usually escapes. OUTPUT_TOKEN_LIMIT
  // stays out: replaying an identical budget that really was exhausted can
  // repeatedly charge for reasoning without ever producing an answer.
  const adapter = makeAdapter()
  const policy = adapter.providerRetryPolicy('commandcode')
  assert.equal(policy.mode, 'normal')
  assert.equal(policy.maxRetries, 1000)
  assert.deepEqual([...policy.retryableCodes], ['EMPTY_RESPONSE', 'REASONING_LIMIT', 'RATE_LIMIT', 'THROTTLED', 'SERVER', 'TIMEOUT', 'TRANSPORT'])
  assert.ok(!(policy.retryableCodes as readonly string[]).includes('OUTPUT_TOKEN_LIMIT'))
  // IMAGE_OFFLOAD_REQUIRED is deliberately outside the whitelist (issue #43):
  // the harness mutates the session surface and retries, so a byte-identical
  // resend from dsh-llm-retry could never succeed.
  assert.ok(!(policy.retryableCodes as readonly string[]).includes('IMAGE_OFFLOAD_REQUIRED'))
  assert.equal(policy.initialDelayMs, 500)
  assert.equal(policy.maxDelayMs, 900000)
  assert.equal(policy.jitterRatio, 0.1)
})

test('providerInfo() names the picker group "Command Code"', () => {
  // The model picker renders provider groups in registration order with the
  // adapter-supplied name as the sticky group title; the base class would show the
  // raw route id. The id keeps equaling the route (dsh-llm validates that).
  const adapter = makeAdapter()
  assert.deepEqual(adapter.providerInfo('commandcode'), { id: 'commandcode', name: 'Command Code' })
})

test('stream() attaches a 429 Retry-After header as providerRetryAfterMs', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(429, 'rate limited', { 'retry-after': '7' }) })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; failure?: { providerRetryAfterMs?: number } }
      return e.code === 'THROTTLED' && e.failure?.providerRetryAfterMs === 7000
    },
  )
})

test('stream() drops a non-finite Retry-After instead of failing error construction', async () => {
  // `1e308` seconds is finite but overflows to Infinity in milliseconds;
  // LlmError validates its options and would replace the provider failure
  // with an internal construction error if the value rode along.
  const adapter = makeAdapter({ fetchImpl: fetchReturning(429, 'rate limited', { 'retry-after': '1e308' }) })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; failure?: { providerRetryAfterMs?: number } }
      return e.code === 'THROTTLED' && e.failure?.providerRetryAfterMs === undefined
    },
  )
})

test('stream() drops a Retry-After above the policy cap so normal mode keeps retrying', async () => {
  // In normal mode the executor ABANDONS a retry whose attached wait exceeds
  // backoff.maxDelayMs instead of falling back to local backoff — a 20-minute
  // Retry-After must ride the capped local cadence, not kill the retry.
  const adapter = makeAdapter({ fetchImpl: fetchReturning(429, 'rate limited', { 'retry-after': '1200' }) })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; failure?: { providerRetryAfterMs?: number } }
      return e.code === 'THROTTLED' && e.failure?.providerRetryAfterMs === undefined
    },
  )
})

// ---------------------------------------------------------------------------
// getUsage(): total-failure classification (the settings card's blocked banner)
// ---------------------------------------------------------------------------

test('getUsage() 固定组织范围并等订阅账期，再读取官方汇总', async () => {
  const start = '2026-09-30T16:00:00.000Z'
  const end = '2026-10-31T16:00:00.000Z'
  const todayStart = '2026-10-15T16:00:00.000Z'
  const orgId = 'org /+&测试'
  const calls: URL[] = []
  let subscriptionRead = false
  const adapter = makeAdapter({ fetchImpl: (async (input) => {
    const url = new URL(String(input))
    calls.push(url)
    if (url.pathname === '/v1/whoami') return Response.json({ user: { id: 'u1', name: 'A', userName: 'a' }, org: { id: orgId } })
    assert.equal(url.searchParams.get('orgId'), orgId)
    if (url.pathname === '/v1/billing/credits') return Response.json({ credits: { monthlyCredits: 20, purchasedCredits: 0, freeCredits: 0 } })
    if (url.pathname === '/v1/billing/subscriptions') {
      await new Promise(resolve => setTimeout(resolve, 5))
      subscriptionRead = true
      return Response.json({ data: { planId: 'individual-pro', status: 'active', currentPeriodStart: start, currentPeriodEnd: end } })
    }
    assert.equal(url.pathname, '/v1/usage/summary')
    assert.equal(subscriptionRead, true)
    const since = url.searchParams.get('since')
    if (since === todayStart) {
      return Response.json({ totalCount: 3, completedCount: 3, failedCount: 0, totalCost: 0.42, totalCredits: 0.42, totalTokensIn: 500_000, totalTokensOut: 12_000, successRate: 100, periodBasis: 'billing-period', periodStart: todayStart })
    }
    assert.equal(since, start)
    return Response.json({ totalCount: 7, completedCount: 5, failedCount: 2, totalCost: 1.25, periodBasis: 'billing-period', periodStart: start })
  }) as typeof fetch })
  const report = await adapter.getUsage('user_test_key', undefined, { todaySince: todayStart })
  assert.equal(report.failures.length, 0)
  assert.equal(calls.length, 5)
  assert.equal(calls[0]?.pathname, '/v1/whoami')
  assert.equal(calls[3]?.pathname, '/v1/usage/summary')
  assert.equal(calls[4]?.pathname, '/v1/usage/summary')
  assert.equal(report.plan?.currentPeriodStart, Date.parse(start))
  assert.equal(report.plan?.currentPeriodEnd, Date.parse(end))
  assert.equal(report.usage?.periodStart, Date.parse(start))
  assert.equal(report.usage?.totalCount, 7)
  assert.equal(report.todayUsage?.periodStart, Date.parse(todayStart))
  assert.equal(report.todayUsage?.totalCount, 3)
  assert.equal(report.todayUsage?.totalCost, 0.42)
  assert.equal(report.todayUsage?.totalTokensIn, 500_000)
  assert.equal(report.todayUsage?.totalTokensOut, 12_000)
})

test('用量卡片与选择器共享同一份账户事实，但用量汇总必须每次重读', async () => {
  // 设置卡片的账户区与选择器的套餐过滤读的是同一批端点、同一个账号：whoami 一次，
  // 再并行 credits + subscriptions 一次。各自独立读等于同一份答案付两遍钱，而卡片
  // 还在定时刷新，于是选择器反复为它早就有的行付出往返。
  //
  // 但 usage/summary 不同：那是用户正盯着的数字，卡片旁边还写着读取时间，绝不能
  // 拿一次早先的响应回放。
  const calls: Array<{ path: string; since: string | null }> = []
  let usageReads = 0
  const adapter = makeAdapter({ fetchImpl: (async (input) => {
    const url = new URL(String(input))
    calls.push({ path: url.pathname, since: url.searchParams.get('since') })
    if (url.pathname === '/v1/whoami') return Response.json({ user: { id: 'u1' }, org: { id: 'org-1' } })
    if (url.pathname === '/v1/billing/subscriptions') {
      return Response.json({ data: { planId: 'individual-go', status: 'active', currentPeriodStart: 1000 } })
    }
    if (url.pathname === '/v1/billing/credits') {
      return Response.json({ credits: { monthlyCredits: 5, purchasedCredits: 0, freeCredits: 0 } })
    }
    assert.equal(url.pathname, '/v1/usage/summary')
    // 每次都得是一次真实读取：数字变化必须能被看见。
    return Response.json({ totalCount: ++usageReads })
  }) as typeof fetch })
  const first = await adapter.getUsage('user_test_key')
  assert.equal(first.usage?.totalCount, 1)
  assert.equal(first.plan?.name, 'Go')
  const afterCard = calls.length
  assert.equal(afterCard, 5)
  assert.deepEqual(calls.map((call) => call.path).sort(), [
    '/v1/billing/credits', '/v1/billing/subscriptions', '/v1/usage/summary', '/v1/usage/summary', '/v1/whoami',
  ])

  // 选择器的套餐过滤：卡片刚读过的身份与订阅事实直接复用。
  await adapter.listModels('commandcode')
  const added = calls.slice(afterCard).map((call) => call.path)
  assert.deepEqual(added, ['/provider/v1/models', '/provider/v1/models', '/v1/billing/credits'],
    'whoami 与 subscriptions 必须复用卡片那一份；credits 的 URL 带不带 orgId 取决于调用方，不是同一份记录；目录读取包含路由视图与能力视图两次请求')

  // 卡片再刷新：身份与套餐事实可以复用，用量汇总必须重新发出。
  const second = await adapter.getUsage('user_test_key')
  assert.equal(second.usage?.totalCount, 3, '用量汇总不能回放上一次的响应')
  const usageCalls = calls.filter((call) => call.path === '/v1/usage/summary')
  assert.equal(usageCalls.length, 4)
})

test('getUsage() 个人账号使用毫秒账期，不附带组织参数或重算自然月', async () => {
  const start = Date.parse('2026-09-19T10:15:00Z')
  const todayStart = '2026-09-25T16:00:00.000Z'
  const adapter = makeAdapter({ fetchImpl: (async input => {
    const url = new URL(String(input))
    assert.equal(url.searchParams.has('orgId'), false)
    if (url.pathname === '/v1/whoami') return Response.json({ user: { id: 'u1' }, org: null })
    if (url.pathname === '/v1/billing/subscriptions') return Response.json({ data: { currentPeriodStart: start } })
    if (url.pathname === '/v1/billing/credits') return Response.json({ credits: { monthlyCredits: 0 } })
    if (url.searchParams.get('since') === todayStart) {
      // 服务端忽略 since 并回显不同起点时，绝不能把整月数据误标为今日用量。
      return Response.json({ totalCount: 99, totalCost: 88, periodStart: '2026-09-20T00:00:00Z', periodBasis: 'billing-period' })
    }
    assert.equal(url.searchParams.get('since'), String(start))
    // 统计范围只认服务端返回值，不把请求的 since 填充成确认事实。
    return Response.json({ periodStart: '2026-09-20T00:00:00Z', periodBasis: 'custom' })
  }) as typeof fetch })
  const report = await adapter.getUsage('user_test_key', undefined, { todaySince: todayStart })
  assert.equal(report.plan?.currentPeriodStart, start)
  assert.equal(report.usage?.periodStart, Date.parse('2026-09-20T00:00:00Z'))
  assert.equal(report.usage?.periodBasis, 'custom')
  assert.equal(report.todayUsage, undefined, 'periodStart 与今日零点不一致时必须丢弃今日汇总')
})

test('getUsage() 订阅失败仍按同一组织读取汇总，不编造账期', async () => {
  const todayStart = '2026-10-15T16:00:00.000Z'
  const adapter = makeAdapter({ fetchImpl: (async input => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/whoami') return Response.json({ org: { id: 'org-1' } })
    assert.equal(url.searchParams.get('orgId'), 'org-1')
    if (url.pathname === '/v1/billing/subscriptions') return new Response('{}', { status: 503 })
    if (url.pathname === '/v1/billing/credits') return Response.json({ credits: { monthlyCredits: 10, planId: 'individual-go' } })
    if (url.searchParams.get('since') === todayStart) {
      return Response.json({ totalCount: 1, totalCost: 0.05, periodStart: todayStart })
    }
    assert.equal(url.searchParams.has('since'), false)
    return Response.json({ totalCount: 3 })
  }) as typeof fetch })
  const report = await adapter.getUsage('user_test_key', undefined, { todaySince: todayStart })
  assert.equal(report.blocked, undefined)
  assert.equal(report.failures.length, 1)
  assert.equal(report.usage?.totalCount, 3)
  assert.equal(report.usage?.periodBasis, 'unreported')
  assert.equal(report.usage?.periodStart, undefined)
  assert.equal(report.todayUsage?.totalCount, 1)
  assert.equal(report.todayUsage?.totalCost, 0.05)
  assert.equal(report.plan?.currentPeriodStart, undefined)
  assert.equal(report.plan?.name, 'Go')
})

test('getUsage() 缺失或无效账期不传 since，不把未知统计起点变成零', async () => {
  const todayStart = '2026-10-15T16:00:00.000Z'
  for (const start of [undefined, null, '', '不是日期', 0, -1, 9e99]) {
    const adapter = makeAdapter({ fetchImpl: (async input => {
      const url = new URL(String(input))
      if (url.pathname === '/v1/whoami') return Response.json({ user: { id: 'u1' } })
      if (url.pathname === '/v1/billing/subscriptions') return Response.json({ data: { currentPeriodStart: start } })
      if (url.pathname === '/v1/billing/credits') return Response.json({})
      if (url.searchParams.get('since') === todayStart) return Response.json({ periodStart: start })
      assert.equal(url.searchParams.has('since'), false)
      return Response.json({ periodStart: start })
    }) as typeof fetch })
    const report = await adapter.getUsage('user_test_key', undefined, { todaySince: todayStart })
    assert.equal(report.failures.length, 0)
    assert.equal(Object.hasOwn(report.usage!, 'periodStart'), false)
    assert.equal(report.todayUsage, undefined)
    assert.equal(Object.hasOwn(report.plan!, 'currentPeriodStart'), false)
  }
})

test('getUsage() 今日汇总独立降级，且仅接受 UTC Z 格式的自定义 todaySince', async () => {
  const seenTodaySince: string[] = []
  const adapter = makeAdapter({ fetchImpl: (async input => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/whoami') return Response.json({ user: { id: 'u1' } })
    if (url.pathname === '/v1/billing/subscriptions') return Response.json({ data: { planId: 'individual-pro', status: 'active' } })
    if (url.pathname === '/v1/billing/credits') return Response.json({ credits: { monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 } })
    const since = url.searchParams.get('since')
    if (since !== null) {
      seenTodaySince.push(since)
      return new Response('unavailable', { status: 503 })
    }
    return Response.json({ totalCount: 12, totalCost: 2.5 })
  }) as typeof fetch })
  // 非 Z 结尾偏移字符串必须被拒绝并退回本地零点的 UTC ISO 字符串。
  const report = await adapter.getUsage('user_test_key', undefined, { todaySince: '2026-10-15T00:00:00+08:00' })
  assert.equal(report.blocked, undefined)
  assert.equal(report.usage?.totalCount, 12)
  assert.equal(report.todayUsage, undefined)
  assert.equal(report.failures.length, 1)
  assert.ok(seenTodaySince.length >= 1 && seenTodaySince.every((value) => value.endsWith('Z')))
})

test('getUsage() classifies an all-401 run as an invalid key', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(401, 'unauthorized') })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, 'invalid-key')
  assert.equal(report.account, undefined)
  assert.equal(report.usage, undefined)
  assert.equal(report.failures.length, 5)
})

test('getUsage() classifies an all-5xx run as service unavailable', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(502, 'bad gateway') })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, 'service-unavailable')
})

test('getUsage() classifies an all-transport-failure run as network', async () => {
  const adapter = makeAdapter({
    fetchImpl: (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch,
  })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, 'network')
  // The endpoint messages ARE the diagnosis: one 'network' verdict also covers
  // an unparseable API base and a per-request timeout, so the card renders
  // these rather than only the generic "check your connection" hint.
  assert.equal(report.failures.length, 5)
  assert.match(report.failures[0] ?? '', /^\/v1\/whoami: fetch failed；目标 https:\/\/api\.commandcode\.ai$/)
})

test('getUsage() names the transport cause when nothing answers the port', async () => {
  const adapter = makeAdapter({
    fetchImpl: (async () => {
      const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:18797'), { code: 'ECONNREFUSED' })
      throw new TypeError('fetch failed', { cause })
    }) as unknown as typeof fetch,
  })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, 'network')
  assert.equal(report.failures.length, 5)
  for (const failure of report.failures) {
    // 反代换端口/未启动与 API 故障的区别就在这一句里：原因 + 目标主机:端口。
    assert.match(failure, /；连接被拒绝（ECONNREFUSED）；目标 https:\/\/api\.commandcode\.ai$/)
  }
})

test('getUsage() asks for identity encoding when a host would otherwise pass raw Brotli', async () => {
  const calls: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    calls.push(path)
    const body = path === '/v1/whoami'
      ? { user: { id: 'u1', name: 'A', userName: 'a' } }
      : path === '/v1/usage/summary'
        ? { totalCount: 1, totalCost: 0, successRate: 100, completedCount: 1, failedCount: 0, totalTokensIn: 1, totalTokensOut: 1, totalCredits: 0, periodBasis: 'billing-period' }
        : path === '/v1/billing/credits'
          ? { credits: { monthlyCredits: 5, purchasedCredits: 0, freeCredits: 0 } }
          : { data: { planId: 'individual-go', status: 'active' } }
    const json = JSON.stringify(body)
    return new Headers(init?.headers).get('accept-encoding') === 'identity'
      ? new Response(json, { status: 200 })
      : new Response(new Uint8Array(brotliCompressSync(json)), { status: 200 })
  }) as unknown as typeof fetch
  const report = await makeAdapter({ fetchImpl }).getUsage('user_test_key')
  assert.equal(report.blocked, undefined)
  assert.equal(report.account?.name, 'A')
  assert.equal(report.plan?.name, 'Go')
  assert.equal(report.failures.length, 0)
  assert.deepEqual(calls.sort(), ['/v1/billing/credits', '/v1/billing/subscriptions', '/v1/usage/summary', '/v1/usage/summary', '/v1/whoami'])
})

test('getUsage() classifies HTTP 200 with unreadable bodies as invalid-response', async () => {
  const compressed = new Uint8Array(brotliCompressSync('{"ok":true}'))
  const adapter = makeAdapter({
    fetchImpl: (async () => new Response(compressed, { status: 200 })) as unknown as typeof fetch,
  })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, 'invalid-response')
  assert.equal(report.failures.length, 5)
  assert.ok(report.failures.every((failure) => failure.includes('HTTP 200') && failure.includes('结构化数据解析失败')))
})

test('getUsage() distinguishes an interrupted HTTP 200 body and preserves safe cause identifiers', async () => {
  const secret = 'synthetic-private-account-value'
  const cause = Object.assign(new Error(secret), { code: 'ECONNRESET' })
  const error = new TypeError(secret, { cause })
  const adapter = makeAdapter({
    fetchImpl: (async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.error(error) },
    }), {
      headers: { 'content-type': `application/json; account=${secret}`, 'content-encoding': 'br', 'x-private': secret },
    })) as typeof fetch,
  })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, 'invalid-response')
  assert.equal(report.failures.length, 5)
  for (const failure of report.failures) {
    assert.match(failure, /HTTP 200.*响应正文读取中断/)
    assert.match(failure, /TypeError.*ECONNRESET/)
    assert.match(failure, /内容类型：application\/json.*内容编码：br/)
    assert.doesNotMatch(failure, /SyntaxError|JSON.*解析失败/)
    assert.ok(!failure.includes(secret))
  }
})

test('getUsage() reports a body timeout after HTTP 200 without blaming JSON parsing', async () => {
  // 旧测试只覆盖 fetch 等待响应时超时；这里先返回响应，再让正文读取等待同一个取消信号。
  const keepAlive = setTimeout(() => {}, 3_000)
  try {
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), requestTimeoutMs: 30 }),
      fetchImpl: (async (_input, init) => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), { once: true })
        },
      }))) as typeof fetch,
    })
    const started = Date.now()
    const report = await adapter.getUsage('user_test_key')
    assert.ok(Date.now() - started < 2_000)
    assert.equal(report.blocked, 'invalid-response')
    assert.equal(report.failures.length, 5)
    assert.ok(report.failures.every((failure) => /HTTP 200.*读取响应正文超时.*TimeoutError/.test(failure)))
    assert.ok(report.failures.every((failure) => !failure.includes('SyntaxError')))
  } finally {
    clearTimeout(keepAlive)
  }
})

test('getUsage() distinguishes HTML and truncated JSON without exposing their contents', async () => {
  const secret = 'synthetic-private-account-value'
  for (const [body, contentType] of [
    [`<html><body>${secret}</body></html>`, 'text/html'],
    [`{"private":"${secret}"`, 'application/json'],
  ]) {
    const adapter = makeAdapter({
      fetchImpl: (async () => new Response(body, { headers: { 'content-type': contentType! } })) as typeof fetch,
    })
    const report = await adapter.getUsage('user_test_key')
    assert.equal(report.blocked, 'invalid-response')
    for (const failure of report.failures) {
      assert.match(failure, /结构化数据解析失败.*SyntaxError/)
      assert.ok(failure.includes(`内容类型：${contentType}`))
      assert.ok(!failure.includes(secret))
      assert.doesNotMatch(failure, /读取中断|读取响应正文超时/)
    }
  }
})

test('getUsage() distinguishes valid JSON with a non-object root', async () => {
  const cases: [unknown, string][] = [[[], '数组'], [null, '空值'], ['private-value', '字符串'], [1, '数字'], [true, '布尔值']]
  for (const [body, shape] of cases) {
    const report = await makeAdapter({ fetchImpl: (async () => Response.json(body)) as typeof fetch }).getUsage('user_test_key')
    assert.equal(report.blocked, 'invalid-response')
    assert.ok(report.failures.every((failure) => failure.includes(`顶层应为对象，实际为${shape}`)))
    assert.ok(report.failures.every((failure) => !failure.includes('SyntaxError') && !failure.includes('private-value')))
  }
})

test('getUsage() accepts a decoded JSON body with BOM even when headers are misleading', async () => {
  // 标准 Response 的 text() 与 json() 都消除 UTF-8 BOM；头部仅是诊断线索，不能强制二次解压。
  const adapter = makeAdapter({
    fetchImpl: (async () => new Response('\uFEFF{"user":{"id":"u1","name":"A"}}', {
      headers: { 'content-type': 'text/html', 'content-encoding': 'br' },
    })) as typeof fetch,
  })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, undefined)
  assert.equal(report.account?.name, 'A')
  assert.deepEqual(report.failures, [])
})

test('getUsage() does not expose untrusted error identifiers or response header values', async () => {
  const secret = 'synthetic-private-account-value'
  const error = Object.assign(new Error(secret), { name: secret, code: secret })
  // 环形异常链不应阻止失败报告结算。
  Object.assign(error, { cause: error })
  const adapter = makeAdapter({
    fetchImpl: (async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.error(error) },
    }), { headers: { 'content-type': `application/${secret}`, 'content-encoding': secret } })) as typeof fetch,
  })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, 'invalid-response')
  assert.ok(report.failures.every((failure) => failure.includes('响应正文读取中断')))
  assert.ok(report.failures.every((failure) => failure.includes('内容类型：其他') && failure.includes('内容编码：其他')))
  assert.ok(report.failures.every((failure) => !failure.includes(secret)))
})

test('getUsage() reports a key no HTTP header can carry as an invalid key, not as a network outage', async () => {
  // A paste artifact (an embedded newline, a full-width character) makes `fetch` throw
  // a TypeError BEFORE any I/O — for every endpoint at once — so the
  // all-transport-failure classifier used to report a connection problem while the
  // connection was fine and the real problem was the credential. The chat path
  // already refuses such a key through the shared compatibility check; the account path now
  // does too, and the report carries the credential verdict.
  let fetches = 0
  const adapter = makeAdapter({
    fetchImpl: (async () => {
      fetches += 1
      throw new TypeError('should never be reached')
    }) as unknown as typeof fetch,
  })
  const report = await adapter.getUsage('cc_sk_bad\nkey')
  assert.equal(report.blocked, 'invalid-key')
  assert.equal(fetches, 0, 'the key is rejected before any request is attempted')
  assert.match(report.failures[0] ?? '', /characters no HTTP header can carry/)
})

test('getUsage() holds the account endpoints to the connection request budget, not the catalog probe cap', async () => {
  // The four account endpoints used the catalog's 10 s cap while a chat call got 60 s,
  // so on a slow link every account query timed out while chat kept working — a
  // "check your network" banner that could never clear. Pinned by lowering
  // requestTimeoutMs to a value the catalog cap would never reach: with the old 10 s
  // signal this call would take ten seconds and blow the assertion below.
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), requestTimeoutMs: 40 }),
    // A stub that waits for the request's OWN abort signal. The keep-alive
    // timer is ref'd because `AbortSignal.timeout`'s timer is not: without it
    // the loop drains before the abort fires and this test never settles.
    fetchImpl: (async (_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 15_000)
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(keepAlive)
        reject(init.signal?.reason)
      }, { once: true })
    })) as unknown as typeof fetch,
  })
  const started = Date.now()
  const report = await adapter.getUsage('user_test_key')
  const elapsed = Date.now() - started
  assert.ok(elapsed < 2_000, `the account fetch honored requestTimeoutMs (took ${elapsed}ms)`)
  assert.equal(report.blocked, 'network')
  assert.equal(report.failures.length, 5)
})

test('getUsage() leaves partial failures unclassified', async () => {
  // whoami answers; the rest fail — the report carries identity data, so the
  // card keeps its degraded per-endpoint view instead of a blocked banner.
  const { fetchImpl } = fetchRouting({
    '/v1/whoami': { status: 200, body: { user: { id: 'u1', name: 'n', userName: 'un' }, org: { id: 'org1' } } },
    '/v1/usage/summary': { status: 500, body: 'boom' },
    '/v1/billing/credits': { status: 500, body: 'boom' },
    '/v1/billing/subscriptions': { status: 500, body: 'boom' },
  })
  const adapter = makeAdapter({ fetchImpl })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(report.blocked, undefined)
  assert.notEqual(report.account, undefined)
  assert.equal(report.failures.length, 4)
})
