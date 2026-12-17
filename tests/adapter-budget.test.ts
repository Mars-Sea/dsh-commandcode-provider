import { CommandCodeAdapter, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS } from '../src/adapter.ts'
import { makeAdapter, MESSAGES_OPTIONS, messagesStream, collect, userMessage, OPENAI_OPTIONS, fetchReturning } from './adapter-fixtures.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rmSync } from 'node:fs'

// ---------------------------------------------------------------------------
// Output-ceiling downshift (issue #71)
// ---------------------------------------------------------------------------

/**
 * A model the catalog does not list and the ceiling snapshot does not carry, so
 * the only ceiling it has is the one the endpoint names in its refusal. The
 * `claude-` prefix keeps it on the Messages transport without a route lookup.
 *
 * Every test passes its own id: a learned ceiling is remembered process-wide,
 * which is the whole point of learning it, so a shared id would let one test's
 * 400 pre-answer another's.
 */
function ceilingProbeAdapter(
  id: string,
  response: (attempt: number) => Response,
): { adapter: CommandCodeAdapter; model: string; sent: () => number[]; attempts: () => number } {
  const sent: number[] = []
  let attempts = 0
  const adapter = makeAdapter({
    options: MESSAGES_OPTIONS(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/provider/v1/models')) {
        return new Response(JSON.stringify({ object: 'list', data: [] }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      sent.push(body.max_tokens as number)
      return response(attempts++)
    }) as unknown as typeof fetch,
  })
  // The refusal text names the model, so the id travels in it too: a test that
  // forgot to pass a matching id would otherwise assert against a ceiling that
  // was learned for a different model.
  return { adapter, model: id, sent: () => sent, attempts: () => attempts }
}

/** The refusal shape the Messages endpoint uses, as an HTTP 400. */
function ceilingRejection(status: number, message: string): Response {
  return new Response(
    JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }),
    { status },
  )
}

/**
 * The shape issue #96's gateway actually sends: `error.message` is an escaped
 * JSON string, so the sentence naming the cap only exists after one unwrap —
 * in `ParsedProviderError.rawMessage`, not `message`. Reproduced verbatim so a
 * regression in that unwrap path cannot hide behind a flat single-layer body.
 */
function nestedGatewayRejection(status: number, inner: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({ error: { message: `${JSON.stringify(inner)}\n`, type: 'invalid_request_error' } }),
    { status },
  )
}

test('an HTTP output-ceiling refusal retries once at the ceiling the endpoint names', async () => {
  const { adapter, model, sent, attempts } = ceilingProbeAdapter('claude-ceiling-http', (attempt) =>
    attempt === 0
      ? ceilingRejection(400, 'max_tokens: 64000 > 32000, which is the maximum allowed number of output tokens for claude-ceiling-http')
      : messagesStream('ok'))
  const chunks = await collect(adapter.stream({
    provider: 'commandcode', model, messages: [userMessage('hi')],
  }))
  // The turn survives on the ceiling the refusal stated, not on a guess.
  assert.deepEqual(sent(), [64_000, 32_000])
  assert.equal(attempts(), 2)
  assert.ok(chunks.some((c) => c.type === 'finish'))
})

test('an in-stream output-ceiling refusal retries once too', async () => {
  // The same refusal arrives inside a 200 body on this transport, and the
  // first line of issue #71 is that stream-error wording. A retry that only
  // covered HTTP status would leave the reported case unfixed.
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  const { adapter, model, sent, attempts } = ceilingProbeAdapter('claude-ceiling-stream', (attempt) =>
    attempt === 0
      ? new Response(sse('error', { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: 64000 > 16000, which is the maximum allowed number of output tokens for claude-ceiling-stream' } }), {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      })
      : messagesStream('ok'))
  await collect(adapter.stream({
    provider: 'commandcode', model, messages: [userMessage('hi')],
  }))
  assert.deepEqual(sent(), [64_000, 16_000])
  assert.equal(attempts(), 2)
})

test('an in-stream output-ceiling refusal with no number in it is still not called a context overflow', async () => {
  // The other shape the endpoint uses: a bare validation error naming the
  // field and nothing else. There is no ceiling to read here, so there is
  // nothing to retry — but the wording is what issue #71 complained about, and
  // it is the only part of this fix a user ever sees. Reported as an oversized
  // context, it sends the harness to compact a session that fits.
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  const { adapter, model } = ceilingProbeAdapter('claude-ceiling-bare', () =>
    new Response(sse('error', { type: 'error', error: { type: 'invalid_request_error', message: 'Invalid input: expected number, received undefined at max_tokens' } }), {
      status: 200, headers: { 'content-type': 'text/event-stream' },
    }))
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] })),
    (error: unknown) => {
      const message = (error as Error).message
      // The code is the part the harness routes on, and it is what handed
      // this turn to the compaction before.
      assert.equal((error as { code?: string }).code, 'PROVIDER_STREAM_ERROR')
      assert.doesNotMatch(message, /content is too long|上下文窗口/u)
      // The message has to say compacting is the wrong move, not merely avoid
      // the word — "压缩上下文无效" is what a user needs to read to stop
      // retrying a fix that cannot work.
      assert.match(message, /compacting it will not help/u)
      assert.match(message, /压缩上下文无效/u)
      return true
    },
  )
})

test('a second output-ceiling refusal fails the turn and does not blame the context', async () => {
  const { adapter, model, sent, attempts } = ceilingProbeAdapter('claude-ceiling-twice', () =>
    ceilingRejection(400, 'max_tokens: 64000 > 8000, which is the maximum allowed number of output tokens for claude-ceiling-twice'))
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] })),
    (error: unknown) => {
      const message = (error as Error).message
      assert.equal((error as { code?: string }).code, 'PROVIDER_HTTP_ERROR')
      // The regression this guards: the refusal text contains `max_tokens`, so
      // it used to classify as a context overflow — the harness compacted an
      // oversized-looking session, resent the identical request, and told the
      // user to start a new one.
      assert.doesNotMatch(message, /context window|上下文窗口/u)
      assert.match(message, /8000/u)
      return true
    },
  )
  // One downshift per turn; the second refusal surfaces rather than looping.
  assert.deepEqual(sent(), [64_000, 8_000])
  assert.equal(attempts(), 2)
})

test('a JSON node-count refusal names the gateway structure cap, not a context overflow (issue #96)', async () => {
  // The gateway refused the request's JSON STRUCTURE — too many nodes —
  // while the session was well inside the token window. Before this branch
  // the refusal fell through to the generic wording, which drops the
  // upstream sentence entirely, so the one fact that names the actual cap
  // never reached the user.
  const { adapter, model, attempts } = ceilingProbeAdapter('claude-node-limit', () =>
    // issue #96's real body, double-encoded: the cap sentence lives only in
    // `rawMessage`, which is the path this branch has to see.
    nestedGatewayRejection(400, {
      message: 'Invalid request JSON: JSON node count cannot exceed 32768 trace_id: 266affc7ac3a831b5846bdafebff8372',
      type: 'invalid_request_error',
    }))
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] })),
    (error: unknown) => {
      const message = (error as Error).message
      assert.equal((error as { code?: string }).code, 'PROVIDER_HTTP_ERROR')
      // The cap the gateway stated, so the user can tell this failure apart
      // from both a token budget and the generic refusal it used to land in.
      assert.match(message, /32768/u)
      assert.match(message, /JSON node limit/u)
      // Not a context overflow: compaction shrinks the message and part
      // count, so it can help — but usually not enough on its own. The
      // wording has to say both, calling neither the session oversized nor
      // compaction a guaranteed fix.
      assert.doesNotMatch(message, /context window|上下文窗口/u)
      assert.match(message, /compacting the session usually will not be enough/u)
      assert.match(message, /压缩上下文通常不足以降到该上限以内/u)
      return true
    },
  )
  // Permanent and request-scoped: no ceiling to learn, nothing to resend.
  assert.equal(attempts(), 1)
})

test('a malformed-assistant rejection names the history shape, not model/plan/settings (issue #122)', async () => {
  // The upstream body measured 2026-11-11 for a replayed assistant turn whose
  // content was null with no tool_calls. The gateway double-encodes it, so the
  // sentence lives only in `rawMessage` — the same path the #96 branch reads.
  // Before this branch it fell through to the generic refusal, whose advice
  // ("check the model, plan and request settings") is wrong three ways at once.
  const { adapter, model, attempts } = ceilingProbeAdapter('deepseek-malformed-turn', () =>
    nestedGatewayRejection(400, {
      message: 'Invalid assistant message: content or tool_calls must be set',
      type: 'invalid_request_error',
      code: 'bad_request',
    }))
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] })),
    (error: unknown) => {
      const message = (error as Error).message
      assert.equal((error as { code?: string }).code, 'PROVIDER_HTTP_ERROR')
      // Says what is actually wrong, in both languages.
      assert.match(message, /malformed|结构不合法/u)
      assert.match(message, /回放的 assistant 消息结构不合法/u)
      // The actionable levers: upgrade the plugin, or start a new session.
      assert.match(message, /new session|新建会话/u)
      // And NOT the misleading generic advice this used to show.
      assert.doesNotMatch(message, /请检查模型、套餐和请求设置/u)
      assert.doesNotMatch(message, /check the model, plan/u)
      return true
    },
  )
  // Structurally invalid → resending the identical body cannot succeed.
  assert.equal(attempts(), 1)
})

test('a ceiling learned from a refusal is what the next turn sends', async () => {
  const { adapter, model, sent } = ceilingProbeAdapter('claude-ceiling-learned', (attempt) =>
    attempt === 0
      ? ceilingRejection(400, 'max_tokens: 64000 > 24000, which is the maximum allowed number of output tokens for claude-ceiling-learned')
      : messagesStream('ok'))
  const options = { provider: 'commandcode', model, messages: [userMessage('hi')] }
  await collect(adapter.stream(options))
  await collect(adapter.stream(options))
  // The second turn never spends a 400 finding out what the first one learned.
  assert.deepEqual(sent(), [64_000, 24_000, 24_000])
})

test('旧网关学到的输出上限不会压低新网关的同名模型', async () => {
  let apiBase = 'https://first.invalid'
  const model = 'claude-cross-gateway-learned'
  const sent: number[] = []
  const adapter = makeAdapter({
    options: () => ({ ...MESSAGES_OPTIONS()(), apiBase }),
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push((JSON.parse(String(init?.body)) as { max_tokens: number }).max_tokens)
      return sent.length === 1
        ? ceilingRejection(400, `max_tokens: 64000 > 24000, which is the maximum allowed number of output tokens for ${model}`)
        : messagesStream('ok')
    }) as typeof fetch,
  })
  const options = { provider: 'commandcode', model, messages: [userMessage('hi')] }
  await collect(adapter.stream(options))
  apiBase = 'https://second.invalid'
  await collect(adapter.stream(options))
  assert.deepEqual(sent, [64_000, 24_000, 64_000])
})

/**
 * A Messages-route adapter whose catalog carries one entry, so a test can
 * decide whether the gateway published a ceiling for it. The id is not in
 * `KNOWN_PLANS`, so without a published figure it resolves through the
 * conservative Messages fallback.
 */
function publishedCeilingAdapter(model: string, published: number | undefined) {
  const entry: Record<string, unknown> = {
    id: model, name: 'Probe', context_length: 1_000_000, supported_endpoints: ['/messages'],
  }
  if (published !== undefined) entry.max_output_tokens = published
  const catalog = JSON.stringify({ object: 'list', data: [entry] })
  const sent: number[] = []
  const adapter = makeAdapter({
    options: MESSAGES_OPTIONS(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/provider/v1/models')) {
        return new Response(catalog, { status: 200, headers: { 'content-type': 'application/json' } })
      }
      sent.push((JSON.parse(String(init?.body)) as { max_tokens: number }).max_tokens)
      return messagesStream('ok')
    }) as unknown as typeof fetch,
  })
  return { adapter, sent: () => sent }
}

test('a catalog that publishes max_output_tokens outranks the fallback ceiling', async () => {
  // The field is in the gateway's schema and the official pi provider already
  // prefers it; it just is not sent yet. When it arrives it is the gateway
  // speaking about its own model, so it takes over from the conservative
  // Messages fallback with no change here.
  // 90 000 sits deliberately between the two values it has to be told apart
  // from: above the 64 000 fallback it replaces, below the 131 072 the gateway
  // accepts globally. A figure outside that band would pass for the wrong
  // reason — above it the gateway's own cap decides the answer regardless.
  const model = 'claude-published-takeover'
  const { adapter, sent } = publishedCeilingAdapter(model, 90_000)
  await adapter.listModels('commandcode')
  await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
  assert.deepEqual(sent(), [90_000])
})

test('a published ceiling above the gateway-wide cap is still held under it', async () => {
  // `DEFAULT_GENERATE_MAX_TOKENS` is not a default: probing showed 200 000
  // answering and 200 704 refused on a 262 144-window model as well as a
  // 1 000 000-token one, so the cap is global rather than per model. A catalog
  // figure above it is a model capability, not a request size.
  const model = 'claude-published-over-cap'
  const { adapter, sent } = publishedCeilingAdapter(model, 400_000)
  await adapter.listModels('commandcode')
  await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
  assert.deepEqual(sent(), [131_072])
})

test('a model with no published ceiling still resolves through the fallback', async () => {
  // The control for the test above: same adapter, same id shape, field absent.
  // Without it, "the published figure was used" would also pass if the fallback
  // had simply been removed.
  const model = 'claude-published-absent'
  const { adapter, sent } = publishedCeilingAdapter(model, undefined)
  await adapter.listModels('commandcode')
  await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
  assert.deepEqual(sent(), [64_000])
})

// ---------------------------------------------------------------------------
// Output budget (issue #74)
//
// The report's ask was a switch that stops the adapter from writing
// `max_tokens` at all. These pin the wire behaviour per transport, the
// precedence against a host-supplied budget, and the guards that keep the
// Claude route working.
// ---------------------------------------------------------------------------

/** Post one OpenAI-route request and report the `max_tokens` field, if present. */
function openAiBudgetAdapter(connection: Record<string, unknown>) {
  const sent: Array<Record<string, unknown>> = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), ...connection }),
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      sent.push(body)
      const model = String(body.model)
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`
        + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], id: model })}\n\n`
        + 'data: [DONE]\n\n')
    }) as typeof fetch,
  })
  return { adapter, sent }
}

test('输出预算未设置时按推导值发送 max_tokens，行为与之前一致', async () => {
  // The default path, and the one every existing profile takes: the field is
  // present and carries the derived figure.
  const { adapter, sent } = openAiBudgetAdapter({})
  await collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] }))
  assert.equal(sent.length, 1)
  assert.equal('max_tokens' in sent[0]!, true)
  assert.equal(sent[0]!.max_tokens, 131_072)
})

test('正整数输出预算收紧实发 max_tokens，且不会抬高推导值', async () => {
  const { adapter, sent } = openAiBudgetAdapter({ maxOutputTokens: 20_000 })
  await collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] }))
  assert.equal(sent[0]!.max_tokens, 20_000)

  // "Cannot raise" is only proven against a model whose own ceiling sits BELOW
  // the figure the user typed: `gemini-3.5-flash` publishes 65 536, so asking
  // for 131 072 must still send 65 536. Asserting 131 072 on a model with a
  // 131 072 ceiling would pass for the wrong reason.
  const capped = openAiBudgetAdapter({ maxOutputTokens: 131_072 })
  await collect(capped.adapter.stream({
    provider: 'commandcode', model: 'google/gemini-3.5-flash', messages: [userMessage('hi')],
  }))
  assert.equal(capped.sent[0]!.max_tokens, 65_536)
})

test('maxOutputTokens: 0 在 OpenAI 传输上完全不发送该字段', async () => {
  const { adapter, sent } = openAiBudgetAdapter({ maxOutputTokens: 0 })
  await collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] }))
  assert.equal(sent.length, 1)
  // Not `max_tokens: 0`, which would ask for an empty answer — the field is
  // absent so the platform decides the per-turn size.
  assert.equal('max_tokens' in sent[0]!, false)
})

test('maxOutputTokens: 0 在 CLI 传输上同时清掉 params.max_tokens', async () => {
  // The CLI route nests the budget under `params`, and the builder writes it
  // there; the post-build re-statement must not put it back.
  const sent: Array<{ params: Record<string, unknown> }> = []
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'cli' as const,
      maxOutputTokens: 0,
    }),
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)) as { params: Record<string, unknown> })
      return new Response(`data: ${JSON.stringify({ type: 'text-delta', text: 'ok' })}\n\n`
        + `data: ${JSON.stringify({ type: 'finish', finishReason: 'stop' })}\n\n`)
    }) as typeof fetch,
  })
  await collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] }))
  assert.equal(sent.length, 1)
  assert.equal('max_tokens' in sent[0]!.params, false)
})

test('Messages 端点必填 max_tokens，maxOutputTokens: 0 对它不生效', async () => {
  // Omitting the field here would not lengthen an answer, it would make the
  // whole Claude family unusable (`Invalid input: expected number, received
  // undefined at max_tokens`), so the derived budget is still sent.
  const sent: Array<Record<string, unknown>> = []
  const adapter = makeAdapter({
    options: MESSAGES_OPTIONS({ maxOutputTokens: 0 }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/provider/v1/models')) {
        return new Response(JSON.stringify({ object: 'list', data: [
          { id: 'claude-opus-4-8', name: 'Claude', context_length: 1_000_000, supported_endpoints: ['/messages'] },
        ] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return messagesStream('ok')
    }) as unknown as typeof fetch,
  })
  await adapter.listModels('commandcode')
  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  assert.equal(sent.length, 1)
  assert.equal(typeof sent[0]!.max_tokens, 'number')
  assert.equal(sent[0]!.max_tokens, 128_000)
})

test('宿主显式给定的调用预算优先于 maxOutputTokens: 0', async () => {
  // The session-title call passes 64 tokens because its output must stay
  // bounded (issue #88): dropping the field there would let a title run long
  // instead of making an answer fit.
  const { adapter, sent } = openAiBudgetAdapter({ maxOutputTokens: 0 })
  await collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', purpose: 'session-title',
    maxTokens: 64, messages: [userMessage('hi')],
  }))
  assert.equal(sent.length, 1)
  assert.equal(sent[0]!.max_tokens, 64)
})

test('省略输出字段后仍按推导预算诊断输出上限，而不是报 max_tokens=0', async () => {
  // The budget stays a real number internally even when the field is omitted,
  // so a length finish is still explained with the figure the model was
  // actually allowed — the diagnostic must not read as "0 tokens allowed".
  // A reasoning-only `length` finish is the shape that reaches
  // `emptyCompletionError`, so the assertion has to provoke it rather than
  // accept any successful finish.
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), maxOutputTokens: 0 }),
    fetchImpl: fetchReturning(200, [
      { choices: [{ delta: { reasoning_content: 'still thinking', tool_calls: [] } }] },
      { choices: [{ delta: {}, finish_reason: 'length' }] },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')),
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] })),
    (error: unknown) => {
      const e = error as { code: string; message: string }
      assert.equal(e.code, 'OUTPUT_TOKEN_LIMIT')
      // The derived budget, not the omitted field's sentinel.
      assert.match(e.message, /max_tokens=131072/)
      assert.doesNotMatch(e.message, /max_tokens=0\b/)
      return true
    },
  )
})

test('解析模型的 defaultMaxTokens 跟随正整数输出预算', async () => {
  const entry = { id: 'review/model', name: 'Probe', context_length: 1_000_000, supported_endpoints: ['/chat/completions'] }
  const resolveDefault = async (maxOutputTokens: number | undefined) => {
    const adapter = makeAdapter({
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: '',
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        protocol: 'openai' as const,
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      }),
      fetchImpl: (async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/provider/v1/models')) {
          return new Response(JSON.stringify({ object: 'list', data: [entry] }))
        }
        return new Response('data: [DONE]\n\n')
      }) as unknown as typeof fetch,
    })
    await adapter.listModels('commandcode')
    return (await adapter.resolveModel('commandcode', 'review/model')).defaultMaxTokens
  }
  // Unset keeps the derived figure; a positive value lowers the advertised
  // default so the host asks for the user's budget even when it omits its own.
  const derived = await resolveDefault(undefined)
  assert.equal(derived, 131_072)
  assert.equal(await resolveDefault(20_000), 20_000)
  // The omit sentinel is not a budget: the advertised default is unchanged.
  assert.equal(await resolveDefault(0), 131_072)
})

test('旧网关公布的输出上限不会覆盖新网关的目录', async (t) => {
  const cachePath = join(tmpdir(), `cc-cross-gateway-published-${process.pid}.json`)
  t.after(() => rmSync(cachePath, { force: true }))
  let apiBase = 'https://first.invalid'
  const model = 'claude-cross-gateway-published'
  const sent: number[] = []
  const adapter = makeAdapter({
    options: () => ({ ...MESSAGES_OPTIONS()(), apiBase, modelsCachePath: cachePath }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/provider/v1/models')) {
        const entry = {
          id: model, name: 'Probe', context_length: 1_000_000, supported_endpoints: ['/messages'],
          ...(apiBase === 'https://first.invalid' ? { max_output_tokens: 90_000 } : {}),
        }
        return new Response(JSON.stringify({ object: 'list', data: [entry] }))
      }
      sent.push((JSON.parse(String(init?.body)) as { max_tokens: number }).max_tokens)
      return messagesStream('ok')
    }) as typeof fetch,
  })
  await adapter.listModels('commandcode', { unfiltered: true })
  await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
  apiBase = 'https://second.invalid'
  await adapter.listModels('commandcode', { unfiltered: true })
  await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
  assert.deepEqual(sent, [90_000, 64_000])
})

test('a published ceiling outlives the process through the catalog cache', async () => {
  // The gateway's own number is the one thing the snapshot cannot re-derive,
  // so the cache has to carry it. A later run whose catalog fetch fails must
  // still use it rather than fall back to the conservative value — and must
  // prefer it over the derived `maxTokens` frozen in the same file.
  const model = 'claude-published-cached'
  const cachePath = join(tmpdir(), `cc-published-cache-${process.pid}.json`)
  const { writeFileSync } = await import('node:fs')
  writeFileSync(cachePath, JSON.stringify({
    version: 3, apiBase: 'https://api.commandcode.ai',
    models: [{
      id: model, name: 'Probe', contextWindow: 1_000_000, maxTokens: 64_000,
      publishedMaxTokens: 90_000, supportedEndpoints: ['/messages'],
    }],
  }))
  try {
    const sent: number[] = []
    const adapter = new CommandCodeAdapter({
      options: () => ({
        apiBase: 'https://api.commandcode.ai', workingDir: '/tmp', modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
      resolveApiKey: async () => 'k',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/provider/v1/models')) throw new Error('network down')
        sent.push((JSON.parse(String(init?.body)) as { max_tokens: number }).max_tokens)
        return messagesStream('ok')
      }) as unknown as typeof fetch,
    })
    await adapter.listModels('commandcode')
    await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
    assert.deepEqual(sent, [90_000])
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('a cached derived ceiling is recomputed rather than trusted', async () => {
  // `maxTokens` in the cache file is a derived value — snapshot, fallback and
  // published figure can all move between runs. Reading it back verbatim would
  // let a cache written before any of them moved pin the old answer for as long
  // as the file survives, which is the same staleness the snapshot was
  // introduced to remove.
  const cachePath = join(tmpdir(), `cc-derived-cache-${process.pid}.json`)
  const { writeFileSync } = await import('node:fs')
  writeFileSync(cachePath, JSON.stringify({
    version: 3, apiBase: 'https://api.commandcode.ai',
    // `claude-sonnet-5-5`'s real ceiling is 128000; a cache frozen while the
    // conservative 64000 was in force would otherwise keep it there.
    models: [{ id: 'claude-sonnet-5-5', name: 'Sonnet', contextWindow: 1_000_000, maxTokens: 64_000 }],
  }))
  try {
    const sent: number[] = []
    const adapter = new CommandCodeAdapter({
      options: () => ({
        apiBase: 'https://api.commandcode.ai', workingDir: '/tmp', modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
      resolveApiKey: async () => 'k',
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/provider/v1/models')) throw new Error('network down')
        sent.push((JSON.parse(String(init?.body)) as { max_tokens: number }).max_tokens)
        return messagesStream('ok')
      }) as unknown as typeof fetch,
    })
    await adapter.listModels('commandcode')
    await collect(adapter.stream({ provider: 'commandcode', model: 'claude-sonnet-5-5', messages: [userMessage('hi')] }))
    assert.deepEqual(sent, [128_000])
  } finally {
    rmSync(cachePath, { force: true })
  }
})
