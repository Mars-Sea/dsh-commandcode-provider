/**
 * Core adapter unit tests (node:test, zero deps). Run with `npm test`.
 *
 * These fix the ported wire logic — message conversion, SSE/JSONL stream
 * parsing, catalog parsing, and HTTP-error mapping — so a refactor cannot
 * silently change what leaves or enters the Command Code API.
 */

import {
  makeAdapter,
  collect,
  userMessage,
  settlementFrames,
  fetchReturning,
  parallelTurn,
  captureWire,
  wireCallIds,
  wireAnswers,
  assertToolGroupsAnswered,
  imageRef,
  pngBytes,
} from './adapter-fixtures.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rmSync } from 'node:fs'

import { DEFAULT_API_BASE } from '../src/adapter.ts'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { RequestTimingSummary } from '../src/request-timing.ts'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'

test('调用等待目录后取消，不开始凭据解析或网络生成', async () => {
  let resolved = false, fetched = false
  const control = new AbortController()
  const adapter = makeAdapter({
    options: () => ({ apiBase: 'https://cancel-facts.invalid', workingDir: '/tmp', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    resolveApiKey: async () => { resolved = true; return 'synthetic-key' },
    fetchImpl: (async () => { fetched = true; return new Response('') }) as typeof fetch,
  })
  const running = collect(adapter.stream({ provider: 'commandcode', model: 'synthetic/model', messages: [userMessage('hello')], signal: control.signal }))
  control.abort(new Error('合成取消'))
  await assert.rejects(running)
  assert.equal(resolved, false)
  assert.equal(fetched, false)
})

// 默认 fetch 必须在每次请求时读取 globalThis.fetch（issue #119）。宿主插件
// （billion-context 的压缩拦截器）可能在本适配器构造之后才安装全局 fetch 钩子；
// 构造时捕获函数引用会让该钩子看不到任何请求，长会话因此绕过压缩。
test('默认 fetch 晚绑定：构造后安装的全局拦截器必须看到请求（#119）', async () => {
  const original = globalThis.fetch
  const calls: string[] = []
  const stub = (tag: string) => (async () => {
    calls.push(tag)
    return new Response(settlementFrames('openai').join(''), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch
  const options = () => ({
    apiBase: DEFAULT_API_BASE,
    workingDir: '/tmp',
    modelsCachePath: '',
    protocol: 'openai' as const,
    requestTimeoutMs: 1000,
    streamIdleTimeoutMs: 1000,
  })
  try {
    globalThis.fetch = stub('构造时')
    // 不注入 fetchImpl：线上 apply() 也不注入，必须覆盖这条默认路径。
    const adapter = makeAdapter({ options })
    globalThis.fetch = stub('后装')
    const chunks = await collect(adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [userMessage('hi')],
    }))
    assert.deepEqual(calls, ['后装'])
    assert.deepEqual(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text), ['first', 'second'])
  } finally {
    globalThis.fetch = original
  }
})

// 注入的 fetchImpl 是测试/自定义接缝：晚绑定只改默认路径，不能改变显式注入的语义。
test('显式注入的 fetchImpl 优先于全局 fetch，且不受其后续替换影响', async () => {
  const original = globalThis.fetch
  const calls: string[] = []
  const stub = (tag: string) => (async () => {
    calls.push(tag)
    return new Response(settlementFrames('openai').join(''), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch
  const options = () => ({
    apiBase: DEFAULT_API_BASE,
    workingDir: '/tmp',
    modelsCachePath: '',
    protocol: 'openai' as const,
    requestTimeoutMs: 1000,
    streamIdleTimeoutMs: 1000,
  })
  try {
    globalThis.fetch = stub('全局')
    const adapter = makeAdapter({ options, fetchImpl: stub('注入') })
    globalThis.fetch = stub('替换后的全局')
    await collect(adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [userMessage('hi')],
    }))
    assert.deepEqual(calls, ['注入'])
  } finally {
    globalThis.fetch = original
  }
})

for (const protocol of ['cli', 'openai', 'messages'] as const) {
  const options = () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', modelsCachePath: '', protocol, requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 })
  const model = protocol === 'messages' ? 'claude-settlement' : 'settlement/model'
  test(`${protocol}：取消后不再交付同包缓冲正文，只保留取消前已解析用量`, async () => {
    const control = new AbortController()
    const reason = new Error('用户取消')
    const adapter = makeAdapter({ options, fetchImpl: fetchReturning(200, settlementFrames(protocol).join('')) })
    const seen: StreamChunk[] = []
    await assert.rejects(async () => {
      for await (const chunk of adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')], signal: control.signal })) {
        seen.push(chunk)
        if (chunk.type === 'text-delta') control.abort(reason)
      }
    }, (error: unknown) => error === reason)
    assert.deepEqual(seen.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text), ['first'])
    assert.equal(seen.some(chunk => chunk.type === 'finish' || chunk.type === 'tool-call-delta'), false)
    const usage = seen.filter(chunk => chunk.type === 'usage')
    assert.equal(usage.length, protocol === 'cli' ? 0 : 1)
    if (usage[0]?.type === 'usage') assert.equal(usage[0].usage.outputTokens, 1, '不能继续读取取消后的用量')
  })

  test(`${protocol}：交付最后用量时取消，不再发布成功结束`, async () => {
    const control = new AbortController()
    const reason = new Error('用量后取消')
    const adapter = makeAdapter({ options, fetchImpl: fetchReturning(200, settlementFrames(protocol).join('')) })
    const seen: StreamChunk[] = []
    await assert.rejects(async () => {
      for await (const chunk of adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')], signal: control.signal })) {
        seen.push(chunk)
        if (chunk.type === 'usage') control.abort(reason)
      }
    }, (error: unknown) => error === reason)
    assert.equal(seen.filter(chunk => chunk.type === 'usage').length, 1)
    assert.equal(seen.some(chunk => chunk.type === 'finish'), false)
  })

  test(`${protocol}：块结束处取消仍保留当前事件已经解析的用量`, async () => {
    const control = new AbortController()
    const reason = new Error('块结束时取消')
    const adapter = makeAdapter({ options, fetchImpl: fetchReturning(200, settlementFrames(protocol).join('')) })
    const seen: StreamChunk[] = []
    await assert.rejects(async () => {
      for await (const chunk of adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')], signal: control.signal })) {
        seen.push(chunk)
        if (chunk.type === 'block-end') control.abort(reason)
      }
    }, (error: unknown) => error === reason)
    const usage = seen.filter(chunk => chunk.type === 'usage')
    assert.equal(usage.length, 1)
    assert.equal(usage[0]?.type === 'usage' ? usage[0].usage.outputTokens : undefined, protocol === 'cli' ? 3 : 1)
    assert.equal(seen.some(chunk => chunk.type === 'finish'), false)
  })

  test(`${protocol}：最终标记后的同包非法内容不会创建新块`, async () => {
    const extra = protocol === 'cli' ? { type: 'text-delta', text: 'extra' }
      : protocol === 'openai' ? { choices: [{ delta: { content: 'extra' } }] }
        : { type: 'content_block_start', index: 1, content_block: { type: 'text', text: 'extra' } }
    const adapter = makeAdapter({ options, fetchImpl: fetchReturning(200, `${settlementFrames(protocol).join('')}data: ${JSON.stringify(extra)}\n\n`) })
    const chunks = await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
    assert.equal(chunks.filter(chunk => chunk.type === 'finish').length, 1)
    assert.equal(chunks.filter(chunk => chunk.type === 'block-start').length, chunks.filter(chunk => chunk.type === 'block-end').length)
    assert.equal(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'extra'), false)
  })

  test(`${protocol}：底层取消不完成也不阻塞成功响应的迭代结束`, async () => {
    let release!: () => void
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(settlementFrames(protocol).join(''))) },
      cancel() { cancelled = true; return new Promise<void>(resolve => { release = resolve }) },
    })
    const adapter = makeAdapter({ options, fetchImpl: (async () => new Response(body)) as typeof fetch })
    const iterator = adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] })[Symbol.asyncIterator]()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      while ((await iterator.next()).value?.type !== 'finish') { /* 读到公开成功结束。 */ }
      const result = await Promise.race([
        iterator.next().then(value => value.done),
        new Promise<'超时'>(resolve => { timer = setTimeout(() => resolve('超时'), 100) }),
      ])
      assert.equal(result, true)
      assert.equal(cancelled, true)
      assert.equal(body.locked, false)
    } finally {
      if (timer) clearTimeout(timer)
      release?.()
      await iterator.return?.()
    }
  })

  test(`${protocol}：消费者提前结束也释放读取锁并记录消费中断`, async () => {
    let cancelled = false
    const summaries: RequestTimingSummary[] = []
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(settlementFrames(protocol).join(''))) },
      cancel() { cancelled = true },
    })
    const adapter = makeAdapter({ options, fetchImpl: (async () => new Response(body)) as typeof fetch, onRequestTiming: summary => { summaries.push(summary) } })
    for await (const chunk of adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] })) {
      if (chunk.type === 'text-delta') break
    }
    assert.equal(cancelled, true)
    assert.equal(body.locked, false)
    assert.equal(summaries.length, 1)
    assert.equal(summaries[0]?.outcome, 'cancelled')
  })

  for (const consumerReturn of [false, true]) {
    test(`${protocol}：读取正在等待时${consumerReturn ? '结束迭代' : '调用者取消'}也能唤醒并清理`, async () => {
      let ready!: () => void
      const reading = new Promise<void>(resolve => { ready = resolve })
      let source!: ReadableStreamDefaultController<Uint8Array>
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller }, cancel() { cancelled = true } })
      const getReader = body.getReader.bind(body)
      Object.defineProperty(body, 'getReader', { value: () => { ready(); return getReader() } })
      const summaries: RequestTimingSummary[] = []
      const control = new AbortController()
      const reason = new Error('读取期间取消')
      const adapter = makeAdapter({ options, fetchImpl: (async () => new Response(body)) as typeof fetch, onRequestTiming: summary => { summaries.push(summary) } })
      const iterator = adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')], signal: control.signal })[Symbol.asyncIterator]()
      const pending = iterator.next().then(value => value, error => error)
      let timer: ReturnType<typeof setTimeout> | undefined
      let returning: Promise<IteratorResult<StreamChunk>> | undefined
      try {
        await reading
        if (consumerReturn) returning = iterator.return?.()
        else control.abort(reason)
        const result = await Promise.race([
          pending,
          new Promise<'超时'>(resolve => { timer = setTimeout(() => resolve('超时'), 100) }),
        ])
        assert.notEqual(result, '超时')
        if (consumerReturn) {
          assert.equal(result.done, true)
          assert.equal((await returning)?.done, true)
        } else assert.equal(result, reason)
        assert.equal(cancelled, true)
        assert.equal(body.locked, false)
        assert.equal(summaries[0]?.outcome, consumerReturn ? 'cancelled' : 'aborted')
      } finally {
        if (timer) clearTimeout(timer)
        try { source.close() } catch { /* 已取消的流已关闭。 */ }
        await pending
        await returning
        await iterator.return?.()
      }
    })
  }
}

for (const failure of ['error', 'timeout', 'cancel'] as const) {
  test(`OpenAI：结束原因后的尾部${failure}仍失败并只交付已解析用量一次`, async () => {
    const control = new AbortController()
    const reason = new Error('尾部取消')
    let reads = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads++ === 0) controller.enqueue(new TextEncoder().encode(settlementFrames('openai').slice(0, 4).join('')))
        else if (failure === 'error') controller.error(new Error('尾部连接中断'))
      },
    })
    const adapter = makeAdapter({
      options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', modelsCachePath: '', protocol: 'openai', requestTimeoutMs: 1000, streamIdleTimeoutMs: 20 }),
      fetchImpl: (async () => new Response(body)) as typeof fetch,
    })
    const seen: StreamChunk[] = []
    await assert.rejects(async () => {
      for await (const chunk of adapter.stream({ provider: 'commandcode', model: 'tail/model', messages: [userMessage('hi')], signal: control.signal })) {
        seen.push(chunk)
        if (failure === 'cancel' && chunk.type === 'block-end') control.abort(reason)
      }
    }, (error: unknown) => failure === 'cancel' ? error === reason : (error as LlmError).code === (failure === 'error' ? 'TRANSPORT' : 'TIMEOUT'))
    assert.equal(seen.some(chunk => chunk.type === 'finish'), false)
    assert.equal(seen.filter(chunk => chunk.type === 'usage').length, 1)
    assert.equal(body.locked, false)
  })
}

test('同一个适配器的并发响应不共享取消、块索引或用量', async () => {
  const control = new AbortController()
  const reason = new Error('只取消第一条')
  const adapter = makeAdapter({
    fetchImpl: (async (_url, init) => {
      const model = (JSON.parse(String(init?.body)) as { params: { model: string } }).params.model
      return new Response(`data: ${JSON.stringify({ type: 'text-delta', text: model })}\n\ndata: ${JSON.stringify({ type: 'finish', finishReason: 'stop', totalUsage: { outputTokens: model === 'first' ? 1 : 2 } })}\n\n`)
    }) as typeof fetch,
  })
  const [, second] = await Promise.all([
    assert.rejects(async () => {
      for await (const chunk of adapter.stream({ provider: 'commandcode', model: 'first', messages: [userMessage('hi')], signal: control.signal })) {
        if (chunk.type === 'text-delta') control.abort(reason)
      }
    }, (error: unknown) => error === reason),
    collect(adapter.stream({ provider: 'commandcode', model: 'second', messages: [userMessage('hi')] })),
  ])
  assert.deepEqual(second.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text), ['second'])
  assert.equal(second.find(chunk => chunk.type === 'block-start')?.index, 0)
  const usage = second.find(chunk => chunk.type === 'usage')
  assert.equal(usage?.type === 'usage' ? usage.usage.outputTokens : undefined, 2)
  assert.equal(second.filter(chunk => chunk.type === 'finish').length, 1)
})

/** 每次 read 仅提供一个网络包，避免同包尾部事件掩盖提前停止读取的缺陷。 */
function packetResponse(parts: string[]): Response {
  let index = 0
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      const part = parts[index++]
      if (part === undefined) controller.close()
      else controller.enqueue(new TextEncoder().encode(part))
    },
  }))
}

test('OpenAI 独立尾部用量包在结束原因之后仍被读取', async () => {
  const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
  const adapter = makeAdapter({
    options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', protocol: 'openai', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    fetchImpl: (async () => packetResponse([
      sse({ choices: [{ delta: { content: 'ok' } }] }),
      sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sse({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 90 } } }),
      'data: [DONE]\n\n',
    ])) as typeof fetch,
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] }))
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'usage'), [
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 90 } },
  ])
  assert.equal(chunks.filter((chunk) => chunk.type === 'finish').length, 1)
  assert.equal(chunks.at(-1)?.type, 'finish')
})

test('OpenAI 占位 choice 尾部用量在成功结束前交付（问题 #124）', async () => {
  const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
  const adapter = makeAdapter({
    options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', protocol: 'openai', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    fetchImpl: (async () => packetResponse([
      sse({ choices: [{ delta: { content: 'hi' } }] }),
      sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sse({ choices: [{ finish_reason: null, index: 0, delta: {} }], usage: {
        completion_tokens: 37, prompt_tokens: 32, total_tokens: 69,
        completion_tokens_details: { reasoning_tokens: 25, text_tokens: 12 },
        prompt_tokens_details: { cached_tokens: 0 },
      } }),
      'data: [DONE]\n\n',
    ])) as typeof fetch,
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('say hi')] }))
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'usage' || chunk.type === 'finish'), [
    { type: 'usage', usage: { inputTokens: 32, outputTokens: 37, cacheReadTokens: 0, reasoningTokens: 25, totalTokens: 69 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
})

test('OpenAI 省略结束原因的尾部用量保留缓存读数，后续 null 不覆盖（问题 #124）', async () => {
  const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
  const adapter = makeAdapter({
    options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', protocol: 'openai', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    fetchImpl: (async () => packetResponse([
      sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
      sse({ choices: [{ index: 0, delta: {} }], usage: {
        prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 90 },
      } }),
      sse({ choices: [{ delta: {}, finish_reason: null }], usage: null }),
    ])) as typeof fetch,
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] }))
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'usage' || chunk.type === 'finish'), [
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 90 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
})

test('OpenAI 多帧累计用量只交付最后一份，且不丢正文（问题 #124）', async () => {
  const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
  const adapter = makeAdapter({
    options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', protocol: 'openai', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    fetchImpl: (async () => packetResponse([
      sse({ choices: [{ delta: { content: 'o' }, finish_reason: null }], usage: { prompt_tokens: 100, completion_tokens: 1 } }),
      sse({ choices: [{ delta: { content: 'k' } }], usage: { prompt_tokens: 100, completion_tokens: 2 } }),
      sse({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 3 } }),
      sse({ choices: [{ delta: {}, finish_reason: null }], usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_tokens_details: { cached_tokens: 90 } } }),
      'data: [DONE]\n\n',
    ])) as typeof fetch,
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] }))
  assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), 'ok')
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'usage' || chunk.type === 'finish'), [
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 90, totalTokens: 105 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
})

test('冷生成从同网关磁盘目录计算预算，切换网关不沿用旧目录且不额外联网', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const directory = mkdtempSync(join(tmpdir(), 'commandcode-cold-budget-'))
  const cache = join(directory, 'models.json')
  // `readModelsCache()` derives `maxTokens` from `contextWindow`, not from the
  // file's own `maxTokens` field (see its normalization comment) — so a
  // `contextWindow` below every fallback ceiling (DEFAULT_GENERATE_MAX_TOKENS
  // and the model-output-limit default are both 131072) is the only way to tell
  // "the disk cache was actually read" apart from "the request used the default".
  writeFileSync(cache, JSON.stringify({ version: 3, apiBase: DEFAULT_API_BASE, models: [
    { id: 'review/cached-model', name: 'Cached', contextWindow: 40000, maxTokens: 40000, supportedEndpoints: ['/chat/completions'] },
  ] }))
  let apiBase = DEFAULT_API_BASE
  const sent: number[] = []
  const endpoints: string[] = []
  const adapter = makeAdapter({
    options: () => ({ apiBase, workingDir: '/tmp', protocol: 'openai', modelsCachePath: cache, requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      endpoints.push(String(input))
      sent.push(JSON.parse(String(init?.body)).max_tokens as number)
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    }) as typeof fetch,
  })
  const request = { provider: 'commandcode', model: 'review/cached-model', messages: [userMessage('a'.repeat(700_000))] }
  try {
    await Promise.all([collect(adapter.stream(request)), collect(adapter.stream(request))])
    assert.equal(sent[0], 40000, '并发冷请求应共用同一次磁盘目录读取得到的模型上限')
    assert.equal(sent[0], sent[1])
    apiBase = 'https://other.example'
    await collect(adapter.stream(request))
    assert.equal(sent[2], 131072, '不同网关不能使用旧目录里的模型上限')
    assert.equal(endpoints.length, 3)
    assert.ok(endpoints.every((endpoint) => endpoint.endsWith('/provider/v1/chat/completions')))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('Messages 多次部分用量增量保留输入缓存并等待消息终止', async () => {
  const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`
  const adapter = makeAdapter({
    options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', protocol: 'messages', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    fetchImpl: (async () => packetResponse([
      sse({ type: 'message_start', message: { usage: { input_tokens: 100, output_tokens: 0, cache_read_input_tokens: 900, cache_creation_input_tokens: 120 } } }),
      sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }),
      sse({ type: 'content_block_stop', index: 0 }),
      sse({ type: 'message_delta', delta: {}, usage: { output_tokens: 2 } }),
      sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } }),
      sse({ type: 'message_stop' }),
    ])) as typeof fetch,
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-sonnet-5-5', messages: [userMessage('hi')] }))
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'usage'), [
    { type: 'usage', usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 900, cacheWriteTokens: 120 } },
  ])
  assert.equal(chunks.filter((chunk) => chunk.type === 'finish').length, 1)
})

for (const protocol of ['cli', 'openai', 'messages'] as const) {
  test(`${protocol} 错误正文挂起时仍按原 HTTP 状态失败并清理`, async () => {
    let cancelled = false
    const adapter = makeAdapter({
      options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', protocol, modelsCachePath: '', requestTimeoutMs: 20, streamIdleTimeoutMs: 1000 }),
      fetchImpl: (async () => new Response(new ReadableStream<Uint8Array>({
        cancel() { cancelled = true },
      }), { status: 500 })) as typeof fetch,
    })
    await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] })),
      (error: unknown) => (error as { code?: string }).code === 'SERVER')
    assert.equal(cancelled, true)
  })
}

test('错误正文读取有字节上限，持续数据不会无限积累', async () => {
  let pulls = 0
  let cancelled = false
  const adapter = makeAdapter({
    options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', protocol: 'openai', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    fetchImpl: (async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { pulls += 1; controller.enqueue(new Uint8Array(8192).fill(120)) },
      cancel() { cancelled = true },
    }), { status: 500 })) as typeof fetch,
  })
  await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')] })))
  assert.ok(pulls <= 10)
  assert.equal(cancelled, true)
})

test('错误正文读取期间取消传播调用者原因', async () => {
  const abort = new AbortController()
  let beginRead: () => void = () => undefined
  const reading = new Promise<void>((resolve) => { beginRead = resolve })
  const adapter = makeAdapter({
    options: () => ({ apiBase: DEFAULT_API_BASE, workingDir: '/tmp', protocol: 'openai', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000 }),
    fetchImpl: (async () => new Response(new ReadableStream<Uint8Array>({ pull() { beginRead() } }), { status: 500 })) as typeof fetch,
  })
  const result = collect(adapter.stream({ provider: 'commandcode', model: 'review/model', messages: [userMessage('hi')], signal: abort.signal }))
  await reading
  const reason = new Error('测试取消')
  abort.abort(reason)
  await assert.rejects(result, (error: unknown) => error === reason)
})

// ---------------------------------------------------------------------------
// Message conversion (via stream() request capture)
// ---------------------------------------------------------------------------

for (const protocol of ['cli', 'openai'] as const) {
  test(`${protocol} replays DSH 0.1.7 tool calls and results into the next request`, async () => {
    const history = [
      userMessage('inspect the repository'),
      ...parallelTurn(
        ['call-status', 'call-diff'],
        [{ text: 'working tree clean' }, { text: 'diff unavailable', isError: true }],
        { assistantText: 'Let me inspect the changes.' },
      ),
    ]
    const messages = await captureWire(protocol, history, {})
    assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool'])
    assert.deepEqual(wireCallIds(messages[1]!), ['call-status', 'call-diff'])
    assert.equal(wireAnswers(messages[2]!), 'call-status')
    assert.equal(wireAnswers(messages[3]!), 'call-diff')
    assert.match(JSON.stringify(messages[2]), /working tree clean/)
    assert.match(JSON.stringify(messages[3]), /diff unavailable/)
    if (protocol === 'cli') assert.match(JSON.stringify(messages[3]), /error-text/)
    assertToolGroupsAnswered(messages, protocol)
  })

  test(`${protocol} preserves aliased ids and carries a tool result's images`, async () => {
    const ref = imageRef()
    const longId = 'long-call-'.repeat(12)
    const history = [
      userMessage('inspect images'),
      ...parallelTurn([longId, 'call-plain'], [{ images: [ref, ref] }, { text: 'plain output' }]),
      userMessage('continue'),
    ]
    const messages = await captureWire(protocol, history, { [ref.attachmentId]: pngBytes })
    assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'user', 'user'])
    const [alias] = wireCallIds(messages[1]!)
    assert.ok(alias && alias.length <= 64)
    assert.equal(wireAnswers(messages[2]!), alias)
    assert.equal(wireAnswers(messages[3]!), 'call-plain')
    assert.match(JSON.stringify(messages[2]), /image returned/)
    assert.match(JSON.stringify(messages[4]), new RegExp(`Attached image\\(s\\) from tool result \\(${alias}\\)`))
    // The same attachment twice in one result is paid for once.
    assert.equal(JSON.stringify(messages[4]).split(Buffer.from(pngBytes).toString('base64')).length - 1, 1)
    assertToolGroupsAnswered(messages, protocol)
  })

  test(`${protocol} keeps earlier image-bearing messages identical when another image is appended`, async () => {
    const firstRef = { ...imageRef(), attachmentId: AttachmentId('sha256:first-image') }
    const secondRef = { ...imageRef(), attachmentId: AttachmentId('sha256:second-image') }
    const images = { [firstRef.attachmentId]: pngBytes, [secondRef.attachmentId]: Uint8Array.from([...pngBytes, 1]) }
    const history = [userMessage('inspect screenshots'), ...parallelTurn(['call-first'], [{ images: [firstRef] }])]
    const before = await captureWire(protocol, history, images)
    const after = await captureWire(protocol, [
      ...history,
      ...parallelTurn(['call-second'], [{ images: [secondRef] }]),
    ], images)
    assert.deepEqual(after.slice(0, before.length), before)
    assert.equal(after.length, before.length + 3) // assistant call, tool result, image carrier
    assertToolGroupsAnswered(after, protocol)
  })
}
