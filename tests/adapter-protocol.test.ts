import { test } from 'node:test'
import { brotliCompressSync } from 'node:zlib'
import { DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS, CommandCodeAdapter } from '../src/adapter.ts'
import {
  collect,
  userMessage,
  makeAdapter,
  OPENAI_OPTIONS,
  FINISH_STREAM,
  messagesStream,
  MESSAGES_OPTIONS,
  messagesAdapter,
  type WireMessage,
  messageId,
  toolMessage,
  okStream,
} from './adapter-fixtures.ts'
import assert from 'node:assert/strict'
import { LlmError, ToolCallId, type Message, ReasoningEffortId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('auto protocol falls back to CLI on 403 upgrade_required and caches per account', async () => {
  const calls: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    const identity = new Headers(init?.headers).get('accept-encoding') === 'identity'
    if (url.includes('/provider/v1/chat/completions')) {
      const body = JSON.stringify({ error: { code: 'upgrade_required', message: 'Go plan has no API access' } })
      return new Response(identity ? body : new Uint8Array(brotliCompressSync(body)), {
        status: 403,
  // The affected host loses Content-Encoding and would pass raw Brotli bytes to
  // response.text() unless the request asks for identity.
        headers: identity ? { 'content-type': 'application/json' } : {},
      })
    }
    const stream = 'data: {"type":"text-delta","text":"hi"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n'
    return new Response(identity ? stream : new Uint8Array(brotliCompressSync(stream)), {
      status: 200,
      headers: identity ? { 'content-type': 'text/event-stream' } : {},
    })
  }) as unknown as typeof fetch

  const options = () => ({
    apiBase: 'https://api.commandcode.ai',
    workingDir: '/tmp/project',
    modelsCachePath: '',
    requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
    streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  })
  const adapter = new CommandCodeAdapter({
    options,
    resolveApiKey: async () => 'user_test_key',
    fetchImpl,
  })

  const firstChunks = await collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4-flash', messages: [userMessage('hi')] }))
  assert.ok(firstChunks.some((c) => c.type === 'text-delta'))
  assert.equal(calls.length, 2)
  assert.ok(calls[0]!.includes('/provider/v1/chat/completions'))
  assert.ok(calls[1]!.includes('/v1/generate'))

  // Second request should go straight to /v1/generate because the key's
  // Go-plan rejection is remembered for PROTOCOL_CACHE_TTL_MS.
  const secondChunks = await collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4-flash', messages: [userMessage('hi')] }))
  assert.ok(secondChunks.some((c) => c.type === 'text-delta'))
  assert.equal(calls.length, 3)
  assert.ok(calls[2]!.includes('/v1/generate'))
})

test('协议回退缓存不会把旧网关的同一密钥带到新网关', async () => {
  let apiBase = 'https://first.invalid'
  const paths: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), apiBase, protocol: 'auto' }),
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = String(input)
      paths.push(url)
      const target = new URL(url)
      if (target.origin === 'https://first.invalid' && target.pathname === '/provider/v1/chat/completions') {
        return new Response('{"error":{"code":"upgrade_required"}}', { status: 403 })
      }
      return new Response(url.endsWith('/v1/generate')
        ? FINISH_STREAM
        : 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n')
    }) as typeof fetch,
  })
  const options = { provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }
  await collect(adapter.stream(options))
  await collect(adapter.stream(options))
  // 相同文本前缀不代表同一来源；此网关不得继承 first 的 Go 套餐回退。
  apiBase = 'https://first.invalid.review.invalid'
  await collect(adapter.stream(options))
  assert.deepEqual(paths.map((url) => new URL(url).pathname), [
    '/provider/v1/chat/completions', '/v1/generate', '/v1/generate', '/provider/v1/chat/completions',
  ])
})

test('Messages-only (Claude) models take the Messages transport without poisoning the account protocol cache', async () => {
  // The Provider API answers every Claude model with HTTP 400 "must be called via
  // /provider/v1/messages"; that endpoint serves them, so they are routed there
  // up front — and because `protocolCache` is keyed by API key alone, that must
  // not be remembered, or the whole account is pinned off the Provider API.
  const calls: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/provider/v1/messages')) return messagesStream('hi')
    if (url.includes('/provider/v1/chat/completions')) {
      return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    return new Response('data: {"type":"text-delta","text":"hi"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  // No `protocol` override: this is the auto path a real profile takes.
  const options = () => ({
    apiBase: 'https://api.commandcode.ai',
    workingDir: '/tmp/project',
    modelsCachePath: '',
    requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
    streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  })
  const adapter = new CommandCodeAdapter({
    options,
    resolveApiKey: async () => 'user_test_key',
    fetchImpl,
  })

  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  assert.equal(calls.length, 1)
  assert.ok(calls[0]!.includes('/provider/v1/messages'), 'a Claude model must be posted to the Messages endpoint')

  // A model added upstream after this plugin shipped is covered by the
  // `claude-*` prefix rule rather than needing a new snapshot entry.
  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-6', messages: [userMessage('hi')] }))
  assert.equal(calls.length, 2)
  assert.ok(calls[1]!.includes('/provider/v1/messages'), 'an unknown claude-* id must take the same route')

  // The account itself is still on the Provider API for every other model.
  await collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('hi')] }))
  assert.equal(calls.length, 3)
  assert.ok(calls[2]!.includes('/provider/v1/chat/completions'), 'the Claude route must not pin the account off the Provider API')
})

test('the catalog supported_endpoints decides the route, and a missing list falls back to the claude-* rule', async () => {
  // `/provider/v1/models` publishes `supported_endpoints` per model and that list
  // is authoritative; the `claude-*` prefix rule only covers an entry that
  // carries no list (every pre-1.55 cache file, and a hand-built one).
  const calls: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/provider/v1/models')) {
      return new Response(JSON.stringify({ object: 'list', data: [
        { id: 'vendor/messages-only', name: 'Messages Only', context_length: 200_000, supported_endpoints: ['/messages'] },
        { id: 'vendor/chat-only', name: 'Chat Only', context_length: 200_000, supported_endpoints: ['/chat/completions'] },
        // A non-Claude model the catalog nevertheless routes to Messages must be
        // honoured: the snapshot's model list is a fallback, not the truth.
        { id: 'acme/renamed-claude', name: 'Renamed Claude', context_length: 200_000, supported_endpoints: ['/messages'] },
        { id: 'vendor/unlisted-route', name: 'No Route List', context_length: 200_000 },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/provider/v1/messages')) return messagesStream('hi')
    return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  const adapter = new CommandCodeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    }),
    resolveApiKey: async () => 'k',
    fetchImpl,
  })
  await adapter.listModels('commandcode', { unfiltered: true })

  const routeOf = async (model: string) => {
    const before = calls.length
    await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
    return calls[before]!
  }
  assert.ok((await routeOf('vendor/messages-only')).includes('/provider/v1/messages'))
  assert.ok((await routeOf('vendor/chat-only')).includes('/provider/v1/chat/completions'))
  // Catalog wins over the name: this id does not start with `claude-`, yet the
  // catalog is the routing authority.
  assert.ok((await routeOf('acme/renamed-claude')).includes('/provider/v1/messages'))
  // No route list at all: the `claude-*` prefix rule takes over.
  assert.ok((await routeOf('claude-anything-new')).includes('/provider/v1/messages'))
})

test('dual-endpoint models prefer /messages for prompt caching and honour explicit openai override (issues #139, #142)', async () => {
  // Models that advertise both `/chat/completions` and `/messages` (such as
  // `deepseek/deepseek-v4.1-flash`) must prefer `/provider/v1/messages` under
  // default `auto` routing: `/provider/v1/chat/completions` reports 0% prompt
  // cache hits (~14x cost regression, issue #142) while `/messages` caches
  // immediately. Explicit `protocol: 'openai'` is honoured for dual-endpoint
  // models, while Messages-only models (Claude) still stay on `/messages`.
  const calls: string[] = []
  let forcedProtocol: 'auto' | 'openai' | 'messages' | 'cli' | undefined
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/provider/v1/models')) {
      return new Response(JSON.stringify({ object: 'list', data: [
        { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', context_length: 1_000_000, max_output_tokens: 131_072, supported_endpoints: ['/chat/completions', '/responses', '/messages'] },
        { id: 'z-ai/glm-5.3-flash', name: 'GLM-5.3 Flash', context_length: 1_000_000, supported_endpoints: ['/chat/completions', '/messages'] },
        { id: 'claude-opus-4-8', name: 'Claude Opus 4.8', context_length: 1_000_000, supported_endpoints: ['/messages'] },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/provider/v1/messages')) return messagesStream('hi')
    return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  const adapter = new CommandCodeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      ...(forcedProtocol === undefined ? {} : { protocol: forcedProtocol }),
    }),
    resolveApiKey: async () => 'k',
    fetchImpl,
  })
  await adapter.listModels('commandcode', { unfiltered: true })

  const routeOf = async (model: string) => {
    const before = calls.length
    await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
    return calls[before]!
  }
  assert.ok((await routeOf('deepseek/deepseek-v4.1-flash')).includes('/provider/v1/messages'),
    'a dual-endpoint model must prefer /messages by default so prompt caching works (#142)')
  assert.ok((await routeOf('z-ai/glm-5.3-flash')).includes('/provider/v1/messages'),
    'a dual-endpoint model advertising /messages routes there under auto')
  assert.ok((await routeOf('claude-opus-4-8')).includes('/provider/v1/messages'),
    'a Messages-only model keeps its Messages route')

  forcedProtocol = 'openai'
  assert.ok((await routeOf('deepseek/deepseek-v4.1-flash')).includes('/provider/v1/chat/completions'),
    'an explicit openai override is honoured for dual-endpoint models')
  assert.ok((await routeOf('claude-opus-4-8')).includes('/provider/v1/messages'),
    'a Messages-only model ignores forced openai because Chat Completions refuses it')
})

test('auto 下会话标题在双端点模型上改走 Chat Completions，普通对话仍走 Messages', async (t) => {
  // 现场复现（2026-12-21）：Messages 端点的 DeepSeek 即使不传 thinking 也会先
  // 思考，64 个输出词元全花在 reasoning 上以 max_tokens 结束、没有正文，标题
  // 于是永远停留为首句回退。Chat Completions 的 reasoning_effort:'off' 才真
  // 能关闭思考；标题没有 Prompt Cache 复用价值，普通对话则继续走 Messages。
  const dir = mkdtempSync(join(tmpdir(), 'dsh-title-chat-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  const adapter = new CommandCodeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: join(dir, 'models.json'),
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    }),
    resolveApiKey: async () => 'k',
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname === '/provider/v1/models') {
        return Response.json({ object: 'list', data: [{
          id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', context_length: 1_000_000,
          max_output_tokens: 131_072, supported_endpoints: ['/chat/completions', '/responses', '/messages'],
        }] })
      }
      if (url.pathname !== '/provider/v1/chat/completions' && url.pathname !== '/provider/v1/messages') {
        return Response.json({})
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      calls.push({ path: url.pathname, body })
      if (url.pathname === '/provider/v1/chat/completions') {
        return new Response('data: {"choices":[{"delta":{"content":"会话标题"},"finish_reason":"stop"}]}\n\n', {
          status: 200, headers: { 'content-type': 'text/event-stream' },
        })
      }
      return messagesStream('普通对话')
    }) as unknown as typeof fetch,
  })
  await adapter.listModels('commandcode', { unfiltered: true })

  const title = await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', purpose: 'session-title',
    maxTokens: 64, reasoningEffort: ReasoningEffortId('off'), messages: [userMessage('生成会话标题')],
  }))
  assert.ok(title.some(chunk => chunk.type === 'text-delta' && chunk.text === '会话标题'))
  assert.equal(calls[0]!.path, '/provider/v1/chat/completions')
  assert.equal(calls[0]!.body.reasoning_effort, 'off')
  assert.equal(calls[0]!.body.max_tokens, 64)

  await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('hi')],
  }))
  assert.equal(calls[1]!.path, '/provider/v1/messages', '普通对话保留 Messages 的 Prompt Cache 路由 (#142)')

  await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', purpose: 'auto-review', temperature: 0,
    messages: [userMessage('review')],
  }))
  assert.equal(calls[2]!.path, '/provider/v1/messages', '自动审查不是标题调用，不触发标题专用旁路')
  assert.equal(calls[2]!.body.max_tokens, 131_072, '自动审查未设小额预算，不会复现标题的 64 词元饥饿')
  assert.equal(calls[2]!.body.temperature, undefined, 'Messages 的自适应思考不发送 temperature')
  assert.deepEqual(calls[2]!.body.thinking, { type: 'adaptive' })
})

test('leaked DSML tool-call markup in plain text fails with retryable EMPTY_RESPONSE when tools are present (issue #139)', async () => {
  const leaked = [
    '</｜DSML｜ calls>',
    '<｜DSML｜ invoke name="run_code">',
    '<｜DSML｜ parameter name="code" string="true">inspect(1)</｜DSML｜ parameter>',
    '</｜DSML｜ invoke>',
    '</｜DSML｜ calls>',
  ].join('\n')
  const quoted = 'Example of a leak:\n```\n<｜DSML｜ invoke name="run_code">\n```\nAnd inline `<|DSML|calls>`.'
  let responseText = leaked
  const fetchImpl = (async () => messagesStream(responseText)) as unknown as typeof fetch
  const adapter = new CommandCodeAdapter({
    options: MESSAGES_OPTIONS(),
    resolveApiKey: async () => 'k',
    fetchImpl,
  })
  const sampleTools = [{ name: 'run_code', description: 'Run code', parameters: { type: 'object', properties: {} } }]

  await assert.rejects(
    () => collect(adapter.stream({ provider: 'commandcode', model: 'claude-sonnet-4-6', messages: [userMessage('hi')], tools: sampleTools })),
    (err: unknown) => err instanceof LlmError && err.code === 'EMPTY_RESPONSE' && err.message.includes('DSML'),
    'raw DSML markup on a tool-bearing turn with no tool_use must fail with retryable EMPTY_RESPONSE',
  )

  // Without tools declared, DSML text is not treated as a failed tool call.
  const noTools = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-sonnet-4-6', messages: [userMessage('hi')] }))
  assert.ok(noTools.some((chunk) => chunk.type === 'finish'))

  // Quoting DSML inside Markdown code blocks or inline code must not false-positive.
  responseText = quoted
  const quotedRun = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-sonnet-4-6', messages: [userMessage('hi')], tools: sampleTools }))
  assert.ok(quotedRun.some((chunk) => chunk.type === 'finish'))

  // If the turn also emitted a real structured tool_use block, do not reject.
  const withToolUseFetch = (async () => new Response([
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '<｜DSML｜ invoke name="x">' } }) + '\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"run_code","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":12}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch
  const adapterWithTool = new CommandCodeAdapter({
    options: MESSAGES_OPTIONS(),
    resolveApiKey: async () => 'k',
    fetchImpl: withToolUseFetch,
  })
  const realToolRun = await collect(adapterWithTool.stream({ provider: 'commandcode', model: 'claude-sonnet-4-6', messages: [userMessage('hi')], tools: sampleTools }))
  assert.ok(realToolRun.some(chunk => chunk.type === 'text-delta' && chunk.text.includes('DSML')))
  assert.ok(realToolRun.some(chunk => chunk.type === 'tool-call-delta'))
  assert.ok(realToolRun.some((chunk) => chunk.type === 'finish'))
})

test('the Messages body carries adaptive thinking, output_config.effort and Anthropic tools', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('hi'))
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-opus-4-8',
    system: 'Be terse.',
    reasoningEffort: 'high' as never,
    tools: [{ name: 'read', description: 'Read a file', parameters: { properties: { path: { type: 'string' } }, required: ['path'] } as never }],
    messages: [userMessage('hi')],
  }))
  const body = sent()[0]!
  // `enabled` / `disabled` are refused outright by this gateway; only
  // `adaptive` is accepted, and effort — not a budget — is the strength knob.
  assert.deepEqual(body.thinking, { type: 'adaptive' })
  assert.deepEqual(body.output_config, { effort: 'high' })
  // The system text travels as a block array so it can carry the cache marker;
  // the CLI and OpenAI transports send the same text as a bare string.
  assert.deepEqual(body.system, [{
    type: 'text',
    text: 'Be terse.',
    cache_control: { type: 'ephemeral' },
  }])
  assert.equal(body.stream, true)
  // The model's own output ceiling, which the endpoint names in any refusal
  // above it. This one is 128000, so the Messages-only fallback of 64000 that
  // predated the ceiling table was halving every Opus answer to stay safe
  // (issue #71).
  assert.equal(body.max_tokens, 128_000)
  // Adaptive thinking constrains temperature to 1, so the field must be absent
  // even when the caller asks for a value the other transports honour. Sending
  // the 0.3 default was a live 400 on every request (found by
  // scripts/verify-messages-live.mjs, not by a unit test).
  assert.equal(body.temperature, undefined, 'Messages must not send temperature')
  const tools = body.tools as Array<Record<string, unknown>>
  assert.equal(tools[0]!.name, 'read')
  // The gateway rejects a tool whose root schema is not `type: 'object'`.
  assert.deepEqual((tools[0]!.input_schema as { type: string }).type, 'object')
  // A type-less schema still reaches the wire normalized, never dropped.
  assert.equal((body.messages as WireMessage[])[0]!.role, 'user')
})

/**
 * Anthropic caching is opt-in per block, so a request that marks nothing is
 * re-prefilled at the full input rate on every turn. Measured on a 10-turn
 * claude-sonnet-5-5 session: $0.5648 unmarked against $0.1869 with the three
 * breakpoints this route sets — a 66.9% difference, with no other field
 * changed. The placements mirror the official Command Code provider for pi,
 * whose `@earendil-works/pi-ai` `anthropic-messages` transport marks exactly
 * these three positions on the same endpoint.
 */
test('同一份工具 schema 只归一化一次，跨轮次重建复用结果', async () => {
  // 每次尝试都会重建工具列表，而账号轮换或协议回退会把同一批工具再走一遍；
  // 根节点归一化的答案不会因为问了第二次而改变，所以按 parameters 的对象身份
  // 记忆化 —— 来自宿主的工具对象在整个回合里是稳定的，identity 就是精确的键。
  //
  // 计数放在 `type` 的 getter 上：归一化必须读它才能判断根节点类型，
  // 而取值的次数正是「归一化走了几遍」的可观测量。
  let reads = 0
  const parameters = {
    get type(): undefined { reads++; return undefined },
    properties: { value: { type: 'string' } },
  }
  let calls = 0
  const bodies: Record<string, unknown>[] = []
  const adapter = makeAdapter({
    rotateApiKey: async () => 'second-key',
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return ++calls === 1 ? new Response('rate limited', { status: 429 }) : new Response(FINISH_STREAM)
    }) as typeof fetch,
  })
  const tools = [{ name: 'tool', description: 'test', parameters }]
  await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')], tools }))
  const afterFirst = reads
  assert.ok(afterFirst > 0, '首次调用必须真的归一化')
  // 第二次调用重建了工具列表、也经历了一次账号轮换（另一份正文），但同一份
  // schema 已经归一化过，不该再被读一遍。
  await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')], tools }))
  assert.equal(calls, 3)
  assert.equal(reads, afterFirst, '同一份 schema 的归一化结果必须复用')
  // 复用不等于跳过：每一次尝试的线缆上都仍是归一化后的根节点。
  for (const body of bodies) {
    // CLI 把工具放在 `params` 里，Provider API 放在顶层。
    const params = (body.params ?? body) as { tools?: Array<{ input_schema: { type: string } }> }
    assert.equal(params.tools?.[0]?.input_schema.type, 'object', '归一化结果必须仍然出现在线缆上')
  }
})
test('the Messages body marks the last tool, not an earlier one', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('hi'))
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-opus-4-8',
    tools: [
      { name: 'read', description: 'Read a file', parameters: { properties: { path: { type: 'string' } } } as never },
      { name: 'write', description: 'Write a file', parameters: { properties: { path: { type: 'string' } } } as never },
    ],
    messages: [userMessage('hi')],
  }))
  const tools = sent()[0]!.tools as Array<Record<string, unknown>>
  // The final declaration closes the cached tools prefix; an earlier marker
  // would leave every later tool re-prefilled on every turn.
  assert.equal(tools[0]!.cache_control, undefined)
  assert.deepEqual(tools[1]!.cache_control, { type: 'ephemeral' })
})

test('the Messages body marks the last user turn and nothing before it', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('hi'))
  const callId = ToolCallId('call-1')
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-opus-4-8',
    messages: [
      userMessage('hi'),
      { id: messageId(), role: 'assistant', source: { kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8' }, content: [
        { type: 'tool-call', id: callId, name: 'read', arguments: JSON.stringify({ path: 'a' }) },
      ] },
      toolMessage(callId, [{ type: 'text', text: 'contents' }]),
    ],
  }))
  const messages = sent()[0]!.messages as Array<Record<string, unknown>>
  // DSH resends the whole history every turn, so the trailing turn is the
  // rolling boundary. A marker on the opening turn would freeze the cache at
  // its first turn and re-prefill everything after it.
  assert.equal(messages[0]!.role, 'user')
  const firstBlocks = messages[0]!.content as Array<Record<string, unknown>>
  assert.equal(firstBlocks[0]!.cache_control, undefined)
  // `messagesMessageCodec` renders a tool result as a user turn, so a tool loop
  // still ends on a markable block.
  const last = messages[messages.length - 1]!
  assert.equal(last.role, 'user')
  const lastBlocks = last.content as Array<Record<string, unknown>>
  assert.equal(lastBlocks[0]!.type, 'tool_result')
  assert.deepEqual(lastBlocks[lastBlocks.length - 1]!.cache_control, { type: 'ephemeral' })
})

test('no cache markers are sent when the Messages request has no system or tools', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('hi'))
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-opus-4-8',
    messages: [userMessage('hi')],
  }))
  const body = sent()[0]!
  // An empty system must stay absent rather than become an empty marked block,
  // which the endpoint would read as a cacheable zero-length section.
  assert.equal(body.system, undefined)
  assert.equal(body.tools, undefined)
  const messages = body.messages as Array<Record<string, unknown>>
  const blocks = messages[messages.length - 1]!.content as Array<Record<string, unknown>>
  assert.deepEqual(blocks[0]!.cache_control, { type: 'ephemeral' })
})

test('the CLI and OpenAI transports keep their own cache handling', async () => {
  // The markers are a Messages-route concern. The CLI route already marked its
  // system section before this change and must not gain a messages breakpoint;
  // the OpenAI route never sends cache_control at all. A non-Claude model keeps
  // the request on the pinned transport instead of exercising the Messages
  // downgrade the markers belong to.
  for (const protocol of ['cli', 'openai'] as const) {
    const sent: Array<Record<string, unknown>> = []
    const adapter = makeAdapter({
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: '',
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        protocol,
      }),
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/provider/v1/models')) {
          return new Response(JSON.stringify({ object: 'list', data: [
            { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek', context_length: 128_000, supported_endpoints: ['/chat/completions'] },
          ] }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return okStream(protocol)
      }) as unknown as typeof fetch,
    })
    await collect(adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      system: 'Be terse.',
      messages: [userMessage('hi')],
    }))
    const raw = JSON.stringify(sent[0])
    if (protocol === 'cli') {
      // The pre-existing system marker is the CLI's only one.
      const params = sent[0]!.params as { system: unknown; messages: unknown[] }
      assert.deepEqual(params.system, [{ type: 'text', text: 'Be terse.', cache_control: { type: 'ephemeral' } }])
      assert.equal(raw.match(/cache_control/g)?.length, 1, 'CLI must not mark its messages')
    } else {
      assert.equal(raw.includes('cache_control'), false, 'OpenAI route must send no cache_control')
    }
  }
})

test('three transports keep DSH system updates and their replacement notices in order', async () => {
  const previous = 'Use the previous project setting.'
  const notice = 'Replace the previous project setting with the following instructions.'
  const current = 'Use the current project setting.'
  const updateSource = {
    kind: 'system-prompt' as const,
    sections: [{ name: 'project', state: 'active' as const, order: 0, contentIndex: 1, noticeIndex: [0] }],
  }
  const messages: Message[] = [
    { id: messageId(), role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: previous }] },
    userMessage('Start the task.'),
    { id: messageId(), role: 'system', source: updateSource, content: [
      { type: 'text', text: notice },
      { type: 'text', text: current },
    ] },
    userMessage('Continue.'),
  ]
  const system = `${previous}\n\n${notice}\n${current}`
  for (const protocol of ['cli', 'openai', 'messages'] as const) {
    let body: {
      params?: { system: { text: string }[] }
      system?: { text: string }[]
      messages?: { role: string; content: string }[]
    } | undefined
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: protocol === 'messages' ? 'auto' : protocol }),
      fetchImpl: (async (_input, init) => {
        if (init?.body === undefined) return Response.json({ data: [] })
        body = JSON.parse(String(init?.body))
        return protocol === 'messages' ? messagesStream('ok') : okStream(protocol)
      }) as typeof fetch,
    })
    await collect(adapter.stream({
      provider: 'commandcode',
      model: protocol === 'messages' ? 'claude-opus-4-8' : 'deepseek/deepseek-v4.1-flash',
      messages,
    }))
    const wireSystem = protocol === 'cli' ? body?.params?.system[0]?.text
      : protocol === 'openai' ? body?.messages?.find(message => message.role === 'system')?.content : body?.system?.[0]?.text
    assert.equal(wireSystem, system, protocol)
  }
})

/**
 * A lone surrogate half is not a character: it comes from a truncated slice or
 * a lossy decode, and it survives `JSON.stringify` as an escape rather than
 * failing locally, so it would otherwise reach the wire as a string no UTF-8
 * consumer can round-trip. The official provider for pi strips these from every
 * outgoing string on this same endpoint; this adapter strips them at the one
 * serialization boundary, which covers all three transports at once.
 */
test('a lone surrogate is stripped from the serialized request on every transport', async () => {
  const lone = String.fromCharCode(0xd83d)
  // A Claude id keeps the request on Messages whatever the pinned transport is
  // (`resolveProtocol()` routes the family there first); the other two runs pin
  // their own protocol, so all three transports are covered.
  const cases = [
    { protocol: 'cli' as const, model: 'deepseek/deepseek-v4.1-flash' },
    { protocol: 'openai' as const, model: 'deepseek/deepseek-v4.1-flash' },
    { protocol: 'openai' as const, model: 'claude-opus-4-8' },
  ]
  for (const { protocol, model } of cases) {
    const sent: string[] = []
    const adapter = makeAdapter({
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: '',
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        protocol,
      }),
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/provider/v1/models')) {
          return new Response(JSON.stringify({ object: 'list', data: [
            { id: model, name: 'M', context_length: 128_000, supported_endpoints: ['/chat/completions'] },
          ] }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        sent.push(String(init?.body))
        return model.startsWith('claude-') ? messagesStream('hi') : okStream(protocol)
      }) as unknown as typeof fetch,
    })
    await collect(adapter.stream({
      provider: 'commandcode',
      model,
      // The lone half rides the system text and a user turn: the carriers whose
      // content comes from a file read or a truncated stream.
      system: `sys${lone}tem`,
      messages: [userMessage(`before${lone}after`)],
    }))
    const label = `${protocol}/${model}`
    const body = sent[0]!
    // The escape must not survive anywhere in the serialized body...
    assert.equal(/\\ud83d/i.test(body), false, `${label}: lone high surrogate reached the wire`)
    assert.equal(body.includes(lone), false, `${label}: lone surrogate reached the wire`)
    // ...while the surrounding text is preserved, so the strip is surgical.
    assert.match(body, /beforeafter/)
    assert.match(body, /system/)
  }
})

test('paired surrogates (emoji) survive sanitization untouched', async () => {
  const sent: string[] = []
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai',
    }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/provider/v1/models')) {
        return new Response(JSON.stringify({ object: 'list', data: [
          { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek', context_length: 128_000, supported_endpoints: ['/chat/completions'] },
        ] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      sent.push(String(init?.body))
      return okStream('openai')
    }) as unknown as typeof fetch,
  })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    system: 'Keep the emoji: \u{1F648} and \u{1F680}',
    messages: [userMessage('a \u{1F648} b')],
  }))
  // A well-formed astral character IS a surrogate pair, so a naive filter would
  // delete every emoji. Both must round-trip.
  const body = sent[0]!
  assert.match(body, /\u{1F648}/u)
  assert.match(body, /\u{1F680}/u)
})

test('an unsupported effort is dropped rather than sent as output_config', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('hi'))
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-opus-4-8',
    reasoningEffort: 'off' as never,
    messages: [userMessage('hi')],
  }))
  // `output_config.effort` has no `none` value, so "off" must not travel.
  assert.equal(sent()[0]!.output_config, undefined)
})

test('`off` travels only for models whose snapshot publishes it as a level', async () => {
  // command-code@1.73.3 gave the DeepSeek V4 line a real "do not think" level,
  // and the official CLI sends it verbatim — its body builder spreads the effort
  // whenever it is a non-empty string — rather than omitting the field. That
  // omission is the whole mechanism: without `reasoning_effort:"off"` there is
  // no way to switch thinking off. So `off` must NOT be blanket-dropped the way
  // it is for a model that has no such level.
  const sent: Record<string, unknown>[] = []
  const adapter = makeAdapter({
    options: OPENAI_OPTIONS,
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/models')) {
        return new Response(JSON.stringify({ object: 'list', data: [] }), { status: 200 })
      }
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', { status: 200 })
    }) as unknown as typeof fetch,
  })
  const effortOnWire = async (model: string): Promise<unknown> => {
    sent.length = 0
    await collect(adapter.stream({
      provider: 'commandcode',
      model,
      reasoningEffort: 'off' as never,
      messages: [userMessage('hi')],
    }))
    return sent[0]?.reasoning_effort
  }
  assert.equal(await effortOnWire('deepseek/deepseek-v4-pro'), 'off')
  assert.equal(await effortOnWire('deepseek/deepseek-v4.1-flash'), 'off')
  // `deepseek-v4-flash-fast` never gained the level, so for it "off" keeps its
  // host meaning — "no reasoning strength requested" — and nothing travels.
  assert.equal(await effortOnWire('deepseek/deepseek-v4-flash-fast'), undefined)
  // A model absent from the snapshot is treated the same way.
  assert.equal(await effortOnWire('m'), undefined)
})

for (const protocol of ['cli', 'openai'] as const) {
  test(`${protocol}：会话标题关闭已声明的思考能力，让 64 词元预算用于正文`, async () => {
    for (const model of ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4-pro']) {
      for (const reasoningEffort of [undefined, 'high'] as const) {
        const sent: Record<string, unknown>[] = []
        const adapter = makeAdapter({
          options: () => ({ ...OPENAI_OPTIONS(), protocol }),
          fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>
            const params = protocol === 'cli' ? body.params as Record<string, unknown> : body
            sent.push(params)
            // 复现问题 #88 的网关行为：未关闭思考时，小预算只产生思考内容。
            const event = params.reasoning_effort === 'off'
              ? protocol === 'cli' ? { type: 'text-delta', text: '会话标题提取' } : { choices: [{ delta: { content: '会话标题提取' } }] }
              : protocol === 'cli' ? { type: 'reasoning-delta', text: 'thinking' } : { choices: [{ delta: { reasoning_content: 'thinking' } }] }
            const reason = params.reasoning_effort === 'off' ? 'stop' : 'length'
            const finish = protocol === 'cli' ? { type: 'finish', finishReason: reason }
              : { choices: [{ delta: {}, finish_reason: reason }] }
            return new Response(`data: ${JSON.stringify(event)}\n\ndata: ${JSON.stringify(finish)}\n\n`)
          }) as typeof fetch,
        })
        const options: Parameters<CommandCodeAdapter['stream']>[0] = Object.freeze({
          provider: 'commandcode', model, purpose: 'session-title', maxTokens: 64,
          ...(reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(reasoningEffort) }),
          messages: [userMessage('生成会话标题')],
        })
        const chunks = await collect(adapter.stream(options))
        assert.equal(sent.length, 1, '标题调用应当一次完成')
        assert.equal(sent[0]!.reasoning_effort, 'off')
        assert.equal(sent[0]!.max_tokens, 64, '关闭思考不应增加输出预算')
        assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), '会话标题提取')
        assert.equal(chunks.some(chunk => chunk.type === 'reasoning-delta'), false)
        assert.equal(chunks.filter(chunk => chunk.type === 'finish').length, 1)
        assert.equal(options.reasoningEffort, reasoningEffort, '不得改写调用者的选项')
      }
    }
  })

  test(`${protocol}：普通调用、上下文压缩及不支持关闭思考的模型保持原策略`, async () => {
    const cases = [
      ...([undefined, 'compaction'] as const).flatMap(purpose => [undefined, 'high'].map(effort => ({
        model: 'deepseek/deepseek-v4.1-flash', purpose, effort, expected: effort,
      }))),
      ...['deepseek/deepseek-v4-flash-fast', 'unknown-title-model'].flatMap(model => [undefined, 'high'].map(effort => ({
        model, purpose: 'session-title' as const, effort, expected: model === 'unknown-title-model' ? undefined : effort,
      }))),
    ]
    for (const { model, purpose, effort, expected } of cases) {
      let sent: Record<string, unknown> | undefined
      const adapter = makeAdapter({
        options: () => ({ ...OPENAI_OPTIONS(), protocol }),
        fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>
          sent = protocol === 'cli' ? body.params as Record<string, unknown> : body
          return okStream(protocol)
        }) as typeof fetch,
      })
      await collect(adapter.stream({
        provider: 'commandcode', model, ...(purpose === undefined ? {} : { purpose }), maxTokens: 64,
        ...(effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) }), messages: [userMessage('hi')],
      }))
      assert.equal(sent!.reasoning_effort, expected, `${model}, ${purpose}, ${effort}`)
    }
  })
}

test('会话标题回退到 CLI 时继续关闭思考，后续普通调用保留所选强度', async () => {
  const paths: string[] = []
  const sent: Record<string, unknown>[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), apiBase: 'https://title-fallback.invalid', protocol: 'auto' }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      paths.push(path)
      sent.push(path === '/v1/generate' ? body.params as Record<string, unknown> : body)
      return path === '/provider/v1/chat/completions'
        ? new Response('{"error":{"code":"upgrade_required"}}', { status: 403 }) : okStream('cli')
    }) as typeof fetch,
  })
  const options: GenerateOptions = {
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', maxTokens: 64,
    reasoningEffort: ReasoningEffortId('high'), messages: [userMessage('hi')],
  }
  await collect(adapter.stream({ ...options, purpose: 'session-title' }))
  await collect(adapter.stream(options))
  assert.deepEqual(paths, ['/provider/v1/chat/completions', '/v1/generate', '/v1/generate'])
  assert.deepEqual(sent.map(params => params.reasoning_effort), ['off', 'off', 'high'])
  assert.deepEqual(sent.map(params => params.max_tokens), [64, 64, 64])
})

test('Messages 标题调用不发送模型未声明的关闭思考值', async () => {
  for (const reasoningEffort of [undefined, 'high'] as const) {
    const { adapter, sent } = messagesAdapter(() => messagesStream('会话标题'))
    await collect(adapter.stream({
      provider: 'commandcode', model: 'claude-opus-4-8', purpose: 'session-title', maxTokens: 64,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(reasoningEffort) }), messages: [userMessage('hi')],
    }))
    assert.deepEqual(sent()[0]!.thinking, { type: 'adaptive' })
    assert.deepEqual(sent()[0]!.output_config, reasoningEffort === undefined ? undefined : { effort: reasoningEffort })
  }
})

/**
 * 目录把声明了 `off` 的 DeepSeek V4 模型标成支持 `/messages` 时的适配器。
 *
 * 传输由目录的 `supported_endpoints` 决定，而目录是懒加载的：首个请求之前必须
 * 先 `listModels()`，否则 `routesToMessages()` 只能回落到 Claude-only 名单，
 * 用例会静默变成 chat/completions 的对照实验。缓存文件按进程隔离，避免并行
 * 用例写入的共享目录抢先。
 */
function deepseekMessagesAdapter(
  titleEffort?: 'off' | 'low' | 'inherit',
  respond: (path: string, body: Record<string, unknown>) => Response = () => messagesStream('会话标题'),
): {
  adapter: CommandCodeAdapter
  sent: () => Record<string, unknown>[]
  paths: () => string[]
} {
  const sent: Record<string, unknown>[] = []
  const paths: string[] = []
  const adapter = makeAdapter({
    options: MESSAGES_OPTIONS({
      modelsCachePath: `/tmp/cc-models-cache-${process.pid}-deepseek-messages-${titleEffort ?? 'default'}.json`,
      ...(titleEffort === undefined ? {} : { titleEffort }),
    }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/provider/v1/models')) {
        return new Response(JSON.stringify({ object: 'list', data: [
          { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek', context_length: 1_000_000, supported_endpoints: ['/messages'] },
        ] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const path = new URL(url).pathname
      // 账单、配额等旁路端点与断言无关；目录读取（含能力视图）同样不是
      // 「这次调用走了哪个传输」的证据，只记录真正的生成端点。
      if (path === '/provider/v1/models' || (path !== '/v1/generate' && !path.startsWith('/provider/v1/'))) {
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
      }
      paths.push(path)
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      sent.push(body)
      return respond(path, body)
    }) as unknown as typeof fetch,
  })
  return { adapter, sent: () => sent, paths: () => paths }
}

test('Messages 回退到 CLI 后按每次实发请求记录思考档位', async (t) => {
  const traceDir = mkdtempSync(join(tmpdir(), 'dsh-effort-trace-'))
  const tracePath = join(traceDir, 'trace.jsonl')
  const previousTrace = process.env.DSH_COMMANDCODE_TRACE
  process.env.DSH_COMMANDCODE_TRACE = tracePath
  t.after(() => {
    if (previousTrace === undefined) delete process.env.DSH_COMMANDCODE_TRACE
    else process.env.DSH_COMMANDCODE_TRACE = previousTrace
    rmSync(traceDir, { recursive: true, force: true })
  })

  const { adapter, sent } = deepseekMessagesAdapter(undefined, (path) => path === '/provider/v1/messages'
    ? Response.json({ error: { type: 'permission_error' } }, { status: 403 })
    : okStream('cli'))
  await adapter.listModels('commandcode')
  await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', purpose: 'session-title',
    messages: [userMessage('生成会话标题')],
  }))

  assert.equal(sent()[0]!.output_config, undefined)
  assert.equal((sent()[1]!.params as Record<string, unknown>).reasoning_effort, 'off')
  const responses = readFileSync(tracePath, 'utf8').trim().split('\n')
    .map(line => JSON.parse(line) as { event: string; protocol?: string; reasoningEffort?: string })
    .filter(record => record.event === 'response')
  assert.deepEqual(responses.map(({ protocol, reasoningEffort }) => [protocol, reasoningEffort]), [
    ['messages', undefined], ['cli', 'off'],
  ])
})

test('Messages 网关拒绝 off 时标题、压缩和手选关闭都能完成', async () => {
  // 真实故障（2026-11-25）：目录把 deepseek/deepseek-v4.1-flash 标成支持
  // `/messages`，该模型的快照又声明了 `off`，于是标题调用（purpose 强制 off）
  // 把 `output_config.effort:"off"` 发到本端点，被上游以 HTTP 400
  // `invalid_request_error` 拒绝。本端点的取值集合里既没有 `off` 也没有 `none`。
  const { adapter, sent, paths } = deepseekMessagesAdapter(undefined, (_path, body) => {
    const config = body.output_config as { effort?: string } | undefined
    return config?.effort === 'off'
      ? Response.json({ error: { type: 'invalid_request_error', message: 'Invalid output_config.effort' } }, { status: 400 })
      : messagesStream('完成')
  })
  await adapter.listModels('commandcode')
  // 标题调用：off 由 purpose 强制产生。
  await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', purpose: 'session-title', maxTokens: 4096,
    messages: [userMessage('生成会话标题')],
  }))
  assert.deepEqual(paths(), ['/provider/v1/messages'])
  assert.equal(sent()[0]!.output_config, undefined, '`off` 不得作为 output_config.effort 发出')
  assert.deepEqual(sent()[0]!.thinking, { type: 'adaptive' }, 'thinking 开关与 effort 取值是两个决定')
  // 普通调用：调用者手选「关闭」走同一条规则，否则聊天同样会 400。
  await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', reasoningEffort: ReasoningEffortId('off'),
    messages: [userMessage('hi')],
  }))
  assert.equal(sent()[1]!.output_config, undefined)
  await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', purpose: 'compaction',
    reasoningEffort: ReasoningEffortId('off'), messages: [userMessage('压缩上下文')],
  }))
  assert.equal(sent()[2]!.output_config, undefined)
  // 合法档位照旧发出，证明丢弃只针对该值而不是整条链路。
  await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', reasoningEffort: ReasoningEffortId('high'),
    messages: [userMessage('hi')],
  }))
  assert.deepEqual(sent()[3]!.output_config, { effort: 'high' })
})

test('titleEffort 决定标题调用的意图，取值仍受传输约束', async () => {
  const titleCall = async (
    titleEffort: 'off' | 'low' | 'inherit' | undefined,
    extra: { reasoningEffort?: ReasoningEffortId } = {},
  ) => {
    const { adapter, sent } = deepseekMessagesAdapter(titleEffort)
    await adapter.listModels('commandcode')
    await collect(adapter.stream({
      provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', purpose: 'session-title', maxTokens: 4096,
      ...extra, messages: [userMessage('生成会话标题')],
    }))
    return sent()[0]!
  }
  // 默认（off）：意图 off，Messages 通道丢弃该值。
  assert.equal((await titleCall(undefined)).output_config, undefined)
  // low：三条传输都接受，标题因此拿到一个合法档位。
  assert.deepEqual((await titleCall('low')).output_config, { effort: 'low' })
  // inherit：跟随调用方；调用方没给档位就不发。
  assert.equal((await titleCall('inherit')).output_config, undefined)
  assert.deepEqual(
    (await titleCall('inherit', { reasoningEffort: ReasoningEffortId('high') })).output_config,
    { effort: 'high' },
  )
})

test('Messages drops an explicit temperature, which adaptive thinking constrains to 1', async () => {
  // Live failure, 2026-09-29: every request carrying the other transports' 0.3
  // default was refused with
  // `temperature` may only be set to 1 when thinking is enabled or in adaptive
  // mode. Omission is the only value that satisfies both the thinking switch
  // and a caller that asked for a temperature.
  for (const temperature of [0, 0.3, 1, 2]) {
    const { adapter, sent } = messagesAdapter(() => messagesStream('hi'))
    await collect(adapter.stream({
      provider: 'commandcode',
      model: 'claude-opus-4-8',
      temperature,
      messages: [userMessage('hi')],
    }))
    assert.equal(sent()[0]!.temperature, undefined, `temperature=${temperature} must not be sent`)
  }
})

/** Capture one chat transport's request body from a call answered with `ok`. */
async function captureChatBody(
  protocol: 'cli' | 'openai',
  model: string,
  temperature?: number,
): Promise<Record<string, unknown>> {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return protocol === 'openai'
      ? new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      : new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch
  const adapter = makeAdapter({
    fetchImpl,
    ...(protocol === 'openai' ? { options: OPENAI_OPTIONS } : {}),
  })
  await collect(adapter.stream({
    provider: 'commandcode',
    model,
    ...(temperature === undefined ? {} : { temperature }),
    messages: [userMessage('hi')],
  }))
  assert.ok(capturedBody, 'the adapter must issue a request')
  return protocol === 'cli' ? (capturedBody!.params as Record<string, unknown>) : capturedBody!
}

test('chat transports omit temperature for a model whose upstream pins it to 1', async () => {
  // Live failure, 2026-11-06: `moonshotai/Kimi-K3.1-Pro` answers HTTP 400
  // `{"error":{"message":"{\"message\":\"temperature must be 1 for
  // kimi-k3.1-pro…\"}"}}` to the 0.3 default both chat transports sent, so every
  // turn on that model failed while the catalogue served it. Omission is what
  // the endpoint accepts (a 1 and an absent field both answer 200), and
  // dropping the caller's number is the trade the Messages transport already
  // makes for adaptive thinking.
  for (const protocol of ['cli', 'openai'] as const) {
    for (const temperature of [undefined, 0, 0.3, 1, 2]) {
      const body = await captureChatBody(protocol, 'moonshotai/Kimi-K3.1-Pro', temperature)
      assert.equal(body.model, 'moonshotai/Kimi-K3.1-Pro')
      assert.equal(body.temperature, undefined, `${protocol} temperature=${temperature} must not be sent`)
    }
  }
})

test('chat transports keep the 0.3 default for models that accept a temperature', async () => {
  // The control for the pin above: the neighbouring Moonshot id and an
  // unrelated model keep their sampling field, so the rule stays a per-model
  // exception rather than a blanket drop.
  for (const protocol of ['cli', 'openai'] as const) {
    for (const model of ['moonshotai/Kimi-K3', 'deepseek/deepseek-v4.1-flash']) {
      assert.equal((await captureChatBody(protocol, model)).temperature, 0.3, `${protocol} ${model} default`)
      assert.equal((await captureChatBody(protocol, model, 0.5)).temperature, 0.5, `${protocol} ${model} explicit`)
      assert.equal((await captureChatBody(protocol, model, 0)).temperature, 0, `${protocol} ${model} zero`)
    }
  }
})

test('Messages omits the thinking switch for a model that publishes no effort levels', async () => {
  // `claude-haiku-4-5-20201001`'s sibling case: the official CLI marks
  // `claude-haiku-4-5-20251001` neither `reasoning_effort` (no levels, so absent
  // from KNOWN_EFFORTS) nor `reasoning:!0` (so absent from
  // KNOWN_THINKING_MODELS) — it does not reason. The endpoint accepts the field
  // regardless, which makes this a correctness call rather than a failure
  // avoidance one: the switch exists to be driven by `output_config.effort`,
  // and with neither there is nothing to control.
  const { adapter, sent } = messagesAdapter(() => messagesStream('hi'))
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-haiku-4-5-20251001',
    // An effort the caller asked for that this model cannot honour.
    reasoningEffort: 'high' as never,
    messages: [userMessage('hi')],
  }))
  const body = sent()[0]!
  assert.equal(body.thinking, undefined, 'a non-reasoning model must not get the thinking switch')
  assert.equal(body.output_config, undefined, 'a model with no effort levels must not get output_config')
  // The rest of the request must still be well-formed.
  assert.equal(body.model, 'claude-haiku-4-5-20251001')
  assert.equal(body.max_tokens, 64_000)
})
