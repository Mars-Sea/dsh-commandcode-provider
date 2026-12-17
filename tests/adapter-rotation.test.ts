import { test } from 'node:test'
import { fetchByKey, FINISH_STREAM, makeAdapter, collect, userMessage, OPENAI_OPTIONS } from './adapter-fixtures.ts'
import assert from 'node:assert/strict'
import { LlmError } from '@deepseek-ai/dsh-llm'

test('stream() rotates to the next account after a pre-stream 429', async () => {
  const { fetchImpl, calls } = fetchByKey({
    'key-1': { status: 429, body: 'rate limited' },
    'key-2': { status: 200, body: FINISH_STREAM },
  })
  const rotated: Array<[string, string]> = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (rejected, rejection) => {
      rotated.push([rejected, rejection])
      return 'key-2'
    },
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))

  // Two connect attempts: key-1 refused, key-2 served; the rotation hook saw the
  // rejection exactly once and the stream finished normally. The reason is
  // `throttled`, not `rate-limit`: this body names no usage window, and only a named
  // window may be reported as an exhausted one (issue #54).
  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'])
  assert.deepEqual(rotated, [['key-1', 'throttled']])
  assert.ok(chunks.some((chunk) => chunk.type === 'finish'))
})

test('stream() classifies a 429 that NAMES a window as the window limit it is', async () => {
  // The other half of the same rule, mirroring the CLI's `resolveWindowLabel`:
  // a `rateLimit.window` (or the plan-usage-limit wording) is what makes a 429
  // a window rejection. Only then may the pool report an exhausted window and
  // hold the account out until the provider's own reset.
  const resetSeconds = Math.floor(Date.now() / 1000) + 1800
  const cases: Array<readonly [string, number | undefined]> = [
    [JSON.stringify({ error: { code: 'RATE_LIMITED', rateLimit: { window: 'weekly', reset: resetSeconds } } }), resetSeconds * 1000],
    [JSON.stringify({ code: 'RATE_LIMITED', rateLimit: { window: 'daily', reset: resetSeconds } }), resetSeconds * 1000],
    [JSON.stringify({ error: { message: 'You have reached the usage limit for your plan (weekly)' } }), undefined],
    [JSON.stringify({ error: { rateLimit: { window: 'fiveHour' } } }), undefined],
  ]
  for (const [body, expectedReset] of cases) {
    const { fetchImpl } = fetchByKey({ 'key-1': { status: 429, body } })
    const seen: Array<{ reason: string; resetAtMs: number | undefined }> = []
    const adapter = makeAdapter({
      fetchImpl,
      resolveApiKey: async () => 'key-1',
      rotateApiKey: async (_rejected, reason, _connection, _model, rotation) => {
        seen.push({ reason, resetAtMs: rotation?.resetAtMs })
        return undefined
      },
    })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
      (err: unknown) => (err as { code?: string }).code === 'RATE_LIMIT',
    )
    assert.equal(seen[0]?.reason, 'rate-limit', body)
    assert.equal(seen[0]?.resetAtMs, expectedReset, body)
  }
})

test('stream() ends a bare RATE_LIMITED as a retryable RATE_LIMIT that claims no window', async () => {
  // Issue #54's shape: a rejection whose body says nothing about a usage window. The
  // CLI accepts the code on ANY status, and this is the branch whose own wording the
  // user reads — it must stay retryable and must not imply a spent window. (The
  // pool's diagnosis is pinned in tests/accounts.test.ts.)
  const { fetchImpl } = fetchByKey({
    'key-1': { status: 503, body: JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } }) },
  })
  const adapter = makeAdapter({ fetchImpl, resolveApiKey: async () => 'key-1' })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const caught = err as { code?: string; message?: string }
      assert.equal(caught.code, 'THROTTLED')
      assert.match(caught.message ?? '', /did not report an exhausted usage window/)
      assert.match(caught.message ?? '', /未报告用量窗口用尽/)
      return true
    },
  )
})

test('stream() rotates past an invalid-credential account (401)', async () => {
  const { fetchImpl, calls } = fetchByKey({
    'key-1': { status: 401, body: JSON.stringify({ error: { code: 'UNAUTHORIZED' } }) },
    'key-2': { status: 200, body: FINISH_STREAM },
  })
  const rotated: Array<[string, string]> = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (rejected, rejection) => {
      rotated.push([rejected, rejection])
      return 'key-2'
    },
  })
  await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  // key-1 gets a 401 on chat, is confirmed revoked via /v1/whoami, then rotates to key-2.
  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-1', 'key-2'])
  assert.deepEqual(rotated, [['key-1', 'invalid-credential']])
})

test('stream() downgrades transient 401 to unavailable when /v1/whoami confirms key is still alive', async () => {
  const calls: Array<{ url: string; key: string }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const auth = new Headers(init?.headers).get('authorization') ?? ''
    const key = auth.replace(/^Bearer\s+/i, '')
    calls.push({ url, key })
    if (url.endsWith('/v1/whoami') && key === 'key-1') {
      return new Response(JSON.stringify({ user: { id: 'u1' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (key === 'key-1') {
      return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED' } }), { status: 401 })
    }
    return new Response(FINISH_STREAM, { status: 200 })
  }
  const rotated: Array<[string, string]> = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (rejected, rejection) => {
      rotated.push([rejected, rejection])
      return 'key-2'
    },
  })
  await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  assert.deepEqual(rotated, [['key-1', 'unavailable']])
  assert.equal(calls.some((call) => call.url.endsWith('/v1/whoami') && call.key === 'key-1'), true)
})

test('stream() strips surrogate tool patterns on all models and inlines non-root $ref only for Google models', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const okOpenAi = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body) as Record<string, unknown>)
    return new Response(okOpenAi, { status: 200 })
  }
  const toolSchema = {
    type: 'object',
    properties: {
      path: { type: 'string', pattern: '^[^\\uD800-\\uDFFF]*$' },
      base: { type: 'object', properties: { x: { type: 'number' } } },
      copy: { $ref: '#/properties/base' },
    },
  }
  const adapter = makeAdapter({ options: OPENAI_OPTIONS, fetchImpl })
  const tool = { name: 'demo', description: 'demo', parameters: toolSchema }
  await collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('hi')], tools: [tool] }))
  await collect(adapter.stream({ provider: 'commandcode', model: 'google/gemini-3.8-flash', messages: [userMessage('hi')], tools: [tool] }))
  const nonGoogleParams = ((bodies[0]!.tools as Array<{ function: { parameters: Record<string, unknown> } }>)[0]!).function.parameters
  const googleParams = ((bodies[1]!.tools as Array<{ function: { parameters: Record<string, unknown> } }>)[0]!).function.parameters
  const nonGoogleProps = nonGoogleParams.properties as Record<string, Record<string, unknown>>
  const googleProps = googleParams.properties as Record<string, Record<string, unknown>>
  assert.equal(nonGoogleProps.path!.pattern, undefined, 'surrogate pattern must be stripped on non-Google models too')
  assert.equal(nonGoogleProps.copy!.$ref, '#/properties/base', 'non-Google models keep non-root $ref untouched')
  assert.equal(googleProps.path!.pattern, undefined, 'surrogate pattern must be stripped on Google models')
  assert.deepEqual(googleProps.copy, { type: 'object', properties: { x: { type: 'number' } } })
})

test('stream() surfaces the 429 when rotation offers no other account', async () => {
  const { fetchImpl, calls } = fetchByKey({ 'key-1': { status: 429, body: 'rate limited' } })
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async () => undefined,
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'THROTTLED',
  )
  assert.equal(calls.length, 1)
})

test('stream() never retries with a key it already tried', async () => {
  const { fetchImpl, calls } = fetchByKey({
    'key-1': { status: 429, body: 'rate limited' },
    'key-2': { status: 429, body: 'rate limited' },
  })
  // A misbehaving hook cycling key-1 <-> key-2 must terminate, not loop.
  const keys = ['key-2', 'key-1']
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async () => keys.shift(),
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'THROTTLED',
  )
  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'])
})

test('stream() rotates past an account-scoped 400 (insufficient credits)', async () => {
  // Issue #51's follow-up: the pool kept handing out an account that could not pay,
  // and the 400 was terminal as well as invisible — the turn failed on an account
  // whose three siblings were fine. The official CLI reads this one as
  // `isInsufficientCreditsRequestError` (status 400 + the wording), so we rotate.
  const { fetchImpl, calls } = fetchByKey({
    'key-1': {
      status: 400,
      body: JSON.stringify({ error: { code: 'INSUFFICIENT_CREDITS', message: 'Insufficient credits' } }),
    },
    'key-2': { status: 200, body: FINISH_STREAM },
  })
  const rotated: Array<{ key: string; reason: string; tried: readonly string[] }> = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (rejected, reason, _connection, _model, rotation) => {
      rotated.push({ key: rejected, reason, tried: rotation?.tried ?? [] })
      return 'key-2'
    },
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))

  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'])
  assert.equal(rotated[0]?.reason, 'unavailable')
  // The tried set travels with the rejection: a reason that marks nothing must
  // not let the pool re-offer the same key on the next attempt.
  assert.deepEqual(rotated[0]?.tried, ['key-1'])
  assert.ok(chunks.some((chunk) => chunk.type === 'finish'))
})

test('stream() rotates on a code-only account-scoped body, with no wording to read', async () => {
  // The test above passes with the message "Insufficient credits" present, so it would
  // stay green with an empty code list — the fixture never proves the code branch.
  // This is the body the official CLI's `isInsufficientCreditsRequestError` actually
  // reads (the CODE, no message), and the shape #51's follow-up reports: the account
  // that cannot pay must be rotated past, never handed out again.
  const { fetchImpl, calls } = fetchByKey({
    'key-1': { status: 400, body: JSON.stringify({ error: { code: 'INSUFFICIENT_CREDITS' } }) },
    'key-2': { status: 200, body: FINISH_STREAM },
  })
  const reasons: string[] = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (_rejected, reason) => {
      reasons.push(reason)
      return 'key-2'
    },
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))

  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'])
  assert.deepEqual(reasons, ['unavailable'])
  assert.ok(chunks.some((chunk) => chunk.type === 'finish'))
})

test('stream() rotates past a zero-balance Messages-route rejection with no code, only the Anthropic envelope', async () => {
  // A real zero-balance account's own 400, captured live from
  // /provider/v1/messages (issue #51 follow-up investigation, 2026-09-30):
  // the Anthropic error envelope, no `code` member at all — only `error.type`
  // ("invalid_request_error", not an account-fact code) and prose. Neither
  // existing "insufficient credits" fixture above carries this shape (both
  // have a `code`); this one only survives on the prose scan
  // (`lower.includes('insufficient credits')`), which must keep matching it.
  const { fetchImpl, calls } = fetchByKey({
    'key-1': {
      status: 400,
      body: JSON.stringify({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'You have insufficient credits to make this request. Please purchase more credits to continue using the service.',
        },
      }),
    },
    'key-2': { status: 200, body: FINISH_STREAM },
  })
  const reasons: string[] = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (_rejected, reason) => {
      reasons.push(reason)
      return 'key-2'
    },
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'])
  assert.deepEqual(reasons, ['unavailable'])
  assert.ok(chunks.some((chunk) => chunk.type === 'finish'))
})

test('stream() rotates past a 5xx that carries a structured account code', async () => {
  // The structured codes are account facts on ANY status (the CLI reads the code before
  // its status guard). Without this, a gateway proxying the provider's own
  // credits/plan rejection under a 5xx was classified as "the provider is
  // unavailable": no rotation, and `SERVER` put the identical request back on
  // dsh-llm-retry's 1000-attempt cadence. Only the PROSE scan stays in 4xx.
  for (const code of ['INSUFFICIENT_CREDITS', 'USAGE_EXCEEDED', 'PREMIUM_CREDITS_EXHAUSTED', 'MODEL_NOT_IN_PLAN'] as const) {
    const { fetchImpl, calls } = fetchByKey({
      'key-1': { status: 503, body: JSON.stringify({ error: { code } }) },
      'key-2': { status: 200, body: FINISH_STREAM },
    })
    const reasons: string[] = []
    const adapter = makeAdapter({
      fetchImpl,
      resolveApiKey: async () => 'key-1',
      rotateApiKey: async (_rejected, reason) => {
        reasons.push(reason)
        return 'key-2'
      },
    })
    const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
    assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'], `${code} must rotate`)
    assert.deepEqual(reasons, ['unavailable'], `${code} is an account fact, not a provider outage`)
    assert.ok(chunks.some((chunk) => chunk.type === 'finish'))
  }
})

test('通用 HTTP 错误以中文说明和错误码展示，不回显上游正文', async () => {
  const { fetchImpl } = fetchByKey({
    'key-1': { status: 400, body: JSON.stringify({ error: {
      code: 'validation_error', message: 'upstream reflected private prompt marker',
    } }) },
  })
  const adapter = makeAdapter({ fetchImpl, resolveApiKey: async () => 'key-1' })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (error: unknown) => {
      const actual = error as { code?: string; message: string; failure?: { status?: number } }
      assert.equal(actual.code, 'PROVIDER_HTTP_ERROR')
      assert.equal(actual.failure?.status, 400)
      assert.match(actual.message, /请求失败（HTTP 400）/)
      assert.match(actual.message, /错误码：validation_error/)
      assert.doesNotMatch(actual.message, /private prompt marker|upstream reflected/)
      return true
    },
  )
})

test('账户额度不足时给出可行动文案，不再指向模型与请求设置', async () => {
  // 2026-10-31 实测：余额为 0 的账号在 /provider/v1/chat/completions 返回 400，
  // 正文点名 insufficient credits；当时界面只显示通用提示「请检查模型、套餐和
  // 请求设置」，按那三条查一条也查不到点上。单账号场景没有可轮换的对象，
  // 这个文案就是用户唯一的线索。
  const { fetchImpl } = fetchByKey({
    'key-1': { status: 400, body: JSON.stringify({ error: {
      message: 'You have insufficient credits to make this request. Please purchase more credits to continue using the service.',
      type: 'invalid_request_error',
      code: 'BAD_REQUEST',
    } }) },
  })
  const adapter = makeAdapter({ fetchImpl, resolveApiKey: async () => 'key-1' })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (error: unknown) => {
      const actual = error as { code?: string; message: string; failure?: { status?: number } }
      assert.equal(actual.code, 'PROVIDER_HTTP_ERROR')
      assert.equal(actual.failure?.status, 400)
      assert.match(actual.message, /账户额度不足/)
      assert.match(actual.message, /充值额度，或切换到其他账号/)
      assert.match(actual.message, /insufficient credits for the request/)
      // 通用文案会把人引向错误方向，必须让位；上游英文正文仍不回显。
      assert.doesNotMatch(actual.message, /请检查模型、套餐和请求设置/)
      assert.doesNotMatch(actual.message, /purchase more credits/)
      return true
    },
  )
})

test('额度不足只凭结构化代码也识别，无需正文措辞', async () => {
  // 与账号轮换同一组证据：官方 CLI 的 isInsufficientCreditsRequestError 也读代码。
  for (const code of ['INSUFFICIENT_CREDITS', 'PREMIUM_CREDITS_EXHAUSTED'] as const) {
    const { fetchImpl } = fetchByKey({ 'key-1': { status: 400, body: JSON.stringify({ error: { code } }) } })
    const adapter = makeAdapter({ fetchImpl, resolveApiKey: async () => 'key-1' })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
      (error: unknown) => {
        const actual = error as { message: string }
        assert.match(actual.message, /账户额度不足/, code)
        return true
      },
    )
  }
})

test('普通 400 不被额度分支吞掉，仍走通用文案', async () => {
  const { fetchImpl } = fetchByKey({
    'key-1': { status: 400, body: JSON.stringify({ error: { code: 'validation_error', message: 'bad field' } }) },
  })
  const adapter = makeAdapter({ fetchImpl, resolveApiKey: async () => 'key-1' })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (error: unknown) => {
      const actual = error as { message: string }
      assert.match(actual.message, /请检查模型、套餐和请求设置/)
      assert.doesNotMatch(actual.message, /账户额度不足/)
      return true
    },
  )
})

for (const protocol of ['cli', 'openai', 'messages'] as const) {
  test(`${protocol}：HTTP 错误分别保留有界代码和类型，拒绝正文及非法标识`, async () => {
    const cases = [
      { fields: { type: 'invalid_request_error' }, shown: ['错误类型：invalid_request_error'] },
      { fields: { code: 'validation_error', type: 'invalid_request_error' }, shown: ['错误码：validation_error', '错误类型：invalid_request_error'] },
      { fields: { code: 'private code with spaces', type: 'permission_error' }, shown: ['错误类型：permission_error'] },
      { fields: { code: 'a'.repeat(80), type: 'b'.repeat(81) }, shown: ['错误码：' + 'a'.repeat(80)] },
      { fields: { code: '<script>private</script>', type: 'private\nmarker' }, shown: [] },
      { fields: { type: '含私密输入' }, shown: [] },
    ]
    for (const [index, { fields, shown }] of cases.entries()) {
      const paths: string[] = []
      const adapter = makeAdapter({
        options: () => ({ ...OPENAI_OPTIONS(), protocol: protocol === 'messages' ? 'auto' : protocol, modelsCachePath: '' }),
        fetchImpl: (async (input) => {
          paths.push(new URL(String(input)).pathname)
          // 同时覆盖嵌套错误和根级错误；响应请求号走现有持久化失败契约。
          const payload = { ...fields, message: 'private prompt marker' }
          return new Response(JSON.stringify(index % 2 === 0 ? { error: payload } : payload), {
            status: 400, headers: { 'x-request-id': 'synthetic-diagnostic-request', 'set-cookie': 'private cookie' },
          })
        }) as typeof fetch,
      })
      await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: protocol === 'messages' ? 'claude-haiku-5-5' : 'm', messages: [userMessage('hi')] })), (error: unknown) => {
        const actual = error as LlmError
        assert.equal(actual.code, 'PROVIDER_HTTP_ERROR')
        assert.equal(actual.failure.status, 400)
        assert.equal(actual.failure.requestId, 'synthetic-diagnostic-request')
        for (const value of shown) assert.ok(actual.message.includes(value))
        assert.equal(actual.message.includes('错误码：'), shown.some((value) => value.startsWith('错误码：')))
        assert.equal(actual.message.includes('错误类型：'), shown.some((value) => value.startsWith('错误类型：')))
        assert.doesNotMatch(actual.message, /private|含私密输入|<script>|b{81}/u)
        return true
      })
      assert.deepEqual(paths, [protocol === 'cli' ? '/v1/generate' : protocol === 'messages' ? '/provider/v1/messages' : '/provider/v1/chat/completions'])
    }
  })
}

for (const protocol of ['cli', 'openai', 'messages'] as const) {
  test(`${protocol}：自定义限流错误保留原型、重试等待与响应请求号`, async () => {
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: protocol === 'messages' ? 'auto' : protocol, modelsCachePath: '' }),
      fetchImpl: (async () => new Response('rate limited', {
        status: 429,
        headers: { 'retry-after': '7', 'x-request-id': 'synthetic-throttle-request' },
      })) as typeof fetch,
    })
    await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: protocol === 'messages' ? 'claude-haiku-5-5' : 'm', messages: [userMessage('hi')] })), (error: unknown) => {
      assert.ok(error instanceof LlmError)
      assert.equal(error.code, 'THROTTLED')
      assert.deepEqual(error.failure, {
        message: error.message, code: 'THROTTLED', status: 429,
        providerRetryAfterMs: 7000, requestId: 'synthetic-throttle-request',
      })
      assert.ok(Object.isFrozen(error.failure))
      return true
    })
  })
}

test('Messages 的权限拒绝回退 CLI 直连，CLI 成功后正常收流', async () => {
  const paths: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://permission-fallback.invalid', modelsCachePath: '' }),
    fetchImpl: (async (input) => {
      const path = new URL(String(input)).pathname
      paths.push(path)
      // issue #84 的响应形态：Messages 端点回 Anthropic 风格的 permission_error。
      return path === '/provider/v1/messages'
        ? new Response(JSON.stringify({ error: { type: 'permission_error', message: 'Authentication failed. Please check your credentials.' } }), { status: 403 })
        : new Response(FINISH_STREAM)
    }) as typeof fetch,
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-haiku-5-5', messages: [userMessage('hi')] }))
  assert.ok(chunks.length > 0)
  assert.deepEqual(paths, ['/provider/v1/messages', '/v1/generate'])
})

test('回退后 CLI 仍失败：以 CLI 结果为主并保留反代拒绝标识', async () => {
  const paths: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://permission-fallback-fail.invalid', modelsCachePath: '' }),
    fetchImpl: (async (input) => {
      const path = new URL(String(input)).pathname
      paths.push(path)
      return path === '/provider/v1/messages'
        ? new Response(JSON.stringify({ error: { type: 'permission_error', message: 'Authentication failed. Please check your credentials.' } }), { status: 403 })
        : new Response(JSON.stringify({ error: { type: 'permission_error', message: 'cli still refused' } }), { status: 403 })
    }) as typeof fetch,
  })
  await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'claude-haiku-5-5', messages: [userMessage('hi')] })), (error: unknown) => {
    const actual = error as LlmError
    assert.equal(actual.code, 'PROVIDER_HTTP_ERROR')
    assert.equal(actual.failure.status, 403)
    // 主句描述第二段链路（CLI），并附上反代侧先前的拒绝标识；两段正文都不回显。
    assert.match(actual.message, /错误类型：permission_error/u)
    assert.match(actual.message, /此前 Messages 接口以 permission_error 拒绝，已回退 CLI 直连，仍未成功/u)
    assert.doesNotMatch(actual.message, /Authentication failed|cli still refused/u)
    return true
  })
  assert.deepEqual(paths, ['/provider/v1/messages', '/v1/generate'])
})

test('Messages 端点的其它 403 拒绝不回退 CLI', async () => {
  const paths: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://permission-other.invalid', modelsCachePath: '' }),
    fetchImpl: (async (input) => {
      paths.push(new URL(String(input)).pathname)
      return new Response(JSON.stringify({ error: { code: 'MODEL_NOT_IN_PLAN', type: 'invalid_request_error', message: 'model not in plan' } }), { status: 403 })
    }) as typeof fetch,
  })
  await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'claude-haiku-5-5', messages: [userMessage('hi')] })), (error: unknown) => {
    const actual = error as LlmError
    assert.doesNotMatch(actual.message, /已回退 CLI 直连/u)
    return true
  })
  assert.deepEqual(paths, ['/provider/v1/messages'])
})

test('Chat Completions 的 permission_error 不回退 CLI', async () => {
  const paths: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), protocol: 'openai', apiBase: 'https://permission-openai.invalid', modelsCachePath: '' }),
    fetchImpl: (async (input) => {
      paths.push(new URL(String(input)).pathname)
      return new Response(JSON.stringify({ error: { type: 'permission_error', message: 'refused' } }), { status: 403 })
    }) as typeof fetch,
  })
  await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })), (error: unknown) => {
    const actual = error as LlmError
    assert.match(actual.message, /错误类型：permission_error/u)
    assert.doesNotMatch(actual.message, /已回退 CLI 直连/u)
    return true
  })
  assert.deepEqual(paths, ['/provider/v1/chat/completions'])
})

test('Messages 的权限回退不写入协议缓存，也不影响同账号其它模型的路由', async () => {
  const paths: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://permission-scope.invalid', modelsCachePath: '' }),
    fetchImpl: (async (input) => {
      const path = new URL(String(input)).pathname
      paths.push(path)
      if (path === '/provider/v1/messages') {
        return new Response(JSON.stringify({ error: { type: 'permission_error' } }), { status: 403 })
      }
      return new Response(path === '/v1/generate'
        ? FINISH_STREAM
        : 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    }) as typeof fetch,
  })
  const options = { provider: 'commandcode', model: 'claude-haiku-5-5', messages: [userMessage('hi')] }
  await collect(adapter.stream(options))
  // 同一条 Claude 请求第二次仍然先试 Messages：单条链路的拒绝不能代表整个网关。
  await collect(adapter.stream(options))
  // 同账号的 GPT 路由照旧走 Provider API，没有被 Claude 的拒绝拖走。
  await collect(adapter.stream({ provider: 'commandcode', model: 'gpt-5.6-sol', messages: [userMessage('hi')] }))
  assert.deepEqual(paths, [
    '/provider/v1/messages', '/v1/generate',
    '/provider/v1/messages', '/v1/generate',
    '/provider/v1/chat/completions',
  ])
})

test('账号轮换后的错误不继承上一账号的权限拒绝注记', async () => {
  const paths: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://permission-rotation.invalid', modelsCachePath: '' }),
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async () => 'key-2',
    fetchImpl: (async (input, init) => {
      const path = new URL(String(input)).pathname
      const headers = init?.headers as Record<string, string> | undefined
      paths.push(`${path}:${(headers?.Authorization ?? '').slice(-5)}`)
      if (path === '/provider/v1/messages') {
        // 第一个账号被权限拒绝，第二个账号是另一种套餐限制：后者不是回退条件。
        return new Response(JSON.stringify(headers?.Authorization?.endsWith('key-1') === true
          ? { error: { type: 'permission_error' } }
          : { error: { code: 'MODEL_NOT_IN_PLAN', type: 'invalid_request_error' } }), { status: 403 })
      }
      return new Response('invalid credential', { status: 401 })
    }) as typeof fetch,
  })
  await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'claude-haiku-5-5', messages: [userMessage('hi')] })), (error: unknown) => {
    const actual = error as LlmError
    // 换账号后经历的是 MODEL_NOT_IN_PLAN，文案只能描述当前账号的链路。
    assert.match(actual.message, /错误码：MODEL_NOT_IN_PLAN/u)
    assert.doesNotMatch(actual.message, /已回退 CLI 直连/u)
    return true
  })
  assert.deepEqual(paths, ['/provider/v1/messages:key-1', '/v1/generate:key-1', '/v1/whoami:key-1', '/provider/v1/messages:key-2'])
})

test('stream() does not blame an account for a 5xx that carries no window-limit code', async () => {
  // The status guard's job: a provider outage keeps its retry cadence for EVERY
  // account instead of being remembered against one. (A 5xx that does carry the
  // code is the deliberate exception pinned by the next test.)
  const { fetchImpl } = fetchByKey({
    'key-1': { status: 500, body: JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }) },
  })
  let rotateCalls = 0
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async () => {
      rotateCalls += 1
      return 'key-2'
    },
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (error: unknown) => (error as { code?: string }).code === 'SERVER',
  )
  assert.equal(rotateCalls, 0)
})

test('stream() treats a 5xx carrying the RATE_LIMITED code as the window limit it is', async () => {
  // Deliberate, and mirroring the CLI's `parseWindowLimitError`, which accepts
  // the code on ANY status: a gateway that proxies the provider's own limit body
  // under a 5xx is still reporting a window limit, and that body's `reset` says
  // for how long. It is the reason the code check runs before the status guard.
  const resetSeconds = Math.floor(Date.now() / 1000) + 1800
  const { fetchImpl } = fetchByKey({
    'key-1': {
      status: 503,
      body: JSON.stringify({ error: { code: 'RATE_LIMITED', rateLimit: { window: 'fiveHour', reset: resetSeconds } } }),
    },
  })
  const seen: Array<{ reason: string; resetAtMs: number | undefined }> = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (_rejected, reason, _connection, _model, rotation) => {
      seen.push({ reason, resetAtMs: rotation?.resetAtMs })
      return undefined
    },
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (error: unknown) => (error as { code?: string }).code === 'RATE_LIMIT',
  )
  assert.equal(seen[0]?.reason, 'rate-limit')
  assert.ok((seen[0]?.resetAtMs ?? 0) > Date.now(), 'the provider’s own reset rides the rejection')
})

test('stream() ends an unroutable window limit as a retryable RATE_LIMIT, not a dead 4xx', async () => {
  // No hook to rotate with (a host that does not wire the pool), so the turn ends here —
  // but it must end as a RETRYABLE RATE_LIMIT carrying the provider's reset. A 400
  // maps to `PROVIDER_HTTP_ERROR`, which sits outside dsh-llm-retry's whitelist, so
  // the turn would die even though the provider said when the request works again.
  const resetSeconds = Math.floor(Date.now() / 1000) + 1800
  const { fetchImpl } = fetchByKey({
    'key-1': {
      status: 400,
      body: JSON.stringify({ error: { code: 'RATE_LIMITED', rateLimit: { window: 'weekly', reset: resetSeconds } } }),
    },
  })
  const adapter = makeAdapter({ fetchImpl, resolveApiKey: async () => 'key-1' })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (error: unknown) => {
      const caught = error as { code?: string; failure?: { providerRetryAfterMs?: number } }
      assert.equal(caught.code, 'RATE_LIMIT')
      const wait = caught.failure?.providerRetryAfterMs
      assert.ok(wait !== undefined && wait > 0 && wait <= 900_000, `expected a bounded wait, got ${String(wait)}`)
      return true
    },
  )
})

test('stream() reads the RATE_LIMITED code on a non-429 status and its own reset time', async () => {
  // The CLI's `parseWindowLimitError` accepts the code OR the status, and reads
  // `error.rateLimit.reset` as SECONDS. The provider's own reset is what keeps
  // an exhausted account out of rotation for exactly as long as it said.
  const resetSeconds = Math.floor(Date.now() / 1000) + 3600
  const { fetchImpl, calls } = fetchByKey({
    'key-1': {
      status: 400,
      body: JSON.stringify({ error: { code: 'RATE_LIMITED', rateLimit: { window: 'weekly', reset: resetSeconds } } }),
    },
    'key-2': { status: 200, body: FINISH_STREAM },
  })
  const rotated: Array<{ reason: string; resetAtMs: number | undefined }> = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (_rejected, reason, _connection, _model, rotation) => {
      rotated.push({ reason, resetAtMs: rotation?.resetAtMs })
      return 'key-2'
    },
  })
  await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))

  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'])
  assert.equal(rotated[0]?.reason, 'rate-limit')
  assert.equal(rotated[0]?.resetAtMs, resetSeconds * 1000)
})

test('stream() rotates past a model the account’s plan does not include', async () => {
  // Account-scoped like the credits case: another account may well have the
  // model, and a hard failure on the first one is what made a mixed-plan pool
  // unusable.
  const { fetchImpl, calls } = fetchByKey({
    'key-1': {
      status: 403,
      body: JSON.stringify({ error: { code: 'MODEL_NOT_IN_PLAN', message: 'Model not in plan: claude-opus-5' } }),
    },
    'key-2': { status: 200, body: FINISH_STREAM },
  })
  const reasons: string[] = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (_rejected, reason) => {
      reasons.push(reason)
      return 'key-2'
    },
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-5', messages: [userMessage('hi')] }))

  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'])
  assert.deepEqual(reasons, ['unavailable'])
  assert.ok(chunks.some((chunk) => chunk.type === 'finish'))
})

test('stream() does not rotate on a request-shape 400', async () => {
  // Negative control: a malformed request fails identically on every account,
  // so rotating would multiply the load and hide the real error. Only
  // account-scoped rejections rotate.
  const { fetchImpl, calls } = fetchByKey({
    'key-1': {
      status: 400,
      body: JSON.stringify({ error: { code: 'INVALID_REQUEST', message: "Invalid schema for function 'x'" } }),
    },
  })
  let rotateCalls = 0
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async () => {
      rotateCalls += 1
      return 'key-2'
    },
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (error: unknown) => (error as { code?: string }).code === 'PROVIDER_HTTP_ERROR',
  )
  assert.equal(rotateCalls, 0)
  assert.deepEqual(calls.map((call) => call.key), ['key-1'])
})

test('stream() propagates the rotation hook’s all-exhausted error', async () => {
  const { fetchImpl } = fetchByKey({ 'key-1': { status: 429, body: 'rate limited' } })
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async () => {
      throw Object.assign(new Error('all 2 Command Code account(s) have exhausted their usage window; the earliest window resets at 2030-01-01'), { code: 'RATE_LIMIT' })
    },
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string }
      return e.code === 'RATE_LIMIT' && /earliest window resets/.test(e.message ?? '')
    },
  )
})
