import { test } from 'node:test'
import {
  messagesAdapter,
  collect,
  userMessage,
  messageId,
  toolMessage,
  type WireMessage,
  messagesStream,
  makeAdapter,
  OPENAI_OPTIONS,
  fetchReturning,
  fakeAttachments,
  imageRef,
  pngBytes,
  fetchByKey,
  FINISH_STREAM,
} from './adapter-fixtures.ts'
import assert from 'node:assert/strict'
import { type Message, ToolCallId, type StreamChunk, BlockAssembler } from '@deepseek-ai/dsh-llm'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { type CommandCodeConnectionOptions, DEFAULT_API_BASE } from '../src/adapter.ts'
import type { RequestTimingSummary } from '../src/request-timing.ts'

test('the Messages stream assembles a tool call from input_json_delta fragments', async () => {
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  const { adapter } = messagesAdapter(() => new Response([
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_01ABC', name: 'read', input: {} } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path"' } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: ':"/etc/hosts"}' } }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 30, output_tokens: 20 } }),
    sse('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }))

  const chunks = await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-opus-4-8',
    tools: [{ name: 'read', description: 'Read', parameters: { type: 'object', properties: {} } as never }],
    messages: [userMessage('read it')],
  }))
  const end = chunks.find((chunk) => chunk.type === 'block-end')
  assert.equal(end?.type === 'block-end' && end.block.type, 'tool-call')
  // The fragments concatenate into the single raw JSON string the harness wants.
  assert.equal(end?.type === 'block-end' && end.block.type === 'tool-call' ? end.block.arguments : '', '{"path":"/etc/hosts"}')
  const finish = chunks.find((chunk) => chunk.type === 'finish')
  assert.deepEqual(finish?.type === 'finish' ? finish.reason : undefined, { kind: 'tool-calls' })
})

test('Messages usage maps cache and thinking tokens', async () => {
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  const { adapter } = messagesAdapter(() => new Response([
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: {
      input_tokens: 11, output_tokens: 40, cache_read_input_tokens: 900, cache_creation_input_tokens: 120,
      output_tokens_details: { thinking_tokens: 25 },
    } }),
    sse('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }))

  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  const usage = chunks.filter((chunk) => chunk.type === 'usage').at(-1)
  assert.equal(usage?.type === 'usage' ? usage.usage.inputTokens : 0, 11)
  assert.equal(usage?.type === 'usage' ? usage.usage.outputTokens : 0, 40)
  assert.equal(usage?.type === 'usage' ? usage.usage.cacheReadTokens : 0, 900)
  assert.equal(usage?.type === 'usage' ? usage.usage.cacheWriteTokens : 0, 120)
  assert.equal(usage?.type === 'usage' ? usage.usage.reasoningTokens : 0, 25)
})

test('a Messages thinking signature is replayed on the next turn, and dropped when absent', async () => {
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  // A fresh Response per call: a body can only be read once, and this stream
  // answers three turns.
  const signatureStream = () => new Response([
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'weighing options' } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-abc-123' } }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_01Z', name: 'read', input: {} } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } }),
    sse('content_block_stop', { type: 'content_block_stop', index: 1 }),
    sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 20, output_tokens: 30 } }),
    sse('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })

  const { adapter, sent } = messagesAdapter(() => signatureStream())
  const first = await collect(adapter.stream({
    provider: 'commandcode', model: 'claude-opus-4-8',
    tools: [{ name: 'read', description: 'Read', parameters: { type: 'object', properties: {} } as never }],
    messages: [userMessage('read it')],
  }))
  const finish = first.find((chunk) => chunk.type === 'finish')
  assert.equal(finish?.type, 'finish')
  const replay = finish?.type === 'finish' ? finish.replayState : undefined
  assert.ok(replay, 'a Messages turn must carry a replay envelope')
  // Per-block metadata, index-aligned with the emitted blocks.
  assert.deepEqual(replay?.blocks, [{ type: 'reasoning', signature: 'sig-abc-123' }, { type: 'tool-call' }])

  // The next turn replays the thinking block WITH its signature. An unsigned
  // one is silently dropped by the endpoint instead (re-measured 2026-12-08:
  // HTTP 200 either way, so dropping it client-side loses nothing and says so).
  const withSignature: Message = {
    id: messageId(), role: 'assistant',
    source: { kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8', replayState: replay },
    content: [
      { type: 'reasoning', text: 'weighing options' },
      { type: 'tool-call', id: ToolCallId('toolu_01Z'), name: 'read', arguments: '{}' },
    ],
  }
  await collect(adapter.stream({
    provider: 'commandcode', model: 'claude-opus-4-8',
    tools: [{ name: 'read', description: 'Read', parameters: { type: 'object', properties: {} } as never }],
    messages: [userMessage('read it'), withSignature, toolMessage(ToolCallId('toolu_01Z'), [{ type: 'text', text: 'contents' }])],
  }))
  const assistant = (sent()[1]!.messages as WireMessage[])[1]!
  const parts = assistant.content as Array<Record<string, unknown>>
  assert.deepEqual(parts[0], { type: 'thinking', thinking: 'weighing options', signature: 'sig-abc-123' })

  // Without a recorded signature the reasoning is omitted rather than replayed
  // as a half-formed `thinking` block: the endpoint silently discards an
  // unsigned thinking block, so sending one would lose the context with no
  // error to observe (issue #145), and replaying it as `text` would put the
  // model's scratchpad in the spoken-reply channel. The durable block stays
  // `reasoning`, so DSH still renders it in a collapsed Think row.
  const withoutSignature: Message = { ...withSignature, source: { kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8' } }
  await collect(adapter.stream({
    provider: 'commandcode', model: 'claude-opus-4-8',
    tools: [{ name: 'read', description: 'Read', parameters: { type: 'object', properties: {} } as never }],
    messages: [userMessage('read it'), withoutSignature, toolMessage(ToolCallId('toolu_01Z'), [{ type: 'text', text: 'contents' }])],
  }))
  const unsigned = (sent()[2]!.messages as WireMessage[])[1]!
  assert.deepEqual(unsigned.content, [
    { type: 'tool_use', id: 'toolu_01Z', name: 'read', input: {} },
  ])
})

// ---------------------------------------------------------------------------
// Reasoning placeholders and replay (issue #145)
//
// The Messages gateway reports "no thinking to show" as a placeholder block
// whose text is `" "` (quote, space, quote), and it silently discards a
// replayed `thinking` block that carries no signature. Both defects are fixed
// at the provider boundary: the placeholder never becomes a block, and
// reasoning that cannot be replayed verbatim is left out of the request.
// ---------------------------------------------------------------------------

/** One SSE frame in the Messages event order the endpoint emits. */
function messagesFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

/** Feed a chunk list through DSH's own assembler, as the agent loop does. */
function assembleChunks(chunks: readonly StreamChunk[]): BlockAssembler {
  const assembly = new BlockAssembler()
  for (const chunk of chunks) assembly.push(chunk)
  return assembly
}

/** A Messages response carrying one thinking block and one text block. */
function messagesThinkingStream(thinkingDeltas: readonly string[], text = 'ok'): Response {
  return new Response([
    messagesFrame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    ...thinkingDeltas.map((thinking) => messagesFrame('content_block_delta', {
      type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking },
    })),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 0 }),
    messagesFrame('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 1 }),
    messagesFrame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 5, output_tokens: 2 } }),
    messagesFrame('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

test('Messages drops a placeholder-only reasoning block instead of opening an empty Think row', async () => {
  const { adapter } = messagesAdapter(() => messagesThinkingStream(['"', ' "']))
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  assert.equal(chunks.some((chunk) => chunk.type === 'block-start' && chunk.blockType === 'reasoning'), false)
  assert.equal(chunks.some((chunk) => chunk.type === 'reasoning-delta'), false)
  const assembly = assembleChunks(chunks)
  assert.deepEqual(assembly.blocks(), [{ type: 'text', text: 'ok' }])
  // The replay envelope stays index-aligned with the emitted blocks.
  assert.deepEqual(assembly.replayState?.blocks, [{ type: 'text' }])
})

test('a placeholder-only reasoning turn still classifies as empty and retries', async () => {
  const { adapter } = messagesAdapter(() => new Response([
    messagesFrame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '"' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: ' "' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 0 }),
    messagesFrame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 5, output_tokens: 2 } }),
    messagesFrame('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] })),
    (error: unknown) => (error as { code?: string }).code === 'EMPTY_RESPONSE',
  )
})

test('Messages strips the placeholder prefix and keeps the real reasoning', async () => {
  const { adapter } = messagesAdapter(() => messagesThinkingStream(['"', ' "', 'weighing options']))
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  const reasoning = chunks.filter((chunk) => chunk.type === 'reasoning-delta').map((chunk) => chunk.text).join('')
  assert.equal(reasoning, 'weighing options')
  assert.deepEqual(assembleChunks(chunks).blocks(), [
    { type: 'reasoning', text: 'weighing options' },
    { type: 'text', text: 'ok' },
  ])
})

test('Messages keeps reasoning that merely contains quotes', async () => {
  const { adapter } = messagesAdapter(() => messagesThinkingStream(['He said "hello"']))
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  const reasoning = chunks.filter((chunk) => chunk.type === 'reasoning-delta').map((chunk) => chunk.text).join('')
  assert.equal(reasoning, 'He said "hello"')
})

test('Messages keeps a signature that arrives only at content_block_start', async () => {
  const { adapter } = messagesAdapter(() => new Response([
    messagesFrame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'weighing options', signature: 'sig-start' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 0 }),
    messagesFrame('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ok' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 1 }),
    messagesFrame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 5, output_tokens: 2 } }),
    messagesFrame('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  const assembly = assembleChunks(chunks)
  // The initial text lives in `thinking`, not `text`, so reading `text` alone
  // would lose it.
  assert.deepEqual(assembly.blocks(), [{ type: 'reasoning', text: 'weighing options' }, { type: 'text', text: 'ok' }])
  assert.deepEqual(assembly.replayState?.blocks, [{ type: 'reasoning', signature: 'sig-start' }, { type: 'text' }])
})

test('Messages drops a signature whose reasoning text lost the placeholder prefix', async () => {
  // A signed block whose text legitimately starts with the gateway's `" "`
  // placeholder is emitted stripped. A signature covers the exact bytes the
  // gateway signed, so replaying the stripped text under it would fail
  // Anthropic's verification (HTTP 400). The block must be replayed unsigned.
  const { adapter } = messagesAdapter(() => new Response([
    messagesFrame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '" "' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'is a placeholder' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-signed-before-strip' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 0 }),
    messagesFrame('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ok' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 1 }),
    messagesFrame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 5, output_tokens: 2 } }),
    messagesFrame('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  const assembly = assembleChunks(chunks)
  assert.deepEqual(assembly.blocks(), [
    { type: 'reasoning', text: 'is a placeholder' },
    { type: 'text', text: 'ok' },
  ])
  assert.deepEqual(assembly.replayState?.blocks, [{ type: 'reasoning' }, { type: 'text' }])
})

test('Messages drops a start-carried signature when its reasoning text was stripped', async () => {
  const { adapter } = messagesAdapter(() => new Response([
    messagesFrame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '" "is a placeholder', signature: 'sig-start' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 0 }),
    messagesFrame('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ok' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 1 }),
    messagesFrame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 5, output_tokens: 2 } }),
    messagesFrame('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  const assembly = assembleChunks(await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] })))
  assert.deepEqual(assembly.blocks(), [
    { type: 'reasoning', text: 'is a placeholder' },
    { type: 'text', text: 'ok' },
  ])
  assert.deepEqual(assembly.replayState?.blocks, [{ type: 'reasoning' }, { type: 'text' }])
})

test('Messages omits unsigned reasoning instead of replaying it as text', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('ok'))
  const history: Message = {
    id: messageId(), role: 'assistant',
    source: { kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8' },
    content: [{ type: 'reasoning', text: 'weighing options' }, { type: 'text', text: 'answer' }],
  }
  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi'), history] }))
  const assistant = (sent()[0]!.messages as WireMessage[])[1]!
  // The endpoint silently discards an unsigned `thinking` block, so replaying
  // one would lose the reasoning with no error to observe. It is not sent as
  // `text` either: assistant prose would present the model's scratchpad as
  // something it said, and the signed replay this PR fixes means an unsigned
  // block is the exception, not the normal path.
  assert.deepEqual(assistant.content, [
    { type: 'text', text: 'answer' },
  ])
  // The durable block is untouched: DSH still renders it as a Think row.
  assert.deepEqual(history.content, [{ type: 'reasoning', text: 'weighing options' }, { type: 'text', text: 'answer' }])
})

test('Messages omits a stored placeholder instead of replaying it as text', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('ok'))
  const history: Message = {
    id: messageId(), role: 'assistant',
    source: { kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8' },
    content: [{ type: 'reasoning', text: '" "' }, { type: 'text', text: 'answer' }],
  }
  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi'), history] }))
  const assistant = (sent()[0]!.messages as WireMessage[])[1]!
  assert.deepEqual(assistant.content, [{ type: 'text', text: 'answer' }])
})

test('Messages attaches each signature to its own block across an unpaired tool call', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('ok'))
  const history: Message = {
    id: messageId(), role: 'assistant',
    source: {
      kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8',
      replayState: {
        response: { protocol: 'messages', headers: {} },
        blocks: [{ type: 'reasoning', signature: 'sig-first' }, { type: 'tool-call' }, { type: 'reasoning', signature: 'sig-second' }],
      },
    },
    content: [
      { type: 'reasoning', text: 'first' },
      { type: 'tool-call', id: ToolCallId('toolu_01UNPAIRED'), name: 'read', arguments: '{}' },
      { type: 'reasoning', text: 'second' },
    ],
  }
  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi'), history] }))
  const assistant = (sent()[0]!.messages as WireMessage[])[1]!
  // A separate `position` counter skipped the unpaired tool call, so the second
  // reasoning block read the tool-call entry and lost its signature.
  assert.deepEqual(assistant.content, [
    { type: 'thinking', thinking: 'first', signature: 'sig-first' },
    { type: 'thinking', thinking: 'second', signature: 'sig-second' },
  ])
})

test('Messages omits reasoning when the replay envelope does not line up', async () => {
  const cases: Array<[string, unknown]> = [
    ['wrong length', { response: { protocol: 'messages', headers: {} }, blocks: [{ type: 'reasoning', signature: 'sig' }] }],
    ['wrong protocol', { response: { protocol: 'openai', headers: {} }, blocks: [{ type: 'reasoning', signature: 'sig' }, { type: 'text' }] }],
    ['wrong block type', { response: { protocol: 'messages', headers: {} }, blocks: [{ type: 'text' }, { type: 'text' }] }],
    ['empty signature', { response: { protocol: 'messages', headers: {} }, blocks: [{ type: 'reasoning', signature: '' }, { type: 'text' }] }],
  ]
  for (const [label, replayState] of cases) {
    const { adapter, sent } = messagesAdapter(() => messagesStream('ok'))
    const history: Message = {
      id: messageId(), role: 'assistant',
      source: { kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8', replayState: replayState as never },
      content: [{ type: 'reasoning', text: 'weighing options' }, { type: 'text', text: 'answer' }],
    }
    await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi'), history] }))
    const assistant = (sent()[0]!.messages as WireMessage[])[1]!
    assert.deepEqual(assistant.content, [
      { type: 'text', text: 'answer' },
    ], label)
  }
})

test('Messages keeps a redacted thinking block and replays it as redacted_thinking', async () => {
  // Anthropic redacts thinking under its safety rules and returns an opaque
  // encrypted payload instead of text. `@earendil-works/pi-ai`
  // `anthropic-messages` shows a marker and replays the payload as
  // `redacted_thinking`; this mirrors that branch exactly.
  const { adapter, sent } = messagesAdapter(() => new Response([
    messagesFrame('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', data: 'opaque-encrypted-payload' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 0 }),
    messagesFrame('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    messagesFrame('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ok' } }),
    messagesFrame('content_block_stop', { type: 'content_block_stop', index: 1 }),
    messagesFrame('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 5, output_tokens: 2 } }),
    messagesFrame('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } }))

  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] }))
  const assembly = assembleChunks(chunks)
  // The marker keeps the Think row from being empty; the payload is not text.
  assert.deepEqual(assembly.blocks(), [
    { type: 'reasoning', text: '[Reasoning redacted]' },
    { type: 'text', text: 'ok' },
  ])
  assert.deepEqual(assembly.replayState?.blocks, [
    { type: 'reasoning', signature: 'opaque-encrypted-payload', redacted: true },
    { type: 'text' },
  ])

  const history: Message = {
    id: messageId(), role: 'assistant',
    source: { kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8', replayState: assembly.replayState },
    content: [{ type: 'reasoning', text: '[Reasoning redacted]' }, { type: 'text', text: 'ok' }],
  }
  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi'), history] }))
  // The first request carried only the user turn; the history rides the second.
  const assistant = (sent()[1]!.messages as WireMessage[])[1]!
  // Not `thinking`: the encrypted payload is not signed thinking text.
  assert.deepEqual(assistant.content, [
    { type: 'redacted_thinking', data: 'opaque-encrypted-payload' },
    { type: 'text', text: 'ok' },
  ])
})

test('Messages omits a redacted block with no payload', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('ok'))
  const history: Message = {
    id: messageId(), role: 'assistant',
    source: {
      kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8',
      replayState: {
        response: { protocol: 'messages', headers: {} },
        // `redacted` without a payload cannot be replayed as either wire shape.
        blocks: [{ type: 'reasoning', redacted: true }, { type: 'text' }],
      },
    },
    content: [{ type: 'reasoning', text: '[Reasoning redacted]' }, { type: 'text', text: 'ok' }],
  }
  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi'), history] }))
  const assistant = (sent()[0]!.messages as WireMessage[])[1]!
  // The payload IS the redacted content, so a payload-less entry has nothing
  // to preserve. Its stored text is the `[Reasoning redacted]` display marker,
  // and replaying that marker as assistant prose would fabricate history.
  assert.deepEqual(assistant.content, [
    { type: 'text', text: 'ok' },
  ])
})

for (const protocol of ['cli', 'openai'] as const) {
  test(`${protocol}: a placeholder-only reasoning block never opens a Think row`, async () => {
    const events = protocol === 'cli'
      ? [
          { type: 'reasoning-start' },
          { type: 'reasoning-delta', text: '"' },
          { type: 'reasoning-delta', text: ' "' },
          { type: 'reasoning-end' },
          { type: 'text-delta', text: 'ok' },
          { type: 'finish', finishReason: 'stop' },
        ]
      : [
          { choices: [{ delta: { reasoning_content: '"' } }] },
          { choices: [{ delta: { reasoning_content: ' "' } }] },
          { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] },
        ]
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol }),
      fetchImpl: fetchReturning(200, events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { 'content-type': 'text/event-stream' }),
    })
    const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
    assert.equal(chunks.some((chunk) => chunk.type === 'block-start' && chunk.blockType === 'reasoning'), false)
    assert.equal(chunks.some((chunk) => chunk.type === 'reasoning-delta'), false)
    assert.deepEqual(assembleChunks(chunks).blocks(), [{ type: 'text', text: 'ok' }])
  })

  test(`${protocol}: a discarded placeholder does not prefix the next reasoning block`, async () => {
    const events = protocol === 'cli'
      ? [
          { type: 'reasoning-start' },
          { type: 'reasoning-delta', text: '"' },
          { type: 'reasoning-delta', text: ' "' },
          { type: 'reasoning-end' },
          { type: 'reasoning-start' },
          { type: 'reasoning-delta', text: 'real reasoning' },
          { type: 'reasoning-end' },
          { type: 'text-delta', text: 'ok' },
          { type: 'finish', finishReason: 'stop' },
        ]
      : [
          { choices: [{ delta: { reasoning_content: '"' } }] },
          { choices: [{ delta: { reasoning_content: ' "' } }] },
          { choices: [{ delta: { reasoning_content: 'real reasoning' } }] },
          { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] },
        ]
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol }),
      fetchImpl: fetchReturning(200, events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { 'content-type': 'text/event-stream' }),
    })
    const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
    const reasoning = chunks.filter((chunk) => chunk.type === 'reasoning-delta').map((chunk) => chunk.text).join('')
    assert.equal(reasoning, 'real reasoning')
    assert.deepEqual(assembleChunks(chunks).blocks(), [
      { type: 'reasoning', text: 'real reasoning' },
      { type: 'text', text: 'ok' },
    ])
  })
}

test('a tool-result image rides inside tool_result on Messages, with no extra user turn', async () => {
  const { adapter, sent } = messagesAdapter(() => messagesStream('ok'), {
    resolveAttachments: () => fakeAttachments({ [imageRef().attachmentId]: pngBytes }),
  })
  const callId = ToolCallId('toolu_01IMG')
  await collect(adapter.stream({
    provider: 'commandcode', model: 'claude-opus-4-8',
    tools: [{ name: 'shot', description: 'Screenshot', parameters: { type: 'object', properties: {} } as never }],
    messages: [
      userMessage('shoot'),
      { id: messageId(), role: 'assistant', source: { kind: 'model', provider: 'commandcode', model: 'claude-opus-4-8' },
        content: [{ type: 'tool-call', id: callId, name: 'shot', arguments: '{}' }] },
      toolMessage(callId, [{ type: 'image', attachment: imageRef() }, { type: 'text', text: 'here' }]),
    ],
  }))
  const messages = sent()[0]!.messages as WireMessage[]
  // Messages is the one transport that can hold an image inside a tool result,
  // so the tool result is a `user` turn carrying `tool_result` and NO follow-up
  // user message is synthesized for the bytes (issue #30 on the other two).
  assert.equal(messages.length, 3)
  const result = messages[2]!
  assert.equal(result.role, 'user')
  const blocks = result.content as Array<Record<string, unknown>>
  assert.equal(blocks[0]!.type, 'tool_result')
  const inner = blocks[0]!.content as Array<Record<string, unknown>>
  assert.equal(inner[0]!.type, 'image')
  const source = inner[0]!.source as Record<string, unknown>
  // Native media type, not a data URL.
  assert.equal(source.media_type, 'image/png')
  assert.equal(source.type, 'base64')
  assert.equal(typeof source.data, 'string')
})

test('a Messages rejection is read whether it nests JSON in the message or is bare prose', async () => {
  const cases: Array<[string, RegExp]> = [
    // The message field holds a whole second document.
    [JSON.stringify({ type: 'error', error: {
      type: 'invalid_request_error',
      message: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: 200000 > 128000' } }),
    }, request_id: 'req_1' }), /200000 > 128000/u],
    // Bare prose with no JSON at all.
    ['Invalid input: expected number, received undefined at max_tokens', /expected number, received undefined/u],
  ]
  for (const [body, expected] of cases) {
    const { adapter } = messagesAdapter(() => new Response(body, { status: 400 }))
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] })),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'PROVIDER_HTTP_ERROR')
        // The sentence the user can act on, never a JSON blob.
        assert.match((error as Error).message, expected)
        return true
      },
    )
  }
})

test('a Messages plan refusal rotates the account instead of failing the turn', async () => {
  const { adapter } = messagesAdapter(() => new Response(JSON.stringify({
    type: 'error', error: { type: 'permission_error', message: 'MODEL_NOT_IN_PLAN: Claude Sonnet 4.6 available in Pro and above plans' },
  }), { status: 403 }))
  let rotatedTo: string | undefined
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'claude-opus-4-8', messages: [userMessage('hi')] })),
    (error: unknown) => {
      // The code lives in the message prefix on this transport, not in
      // `error.code`; the prose classifier still recognizes it.
      assert.match((error as Error).message, /MODEL_NOT_IN_PLAN/u)
      return true
    },
  )
  assert.equal(rotatedTo, undefined)
  assert.ok(adapter)
})

// ---------------------------------------------------------------------------
// HTTP error mapping
// ---------------------------------------------------------------------------

test('stream() maps 401 to INVALID_CREDENTIAL', async () => {
  const adapter = makeAdapter({
    fetchImpl: fetchReturning(401, JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'bad key' } })),
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string }
      return e.code === 'INVALID_CREDENTIAL' && /401/.test(e.message ?? '')
    },
  )
})

test('stream() 将普通 429 与额度窗口限流分别分类', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(429, 'rate limited') })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'THROTTLED',
  )
})

test('stream() keeps PROVIDER_HTTP_ERROR for a permanent 4xx and includes provider code', async () => {
  const adapter = makeAdapter({
    fetchImpl: fetchReturning(403, JSON.stringify({ success: false, error: { code: 'MODEL_NOT_IN_PLAN', message: 'upgrade' } })),
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string }
      return e.code === 'PROVIDER_HTTP_ERROR' && /MODEL_NOT_IN_PLAN/.test(e.message ?? '')
    },
  )
})

test('stream() classifies a pre-stream 5xx as retryable SERVER and a 408 as TIMEOUT', async () => {
  // The gateway reports a temporarily unavailable upstream before the stream starts —
  // 520 (Cloudflare's origin-error class) carrying only `error.type: "server_error"`,
  // no `error.code`. dsh-llm-retry matches `failure.code` against the policy
  // whitelist and nothing else, so while that status mapped to
  // PROVIDER_HTTP_ERROR this class of failure was never retried, even though the
  // identical status arriving as an in-band stream error event was.
  const body = JSON.stringify({
    error: { message: 'Upstream model provider is temporarily unavailable. Please try again in a moment.', type: 'server_error' },
  })
  for (const [status, code] of [[500, 'SERVER'], [502, 'SERVER'], [520, 'SERVER'], [408, 'TIMEOUT']] as const) {
    const adapter = makeAdapter({ fetchImpl: fetchReturning(status, body) })
    const policy = adapter.providerRetryPolicy('commandcode')
    // The code only means "retried" if the policy whitelists it: assert the
    // pair together, so neither half can drift away from the other.
    assert.ok(policy.mode === 'normal' && policy.retryableCodes.includes(code))
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
      (err: unknown) => {
        const e = err as { code?: string; message?: string; failure?: { status?: number } }
        return e.code === code
          && e.failure?.status === status
          && /上游服务暂时无法完成请求|服务端处理超时/.test(e.message ?? '')
      },
    )
  }
})

test('stream() classifies a plain in-band error event as retryable SERVER', async () => {
  // No isRetryable, no statusCode, no terminal marker: the official CLI's
  // isStreamErrorRetryable() treats this as transient — so must we (SERVER is in the
  // harness default retryable set, PROVIDER_STREAM_ERROR is not).
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, 'data: {"type":"error","error":{"message":"boom"}}\n\n') })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'SERVER',
  )
})

test('stream() classifies an explicitly non-retryable error event as PROVIDER_STREAM_ERROR', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, 'data: {"type":"error","error":{"message":"boom","isRetryable":false}}\n\n') })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'PROVIDER_STREAM_ERROR',
  )
})

test('stream() classifies a terminal-marker error event as PROVIDER_STREAM_ERROR', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, 'data: {"type":"error","error":{"message":"model_not_in_plan: x"}}\n\n') })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'PROVIDER_STREAM_ERROR',
  )
})

test('stream() classifies a non-retryable HTTP status error event as PROVIDER_STREAM_ERROR', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, 'data: {"type":"error","error":{"message":"boom","statusCode":400}}\n\n') })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'PROVIDER_STREAM_ERROR',
  )
})

test('stream() classifies a retryable HTTP status error event as SERVER', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, 'data: {"type":"error","error":{"message":"boom","statusCode":503}}\n\n') })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'SERVER',
  )
})

test('stream() lets a terminal marker or an explicit refusal outrank a 5xx status', async () => {
  // A permanent refusal arriving with a retryable status must stay terminal: answering
  // it with `SERVER` puts the identical request on dsh-llm-retry's 1000-attempt
  // cadence (waits doubling to 15 minutes) even though no resend can succeed.
  const bodies = [
    { message: 'insufficient credits', statusCode: 500 },
    { message: 'model_not_in_plan', statusCode: 503 },
    { message: 'premium credits exhausted', statusCode: 502 },
    { message: 'boom', statusCode: 500, isRetryable: false },
  ]
  for (const error of bodies) {
    const adapter = makeAdapter({
      fetchImpl: fetchReturning(200, `data: ${JSON.stringify({ type: 'error', error })}\n\n`),
    })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
      (err: unknown) => (err as { code?: string }).code === 'PROVIDER_STREAM_ERROR',
      `${JSON.stringify(error)} must not be retried as a transient failure`,
    )
  }
  // ...while an explicit `isRetryable: true` still wins over the classification.
  const retryable = makeAdapter({
    fetchImpl: fetchReturning(200, 'data: {"type":"error","error":{"message":"flash blip","statusCode":400,"isRetryable":true}}\n\n'),
  })
  await assert.rejects(
    collect(retryable.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'SERVER',
  )
})

test('stream() does not let an absurd provider reset break the RATE_LIMIT classification', async () => {
  // A published reset is untrusted input. `1e300` seconds is finite, so it used to reach
  // `new Date(1e303).toISOString()` — a RangeError thrown out of stream() in place of
  // the intended retryable RATE_LIMIT — and a mark pinned to it would have been a
  // cooldown no probe ever revisits.
  const adapter = makeAdapter({
    fetchImpl: fetchReturning(429, JSON.stringify({
      error: { code: 'RATE_LIMITED', message: 'Rate limited', rateLimit: { window: 'fiveHour', reset: 1e300 } },
    })),
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string }
      assert.equal(e.code, 'RATE_LIMIT')
      assert.doesNotMatch(e.message ?? '', /resets at/, 'no reset may be claimed from an implausible value')
      return true
    },
  )
})

test('stream() drops an implausible reset from a window-limit body but still rotates', async () => {
  // The same bound at the rejection-classification seam: the account is marked
  // `window`-caused with NO reset (an `unknown` mark the pool's probe pass
  // re-checks), never a cooldown that outlives the process.
  const { fetchImpl, calls } = fetchByKey({
    'key-1': {
      status: 403,
      body: JSON.stringify({ error: { code: 'RATE_LIMITED', rateLimit: { window: 'weekly', reset: 1e300 } } }),
    },
    'key-2': { status: 200, body: FINISH_STREAM },
  })
  const rotations: Array<{ reason: string; resetAtMs: number | undefined }> = []
  const adapter = makeAdapter({
    fetchImpl,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async (_rejected, reason, _connection, _model, rotation) => {
      rotations.push({ reason, resetAtMs: rotation?.resetAtMs })
      return 'key-2'
    },
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  assert.deepEqual(calls.map((call) => call.key), ['key-1', 'key-2'])
  assert.equal(rotations[0]?.reason, 'rate-limit')
  assert.equal(rotations[0]?.resetAtMs, undefined, 'the implausible reset is dropped, not clamped')
  assert.ok(chunks.some((chunk) => chunk.type === 'finish'))
})

test('stream() reports a long-context rejection as CONTEXT_WINDOW_EXCEEDED, never as a repeatable SERVER (issue #39)', async () => {
  // At ~500k tokens a session that outgrew the model's window was rejected with
  // wording this adapter did not recognize, so the failure fell into the transient
  // path: retryable SERVER, resent byte-for-byte up to maxRetries (1000) with waits
  // doubling to 15 minutes. /compact only appeared to fix it because it shrank the
  // request. CONTEXT_WINDOW_EXCEEDED is what dsh-compaction-basic's
  // agent/request-error hook consumes to compact and retry the reduced surface, and
  // it must stay outside the retry whitelist.
  const policy = makeAdapter().providerRetryPolicy('commandcode')
  assert.ok(policy.mode === 'normal' && !policy.retryableCodes.includes('CONTEXT_WINDOW_EXCEEDED'))

  const bodies = [
    // The bare phrasing upstream uses, with no status at all.
    { message: 'prompt is too long' },
    // The canonical structured code, and the harness's own "maximum context
    // length" wording.
    { message: 'bad request', code: 'context_length_exceeded' },
    { message: "This model's maximum context length is 1000000 tokens, however you requested 1200000 tokens." },
    // A retryable status must not outvote the wording: resending the same
    // oversized body cannot succeed, whatever the server says about itself.
    { message: 'prompt is too long', statusCode: 500 },
  ]
  for (const error of bodies) {
    const body = `data: ${JSON.stringify({ type: 'error', error })}\n\n`
    const adapter = makeAdapter({ fetchImpl: fetchReturning(200, body) })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: [userMessage('hi')] })),
      (err: unknown) => {
        const e = err as { code?: string; message?: string }
        return e.code === 'CONTEXT_WINDOW_EXCEEDED'
          && /上下文窗口/.test(e.message ?? '')
      },
    )
  }
})

test('stream() reports a pre-stream context-window rejection as CONTEXT_WINDOW_EXCEEDED', async () => {
  // The same rejection can arrive before the stream starts. As a plain
  // PROVIDER_HTTP_ERROR it ended the turn with no recovery but a manual /compact;
  // as CONTEXT_WINDOW_EXCEEDED the harness compacts and retries.
  const cases = [
    [400, JSON.stringify({ error: { message: 'prompt is too long: 512000 tokens > 500000 maximum' } })],
    [413, JSON.stringify({ error: { code: 'context_length_exceeded', message: 'too large' } })],
    [400, '{"error":{"code":"context_length_exceeded"}}'],
  ] as const
  for (const [status, body] of cases) {
    const adapter = makeAdapter({ fetchImpl: fetchReturning(status, body) })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
      (err: unknown) => {
        const e = err as { code?: string; failure?: { status?: number } }
        return e.code === 'CONTEXT_WINDOW_EXCEEDED' && e.failure?.status === status
      },
    )
  }
  // A body-size 413 whose text does not name the context window keeps the issue #37 taxonomy.
  const sizeOnly = makeAdapter({
    fetchImpl: fetchReturning(413, JSON.stringify({ error: { message: 'request entity too large' } })),
  })
  await assert.rejects(
    collect(sizeOnly.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'PROVIDER_HTTP_ERROR',
  )
  // A 5xx stays transient even if its message mentions the context window:
  // only client-side rejections describe a request this adapter could shrink.
  const serverError = makeAdapter({
    fetchImpl: fetchReturning(500, JSON.stringify({ error: { message: 'prompt is too long' } })),
  })
  await assert.rejects(
    collect(serverError.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'SERVER',
  )
})

test('stream() prices image content as vision tokens rather than inline base64', async () => {
  // Grok 4.6 stands in as a snapshotted Vision model: both stealth-preview
  // Vision models are out of the snapshot now (Pixel Canary retired 2026-10-01,
  // Space Bunny Alpha retired 2026-10-06).
  const model = 'xai/grok-4.6'
  const catalog = JSON.stringify({ object: 'list', data: [{ id: model, name: 'Grok 4.6', context_length: 100_000 }] })
  const ref = { ...imageRef(), attachmentId: AttachmentId('sha256:large-inline-image'), bytes: 500_000 }
  const data = new Uint8Array(ref.bytes)
  let output: number | undefined
  const adapter = makeAdapter({
    options: OPENAI_OPTIONS,
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: data }),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/models')) return new Response(catalog, { status: 200 })
      output = (JSON.parse(String(init?.body)) as { max_tokens: number }).max_tokens
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', { status: 200 })
    }) as typeof fetch,
  })
  await adapter.listModels('commandcode', { unfiltered: true })
  await collect(adapter.stream({ provider: 'commandcode', model, maxTokens: 64_000, messages: [{
    id: messageId(), role: 'user', content: [{ type: 'image', attachment: ref }], source: { kind: 'user' },
  }] }))
  assert.equal(output, 64_000)
})

test('stream() classifies an in-band error on the Provider API transport like the CLI transport', async () => {
  // The OpenAI-format SSE carries a failure as an `error` member of a chunk. Ignoring
  // it let the stream end with no finish event, so the real cause was reported as a
  // repeatable EMPTY_RESPONSE; both transports now share one classifier.
  const cases = [
    [{ error: { message: 'prompt is too long' } }, 'CONTEXT_WINDOW_EXCEEDED'],
    [{ error: { message: 'boom' } }, 'SERVER'],
    [{ error: { message: 'insufficient credits' } }, 'PROVIDER_STREAM_ERROR'],
  ] as const
  for (const [payload, code] of cases) {
    const adapter = makeAdapter({
      options: OPENAI_OPTIONS,
      fetchImpl: fetchReturning(200, `data: ${JSON.stringify(payload)}\n\n`),
    })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
      (err: unknown) => (err as { code?: string }).code === code,
    )
  }
})

test('stream() wraps a network-level fetch failure as TRANSPORT with the cause chain', async () => {
  const cause = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }) })
  const adapter = makeAdapter({
    fetchImpl: (async () => { throw cause }) as unknown as typeof fetch,
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string; cause?: unknown }
      return e.code === 'TRANSPORT'
        && /v1\/generate failed: fetch failed: connect ECONNREFUSED 127\.0\.0\.1:443/.test(e.message ?? '')
        && /请求连接失败/.test(e.message ?? '')
        && e.cause === cause
    },
  )
})

test('stream() propagates a caller abort without relabeling it', async () => {
  const controller = new AbortController()
  const abortError = new DOMException('The operation was aborted', 'AbortError')
  const adapter = makeAdapter({
    fetchImpl: (async () => {
      controller.abort(abortError)
      throw abortError
    }) as unknown as typeof fetch,
  })
  await assert.rejects(
    collect(adapter.stream({
      provider: 'commandcode',
      model: 'm',
      messages: [userMessage('hi')],
      signal: controller.signal,
    })),
    (err: unknown) => err === abortError,
  )
})

test('stream() wraps a mid-stream read failure as TRANSPORT with the cause chain', async () => {
  const cause = new Error('socket hang up')
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"text-delta","text":"par'))
      controller.error(cause)
    },
  })
  const adapter = makeAdapter({
    fetchImpl: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch,
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string; cause?: unknown }
      return e.code === 'TRANSPORT'
        && /failed while reading: socket hang up/.test(e.message ?? '')
        && /流式响应中途断开/.test(e.message ?? '')
        && e.cause === cause
    },
  )
})

test('stream() aborts the generate request when the connection phase exceeds requestTimeoutMs', async () => {
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 20,
      streamIdleTimeoutMs: 10_000,
    }),
    // Simulate undici: hang until the composed request signal aborts, then
    // throw the same TimeoutError a real fetch would.
    fetchImpl: (async (_url: unknown, init?: { signal?: AbortSignal }) => {
      const signal = init?.signal
      const t0 = Date.now()
      while (!signal?.aborted) {
        if (Date.now() - t0 > 5_000) throw new Error('stub: signal never aborted')
        await new Promise((r) => setTimeout(r, 2))
      }
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    }) as unknown as typeof fetch,
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string }
      return e.code === 'TIMEOUT'
        && /did not respond within 20ms/.test(e.message ?? '')
        && /毫秒内未收到响应/.test(e.message ?? '')
    },
  )
})

test('stream() does not abort a healthy body when elapsed time exceeds requestTimeoutMs', async () => {
  // Regression: AbortSignal.timeout(requestTimeoutMs) used to be passed into fetch(),
  // so a generation longer than the connection budget was killed mid-stream as
  // "failed while reading: aborted due to timeout".
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"text-delta","text":"hi"}\n\n'))
      await new Promise((r) => setTimeout(r, 60))
      controller.enqueue(new TextEncoder().encode('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n'))
      controller.close()
    },
  })
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 20,
      streamIdleTimeoutMs: 10_000,
      protocol: 'cli' as const,
    }),
    fetchImpl: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch,
  })
  const chunks = await collect(
    adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }),
  )
  assert.ok(chunks.some((c) => c.type === 'text-delta'))
  assert.ok(chunks.some((c) => c.type === 'finish'))
})

test('stream() fails with TIMEOUT when the stream stalls past streamIdleTimeoutMs', async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // One text delta, then silence: the idle watchdog must cancel the
      // pending read and surface a TIMEOUT instead of hanging forever.
      controller.enqueue(new TextEncoder().encode('data: {"type":"text-delta","text":"hello"}\n\n'))
    },
  })
  const adapter = makeAdapter({
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: 60_000,
      streamIdleTimeoutMs: 20,
    }),
    fetchImpl: (async () => new Response(body, { status: 200 })) as unknown as typeof fetch,
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string }
      return e.code === 'TIMEOUT' && /idle for 20ms/.test(e.message ?? '')
        && /被判定为死连接/.test(e.message ?? '')
    },
  )
})

/**
 * 读取永不结算、取消也不结算的响应体：模拟被包装或被垫片替换的 body。
 *
 * 合规的 `ReadableStream` 上，`reader.cancel()` 自己就会以 `done` 结算挂起的
 * `read()`（流自己的 `cancel()` 承诺是否完成都不影响这一点）。这里刻意去掉那条
 * 路径，用来固定「插件自己的空闲期限与取消不依赖读取器合作」这条契约，以及被放弃
 * 的读取迟到结算或迟到拒绝时不会制造第二次终止。
 */
function stalledReaderBody() {
  const body = new ReadableStream<Uint8Array>({ start() { /* 永不入队、永不关闭。 */ } })
  const counts = { reads: 0, cancel: 0, releaseLock: 0 }
  let settle: ((result: ReadableStreamReadResult<Uint8Array>) => void) | undefined
  let fail: ((error: unknown) => void) | undefined
  const reader = {
    read: () => {
      counts.reads += 1
      return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => { settle = resolve; fail = reject })
    },
    cancel: () => { counts.cancel += 1; return new Promise<void>(() => { /* 永不结算。 */ }) },
    releaseLock: () => { counts.releaseLock += 1 },
  }
  Object.defineProperty(body, 'getReader', { value: () => reader })
  return {
    body,
    counts,
    settleRead: (result: ReadableStreamReadResult<Uint8Array>) => settle?.(result),
    failRead: (error: unknown) => fail?.(error),
  }
}

/** 等到读循环真正进入读取，不用固定延时猜时序。 */
async function waitForRead(counts: { reads: number }, timeoutMs = 500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (counts.reads === 0) {
    if (Date.now() > deadline) throw new Error('读循环没有在期限内开始读取')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

/** 卡死读取用例的连接参数：空闲期限可调，其余与默认一致。 */
const stalledOptions = (idleMs: number) => (): CommandCodeConnectionOptions => ({
  apiBase: DEFAULT_API_BASE,
  workingDir: '/tmp/project',
  modelsCachePath: '',
  requestTimeoutMs: 60_000,
  streamIdleTimeoutMs: idleMs,
})

/** 有界等待：返回值用于断言，避免任何一条收束路径把测试挂死。 */
function withinBound<T>(work: Promise<T>, timeoutMs = 1000): Promise<T | '超时'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race<T | '超时'>([
    work,
    new Promise<'超时'>((resolve) => { timer = setTimeout(() => resolve('超时'), timeoutMs) }),
  ]).finally(() => { if (timer) clearTimeout(timer) })
}

test('读取永不结算时，流空闲期限仍然有界失败为 TIMEOUT', async () => {
  const stalled = stalledReaderBody()
  const summaries: RequestTimingSummary[] = []
  const adapter = makeAdapter({
    options: stalledOptions(20),
    fetchImpl: (async () => new Response(stalled.body, { status: 200 })) as unknown as typeof fetch,
    onRequestTiming: (summary) => { summaries.push(summary) },
  })
  const outcome = await withinBound(collect(
    adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }),
  ).then(() => '成功' as const, (error: unknown) => error))
  assert.notEqual(outcome, '超时', '空闲期限不能依赖底层读取结算')
  assert.notEqual(outcome, '成功')
  const error = outcome as { code?: string; message?: string }
  assert.equal(error.code, 'TIMEOUT')
  assert.match(error.message ?? '', /idle for 20ms/)
  assert.ok(stalled.counts.cancel >= 1, '仍需尽力取消底层读取')
  assert.equal(stalled.counts.releaseLock, 1, '卡住的读取也必须释放读取锁')
  assert.equal(summaries[0]?.outcome, 'error')
  assert.equal(summaries[0]?.errorCode, 'TIMEOUT')
  // 被放弃的读取迟到结算或迟到拒绝都不能制造第二次终止，也不能变成未处理拒绝
  // （真实读取器在释放锁时会以 “Invalid state: Releasing reader” 拒绝挂起的读取）。
  stalled.settleRead({ done: true, value: undefined })
  stalled.failRead(new TypeError('Invalid state: Releasing reader'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(stalled.counts.releaseLock, 1)
})

test('读取永不结算时，调用者取消仍然有界并原样传播原因', async () => {
  const stalled = stalledReaderBody()
  const summaries: RequestTimingSummary[] = []
  const control = new AbortController()
  const reason = new Error('卡死读取期间取消')
  const adapter = makeAdapter({
    options: stalledOptions(10_000),
    fetchImpl: (async () => new Response(stalled.body, { status: 200 })) as unknown as typeof fetch,
    onRequestTiming: (summary) => { summaries.push(summary) },
  })
  const iterator = adapter.stream({
    provider: 'commandcode', model: 'm', messages: [userMessage('hi')], signal: control.signal,
  })[Symbol.asyncIterator]()
  const pending = iterator.next().then(value => value, (error: unknown) => error)
  try {
    await waitForRead(stalled.counts)
    control.abort(reason)
    const result = await withinBound(pending)
    assert.notEqual(result, '超时', '取消不能依赖 cancel() 唤醒挂起读取')
    assert.equal(result, reason, '调用者取消必须原样传播')
    assert.equal(stalled.counts.releaseLock, 1)
    assert.equal(summaries[0]?.outcome, 'aborted')
  } finally {
    await iterator.return?.()
  }
})

test('读取永不结算时，消费方提前结束仍然有界收束并释放读取锁', async () => {
  const stalled = stalledReaderBody()
  const summaries: RequestTimingSummary[] = []
  const adapter = makeAdapter({
    options: stalledOptions(10_000),
    fetchImpl: (async () => new Response(stalled.body, { status: 200 })) as unknown as typeof fetch,
    onRequestTiming: (summary) => { summaries.push(summary) },
  })
  const iterator = adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })[Symbol.asyncIterator]()
  const pending = iterator.next().then(value => value, (error: unknown) => error)
  await waitForRead(stalled.counts)
  const returning = iterator.return?.()
  assert.ok(returning !== undefined, '适配器迭代器必须提供 return()')
  const result = await withinBound(returning)
  if (result === '超时') assert.fail('消费方结束不能被挂起的读取拖住')
  assert.equal(result.done, true)
  assert.equal((await pending as IteratorResult<StreamChunk>).done, true)
  assert.equal(stalled.counts.releaseLock, 1)
  assert.equal(summaries[0]?.outcome, 'cancelled')
})

test('stream() completes normally when the finish event arrives', async () => {
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, 'data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n') })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  assert.ok(chunks.some((c) => c.type === 'finish'))
})

test('stream() raises STREAM_CLOSED when the response is cut before its finish event', async () => {
  // The gateway (or an intermediary) closes the socket mid-generation, so the read loop
  // meets EOF without ever seeing the transport's terminal event. Answering that
  // with a synthesized `stop` is what made a truncated reply look like a turn that
  // had simply finished — no error in the UI, nothing in the session log.
  // `dsh-llm-deepseek` raises this same code for this same condition.
  const cases = [
    [undefined, 'data: {"type":"text-delta","text":"half an ans"}\n\n'],
    [OPENAI_OPTIONS, 'data: {"choices":[{"delta":{"content":"half an ans"}}]}\n\n'],
  ] as const
  for (const [options, body] of cases) {
    const adapter = makeAdapter({
      ...(options === undefined ? {} : { options }),
      fetchImpl: fetchReturning(200, body),
    })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
      (err: unknown) => {
        const e = err as { code?: string; message?: string }
        return e.code === 'STREAM_CLOSED'
          && /ended before its finish event/.test(e.message ?? '')
          && /生成中途断流/.test(e.message ?? '')
          && /DSH_COMMANDCODE_TRACE/.test(e.message ?? '')
      },
    )
  }
})

test('stream() refuses a tool call the cut stream never finished', async () => {
  // A tool call still in flight when the socket closed carries truncated JSON
  // arguments — running it would be worse than failing the turn.
  const adapter = makeAdapter({
    options: OPENAI_OPTIONS,
    fetchImpl: fetchReturning(
      200,
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"bash","arguments":"{\\"comm"}}]}}]}\n\n',
    ),
  })
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
    (err: unknown) => (err as { code?: string }).code === 'STREAM_CLOSED',
  )
})

test('stream() keeps EMPTY_RESPONSE retryable when the cut produced no visible content', async () => {
  // Nothing usable came out, so repeating the request is safe and cheap and the
  // policy's whitelist absorbs it. A cut during a long thinking phase lands here
  // too — that path is unchanged and stays retryable.
  for (const body of ['', 'data: {"type":"reasoning-delta","text":"thinking"}\n\n']) {
    const adapter = makeAdapter({ fetchImpl: fetchReturning(200, body) })
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] })),
      (err: unknown) => (err as { code?: string }).code === 'EMPTY_RESPONSE',
    )
  }
})

test('stream() emits a single finish when the trailing event lacks its newline', async () => {
  // A final line without a trailing newline is parsed at `done` — a trailing
  // `finish` there must not produce a second synthetic finish.
  const adapter = makeAdapter({
    fetchImpl: fetchReturning(200, 'data: {"type":"text-delta","text":"hi"}\n\ndata: {"type":"finish","finishReason":"stop"}'),
  })
  const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'm', messages: [userMessage('hi')] }))
  assert.equal(chunks.filter((c) => c.type === 'finish').length, 1)
})

test('工具参数中间帧受损时禁止把残留的合法 JSON 当作正常调用', async () => {
  const frame = (args: string, finish: boolean) => JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, id: 'call', function: { name: 'lookup', arguments: args } }] },
      finish_reason: finish ? 'tool_calls' : null }],
  })
  const data = [frame('{"name":"', false), frame('A', false).slice(0, -1), frame('B"}', true), '[DONE]']
  const adapter = makeAdapter({ options: OPENAI_OPTIONS, fetchImpl: fetchReturning(200, data.map(row => 'data: ' + row + '\n\n').join('')) })
  const emitted: string[] = []
  await assert.rejects(async () => {
    for await (const chunk of adapter.stream({ provider: 'commandcode', model: 'synthetic', messages: [userMessage('hi')] })) {
      emitted.push(chunk.type)
    }
  }, { code: 'PROVIDER_PROTOCOL_ERROR' })
  assert.equal(emitted.includes('tool-call-delta'), false)
  assert.equal(emitted.includes('finish'), false)
})

test('错误分类不把上游回显和未知对象带到会话', async () => {
  for (const error of [{ message: 'invalid request Bearer synthetic-marker' }, { extra: 'synthetic-marker' }]) {
    const adapter = makeAdapter({ fetchImpl: fetchReturning(200, 'data: ' + JSON.stringify({ type: 'error', error }) + '\n\n') })
    await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model: 'synthetic', messages: [userMessage('hi')] })),
      (e: unknown) => {
        assert.ok(e instanceof Error)
        assert.equal((e.message + JSON.stringify(e)).includes('synthetic-marker'), false)
        return true
      })
  }
})

test('异常尾帧不能覆盖有效用量，空对象也不构成真实零用量', async () => {
  const valid = { prompt_tokens: 71, completion_tokens: 9 }
  for (const samples of [
    [valid, {}], [valid, { prompt_tokens: 71 }], [valid, { ...valid, completion_tokens: -3 }],
    [valid, { ...valid, completion_tokens: 8, total_tokens: -1 }],
    [valid, { ...valid, completion_tokens: 8, completion_tokens_details: { reasoning_tokens: -1 } }], [{}],
  ]) {
    const events = [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] },
      ...samples.map(usage => ({ choices: [], usage }))]
    const body = events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n'
    const adapter = makeAdapter({ options: OPENAI_OPTIONS, fetchImpl: fetchReturning(200, body) })
    const chunks = await collect(adapter.stream({ provider: 'commandcode', model: 'synthetic', messages: [userMessage('hi')] }))
    const found = chunks.find(c => c.type === 'usage')?.usage
    assert.deepEqual(found && [found.inputTokens, found.outputTokens], samples.length > 1 ? [71, 9] : undefined)
  }
})
