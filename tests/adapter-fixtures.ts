import { MessageId, type Message, type StreamChunk, ToolCallId, type ContentBlock } from '@deepseek-ai/dsh-llm'
import {
  type CommandCodeAdapterDeps,
  CommandCodeAdapter,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  type CommandCodeConnectionOptions,
} from '../src/adapter.ts'
import { type ImageAttachmentRef, AttachmentId, type AttachmentStore, type SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import assert from 'node:assert/strict'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The harness mints a stable id per appended message; the adapter never reads it. */
let messageSeq = 0
export function messageId(): MessageId {
  return MessageId(`msg-${++messageSeq}`)
}

/** A fetch stub returning a canned Response stream. */
export function fetchReturning(
  status: number,
  body: string | (() => ReadableStream<Uint8Array>),
  headers: Record<string, string> = {},
): typeof fetch {
  const text = (): ReadableStream<Uint8Array> =>
    typeof body === 'string'
      ? new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(body))
            controller.close()
          },
        })
      : body()
  return (async () => new Response(text(), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })) as unknown as typeof fetch
}

export function makeAdapter(overrides: Partial<CommandCodeAdapterDeps> = {}): CommandCodeAdapter {
  const options = overrides.options
  return new CommandCodeAdapter({
    options: options ?? (() => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      // Existing adapter tests pin the legacy CLI transport; Provider API
      // tests opt in by overriding options.protocol.
      protocol: 'cli' as const,
    })),
    resolveApiKey: async () => 'user_test_key',
    ...overrides,
  })
}

export function userMessage(text: string): Message {
  return { id: messageId(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

/** 三种线上协议各自的终止顺序；这些回归通过适配器入口观察完整响应过程。 */
export function settlementFrames(protocol: 'cli' | 'openai' | 'messages'): string[] {
  const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`
  if (protocol === 'cli') return [
    sse({ type: 'text-delta', text: 'first' }), sse({ type: 'text-delta', text: 'second' }),
    sse({ type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 10, outputTokens: 3 } }),
  ]
  if (protocol === 'openai') return [
    sse({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 1 } }),
    sse({ choices: [{ delta: { content: 'first' } }] }), sse({ choices: [{ delta: { content: 'second' } }] }),
    sse({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    sse({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } }), 'data: [DONE]\n\n',
  ]
  return [
    sse({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } }),
    sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'first' } }),
    sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'second' } }),
    sse({ type: 'content_block_stop', index: 0 }),
    sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }),
    sse({ type: 'message_stop' }),
  ]
}

/**
 * A successful `/provider/v1/messages` text stream, in the exact event order the
 * endpoint emits (measured 2026-09-29): `message_start`, one content block,
 * then `message_delta` carrying `stop_reason` plus the final usage, then
 * `message_stop`. A `ping` keepalive is interleaved because the real stream
 * sends one and the parser must ignore it.
 */
export function messagesStream(text: string, options: { inputTokens?: number; outputTokens?: number } = {}): Response {
  const usage = { input_tokens: options.inputTokens ?? 8, output_tokens: options.outputTokens ?? 4 }
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  return new Response([
    sse('message_start', { type: 'message_start', message: { model: 'm', usage: { ...usage, output_tokens: 0 } } }),
    sse('ping', { type: 'ping' }),
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }),
    sse('message_stop', { type: 'message_stop' }),
  ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/** A tiny valid-ish PNG byte blob for byte-round-trip assertions. */
export const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])

export function imageRef(): ImageAttachmentRef {
  return {
    attachmentId: AttachmentId('sha256:test-image'),
    mediaType: 'image/png',
    bytes: pngBytes.length,
    width: 1,
    height: 1,
  }
}

/** A minimal AttachmentStore stub resolving one image by reference. */
export function fakeAttachments(images: Record<string, Uint8Array>): AttachmentStore {
  return {
    imageLimits: {
      maxImageBytes: 10 * 1024 * 1024,
      maxImagesPerMessage: 4,
      maxMessageImageBytes: 20 * 1024 * 1024,
      maxImagePixels: 40_000_000,
      mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    },
    async validateImage() {},
    async saveImage(input: SaveImageAttachment) {
      return { ...imageRef(), mediaType: input.mediaType, bytes: input.data.byteLength }
    },
    async readImage(ref: ImageAttachmentRef) {
      const data = images[ref.attachmentId]
      if (!data) throw new Error(`no stored image for ${ref.attachmentId}`)
      return { ref, data }
    },
    // The request version the abstract contract requires: this fake serves the
    // admitted bytes unchanged, at whatever target the route projected.
    async readImageRequest(ref: ImageAttachmentRef, target: { width: number; height: number; maxBytes: number }) {
      const data = images[ref.attachmentId]
      if (!data) throw new Error(`no stored image for ${ref.attachmentId}`)
      return {
        variantId: `fake-${ref.attachmentId}-${target.width}x${target.height}`,
        attachment: ref,
        data,
        mediaType: ref.mediaType,
        bytes: data.byteLength,
        width: target.width,
        height: target.height,
        depth: 'uchar',
        space: 'srgb',
        hasAlpha: false,
      }
    },
  } as unknown as AttachmentStore
}

/** Collect all chunks from a stream. */
export async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

// ---------------------------------------------------------------------------
// Gateway wire invariants
// ---------------------------------------------------------------------------

export type WireMessage = Record<string, unknown>

/** The tool-call ids an assistant wire message declares, in either wire shape. */
export function wireCallIds(message: WireMessage): string[] {
  if (message.role !== 'assistant') return []
  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
    return message.tool_calls.map((call) => String((call as { id: unknown }).id))
  }
  if (Array.isArray(message.content)) {
    return message.content
      .filter((part) => (part as { type?: string }).type === 'tool-call')
      .map((part) => String((part as { toolCallId: unknown }).toolCallId))
  }
  return []
}

/** The tool-call id a tool wire message answers, in either wire shape. */
export function wireAnswers(message: WireMessage): string | undefined {
  if (message.role !== 'tool') return undefined
  if (typeof message.tool_call_id === 'string') return message.tool_call_id
  if (Array.isArray(message.content)) {
    const part = message.content.find((p) => (p as { type?: string }).type === 'tool-result')
    if (part) return String((part as { toolCallId: unknown }).toolCallId)
  }
  return undefined
}

/**
 * One `role: 'tool'` message answering `callId`, exactly as the harness models a
 * tool result: the id and error flag live on the MESSAGE, and the content blocks
 * are the tool's own output.
 */
export function toolMessage(callId: ToolCallId, content: readonly ContentBlock[], isError = false): Message {
  return {
    id: messageId(),
    role: 'tool',
    content,
    toolCallId: callId,
    isError,
    source: { kind: 'tool', callId },
  }
}

/**
 * The gateway rule behind issue #33: an assistant message carrying tool calls
 * must be followed by tool messages answering ALL of them, consecutively, with
 * nothing else in between (it answers with `An assistant message with
 * 'tool_calls' must be followed by tool messages responding to each
 * 'tool_call_id'`, HTTP 400, on every replay of the history — so a violation is
 * not a bad turn, it is a dead conversation).
 *
 * Written against the wire body rather than the harness messages on purpose: it
 * re-derives the rule from whatever the transport actually emitted, so it holds
 * for both the nested CLI shape and the flat Provider API shape, and keeps
 * holding across a converter refactor. Returns one description per violating
 * assistant message, so a caller can assert on a single history or just report.
 */
export function toolGroupViolations(messages: WireMessage[]): string[] {
  const violations: string[] = []
  for (const [index, message] of messages.entries()) {
    const ids = wireCallIds(message)
    if (ids.length === 0) continue
    const unanswered = new Set(ids)
    const answered: string[] = []
    let cursor = index + 1
    // Bounded: a group answered at the very end of the list walks the cursor
    // off the array, which must read as "nothing more answers it".
    while (cursor < messages.length) {
      const answer = wireAnswers(messages[cursor]!)
      if (answer === undefined) break
      answered.push(answer)
      unanswered.delete(answer)
      cursor++
    }
    if (unanswered.size === 0) continue
    const nextRole = cursor < messages.length ? messages[cursor]!.role : '(end of list)'
    const later = messages.slice(cursor).map(wireAnswers).filter((id): id is string => id !== undefined)
    const deferred = [...unanswered].filter((id) => later.includes(id))
    violations.push(
      `assistant[${index}] calls [${ids.join(', ')}]: answered consecutively by [${answered.join(', ')}], ` +
        `left unanswered [${[...unanswered].join(', ')}] before ${String(nextRole)}` +
        (deferred.length > 0
          ? ` (answered after the gap: [${deferred.join(', ')}])`
          : ' (never answered)'),
    )
  }
  return violations
}

/** Assert one captured wire body satisfies the gateway's tool-group rule. */
export function assertToolGroupsAnswered(messages: WireMessage[], label: string): void {
  assert.deepEqual(toolGroupViolations(messages), [], `${label}: tool groups must be answered consecutively`)
}

export const OPENAI_OPTIONS = (): CommandCodeConnectionOptions => ({
  apiBase: 'https://api.commandcode.ai',
  workingDir: '/tmp/project',
  modelsCachePath: '',
  requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
  streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  protocol: 'openai' as const,
})

/** Run one history through a transport and return the messages it emitted. */
export async function captureWire(
  protocol: 'cli' | 'openai',
  messages: Message[],
  images: Record<string, Uint8Array>,
): Promise<WireMessage[]> {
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
    resolveAttachments: () => fakeAttachments(images),
    ...(protocol === 'openai' ? { options: OPENAI_OPTIONS } : {}),
  })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages,
  }))
  assert.ok(capturedBody, 'the adapter must issue a request')
  return (protocol === 'openai'
    ? capturedBody!.messages
    : (capturedBody!.params as Record<string, unknown>).messages) as WireMessage[]
}

/** One parallel assistant turn plus one tool result per id — the #30 / #33 shape. */
export function parallelTurn(
  ids: string[],
  results: { text?: string; images?: ImageAttachmentRef[]; isError?: boolean }[],
  options: { assistantText?: string } = {},
): Message[] {
  const content: ContentBlock[] = []
  if (options.assistantText !== undefined) content.push({ type: 'text', text: options.assistantText })
  for (const id of ids) {
    content.push({ type: 'tool-call', id: ToolCallId(id), name: 'read_image', arguments: `{"file_path":"/tmp/${id}.png"}` })
  }
  const messages: Message[] = [
    { id: messageId(), role: 'assistant', content, source: { kind: 'model', provider: 'commandcode', model: 'm' } },
  ]
  for (const [index, id] of ids.entries()) {
    const result = results[index] ?? {}
    const blocks: ContentBlock[] = []
    if (result.text !== undefined) blocks.push({ type: 'text', text: result.text })
    for (const attachment of result.images ?? []) blocks.push({ type: 'image', attachment })
    messages.push(toolMessage(ToolCallId(id), blocks, result.isError ?? false))
  }
  return messages
}

/** The success stream each transport understands. */
export function okStream(protocol: 'cli' | 'openai'): Response {
  return protocol === 'openai'
    ? new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    : new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
}

// ---------------------------------------------------------------------------
// Plan filter (listModels hides models above the account's subscription tier)
// ---------------------------------------------------------------------------

/** A fetch stub that routes by URL path and counts calls. */
export function fetchRouting(paths: Record<string, { status: number; body: unknown }>): {
  fetchImpl: typeof fetch
  calls: Map<string, number>
} {
  const calls = new Map<string, number>()
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input)
    const path = new URL(url).pathname
    calls.set(path, (calls.get(path) ?? 0) + 1)
    const canned = paths[path]
    if (!canned) return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(canned.body), {
      status: canned.status,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

// ---------------------------------------------------------------------------
// Anthropic Messages transport (`/provider/v1/messages`)
// Every expectation below was measured against the live endpoint on 2026-09-29.
// ---------------------------------------------------------------------------

/** Options that pin the Messages transport without a catalog fetch. */
export function MESSAGES_OPTIONS(overrides: Record<string, unknown> = {}) {
  return () => ({
    apiBase: 'https://api.commandcode.ai',
    workingDir: '/tmp/project',
    modelsCachePath: '',
    requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
    streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    protocol: 'openai' as const,
    ...overrides,
  })
}

/** Post a Messages request and hand back the parsed body. */
export function messagesAdapter(
  response: (body: Record<string, unknown>) => Response,
  deps: Partial<CommandCodeAdapterDeps> = {},
): { adapter: CommandCodeAdapter; sent: () => Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = []
  const adapter = makeAdapter({
    options: MESSAGES_OPTIONS(),
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/provider/v1/models')) {
        return new Response(JSON.stringify({ object: 'list', data: [
          { id: 'claude-opus-4-8', name: 'Claude', context_length: 1_000_000, supported_endpoints: ['/messages'] },
        ] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      sent.push(body)
      return response(body)
    }) as unknown as typeof fetch,
    ...deps,
  })
  return { adapter, sent: () => sent }
}

// ---------------------------------------------------------------------------
// Multi-account rotation
// ---------------------------------------------------------------------------

/** A fetch stub that scripts one response per Bearer key and records calls. */
export function fetchByKey(byKey: Record<string, { status: number; body: string }>): {
  fetchImpl: typeof fetch
  calls: Array<{ key: string; status: number }>
} {
  const calls: Array<{ key: string; status: number }> = []
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>
    const key = (headers.Authorization ?? '').replace(/^Bearer /, '')
    const canned = byKey[key] ?? { status: 500, body: 'unscripted key' }
    calls.push({ key, status: canned.status })
    return new Response(canned.body, {
      status: canned.status,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

export const FINISH_STREAM = 'data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n'
