import { test } from 'node:test'
import { makeAdapter, fetchReturning, collect, userMessage, messageId, toolMessage } from './adapter-fixtures.ts'
import assert from 'node:assert/strict'
import { DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS } from '../src/adapter.ts'
import { ToolCallId, type Message } from '@deepseek-ai/dsh-llm'

// ---------------------------------------------------------------------------
// Stream parsing: SSE-ish JSONL -> StreamChunk
// ---------------------------------------------------------------------------

test('stream() emits text blocks, usage, then finish', async () => {
  const events = [
    { type: 'text-delta', text: 'Hel' },
    { type: 'text-delta', text: 'lo' },
    { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 10, outputTokens: 5, inputTokenDetails: { cacheReadTokens: 2, cacheWriteTokens: 0, noCacheTokens: 8 } } },
  ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')

  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, events) })
  const chunks = await collect(adapter.stream({
    provider: 'commandcode',
    model: 'm',
    messages: [userMessage('hi')],
  }))

  const types = chunks.map((c) => c.type)
  assert.deepEqual(types, ['block-start', 'text-delta', 'text-delta', 'block-end', 'usage', 'finish'])
  const text = chunks.filter((c) => c.type === 'text-delta').map((c) => (c as { text: string }).text).join('')
  assert.equal(text, 'Hello')
  const usage = chunks.find((c) => c.type === 'usage') as { usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number } }
  // Harness counts are disjoint: uncached input only.
  assert.equal(usage.usage.inputTokens, 8)
  assert.equal(usage.usage.outputTokens, 5)
  assert.equal(usage.usage.cacheReadTokens, 2)
  const finish = chunks.find((c) => c.type === 'finish') as { reason: { kind: string } }
  assert.equal(finish.reason.kind, 'stop')
})

test('stream() uses the CLI cache-write event only when finish reports zero', async () => {
  const run = async (events: object[]) => {
    const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
    const adapter = makeAdapter({ fetchImpl: fetchReturning(200, body) })
    return collect(adapter.stream({
      provider: 'commandcode',
      model: 'm',
      messages: [userMessage('hi')],
    }))
  }

  const fallback = await run([
    { type: 'text-delta', text: 'ok' },
    { type: 'cache-write-tokens', cacheWriteTokens: 7 },
    {
      type: 'finish',
      finishReason: 'stop',
      totalUsage: {
        inputTokens: 10,
        outputTokens: 5,
        inputTokenDetails: { cacheReadTokens: 2, cacheWriteTokens: 0, noCacheTokens: 8 },
      },
    },
  ])
  assert.equal((fallback.find((c) => c.type === 'usage') as { usage: { cacheWriteTokens: number } }).usage.cacheWriteTokens, 7)

  const reported = await run([
    { type: 'text-delta', text: 'ok' },
    { type: 'cache-write-tokens', cacheWriteTokens: 7 },
    {
      type: 'finish',
      finishReason: 'stop',
      totalUsage: {
        inputTokens: 10,
        outputTokens: 5,
        inputTokenDetails: { cacheReadTokens: 2, cacheWriteTokens: 4 },
      },
    },
  ])
  assert.equal((reported.find((c) => c.type === 'usage') as { usage: { cacheWriteTokens: number } }).usage.cacheWriteTokens, 4)
})

test('stream() accepts a standalone cache-write event and ignores invalid readings', async () => {
  const run = async (cacheWriteTokens: number) => {
    const body = [
      { type: 'text-delta', text: 'ok' },
      { type: 'cache-write-tokens', cacheWriteTokens },
      { type: 'finish', finishReason: 'stop' },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
    const adapter = makeAdapter({ fetchImpl: fetchReturning(200, body) })
    return collect(adapter.stream({
      provider: 'commandcode',
      model: 'm',
      messages: [userMessage('hi')],
    }))
  }

  const captured = await run(5)
  assert.deepEqual(captured.find((c) => c.type === 'usage'), {
    type: 'usage',
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 5 },
  })
  assert.equal((await run(-1)).some((c) => c.type === 'usage'), false)
})

test('stream() separates reasoning blocks from text', async () => {
  const events = [
    { type: 'reasoning-start' },
    { type: 'reasoning-delta', text: 'think' },
    { type: 'reasoning-end' },
    { type: 'text-delta', text: 'Answer' },
    { type: 'finish', finishReason: 'stop' },
  ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')

  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, events) })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  const reasoningBlocks = chunks.filter((c) => c.type === 'block-start' && (c as { blockType: string }).blockType === 'reasoning')
  assert.equal(reasoningBlocks.length, 1)
  const textBlocks = chunks.filter((c) => c.type === 'block-start' && (c as { blockType: string }).blockType === 'text')
  assert.equal(textBlocks.length, 1)
})

test('stream() emits a tool-call block atomically', async () => {
  const events = [
    { type: 'tool-call', toolCallId: 'tc-1', toolName: 'bash', input: { command: 'ls' } },
    { type: 'finish', finishReason: 'tool-calls' },
  ].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')

  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, events) })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  const finish = chunks.find((c) => c.type === 'finish') as { reason: { kind: string } }
  assert.equal(finish.reason.kind, 'tool-calls')
  const call = chunks.find((c) => c.type === 'block-end' && (c as { block: { type: string } }).block.type === 'tool-call') as {
    block: { id: string; name: string; arguments: string }
  }
  assert.equal(call.block.id, 'tc-1')
  assert.equal(call.block.name, 'bash')
  assert.equal(JSON.parse(call.block.arguments).command, 'ls')
})

test('stream() maps max-tokens finish reason', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, 'data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"length"}\n\n') })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  const finish = chunks.find((c) => c.type === 'finish') as { reason: { kind: string } }
  assert.equal(finish.reason.kind, 'max-tokens')
})

// ---------------------------------------------------------------------------
// OpenAI Chat Completions protocol
// ---------------------------------------------------------------------------

test('openai protocol sends flat body and replays reasoning_content in history', async () => {
  let capturedUrl: string | undefined
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input)
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl,
  })
  const callId = ToolCallId('call-1')
  const messages: Message[] = [
    userMessage('weather?'),
    { id: messageId(),
      role: 'assistant',
      content: [
        { type: 'text', text: 'I will look it up.' },
        { type: 'reasoning', text: 'I need the weather tool.' },
        { type: 'tool-call', id: callId, name: 'get_weather', arguments: '{}' },
      ],
      source: { kind: 'model', provider: 'commandcode', model: 'm' },
    },
    toolMessage(callId, [{ type: 'text', text: 'sunny' }], false),
  ]
  await collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4-flash', messages }))

  assert.equal(capturedUrl, 'https://api.commandcode.ai/provider/v1/chat/completions')
  assert.ok(capturedBody)
  assert.equal(capturedBody.model, 'deepseek/deepseek-v4-flash')
  const wireMessages = capturedBody.messages as Record<string, unknown>[]
  const assistant = wireMessages.find((m) => m.role === 'assistant')!
  assert.equal(assistant.reasoning_content, 'I need the weather tool.')
  assert.equal(assistant.content, 'I will look it up.')
  const toolCalls = assistant.tool_calls as { id: string; type: string; function: { name: string; arguments: string } }[]
  assert.equal(toolCalls.length, 1)
  assert.equal(toolCalls[0]!.id, callId)
  assert.equal(toolCalls[0]!.function.name, 'get_weather')
  assert.equal(toolCalls[0]!.function.arguments, '{}')
  const tool = wireMessages.find((m) => m.role === 'tool') as { tool_call_id: string; content: string }
  assert.equal(tool.tool_call_id, callId)
  assert.equal(tool.content, 'sunny')
})

// ---------------------------------------------------------------------------
// Issue #122: a reasoning-only assistant turn must not reach the wire as
// `content: null` with no tool calls.
//
// Measured 2026-11-11 against `/provider/v1/chat/completions` with
// `deepseek/deepseek-v4.1-flash`, one request per shape: `content: null` plus a
// `reasoning_content` is refused with HTTP 400 `Invalid assistant message:
// content or tool_calls must be set`; `content: ''` with the same reasoning
// answers 200; an absent `content` key also answers 400. A turn that produced
// only reasoning (a thinking-only stop, or an empty answer) is therefore the
// shape that broke every later turn of a GOAT session — the request, not the
// turn, is rejected, so the conversation died permanently once such a turn was
// in its history. `/v1/generate` carries reasoning as a content PART with no
// null/empty distinction (also measured 200), which is why the same session
// worked on the CLI path and on other providers.
// ---------------------------------------------------------------------------

/** Capture the OpenAI-protocol request body one `stream()` call puts on the wire. */
async function captureOpenAiBody(messages: Message[], model: string): Promise<Record<string, unknown>> {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl,
  })
  await collect(adapter.stream({ provider: 'commandcode', model, messages }))
  assert.ok(capturedBody, 'the request body must have been captured')
  return capturedBody
}

test('#144: openai transport fills reasoning_content for a thinking model', async () => {
  const body = await captureOpenAiBody([
    userMessage('hi'),
    {
      id: messageId(),
      role: 'assistant',
      content: [{ type: 'text', text: 'answered before the model switch' }],
      source: { kind: 'model', provider: 'commandcode', model: 'moonshotai/Kimi-K2.5' },
    },
    userMessage('go on'),
  ], 'deepseek/deepseek-v4.1-flash')

  const wireMessages = body.messages as Record<string, unknown>[]
  const assistant = wireMessages.find((m) => m.role === 'assistant')!
  const reasoning = assistant.reasoning_content
  assert.equal(typeof reasoning, 'string')
  assert.notEqual(reasoning, '')
  // The real text still travels in `content`; the placeholder only satisfies
  // the field the thinking model refuses to do without.
  assert.equal(assistant.content, 'answered before the model switch')
})

test('#144: openai transport leaves a non-thinking model without the field', async () => {
  const body = await captureOpenAiBody([
    userMessage('hi'),
    {
      id: messageId(),
      role: 'assistant',
      content: [{ type: 'text', text: 'plain answer' }],
      source: { kind: 'model', provider: 'commandcode', model: 'm' },
    },
    userMessage('go on'),
  ], 'moonshotai/Kimi-K2.5')

  const wireMessages = body.messages as Record<string, unknown>[]
  const assistant = wireMessages.find((m) => m.role === 'assistant')!
  assert.equal(assistant.reasoning_content, undefined)
  assert.equal(assistant.content, 'plain answer')
})

test('#122: a reasoning-only assistant turn replays as content "" — never null', async () => {
  const body = await captureOpenAiBody([
    userMessage('hi'),
    {
      id: messageId(),
      role: 'assistant',
      content: [{ type: 'reasoning', text: 'just thinking, no answer text' }],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' },
    },
    userMessage('and again'),
  ], 'deepseek/deepseek-v4.1-flash')

  const wireMessages = body.messages as Record<string, unknown>[]
  const assistant = wireMessages.find((m) => m.role === 'assistant')!
  // The reasoning is still replayed on its own field...
  assert.equal(assistant.reasoning_content, 'just thinking, no answer text')
  // ...and the content is the empty STRING the endpoint accepts, not null.
  assert.equal(assistant.content, '')
  assert.notEqual(assistant.content, null)
  assert.equal(assistant.tool_calls, undefined)
})

test('#122: a tool-call assistant turn keeps content null (that shape is accepted)', async () => {
  const callId = ToolCallId('call-null')
  const body = await captureOpenAiBody([
    userMessage('weather?'),
    {
      id: messageId(),
      role: 'assistant',
      content: [{ type: 'reasoning', text: 'call the tool' }, { type: 'tool-call', id: callId, name: 'get_weather', arguments: '{}' }],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' },
    },
    toolMessage(callId, [{ type: 'text', text: 'sunny' }]),
  ], 'deepseek/deepseek-v4.1-flash')

  const assistant = (body.messages as Record<string, unknown>[]).find((m) => m.role === 'assistant')!
  // `content: null` beside `tool_calls` is the documented OpenAI shape and was
  // measured 200 — it must NOT be rewritten to ''.
  assert.equal(assistant.content, null)
  assert.ok(Array.isArray(assistant.tool_calls) && (assistant.tool_calls as unknown[]).length === 1)
})

test('#122: every textless, tool-less assistant turn on the wire carries "" (no stragglers)', async () => {
  // A session with several reasoning-only turns interleaved with normal ones —
  // the shape a real long tool loop produces. No assistant message may leave the
  // adapter with `content: null` unless it also carries tool_calls.
  const callId = ToolCallId('call-x')
  const body = await captureOpenAiBody([
    userMessage('start'),
    { id: messageId(), role: 'assistant', content: [{ type: 'reasoning', text: 'r1' }],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' } },
    userMessage('go'),
    { id: messageId(), role: 'assistant', content: [{ type: 'text', text: 'here' }, { type: 'reasoning', text: 'r2' }],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' } },
    userMessage('tool time'),
    { id: messageId(), role: 'assistant', content: [{ type: 'reasoning', text: 'r3' }, { type: 'tool-call', id: callId, name: 'get_weather', arguments: '{}' }],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' } },
    toolMessage(callId, [{ type: 'text', text: 'sunny' }]),
    userMessage('done?'),
    { id: messageId(), role: 'assistant', content: [{ type: 'reasoning', text: 'r4' }],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' } },
    userMessage('yes'),
  ], 'deepseek/deepseek-v4.1-flash')

  const assistants = (body.messages as Record<string, unknown>[]).filter((m) => m.role === 'assistant')
  assert.equal(assistants.length, 4)
  for (const message of assistants) {
    const hasCalls = Array.isArray(message.tool_calls) && (message.tool_calls as unknown[]).length > 0
    // The invariant: `content: null` is legal ONLY beside tool_calls. Everything
    // else must carry a string ('' for a reasoning-only turn, the text otherwise).
    if (hasCalls) continue
    assert.notEqual(message.content, null, 'a tool-less assistant turn must never carry content:null')
    assert.equal(typeof message.content, 'string')
  }
  // The text-bearing turn keeps its text; the reasoning-only ones carry ''.
  const contents = assistants.map((m) => m.content)
  assert.deepEqual(contents, ['', 'here', null, ''])
})

test('#122: an ORPHANED tool call must not degrade into content:null', async () => {
  // The production path that actually produced the 400. `pairedToolCalls()`
  // drops a tool call with no answering tool result — what compaction, tool
  // result pruning, an interrupted turn or a cross-provider switch leaves
  // behind. The turn then has no tool_calls on the wire, so a reasoning-only
  // body collapsed to `content: null` and the endpoint refused EVERY later turn
  // of that session with `content or tool_calls must be set`.
  //
  // Measured 2026-11-11 against the live endpoint through this very adapter:
  // before the fix the request answered HTTP 400 with that upstream sentence;
  // after it, `content: ''` and the same history streams normally. This case
  // pins the degradation path rather than only the hand-built shape.
  const orphanId = ToolCallId('call-orphan')
  const body = await captureOpenAiBody([
    userMessage('read the file'),
    {
      id: messageId(),
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'I should read that file.' },
        { type: 'tool-call', id: orphanId, name: 'read_file', arguments: '{"path":"/tmp/x"}' },
      ],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' },
    },
    // Deliberately NO tool message answering orphanId.
    userMessage('are you there?'),
  ], 'deepseek/deepseek-v4.1-flash')

  const assistant = (body.messages as Record<string, unknown>[]).find((m) => m.role === 'assistant')!
  // The unpaired call is dropped (existing policy)...
  assert.equal(assistant.tool_calls, undefined)
  // ...so the turn stands alone, and must carry the empty STRING, not null.
  assert.equal(assistant.content, '')
  assert.equal(assistant.reasoning_content, 'I should read that file.')
})

test('openai protocol remaps overlong cross-provider tool-call ids', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl,
  })
  const longId = ToolCallId(`opencode-${'y'.repeat(80)}`)
  assert.ok(longId.length > 64)
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4-flash',
    messages: [
      userMessage('weather?'),
      { id: messageId(),
        role: 'assistant',
        content: [{ type: 'tool-call', id: longId, name: 'get_weather', arguments: '{}' }],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(longId, [{ type: 'text', text: 'sunny' }], false),
    ],
  }))

  const wireMessages = capturedBody!.messages as Record<string, unknown>[]
  const assistant = wireMessages.find((m) => m.role === 'assistant')!
  const toolCalls = assistant.tool_calls as { id: string }[]
  assert.equal(toolCalls.length, 1)
  assert.equal(toolCalls[0]!.id, 'cc-1')
  const tool = wireMessages.find((m) => m.role === 'tool') as { tool_call_id: string }
  assert.equal(tool.tool_call_id, 'cc-1')
})

test('openai protocol parses reasoning + content SSE into separate blocks', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"reasoning":"think"}}]}',
    'data: {"choices":[{"delta":{"content":"Answer"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"prompt_tokens_details":{"cached_tokens":2},"completion_tokens_details":{"reasoning_tokens":3}}}',
    'data: [DONE]',
    '',
  ].join('\n')
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: fetchReturning(200, sse, { 'content-type': 'text/event-stream' }),
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  const reasoningBlocks = chunks.filter((c) => c.type === 'block-start' && (c as { blockType: string }).blockType === 'reasoning')
  const textBlocks = chunks.filter((c) => c.type === 'block-start' && (c as { blockType: string }).blockType === 'text')
  assert.equal(reasoningBlocks.length, 1)
  assert.equal(textBlocks.length, 1)
  const reasoning = chunks.find((c) => c.type === 'reasoning-delta') as { text: string }
  assert.equal(reasoning.text, 'think')
  const text = chunks.find((c) => c.type === 'text-delta') as { text: string }
  assert.equal(text.text, 'Answer')
  const usage = chunks.find((c) => c.type === 'usage') as { usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; reasoningTokens?: number } }
  assert.equal(usage.usage.inputTokens, 8)
  assert.equal(usage.usage.outputTokens, 5)
  assert.equal(usage.usage.cacheReadTokens, 2)
  assert.equal(usage.usage.reasoningTokens, 3)
  const finish = chunks.find((c) => c.type === 'finish') as { reason: { kind: string } }
  assert.equal(finish.reason.kind, 'stop')
})

test('openai protocol reads thinking from reasoning_details when no scalar field is present', async () => {
  // DeepSeek answers with the scalar `reasoning` AND an OpenRouter-shaped
  // `reasoning_details` array; GLM/Qwen/Kimi answer with `reasoning_content`.
  // This pins the third branch: an array-only delta (the shape the gateway
  // would leave if it stopped sending the scalar) still yields a block, for BOTH
  // array vocabularies.
  const sse = [
    'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"think ","format":"unknown","index":0}]}}]}',
    'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"more","format":"unknown","index":0}]}}]}',
    // An encrypted sibling carries neither member and must contribute nothing;
    // the summary sibling beside it is real text and must be read.
    'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.encrypted","data":"c2ln"},{"type":"reasoning.summary","summary":"short"}]}}]}',
    'data: {"choices":[{"delta":{"content":"391"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: [DONE]',
    '',
  ].join('\n')
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: fetchReturning(200, sse, { 'content-type': 'text/event-stream' }),
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('hi')] }))

  const reasoningDeltas = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => (c as { text: string }).text)
  assert.deepEqual(reasoningDeltas, ['think ', 'more', 'short'])
  const reasoningBlocks = chunks.filter((c) => c.type === 'block-start' && (c as { blockType: string }).blockType === 'reasoning')
  assert.equal(reasoningBlocks.length, 1)
  const text = chunks.find((c) => c.type === 'text-delta') as { text: string }
  assert.equal(text.text, '391')
  // The reasoning block must close before the text block opens.
  const order = chunks.map((c) => c.type).filter((t) => t === 'block-start' || t === 'block-end')
  assert.deepEqual(order, ['block-start', 'block-end', 'block-start', 'block-end'])
})

test('the OpenAI family reasoning.summary carrier is read, and an empty text never shadows it', async () => {
  // Measured live 2026-09-18 on gpt-5.6-luna: the GPT family's thinking arrives in
  // `reasoning_details` as
  //   { type: 'reasoning.summary', summary: '…', format: 'openai-responses-v1' }
  // with `text` absent (or an empty placeholder), so a guard reading `text` alone
  // would carry nothing the moment the scalar stopped.
  const sse = [
    // The captured gateway shape: summary only.
    'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.summary","summary":"**Providing a number**","id":"rs_05d4","format":"openai-responses-v1","index":0}]}}]}',
    // An EMPTY `text` placeholder beside a populated `summary`: the fallback
    // must test for non-empty, not merely for the member's presence.
    'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.summary","text":"","summary":" visible","format":"openai-responses-v1","index":0}]}}]}',
    // Both members present: `text` wins, and the summary is NOT added again.
    'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.summary","text":" exact","summary":" exact","format":"openai-responses-v1","index":0}]}}]}',
    'data: {"choices":[{"delta":{"content":"391"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: [DONE]',
    '',
  ].join('\n')
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: fetchReturning(200, sse, { 'content-type': 'text/event-stream' }),
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'gpt-5.6-luna', messages: [userMessage('hi')] }))

  const reasoningDeltas = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => (c as { text: string }).text)
  assert.deepEqual(reasoningDeltas, ['**Providing a number**', ' visible', ' exact'])
})

test('a scalar reasoning field beside reasoning_details is not counted twice', async () => {
  // The live gateway sends the SAME summary text in `delta.reasoning` and in
  // `delta.reasoning_details[0].summary` (6/6 rounds, gpt-5.6-luna). The `??`
  // chain takes the scalar first, so the array must not append a duplicate.
  const sse = [
    'data: {"choices":[{"delta":{"reasoning":"same text","reasoning_details":[{"type":"reasoning.summary","summary":"same text","format":"openai-responses-v1","index":0}]}}]}',
    'data: {"choices":[{"delta":{"content":"ok"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: [DONE]',
    '',
  ].join('\n')
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: fetchReturning(200, sse, { 'content-type': 'text/event-stream' }),
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'gpt-5.6-luna', messages: [userMessage('hi')] }))

  const reasoningDeltas = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => (c as { text: string }).text)
  assert.deepEqual(reasoningDeltas, ['same text'])
})

test('an EMPTY scalar thinking field does not hide a populated reasoning_details array', async () => {
  // The array layer already treats an empty `text` as "no text here" (pinned above);
  // the scalar layer has to agree, because both spellings describe the same
  // thinking. `??` cannot express that on its own — an empty string is not
  // nullish — and `reasoning: ''` beside a populated array used to drop that
  // chunk's thinking, and with it the tool-loop continuity issue #34 depends on.
  const sse = [
    'data: {"choices":[{"delta":{"reasoning":"","reasoning_details":[{"type":"reasoning.summary","summary":"real thinking","format":"openai-responses-v1","index":0}]}}]}',
    'data: {"choices":[{"delta":{"reasoning_content":"","reasoning_details":[{"type":"reasoning.text","text":" more","index":0}]}}]}',
    'data: {"choices":[{"delta":{"content":"ok"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: [DONE]',
    '',
  ].join('\n')
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: fetchReturning(200, sse, { 'content-type': 'text/event-stream' }),
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'gpt-5.6-luna', messages: [userMessage('hi')] }))

  const reasoningDeltas = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => (c as { text: string }).text)
  assert.deepEqual(reasoningDeltas, ['real thinking', ' more'])
})

test('openai protocol assembles streamed tool-call fragments', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"bash","arguments":""}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"command\\":"}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"ls\\"}"}}]}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    'data: [DONE]',
    '',
  ].join('\n')
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: fetchReturning(200, sse, { 'content-type': 'text/event-stream' }),
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  const finish = chunks.find((c) => c.type === 'finish') as { reason: { kind: string } }
  assert.equal(finish.reason.kind, 'tool-calls')
  const call = chunks.find((c) => c.type === 'block-end' && (c as { block: { type: string } }).block.type === 'tool-call') as {
    block: { id: string; name: string; arguments: string }
  }
  assert.ok(call)
  assert.equal(call.block.id, 'call_1')
  assert.equal(call.block.name, 'bash')
  assert.deepEqual(JSON.parse(call.block.arguments), { command: 'ls' })
})

test('openai protocol accepts reasoning_content as the reasoning field', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"reasoning_content":"standard thinking"}}]}',
    'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}',
    'data: [DONE]',
    '',
  ].join('\n')
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
    fetchImpl: fetchReturning(200, sse, { 'content-type': 'text/event-stream' }),
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  const reasoningBlocks = chunks.filter((c) => c.type === 'block-start' && (c as { blockType: string }).blockType === 'reasoning')
  assert.equal(reasoningBlocks.length, 1)
  const reasoning = chunks.find((c) => c.type === 'reasoning-delta') as { text: string }
  assert.equal(reasoning.text, 'standard thinking')
})
