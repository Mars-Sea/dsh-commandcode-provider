import { test } from 'node:test'
import {
  makeAdapter,
  OPENAI_OPTIONS,
  fetchReturning,
  userMessage,
  collect,
  FINISH_STREAM,
  imageRef,
  fakeAttachments,
  pngBytes,
  messageId,
  settlementFrames,
} from './adapter-fixtures.ts'
import type { StreamChunk, GenerateOptions } from '@deepseek-ai/dsh-llm'
import assert from 'node:assert/strict'
import { CommandCodeAdapter, DEFAULT_STREAM_IDLE_TIMEOUT_MS, headersTimeoutAdvice } from '../src/adapter.ts'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rmSync } from 'node:fs'
import { MODEL_OUTPUT_TOKEN_LIMITS } from '../src/capabilities.ts'

// Terminal events are not proof that the model produced a usable answer.
for (const protocol of ['cli', 'openai'] as const) {
  for (const finishReason of ['stop', 'length', 'max_tokens', 'max-tokens', 'max_output_tokens']) {
    test(`${protocol}: reasoning-only ${finishReason} fails before publishing a finish`, async () => {
      const limited = finishReason !== 'stop'
      const events = protocol === 'cli' ? [
        { type: 'reasoning-delta', text: 'still thinking' },
        { type: 'finish', finishReason, totalUsage: { inputTokens: 10, outputTokens: 32, outputTokenDetails: { reasoningTokens: 31 } } },
      ] : [
        { choices: [{ delta: { reasoning_content: 'still thinking', tool_calls: [] } }] },
        { choices: [{ delta: {}, finish_reason: finishReason }], usage: { prompt_tokens: 10, completion_tokens: 32, completion_tokens_details: { reasoning_tokens: 31 } } },
      ]
      // No final newline: exercise the EOF buffer as well as the line loop.
      const body = events.map(event => `data: ${JSON.stringify(event)}`).join('\n')
      const adapter = makeAdapter({
        ...(protocol === 'openai' ? { options: OPENAI_OPTIONS } : {}),
        fetchImpl: fetchReturning(200, body),
      })
      const seen: StreamChunk[] = []
      const code = limited ? 'OUTPUT_TOKEN_LIMIT' : 'EMPTY_RESPONSE'
      await assert.rejects(async () => {
        for await (const chunk of adapter.stream({ provider: 'commandcode', model: 'm', maxTokens: 32, messages: [userMessage('hi')] })) seen.push(chunk)
      }, (error: unknown) => {
        const e = error as { code: string; message: string }
        assert.equal(e.code, code)
        assert.match(e.message, /max_tokens=32/)
        assert.match(e.message, /reasoningTokens=31/)
        return true
      })
      assert.equal(seen.some(chunk => chunk.type === 'finish'), false, 'DSH must receive only its error finish, never a preceding success')
      assert.equal(seen.filter(chunk => chunk.type === 'usage').length, 1, 'keep billed usage on failed attempts')
      assert.ok(seen.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'reasoning'))
      const policy = adapter.providerRetryPolicy('commandcode')
      assert.equal(policy.mode, 'normal')
      assert.equal(policy.retryableCodes.includes(code), !limited)
    })
  }

  test(`${protocol}: empty or whitespace-only terminal responses are retryable`, async () => {
    for (const text of ['', ' \n\t']) {
      const events = protocol === 'cli' ? [
        { type: 'text-delta', text }, { type: 'finish', finishReason: 'stop' },
      ] : [
        { choices: [{ delta: { content: text, tool_calls: [] }, finish_reason: 'stop' }] },
      ]
      const adapter = makeAdapter({
        ...(protocol === 'openai' ? { options: OPENAI_OPTIONS } : {}),
        fetchImpl: fetchReturning(200, events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')),
      })
      await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
        (error: unknown) => (error as { code: string }).code === 'EMPTY_RESPONSE')
    }
  })
}

for (const protocol of ['cli', 'openai', 'messages'] as const) {
  test(`${protocol}: a token-limit signal without usage does not claim measured budget exhaustion`, async () => {
    const events = protocol === 'cli'
      ? [{ type: 'finish', finishReason: 'length' }]
      : protocol === 'messages'
        ? [{ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }, { type: 'message_stop' }]
        : [{ choices: [{ delta: {}, finish_reason: 'length' }], usage: null }]
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: protocol === 'cli' ? 'cli' : 'openai' }),
      fetchImpl: fetchReturning(200, events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')),
    })
    const seen: StreamChunk[] = []
    await assert.rejects(async () => {
      for await (const chunk of adapter.stream({ provider: 'commandcode', model: protocol === 'messages' ? 'claude-settlement' : 'm', messages: [userMessage('hi')] })) seen.push(chunk)
    }, (error: unknown) => {
      const e = error as { code: string; message: string }
      assert.equal(e.code, 'OUTPUT_TOKEN_LIMIT')
      assert.match(e.message, /outputTokens=unknown, reasoningTokens=unknown/)
      assert.match(e.message, /max_tokens 表示输出预算，并非已消耗 token 数/)
      assert.match(e.message, /上游未返回用量，无法确认实际消耗/)
      assert.match(e.message, /DSH_COMMANDCODE_TRACE/)
      assert.doesNotMatch(e.message, /reached the output token limit|已达到输出 token 上限|全部|\ball\b.*reasoning/)
      return true
    })
    assert.equal(seen.some(chunk => chunk.type === 'usage' || chunk.type === 'finish'), false)
    const policy = adapter.providerRetryPolicy('commandcode')
    assert.equal(policy.mode, 'normal')
    assert.equal(policy.retryableCodes.includes('OUTPUT_TOKEN_LIMIT'), false)
  })
}

for (const standalone of [false, true]) {
  test(`OpenAI: null usage does not overwrite received usage (${standalone ? 'standalone' : 'finish'} chunk)`, async () => {
    const events = [
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 32, completion_tokens_details: { reasoning_tokens: 31 } } },
      { choices: [{ delta: {}, finish_reason: 'length' }], ...(standalone ? {} : { usage: null }) },
      ...(standalone ? [{ choices: [], usage: null }] : []),
    ]
    const adapter = makeAdapter({ options: OPENAI_OPTIONS, fetchImpl: fetchReturning(200,
      events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n') })
    const seen: StreamChunk[] = []
    await assert.rejects(async () => {
      for await (const chunk of adapter.stream({ provider: 'commandcode', model: 'm', maxTokens: 32, messages: [userMessage('hi')] })) seen.push(chunk)
    }, (error: unknown) => {
      const e = error as { code: string; message: string }
      assert.equal(e.code, 'OUTPUT_TOKEN_LIMIT')
      assert.match(e.message, /outputTokens=32, reasoningTokens=31/)
      assert.doesNotMatch(e.message, /上游未返回用量/)
      return true
    })
    assert.deepEqual(seen.filter(chunk => chunk.type === 'usage').map(chunk => chunk.usage), [
      { inputTokens: 10, outputTokens: 32, cacheReadTokens: 0, reasoningTokens: 31 },
    ])
    assert.equal(seen.some(chunk => chunk.type === 'finish'), false)
  })
}

// A reasoning-only `length` finish is NOT proof that the request budget ran
// out. Measured 2026-11-13 on `deepseek/deepseek-v4.1-flash` with
// `reasoningEffort: max`: the model degenerated into a repetition loop
// ("Let me write. / Go. / OK." 7 265 times, 87 % of 208 766 reasoning chars)
// and the upstream cut it at 65 536 reasoning tokens — exactly half of the
// 131 072 budget that was sent. Reporting that as OUTPUT_TOKEN_LIMIT told the
// user to raise a budget that was never reached and hid the real failure.
for (const protocol of ['cli', 'openai'] as const) {
  test(`${protocol}: a reasoning-only length finish below the sent budget is not budget exhaustion`, async () => {
    const events = protocol === 'cli' ? [
      { type: 'reasoning-delta', text: 'Let me write. Go. OK.' },
      { type: 'finish', finishReason: 'length', totalUsage: { inputTokens: 854, outputTokens: 65_536, outputTokenDetails: { reasoningTokens: 65_536 } } },
    ] : [
      { choices: [{ delta: { reasoning_content: 'Let me write. Go. OK.', tool_calls: [] } }] },
      { choices: [{ delta: {}, finish_reason: 'length' }], usage: { prompt_tokens: 854, completion_tokens: 65_536, completion_tokens_details: { reasoning_tokens: 65_536 } } },
    ]
    const adapter = makeAdapter({
      ...(protocol === 'openai' ? { options: OPENAI_OPTIONS } : {}),
      fetchImpl: fetchReturning(200, events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')),
    })
    const seen: StreamChunk[] = []
    await assert.rejects(async () => {
      for await (const chunk of adapter.stream({ provider: 'commandcode', model: 'm', maxTokens: 131_072, messages: [userMessage('hi')] })) seen.push(chunk)
    }, (error: unknown) => {
      const e = error as { code: string; message: string }
      assert.equal(e.code, 'REASONING_LIMIT')
      assert.match(e.message, /max_tokens=131072/)
      assert.match(e.message, /outputTokens=65536/)
      assert.match(e.message, /reasoningTokens=65536/)
      return true
    })
    assert.equal(seen.some(chunk => chunk.type === 'finish'), false, 'DSH must receive only its error finish')
    assert.equal(seen.filter(chunk => chunk.type === 'usage').length, 1, 'keep billed usage on failed attempts')
    const policy = adapter.providerRetryPolicy('commandcode')
    assert.ok(policy.mode === 'normal' && policy.retryableCodes.includes('REASONING_LIMIT'), 'a sampling loop is worth one more attempt')
  })
}

test('a reasoning-only length finish AT the sent budget is still budget exhaustion', async () => {
  // The boundary the REASONING_LIMIT branch must not cross: when the upstream
  // reports as many output tokens as we allowed, the budget really was spent,
  // and raising it is the actionable advice. Not retryable — replaying the
  // identical budget can charge for reasoning again without ever answering.
  const adapter = makeAdapter({ options: OPENAI_OPTIONS, fetchImpl: fetchReturning(200,
    'data: {"choices":[{"delta":{"reasoning_content":"still thinking"}}]}\n\n'
    + 'data: {"choices":[{"delta":{},"finish_reason":"length"}],"usage":{"prompt_tokens":854,"completion_tokens":131072,"completion_tokens_details":{"reasoning_tokens":131072}}}\n\n') })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', maxTokens: 131_072, messages: [userMessage('hi')] })),
    (error: unknown) => {
      const e = error as { code: string; message: string }
      assert.equal(e.code, 'OUTPUT_TOKEN_LIMIT')
      assert.match(e.message, /outputTokens=131072/)
      return true
    },
  )
  const policy = adapter.providerRetryPolicy('commandcode')
  assert.ok(policy.mode === 'normal' && !policy.retryableCodes.includes('OUTPUT_TOKEN_LIMIT'))
})

test('an explicit content filter is not retried as an empty response', async () => {
  const adapter = makeAdapter({ options: OPENAI_OPTIONS, fetchImpl: fetchReturning(200,
    'data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}\n\n') })
  await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (error: unknown) => (error as { code: string }).code === 'CONTENT_FILTER')
  const policy = adapter.providerRetryPolicy('commandcode')
  assert.equal(policy.mode, 'normal')
  assert.equal(policy.retryableCodes.includes('CONTENT_FILTER'), false)
})

test('usage received before a transport error is retained without a success finish', async () => {
  let reads = 0
  const adapter = makeAdapter({ options: OPENAI_OPTIONS, fetchImpl: fetchReturning(200, () => new ReadableStream({
    pull(controller) {
      if (reads++ === 0) controller.enqueue(new TextEncoder().encode('data: {"choices":[],"usage":{"completion_tokens":7}}\n\n'))
      else controller.error(new Error('connection reset'))
    },
  })) })
  const seen: StreamChunk[] = []
  await assert.rejects(async () => {
    for await (const chunk of adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })) seen.push(chunk)
  }, (error: unknown) => (error as { code: string }).code === 'TRANSPORT')
  assert.equal(seen.filter(chunk => chunk.type === 'usage').length, 1)
  assert.equal(seen.some(chunk => chunk.type === 'finish'), false)
})

// --- issue #67: header-timeout diagnosis and the streak that ends it ----------

/**
 * A fetch that never answers, honoring the abort signal the way a real one
 * does: without that rejection the connect budget can fire but the promise
 * never settles, and the test runner kills the file as a hung parent.
 */
function neverSettlingFetch(): typeof fetch {
  return ((_url: unknown, init?: { signal?: AbortSignal }) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(new DOMException('This operation was aborted', 'AbortError'))
    }, { once: true })
  })) as unknown as typeof fetch
}

/** Run one generate and return the failure it threw, as a coded error. */
async function generateFailure(
  adapter: CommandCodeAdapter,
  options: Partial<Parameters<CommandCodeAdapter['stream']>[0]> = {},
): Promise<{ code: string; message: string }> {
  try {
    for await (const _ of adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [userMessage('hi')],
      ...options,
      // A stable session id matters: the CLI wire carries a thread id derived
      // from it, so without one every call would build a DIFFERENT body and
      // the streak could never match. A real host always supplies one, and it
      // is pinned here so no per-test override can break that. Cast rather
      // than imported: `SessionId` is a brand from dsh-session, which is not
      // one of this bundle's peers. NonNullable because `exactOptionalPropertyTypes`
      // forbids writing an explicit undefined into an optional property.
      sessionId: 'streak-probe-session' as unknown as NonNullable<GenerateOptions['sessionId']>,
    })) { /* drain */ }
  } catch (error) {
    const coded = error as { code?: string; message?: string }
    return { code: String(coded.code), message: String(coded.message) }
  }
  throw new Error('expected the generate to fail')
}

test('a CLI-route header timeout blames the gateway, and says a bigger budget will not help', async () => {
  // `/v1/generate` answers headers itself (measured: 2.1 s for a 1.6 MB
  // body), so silence there is the gateway never answering — not the size of
  // the conversation. The old wording sent issue #67's reporter to their proxy.
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai', workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 30, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'cli' as const,
    }),
    fetchImpl: neverSettlingFetch(),
  })
  const failure = await generateFailure(adapter)
  assert.equal(failure.code, 'TIMEOUT')
  assert.match(failure.message, /网关完全没有返回响应头/, 'names the gateway as silent')
  assert.match(failure.message, /调大超时不会有帮助/, 'rules out the timeout knob')
  assert.match(failure.message, /体积不是原因/, 'rules out size on this route')
})

test('a large Provider-API prompt is diagnosed as a slow upstream, with a concrete value', async () => {
  // The route decides, NOT the size: measured on one account, the same
  // `/provider/v1/chat/completions` route took 117 s for a 200 k prompt and
  // 30 s for a 1.2 M one. This test keeps a LARGE body to pin that the wording
  // no longer blames size for the delay.
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai', workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 30, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: neverSettlingFetch(),
  })
  const failure = await generateFailure(adapter, {
    messages: [userMessage('x'.repeat(1_100_000))],
  })
  assert.equal(failure.code, 'TIMEOUT')
  assert.match(failure.message, /上游模型吐出第一个 token/, 'names the mechanism')
  assert.match(failure.message, /体积不是原因/, 'explicitly rules out size')
  assert.match(failure.message, /调到 300000 毫秒/, 'suggests the doubled-and-floored budget')
})

test('the suggested budget doubles a long timeout instead of flooring it at 5 minutes', () => {
  // Asserted on the pure helper: reproducing this through a real attempt would
  // mean waiting out the 200 s budget it describes.
  assert.equal(headersTimeoutAdvice('openai', 200_000).suggestionMs, 400_000)
  assert.equal(headersTimeoutAdvice('openai', 30_000).suggestionMs, 300_000)
  assert.equal(headersTimeoutAdvice('openai', 1_000_000).suggestionMs, 2_000_000)
  assert.equal(headersTimeoutAdvice('openai', 2_000_000).suggestionMs, 3_600_000)
  assert.equal(headersTimeoutAdvice('openai', 3_600_000).suggestionMs, undefined)
  assert.equal(headersTimeoutAdvice('openai', 10_000_000).suggestionMs, undefined)
  // The CLI route never gets the knob recommended: its headers come from the
  // gateway, so a bigger budget cannot buy a response that never started.
  assert.equal(headersTimeoutAdvice('cli', 30_000).cause, 'gateway')
  assert.equal(headersTimeoutAdvice('cli', 30_000).suggestionMs, undefined)
})

test('three consecutive header timeouts on one payload stop the retry loop', async () => {
  // `maxRetries: 1000` with a 500 ms → 15 min backoff is right for a provider
  // that names its own reset, and wrong for a gateway that says nothing: the
  // reporter's identical multi-megabyte body was re-sent for hours.
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai', workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 30, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'cli' as const,
    }),
    fetchImpl: neverSettlingFetch(),
  })
  const first = await generateFailure(adapter)
  const second = await generateFailure(adapter)
  const third = await generateFailure(adapter)
  assert.equal(first.code, 'TIMEOUT', 'the first silence is still retried')
  assert.equal(second.code, 'TIMEOUT', 'the second is still retried')
  assert.equal(third.code, 'PROVIDER_HTTP_ERROR', 'the third leaves the whitelist')
  assert.match(third.message, /已停止重试/)
  assert.match(third.message, /连续 3 次/)
  // The streak resets, so a later burst has to earn its own three attempts.
  const fourth = await generateFailure(adapter)
  assert.equal(fourth.code, 'TIMEOUT')
})

test('an answered request ends a header-timeout streak', async () => {
  let silent = true
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai', workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 30, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'cli' as const,
    }),
    fetchImpl: (async (_url: unknown, init?: { signal?: AbortSignal }) => {
      if (silent) {
        await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('This operation was aborted', 'AbortError'))
          }, { once: true })
        })
      }
      return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch,
  })
  assert.equal((await generateFailure(adapter)).code, 'TIMEOUT')
  assert.equal((await generateFailure(adapter)).code, 'TIMEOUT')
  silent = false
  // A streamed answer proves the gateway answered, whatever the status was.
  // Same sessionId as generateFailure()'s calls: the streak is now keyed by
  // session, so a session-less success would clear the WRONG entry.
  for await (const _ of adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('hi')],
    sessionId: 'streak-probe-session' as unknown as NonNullable<GenerateOptions['sessionId']>,
  })) { /* drain */ }
  silent = true
  assert.equal((await generateFailure(adapter)).code, 'TIMEOUT', 'the streak restarted after the answer')
  assert.equal((await generateFailure(adapter)).code, 'TIMEOUT')
  const third = await generateFailure(adapter)
  assert.equal(third.code, 'PROVIDER_HTTP_ERROR', 'and only then escalates again')
})

/** Like {@link generateFailure}, but with a caller-chosen sessionId instead of the fixed probe one. */
async function generateFailureAs(
  adapter: CommandCodeAdapter,
  sessionId: string,
): Promise<{ code: string; message: string }> {
  try {
    for await (const _ of adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [userMessage('hi')],
      sessionId: sessionId as unknown as NonNullable<GenerateOptions['sessionId']>,
    })) { /* drain */ }
  } catch (error) {
    const coded = error as { code?: string; message?: string }
    return { code: String(coded.code), message: String(coded.message) }
  }
  throw new Error('expected the generate to fail')
}

test('concurrent sessions keep independent header-timeout streaks', async () => {
  // Before the fix, `headerTimeoutStreak` was one field on the shared adapter
  // instance: a different session's body hashes to a different fingerprint,
  // so interleaving two sessions kept resetting the single slot back to 1 and
  // NEITHER session could ever reach the escalation threshold. Two isolated
  // per-session counts must each reach it on their own schedule.
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai', workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 30, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'cli' as const,
    }),
    fetchImpl: neverSettlingFetch(),
  })
  assert.equal((await generateFailureAs(adapter, 'session-a')).code, 'TIMEOUT')
  assert.equal((await generateFailureAs(adapter, 'session-b')).code, 'TIMEOUT')
  assert.equal((await generateFailureAs(adapter, 'session-a')).code, 'TIMEOUT', 'session-a is still only on its 2nd timeout')
  const sessionAThird = await generateFailureAs(adapter, 'session-a')
  assert.equal(sessionAThird.code, 'PROVIDER_HTTP_ERROR', 'session-a reaches its own 3rd consecutive timeout')
  const sessionBSecond = await generateFailureAs(adapter, 'session-b')
  assert.equal(sessionBSecond.code, 'TIMEOUT', 'session-b is unaffected by session-a escalating, and is only on its 2nd timeout')
})

test('超时定级复用已序列化的正文，不再为算指纹重新遍历一遍', async () => {
  // 指纹只回答「这是不是刚刚超时的同一份载荷」，而实发字符串就是逐字节准确的
  // 答案。正文已经序列化过一次，超时判定不该为了算第二个意见再走一遍整棵 body
  // ——带图历史可达数 MB，而超时恰恰是最常重复的路径。
  //
  // `toJSON` 在这里既计数又保持字节不变：同一个值被遍历几次，线缆字节都相同，
  // 所以升级行为必须与从前一致；变化的只有遍历次数。
  let passes = 0
  const constant = { toJSON: () => { passes++; return { value: 1 } } }
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai', workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 30, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: neverSettlingFetch(),
  })
  const failure = async () => {
    try {
      for await (const _ of adapter.stream({
        provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash',
        messages: [userMessage('hi')],
        tools: [{ name: 'tool', description: 't', parameters: { type: 'object', properties: { constant } } }],
      })) { /* drain */ }
    } catch (error) {
      const coded = error as { code?: string }
      return String(coded.code)
    }
    throw new Error('expected the generate to fail')
  }
  assert.equal(await failure(), 'TIMEOUT')
  assert.equal(passes, 1, '一次超时只应遍历一次正文')
  assert.equal(await failure(), 'TIMEOUT')
  assert.equal(await failure(), 'PROVIDER_HTTP_ERROR', '字节相同就必须升级，遍历次数不该改变语义')
  assert.equal(passes, 3, '每次调用只序列化一次，超时定级复用那一份')
})
test('a session-less call keeps the old single-slot streak so it still escalates', async () => {
  // openai protocol, not cli: the CLI body embeds a threadId that falls back
  // to a fresh randomUUID() per call with no sessionId (cliThreadId()), which
  // would change the fingerprint every attempt regardless of this fix — that
  // is pre-existing and orthogonal to the session-keying change under test.
  // The flat OpenAI body carries no such field, so it stays identical across
  // session-less calls and the streak can actually accumulate.
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai', workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 30, streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: neverSettlingFetch(),
  })
  const generateWithoutSession = async (): Promise<{ code: string; message: string }> => {
    try {
      for await (const _ of adapter.stream({
        provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('hi')],
      })) { /* drain */ }
    } catch (error) {
      const coded = error as { code?: string; message?: string }
      return { code: String(coded.code), message: String(coded.message) }
    }
    throw new Error('expected the generate to fail')
  }
  assert.equal((await generateWithoutSession()).code, 'TIMEOUT')
  assert.equal((await generateWithoutSession()).code, 'TIMEOUT')
  assert.equal((await generateWithoutSession()).code, 'PROVIDER_HTTP_ERROR', 'still escalates on the 3rd, same as before the session-keyed fix')
})

// 请求准备和跨账号重试的回归场景，全部使用本地替身，不访问真实服务。
test('降级后换账号重新选择协议，且三次尝试均进入耗时摘要', async () => {
  const paths: string[] = []
  const bodies: Record<string, unknown>[] = []
  const summaries: import('../src/request-timing.ts').RequestTimingSummary[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto' }),
    resolveApiKey: async () => 'private-test-key-one',
    rotateApiKey: async () => 'private-test-key-two',
    onRequestTiming: (summary) => { summaries.push(summary) },
    fetchImpl: (async (url, init) => {
      paths.push(new URL(String(url)).pathname)
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      if (paths.length === 1) return new Response('{"error":{"code":"upgrade_required"}}', { status: 403 })
      if (paths.length === 2) return new Response('rate limited', { status: 429 })
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n')
    }) as typeof fetch,
  })
  await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('private-user-text')] }))
  assert.deepEqual(paths, ['/provider/v1/chat/completions', '/v1/generate', '/provider/v1/chat/completions'])
  assert.equal(bodies[0]?.model, 'm')
  assert.ok(bodies[1]?.params)
  assert.equal(bodies[2]?.model, 'm')
  assert.equal(summaries[0]?.outcome, 'finished')
  assert.deepEqual(summaries[0]?.attempts.map((attempt) => attempt.status), [403, 429, 200])
  assert.equal(typeof summaries[0]?.firstContentMs, 'number')
  assert.doesNotMatch(JSON.stringify(summaries), /private-test-key|private-user-text|Authorization/)
})

test('同协议换账号不重新序列化请求体', async () => {
  let serialized = 0
  let calls = 0
  const args = { toJSON: () => { serialized++; return { value: 1 } } }
  const adapter = makeAdapter({
    rotateApiKey: async () => 'second-key',
    fetchImpl: (async () => ++calls === 1
      ? new Response('rate limited', { status: 429 }) : new Response(FINISH_STREAM)) as typeof fetch,
  })
  await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')],
    tools: [{ name: 'tool', description: 'test', parameters: { type: 'object', properties: { value: args } } }],
  }))
  assert.equal(calls, 2)
  assert.equal(serialized, 1)
})

test('同次请求并行读取图片不超过四张，重复图片及协议降级复用读取', async () => {
  const refs = Array.from({ length: 7 }, (_, i) => ({ ...imageRef(), attachmentId: AttachmentId(`image-${i}`) }))
  const attachments = fakeAttachments(Object.fromEntries(refs.map((ref) => [ref.attachmentId, pngBytes])))
  const original = attachments.readImageRequest.bind(attachments)
  let active = 0, peak = 0, reads = 0, calls = 0
  attachments.readImageRequest = async (ref, target) => {
    reads++; active++; peak = Math.max(peak, active)
    await new Promise<void>((resolve) => setImmediate(resolve))
    try { return await original(ref, target) } finally { active-- }
  }
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto' }),
    resolveAttachments: () => attachments,
    fetchImpl: (async () => ++calls === 1
      ? new Response('{"error":{"code":"upgrade_required"}}', { status: 403 }) : new Response(FINISH_STREAM)) as typeof fetch,
  })
  await collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [
    { id: messageId(), role: 'user', source: { kind: 'user' }, content: [...refs, refs[0]!].map((attachment) => ({ type: 'image', attachment })) },
  ] }))
  assert.equal(reads, 7)
  assert.equal(peak, 4)
  assert.equal(calls, 2)
})

test('凭据解析与图片读取并行，不再一次接一次地排队', async () => {
  // 两个等待互不依赖（正文从不携带密钥，健康账号池的解析也只读内存），所以
  // 它们必须重叠：先解析凭据再读图，等于把两者的等待时间相加。这条断言用
  // 「凭据尚未返回时图片读取已经开始」把重叠钉死，而不依赖墙钟时间。
  const refs = Array.from({ length: 2 }, (_, i) => ({ ...imageRef(), attachmentId: AttachmentId(`parallel-image-${i}`) }))
  const attachments = fakeAttachments(Object.fromEntries(refs.map((ref) => [ref.attachmentId, pngBytes])))
  const original = attachments.readImageRequest.bind(attachments)
  let releaseImage!: () => void
  const imageGate = new Promise<void>((resolve) => { releaseImage = resolve })
  let reads = 0
  attachments.readImageRequest = async (ref, target) => {
    reads++
    await imageGate
    return original(ref, target)
  }
  let releaseKey!: () => void
  const keyGate = new Promise<void>((resolve) => { releaseKey = resolve })
  let keyEntered!: () => void
  const keyRequested = new Promise<void>((resolve) => { keyEntered = resolve })
  const bodies: Record<string, unknown>[] = []
  const adapter = makeAdapter({
    options: () => OPENAI_OPTIONS(),
    resolveAttachments: () => attachments,
    resolveApiKey: async () => { keyEntered(); await keyGate; return 'user_test_key' },
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return new Response(settlementFrames('openai').join(''))
    }) as typeof fetch,
  })
  let settled = false
  const running = collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash',
    messages: [{ id: messageId(), role: 'user', source: { kind: 'user' },
      content: refs.map((attachment) => ({ type: 'image' as const, attachment })) }],
  })).finally(() => { settled = true })
  await keyRequested
  for (let turn = 0; turn < 20 && reads === 0; turn++) await new Promise<void>((resolve) => setImmediate(resolve))
  assert.ok(reads > 0, '凭据仍在等待时图片读取就应已经开始')
  assert.equal(settled, false)
  releaseKey()
  releaseImage()
  await running
  assert.equal(bodies.length, 1)
  assert.equal((bodies[0]?.messages as unknown[]).length, 1)
})
test('目录刷新合并并发等待，单个调用取消不会影响其他调用', async (t) => {
  const path = join(tmpdir(), `cc-catalog-concurrent-${process.pid}.json`)
  t.after(() => rmSync(path, { force: true }))
  let calls = 0
  let release!: (response: Response) => void
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), modelsCachePath: path }),
    fetchImpl: ((input: RequestInfo | URL) => {
      calls++
      // The routing list is the one the test holds open; the capability view
      // that follows it answers immediately so the merged refresh can finish.
      if (String(input).endsWith('?view=client')) {
        return Promise.resolve(new Response(JSON.stringify({ object: 'list', data: [{ id: 'm', reasoningEfforts: ['low', 'high'] }] })))
      }
      return new Promise<Response>((resolve) => { release = resolve })
    }) as typeof fetch,
  })
  const controller = new AbortController()
  const cancelled = adapter.resolveModel('commandcode', 'm', controller.signal)
  const rejected = assert.rejects(cancelled, { name: 'AbortError' })
  const listing = adapter.listModels('commandcode', { unfiltered: true })
  controller.abort()
  await rejected
  release(new Response(JSON.stringify({ object: 'list', data: [{ id: 'm', name: 'm', context_length: 1000 }] })))
  assert.equal((await listing).length, 1)
  // The capability view reached the row: the gateway's own levels, not the snapshot.
  const resolved = await adapter.resolveModel('commandcode', 'm')
  assert.deepEqual(resolved.reasoning?.efforts.map((effort) => effort.id), ['low', 'high'])
  await adapter.listModels('commandcode', { unfiltered: true })
  assert.equal(calls, 2)
})

test('目录有效期到期或网关地址变化后重新获取', async (t) => {
  const path = join(tmpdir(), `cc-catalog-expiry-${process.pid}.json`)
  t.after(() => rmSync(path, { force: true }))
  const originalNow = Date.now
  let now = originalNow(), base = 'https://first.invalid', calls = 0
  Date.now = () => now
  t.after(() => { Date.now = originalNow })
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), apiBase: base, modelsCachePath: path }),
    fetchImpl: (async () => {
      calls++
      return new Response(JSON.stringify({ object: 'list', data: [{ id: base, name: base, context_length: 1000 }] }))
    }) as typeof fetch,
  })
  // Each refresh reads the routing list plus the capability view, so a refresh
  // that happened costs two calls; TTL and gateway changes are judged on that.
  // A TTL-expired read still answers from the warm rows and refreshes behind the
  // caller, so drain the microtask queue before counting.
  const settled = () => new Promise<void>((resolve) => { setImmediate(resolve) })
  await adapter.listModels('commandcode', { unfiltered: true })
  await adapter.listModels('commandcode', { unfiltered: true })
  assert.equal(calls, 2)
  now += 5 * 60_000 + 1
  await adapter.listModels('commandcode', { unfiltered: true })
  await settled()
  assert.equal(calls, 4)
  base = 'https://second.invalid'
  assert.equal((await adapter.listModels('commandcode', { unfiltered: true }))[0]?.id, base)
  await settled()
  assert.equal(calls, 6)
})

test('every new-arrival model carries an output ceiling or is left to runtime learning', () => {
  // Issue #71: the endpoint refuses a `max_tokens` above the model's own ceiling,
  // and the refusal text was ALSO being read as a context overflow, so the harness
  // compacted a healthy session. A catalog arrival therefore either gets a ceiling
  // here or must be one the runtime learns from the refusal — never neither.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('gpt-6.1-sol'), 128000)
  // command-code@1.82.2: the paid `ling-3.1-flash` files three conflicting
  // provider values in models.dev, so the generator deliberately leaves it to
  // runtime learning (rule 4 of scripts/sync-output-limits.mjs) instead of
  // pinning a guess; the retired `:free` row left `KNOWN_PLANS`, so the table is
  // no longer generated for it at all.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('inclusionai/ling-3.1-flash'), undefined)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('inclusionai/ling-3.1-flash:free'), undefined)
  // 2026-11-04: the 1019 row graduated to the paid id, and the generator now
  // records its `maxOutputTokens` ceiling (262 144, from `?view=client`)
  // against that id; the retired `:free` key is gone. `gpt-6.1-terra` and
  // `Kimi-K3.1-Pro` were both carried in `KNOWN_PLANS` before this sync but
  // never got their ceiling rows.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('inclusionai/ling-3.1-flash-1019'), 262_144)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('inclusionai/ling-3.1-flash-1019:free'), undefined)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('gpt-6.1-terra'), 128_000)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('moonshotai/Kimi-K3.1-Pro'), 1_048_576)
  // 2026-11-10: Claude Fable 5.2 gets a row (128 000, the Anthropic figure every
  // models.dev provider files for it). Muse Ember is deliberately left to
  // runtime learning: its models.dev rows disagree (943 718 / 1 048 576 /
  // 270 000), so the generator pins no guess (rule 4 of
  // scripts/sync-output-limits.mjs).
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('claude-fable-5-2'), 128_000)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('meta/muse-ember'), undefined)
  // 2026-12-27 (refresh check): Google's models.dev row now files 65,536 for
  // Gemini 4 Argon and Carbon (matching Neon). The free Inkling 2 Small row is
  // absent from `KNOWN_PLANS` and therefore no longer generated.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('google/gemini-4-carbon'), 65_536)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('google/gemini-4-argon'), 65_536)
  // 2026-12-30 (catalog-only sync): the new Kimi K3.2 Flash row takes its
  // 1,048,576 ceiling from the Moonshot vendor row; retired Kimi K2.6 leaves.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('moonshotai/Kimi-K3.2-Flash'), 1_048_576)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('moonshotai/Kimi-K2.6'), undefined)
  // 2026-11-25: models.dev files 65,536 for both new rows; the retired free
  // Inkling 2 Small id left this generated table with `KNOWN_PLANS`.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('google/gemini-4-neon'), 65_536)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('thinkingmachines/inkling-2-mini'), 65_536)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('thinkingmachines/inkling-2-small:free'), undefined)
  // 2026-11-17 (1.89.2 sync): models.dev now files single unanimous rows for
  // Qwen 4 Max (262144) and the free Flint row (235929), so both got a ceiling
  // on this run; Hy4 Flash still has only conflicting values and stays out.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('Qwen/Qwen4-Max'), 262_144)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('recursive/flint-v1.0:free'), undefined)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('recursive/flint-v1.1:free'), 235_929)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('tencent/hy4-flash'), undefined)
  // 2026-11-18 (1.89.3 sync): the OpenAI 6.2 pair resolves on OpenAI's own row
  // at 128 000 — the same ceiling models.dev files for every `gpt-6*`/`gpt-6.1*`
  // row — while the paid Hy4 flagship files only conflicting values, so it
  // joins its Hy4 siblings on the runtime-learning path.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('gpt-6.2-astra'), 128_000)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('gpt-6.2-sol'), 128_000)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('tencent/hy4'), undefined)
  // 2026-12-03 (1.94.0 sync): all three new rows resolve from their vendor's own
  // models.dev entry — 131 072 for Ergo 1.0 and GLM-5.4, 65 536 for Step 5 — and
  // the retired `stepfun/Step-5-Preview` id left this generated table with
  // `KNOWN_PLANS` (its 65 536 row moved to the paid graduation).
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('amazon/ergo-1.0'), 131_072)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('stepfun/Step-5'), 65_536)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('zai-org/GLM-5.4'), 131_072)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('stepfun/Step-5-Preview'), undefined)
  // 2026-12-04 (catalog-only sync): MiniMax M4 (262 144), Inkling 2 Small
  // (262 144), Flint 1.1 (235 929) and SubQ Savant 1.4 (4 194 304) all carry
  // ceilings; Beam 1.0 Contributor is absent from models.dev and stays on
  // runtime learning.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('minimax/minimax-m4'), 262_144)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('thinkingmachines/inkling-2-small'), 262_144)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('reflection/beam-contributor:free'), undefined)
  // 2026-12-27 (refresh check): models.dev now adds a trustedrouter row with
  // 4 000 000 alongside the unanimous 4 194 304 rows, so SubQ Savant 1.4 has
  // two conflicting provider values and the generator leaves it to runtime
  // learning (rule 4 of scripts/sync-output-limits.mjs).
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('subquadratic/subq-savant-1.4'), undefined)
  // Crouton Alpha's 943 718 row did NOT survive the 2026-11-10 check: models.dev
  // renamed its entries to `crouton-alpha-free` and files 270 000, so the
  // generator found neither a vendor row nor a unanimous one and left the id to
  // runtime learning instead of writing the new number. Its 2026-11-13
  // retirement keeps it out of the table for the same reason.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('stealth/crouton-alpha'), undefined)
  // A ceiling is a CEILING, not a window: both are far below their own context,
  // which is the whole point of the table — deriving `max_tokens` from
  // `context_length` is exactly what produced #71.
  assert.ok(MODEL_OUTPUT_TOKEN_LIMITS.get('gpt-6.1-sol')! < 1_050_000)
  // `inclusionai/ling-3.0-flash-sante:free` (32768, hand-pinned) carried this
  // row until 2026-10-16, when the model left every table with the
  // command-code@1.82.4 catalog migration and the generator's `MANUAL_CEILINGS`
  // map emptied. Muse Wonder takes over the assertion: 131072 against a
  // 1 048 576-token window, so the table is still demonstrably not the window.
  assert.ok(MODEL_OUTPUT_TOKEN_LIMITS.get('meta/muse-wonder-1.0')! < 1_048_576)
  // 2026-12-21 (command-code@1.100.1 + catalog sync): Gemini Helium resolves
  // from Google's own models.dev row at 65,536. The two Mistral 5 ceilings leave
  // the generated table because models.dev now reports conflicting output
  // values for each (third-party drift, not a Command Code catalog change);
  // both fall back to runtime learning.
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('google/gemini-helium'), 65_536)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('mistral/mistral-5-flash'), undefined)
  assert.equal(MODEL_OUTPUT_TOKEN_LIMITS.get('mistral/mistral-5-nano'), undefined)
})

test('响应头连续超时按同一会话的网关和预算独立计数', async () => {
  let apiBase = 'https://test.invalid/a'
  let requestTimeoutMs = 15
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), apiBase, requestTimeoutMs }),
    fetchImpl: neverSettlingFetch(),
  })
  for (let i = 0; i < 2; i++) assert.equal((await generateFailure(adapter)).code, 'TIMEOUT')
  apiBase = 'https://test.invalid/b'
  for (let i = 0; i < 2; i++) assert.equal((await generateFailure(adapter)).code, 'TIMEOUT')
  requestTimeoutMs = 20
  assert.equal((await generateFailure(adapter)).code, 'TIMEOUT')
  requestTimeoutMs = 15
  assert.equal((await generateFailure(adapter)).code, 'PROVIDER_HTTP_ERROR')
})

for (const stage of ['credentials', 'connect', 'whoami', 'rotate']) {
  test('消费方退出时不等待忽略取消信号的 ' + stage, async () => {
    let start!: () => void, release!: () => void
    const entered = new Promise<void>(resolve => { start = resolve })
    const blocked = new Promise<void>(resolve => { release = resolve })
    const hold = async () => { start(); await blocked }
    let rotations = 0, sends = 0, cancelled = 0
    const adapter = makeAdapter({
      resolveApiKey: async () => { if (stage === 'credentials') await hold(); return 'synthetic' },
      rotateApiKey: async () => { rotations++; await hold(); return 'unused' },
      fetchImpl: async url => {
        sends++
        if (stage === 'connect' || String(url).endsWith('/whoami')) {
          await hold()
          return new Response(new ReadableStream({
            start(controller) { setImmediate(() => { if (controller.desiredSize) controller.close() }) },
            cancel() { cancelled++ },
          }))
        }
        return new Response('', { status: stage === 'rotate' ? 429 : 401 })
      },
    })
    const it = adapter.stream({ provider: 'commandcode', model: 'test', messages: [userMessage('hi')] })[Symbol.asyncIterator]()
    const first = it.next()
    await entered
    const done = it.return!()
    try {
      assert.equal(await Promise.race([done.then(() => true), new Promise(resolve => setImmediate(() => resolve(false)))]), true)
    } finally {
      release()
      await Promise.all([first, done])
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(sends, stage === 'credentials' ? 0 : stage === 'whoami' ? 2 : 1)
    assert.equal(rotations, stage === 'rotate' ? 1 : 0)
    assert.equal(cancelled, stage === 'connect' || stage === 'whoami' ? 1 : 0)
  })
}

test('同一网关更换凭据后独立统计响应头超时次数', async () => {
  let account = 'first'
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), requestTimeoutMs: 15 }),
    fetchImpl: neverSettlingFetch(),
    resolveApiKey: async () => account,
  })
  for (let i = 0; i < 2; i++) assert.equal((await generateFailure(adapter)).code, 'TIMEOUT')
  account = 'second'
  assert.equal((await generateFailure(adapter)).code, 'TIMEOUT')
  account = 'first'
  assert.equal((await generateFailure(adapter)).code, 'PROVIDER_HTTP_ERROR')
})

test('官方文档中的 403 非套餐类拒绝给出精准不扣费诊断且不触发换号', async () => {
  const cases = [
    { code: 'model_region_unavailable', zh: /地区暂不提供该模型服务.*不扣费/, en: /not served in your region.*not charged/i },
    { code: 'content_policy_refused', zh: /内容安全策略拒绝.*不扣费/, en: /content policy.*not charged/i },
    { code: 'upstream_refused', zh: /上游服务商拒绝.*不扣费/, en: /upstream provider refused.*not charged/i },
  ]
  for (const item of cases) {
    let rotated = false
    const adapter = makeAdapter({
      options: OPENAI_OPTIONS,
      rotateApiKey: async () => { rotated = true; return 'second-key' },
      fetchImpl: (async () => Response.json({
        error: { type: 'permission_error', code: item.code, message: 'refused' },
      }, { status: 403 })) as typeof fetch,
    })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('hi')] })),
      (error: unknown) => {
        const actual = error as { code?: string; message?: string; failure?: { status?: number } }
        assert.equal(actual.code, 'PROVIDER_HTTP_ERROR')
        assert.equal(actual.failure?.status, 403)
        assert.match(actual.message ?? '', item.zh)
        assert.match(actual.message ?? '', item.en)
        return true
      },
    )
    assert.equal(rotated, false, `${item.code} must not trigger account rotation`)
  }
})
