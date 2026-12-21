import { type ImageAttachmentRef, AttachmentId, type AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { type ContentBlock, type Message, ToolCallId, type RequestMessage, LlmError, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import {
  messageId,
  toolMessage,
  imageRef,
  makeAdapter,
  fakeAttachments,
  pngBytes,
  collect,
  userMessage,
  toolGroupViolations,
  parallelTurn,
  captureWire,
  assertToolGroupsAnswered,
  okStream,
  OPENAI_OPTIONS,
  fetchReturning,
} from './adapter-fixtures.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS, type SurfaceImagePolicy, MESSAGES_IMAGE_FALLBACK_TTL_MS } from '../src/adapter.ts'
import { requestImageTarget } from '../src/image-request.ts'
import { KNOWN_IMAGE_MODELS } from '../src/capabilities.ts'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rmSync } from 'node:fs'

// ---------------------------------------------------------------------------
// Tool-result images (issue #30)
// ---------------------------------------------------------------------------

/** The `read_image` call/result pair the harness produces for one local file. */
function readImageTurn(ref: ImageAttachmentRef, extra: ContentBlock[] = []): Message[] {
  const callId = ToolCallId('call-read-image')
  return [
    { id: messageId(),
      role: 'assistant',
      content: [{ type: 'tool-call', id: callId, name: 'read_image', arguments: '{"file_path":"/tmp/a.png"}' }],
      source: { kind: 'model', provider: 'commandcode', model: 'm' },
    },
    toolMessage(callId, [{ type: 'text', text: 'image/png image, 1x1 px, 10 bytes' }, { type: 'image', attachment: ref }, ...extra], false),
  ]
}

test('stream() carries tool-result images after the tool message (issue #30)', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const ref = imageRef()
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
  })
  // `deepseek/deepseek-v4.1-flash` is the Vision model from the issue report.
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages: [userMessage('what is in /tmp/a.png?'), ...readImageTurn(ref)],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  // The tool message stays text-only: the CLI transport's tool output has no
  // image form, so the pixels follow it as a user message instead of vanishing.
  const toolMsg = messages.find((m) => m.role === 'tool')!
  const result = (toolMsg.content as Record<string, unknown>[])[0]!
  assert.equal(result.type, 'tool-result')
  assert.deepEqual(result.output, { type: 'text', value: 'image/png image, 1x1 px, 10 bytes' })
  const carried = messages[messages.indexOf(toolMsg) + 1]!
  assert.equal(carried.role, 'user')
  const parts = carried.content as Record<string, unknown>[]
  assert.equal(parts.length, 2)
  assert.match((parts[0] as { text: string }).text, /^Attached image\(s\) from tool result \(call-read-image\):$/)
  // Official CLI image wire shape, byte-identical to a user attachment.
  assert.deepEqual(parts[1], {
    type: 'image',
    image: `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`,
    mimeType: 'image/png',
  })
})

test('stream() carries a tool-result image exactly once and never without bytes', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const ref = imageRef()
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
  })
  // The same attachment twice in one result: one part on the wire, and the
  // result text is present so the tool message needs no descriptor.
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-sonnet-5',
    messages: [
      userMessage('compare these'),
      ...readImageTurn(ref, [{ type: 'image', attachment: ref }]),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const carried = messages[messages.length - 1]!
  assert.equal(carried.role, 'user')
  const parts = carried.content as Record<string, unknown>[]
  assert.equal(parts.filter((p) => p.type === 'image').length, 1)
  const toolMsg = messages.find((m) => m.role === 'tool')!
  assert.equal(((toolMsg.content as Record<string, unknown>[])[0]!.output as { value: string }).value, 'image/png image, 1x1 px, 10 bytes')
})

test('stream() gives an image-only tool result a non-empty tool message', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const ref = imageRef()
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
  })
  const callId = ToolCallId('call-image-only')
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-sonnet-5',
    messages: [
      userMessage('look'),
      { id: messageId(),
        role: 'assistant',
        content: [{ type: 'tool-call', id: callId, name: 'read_image', arguments: '{}' }],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(callId, [{ type: 'image', attachment: ref }], false),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const toolMsg = messages.find((m) => m.role === 'tool')!
  const output = ((toolMsg.content as Record<string, unknown>[])[0]!.output as { value: string }).value
  assert.notEqual(output, '')
  assert.match(output, /attached image/)
  const carried = messages[messages.indexOf(toolMsg) + 1]!
  const parts = carried.content as Record<string, unknown>[]
  // The tool text cannot state the dimensions, so the note carries them.
  assert.match((parts[0] as { text: string }).text, /^Attached image\(s\) from tool result \(call-image-only\): 1x1 px$/)
})

test('openai protocol carries tool-result images as a following user message (issue #30)', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  const ref = imageRef()
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
  })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages: [userMessage('what is in /tmp/a.png?'), ...readImageTurn(ref)],
  }))

  const messages = capturedBody!.messages as Record<string, unknown>[]
  // Chat Completions accepts no image part under `role: 'tool'`, so the tool
  // message carries the text and the image follows as a user message.
  const toolMsg = messages.find((m) => m.role === 'tool')!
  assert.equal(toolMsg.content, 'image/png image, 1x1 px, 10 bytes')
  const carried = messages[messages.indexOf(toolMsg) + 1]!
  assert.equal(carried.role, 'user')
  const parts = carried.content as Record<string, unknown>[]
  assert.match((parts[0] as { text: string }).text, /^Attached image\(s\) from tool result \(call-read-image\):$/)
  assert.deepEqual(parts[1], {
    type: 'image_url',
    image_url: { url: `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}` },
  })
})

test('stream() keeps parallel tool results consecutive before their image carriers', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const refA = { ...imageRef(), attachmentId: AttachmentId('sha256:test-image-a') }
  const refB = { ...imageRef(), attachmentId: AttachmentId('sha256:test-image-b') }
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () =>
      fakeAttachments({ [refA.attachmentId]: pngBytes, [refB.attachmentId]: pngBytes }),
  })
  // Two parallel read_image calls each answered with an image-bearing result —
  // the shape that used to interleave the carrier between the tool results and
  // break the gateway's consecutive-tool pairing check.
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages: [
      userMessage('read both files'),
      { id: messageId(),
        role: 'assistant',
        content: [
          { type: 'tool-call', id: ToolCallId('call-a'), name: 'read_image', arguments: '{"file_path":"/tmp/a.png"}' },
          { type: 'tool-call', id: ToolCallId('call-b'), name: 'read_image', arguments: '{"file_path":"/tmp/b.png"}' },
        ],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(ToolCallId('call-a'), [{ type: 'text', text: 'a' }, { type: 'image', attachment: refA }], false),
      toolMessage(ToolCallId('call-b'), [{ type: 'text', text: 'b' }, { type: 'image', attachment: refB }], false),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  // Both tool results must come out consecutive; the carried images follow only afterwards.
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'user', 'user'])
  const tools = messages.filter((m) => m.role === 'tool')
  const callIds = tools.map((m) => (((m.content as Record<string, unknown>[])[0]! as { toolCallId: string }).toolCallId))
  assert.deepEqual(callIds, ['call-a', 'call-b'])
  const carried = messages.slice(-2) as Record<string, unknown>[]
  for (const [index, msg] of carried.entries()) {
    const parts = msg.content as Record<string, unknown>[]
    // Each carrier names its OWN call: the ids are what tie the grouped
    // images back to the tool results they came out of.
    assert.match((parts[0] as { text: string }).text, new RegExp(`^Attached image\\(s\\) from tool result \\(${callIds[index]}\\):`))
    assert.equal(parts[1]!.type, 'image')
  }
  assert.notEqual(callIds[0], callIds[1])
})

test('openai protocol groups carried images after the whole parallel tool turn', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  const refA = { ...imageRef(), attachmentId: AttachmentId('sha256:test-image-a') }
  const refB = { ...imageRef(), attachmentId: AttachmentId('sha256:test-image-b') }
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () =>
      fakeAttachments({ [refA.attachmentId]: pngBytes, [refB.attachmentId]: pngBytes }),
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: 'openai' as const,
    }),
  })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages: [
      userMessage('read both files'),
      { id: messageId(),
        role: 'assistant',
        content: [
          { type: 'tool-call', id: ToolCallId('call-a'), name: 'read_image', arguments: '{"file_path":"/tmp/a.png"}' },
          { type: 'tool-call', id: ToolCallId('call-b'), name: 'read_image', arguments: '{"file_path":"/tmp/b.png"}' },
        ],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(ToolCallId('call-a'), [{ type: 'text', text: 'a' }, { type: 'image', attachment: refA }], false),
      toolMessage(ToolCallId('call-b'), [{ type: 'text', text: 'b' }, { type: 'image', attachment: refB }], false),
    ],
  }))

  const messages = capturedBody!.messages as Record<string, unknown>[]
  // The flat list keeps the two tool messages adjacent; both carriers follow last.
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'user', 'user'])
  const tools = messages.filter((m) => m.role === 'tool')
  assert.deepEqual(tools.map((m) => m.tool_call_id), ['call-a', 'call-b'])
  const carried = messages.slice(-2) as Record<string, unknown>[]
  for (const [index, msg] of carried.entries()) {
    const parts = msg.content as Record<string, unknown>[]
    // Same per-call naming as the CLI transport, so both wires let the model
    // tie a grouped image back to its own tool result.
    assert.match((parts[0] as { text: string }).text, new RegExp(`^Attached image\\(s\\) from tool result \\(${tools[index]!.tool_call_id as string}\\):`))
    assert.equal((parts[1] as { type: string }).type, 'image_url')
  }
})

test('stream() names a remapped call id in the carrier note, not the harness id', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  // The note must name the id the MODEL saw. An overlong cross-provider id is
  // remapped to a short wire alias (issue #23), so naming the harness-side id
  // would point at a call that is nowhere in the request being read.
  const longId = ToolCallId(`opencode-${'y'.repeat(80)}`)
  assert.ok(longId.length > 64)
  const ref = imageRef()
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
  })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages: [
      userMessage('read it'),
      { id: messageId(),
        role: 'assistant',
        content: [{ type: 'tool-call', id: longId, name: 'read_image', arguments: '{"file_path":"/tmp/a.png"}' }],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(longId, [{ type: 'text', text: 'a' }, { type: 'image', attachment: ref }], false),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const wireId = ((messages.find((m) => m.role === 'tool')!.content as Record<string, unknown>[])[0]! as { toolCallId: string }).toolCallId
  assert.equal(wireId.length <= 64, true)
  const carrier = messages.find((m) => m.role === 'user' && JSON.stringify(m.content).includes('Attached image'))!
  const note = ((carrier.content as Record<string, unknown>[])[0]! as { text: string }).text
  assert.match(note, new RegExp(`^Attached image\\(s\\) from tool result \\(${wireId}\\):`))
  assert.ok(!note.includes(longId), 'the note names the wire alias, not the overlong harness id')
})

test('both transports drop a user message that converted to nothing', async () => {
  // The two converters disagreed here: the CLI emitted `{ role: 'user', content:
  // [] }` and the Provider API dropped the message. An empty content array is a
  // needless gateway-compat risk, so both transports now drop it — including
  // when the emptiness comes only from blocks this adapter never puts on the wire.
  const ref = imageRef()
  for (const protocol of ['cli', 'openai'] as const) {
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
      resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
      ...(protocol === 'openai'
        ? {
            options: () => ({
              apiBase: 'https://api.commandcode.ai',
              workingDir: '/tmp/project',
              modelsCachePath: '',
              requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
              streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
              protocol: 'openai' as const,
            }),
          }
        : {}),
    })
    await collect(adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [
        userMessage('read it'),
        ...readImageTurn(ref, []),
        // Both spellings of "nothing to send": a genuinely empty content list,
        // and one whose only block is dropped during conversion.
        { id: messageId(), role: 'user', content: [], source: { kind: 'user' } },
        { role: 'user', content: [{ type: 'reasoning', text: 'thinking' }], source: { kind: 'user' } } as never,
        userMessage('and now?'),
      ],
    }))

    const messages = (protocol === 'openai'
      ? capturedBody!.messages
      : (capturedBody!.params as Record<string, unknown>).messages) as Record<string, unknown>[]
  // Nothing on the wire converted to empty, and the pending carrier was still flushed.
    assert.deepEqual(
      messages.map((m) => m.role),
      ['user', 'assistant', 'tool', 'user', 'user'],
      `${protocol}: empty user messages must be dropped and the carrier kept`,
    )
    const carried = messages.filter((m) => m.role === 'user')
    assert.match(JSON.stringify(carried[1]), /Attached image/)
    assert.match(JSON.stringify(messages.at(-1)), /and now\?/)
  }
})

test('the tool-group invariant detects the interleaving it exists for', () => {
  // A validator that can never fail would pass every history below for the wrong
  // reason, so feed it the two orderings that matter: the pre-fix #33 shape (a
  // carrier between the tool results) is caught, the fixed ordering is clean.
  const interleaved = [
    { role: 'user' },
    { role: 'assistant', tool_calls: [{ id: 'call-a' }, { id: 'call-b' }] },
    { role: 'tool', tool_call_id: 'call-a' },
    { role: 'user', content: [{ type: 'text', text: 'Attached image(s) from tool result (call-a):' }] },
    { role: 'tool', tool_call_id: 'call-b' },
  ]
  const violations = toolGroupViolations(interleaved)
  assert.equal(violations.length, 1, 'the interleaved group must be reported')
  assert.match(violations[0]!, /answered consecutively by \[call-a\]/)
  assert.match(violations[0]!, /left unanswered \[call-b\]/)
  assert.match(violations[0]!, /answered after the gap/)

  // Nothing answered at all is caught too, and the grouped ordering is clean.
  assert.equal(toolGroupViolations([
    { role: 'assistant', tool_calls: [{ id: 'call-a' }] },
    { role: 'user', content: 'hi' },
  ]).length, 1)
  // A fully answered group that ENDS the list is clean: the scan must stop at
  // the end of the array rather than read past it.
  assert.deepEqual(toolGroupViolations([
    { role: 'assistant', tool_calls: [{ id: 'call-a' }] },
    { role: 'tool', tool_call_id: 'call-a' },
  ]), [])
  assert.deepEqual(toolGroupViolations([
    { role: 'assistant', tool_calls: [{ id: 'call-a' }, { id: 'call-b' }] },
    { role: 'tool', tool_call_id: 'call-a' },
    { role: 'tool', tool_call_id: 'call-b' },
    { role: 'user', content: [{ type: 'text', text: 'Attached image(s) from tool result (call-a):' }] },
    { role: 'user', content: [{ type: 'text', text: 'Attached image(s) from tool result (call-b):' }] },
  ]), [])
})

test('both transports answer every parallel tool group consecutively', async () => {
  // Checked once over a table of real histories: the gateway rule is a property of
  // the whole message list, so the interesting failures (a carrier landing inside
  // a group, a group split across a user turn) only show up that way.
  const ids = ['sha256:order-a', 'sha256:order-b', 'sha256:order-c', 'sha256:order-d']
  const images = Object.fromEntries(ids.map((id) => [id, pngBytes]))
  const refs = ids.map((attachmentId) => ({ ...imageRef(), attachmentId }))
  const [refA, refB, refC, refD] = refs as [ImageAttachmentRef, ImageAttachmentRef, ImageAttachmentRef, ImageAttachmentRef]

  const histories: { name: string; messages: Message[] }[] = [
    { name: 'one text-only result', messages: [userMessage('go'), ...parallelTurn(['c1'], [{ text: 'done' }])] },
    { name: 'one image result (#30 shape)', messages: [userMessage('go'), ...parallelTurn(['c1'], [{ text: 'a', images: [refA] }])] },
    { name: 'two image results (#33 shape)', messages: [userMessage('go'), ...parallelTurn(['c1', 'c2'], [{ text: 'a', images: [refA] }, { text: 'b', images: [refB] }])] },
    { name: 'three image results', messages: [userMessage('go'), ...parallelTurn(['c1', 'c2', 'c3'], [{ images: [refA] }, { text: 'b', images: [refB] }, { images: [refC] }])] },
    { name: 'a group mixing image and text results', messages: [userMessage('go'), ...parallelTurn(['c1', 'c2'], [{ text: 'text only' }, { images: [refB] }])] },
    { name: 'an error result carrying an image', messages: [userMessage('go'), ...parallelTurn(['c1', 'c2'], [{ text: 'failed', images: [refA], isError: true }, { text: 'ok' }])] },
    {
      name: 'two parallel groups in one conversation',
      messages: [
        userMessage('go'),
        ...parallelTurn(['c1', 'c2'], [{ images: [refA] }, { images: [refB] }]),
        ...parallelTurn(['c3', 'c4'], [{ images: [refC] }, { images: [refD] }], { assistantText: 'reading more' }),
      ],
    },
    {
      name: 'a group followed by a later user turn',
      messages: [
        userMessage('go'),
        ...parallelTurn(['c1', 'c2'], [{ images: [refA] }, { images: [refB] }]),
        userMessage('and now?'),
        ...parallelTurn(['c3'], [{ text: 'ok' }]),
      ],
    },
    {
      name: 'a group with an unpaired extra result',
      messages: [
        userMessage('go'),
        ...parallelTurn(['c1', 'c2'], [{ images: [refA] }, { images: [refB] }]),
        toolMessage(ToolCallId('c-orphan'), [{ type: 'text', text: 'orphan' }, { type: 'image', attachment: refC }], false),
      ],
    },
    {
      name: 'assistant text alongside parallel image calls',
      messages: [userMessage('go'), ...parallelTurn(['c1', 'c2'], [{ images: [refA] }, { images: [refB] }], { assistantText: 'let me look' })],
    },
  ]

  for (const protocol of ['cli', 'openai'] as const) {
    for (const history of histories) {
      const wire = await captureWire(protocol, history.messages, images)
      assertToolGroupsAnswered(wire, `${protocol} · ${history.name}`)
    }
  }
})

test('stream() leaves text-only tool results untouched', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const callId = ToolCallId('call-bash')
  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4-flash',
    messages: [
      userMessage('list files'),
      { id: messageId(),
        role: 'assistant',
        content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: '{}' }],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(callId, [{ type: 'text', text: 'file1' }], false),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'tool'])
})

test('stream() drops images of an unpaired tool result with the result itself', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const ref = imageRef()
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
  })
  // No assistant tool-call pairs this result, so neither the result nor its
  // image may reach the wire (an orphan image would be unexplainable).
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-sonnet-5',
    messages: [
      userMessage('hi'),
      toolMessage(ToolCallId('call-orphan'), [{ type: 'text', text: 'x' }, { type: 'image', attachment: ref }], false),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  assert.deepEqual(messages.map((m) => m.role), ['user'])
  assert.ok(!JSON.stringify(messages).includes('Attached image'))
})

test('stream() refuses images for models without Vision capability', async () => {  const adapter = makeAdapter()
  const withImage: Message = { id: messageId(),
    role: 'user',
    content: [{ type: 'image', attachment: imageRef() }],
    source: { kind: 'user' },
  }
  // 'deepseek/deepseek-v4-flash' is a text-only model per the official registry.
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4-flash', messages: [withImage] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string }
      return e.code === 'UNSUPPORTED_CONTENT' && /does not support image input/.test(e.message ?? '')
    },
  )
})

test('stream() requires the durable attachment service for image input', async () => {
  // claude-sonnet-5 has Vision, but no resolveAttachments is provided.
  const adapter = makeAdapter()
  const withImage: Message = { id: messageId(),
    role: 'user',
    content: [{ type: 'image', attachment: imageRef() }],
    source: { kind: 'user' },
  }
  await assert.rejects(
    collect(adapter.stream({ provider: 'commandcode', model: 'claude-sonnet-5', messages: [withImage] })),
    (err: unknown) => {
      const e = err as { code?: string; message?: string }
      return e.code === 'UNSUPPORTED_CONTENT' && /attachment service/.test(e.message ?? '')
    },
  )
})

test('stream() sends images in the official Command Code wire format', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const ref = imageRef()
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
  })
  const withImage: Message = { id: messageId(),
    role: 'user',
    content: [
      { type: 'text', text: 'what is in this image?' },
      { type: 'image', attachment: ref },
    ],
    source: { kind: 'user' },
  }
  await collect(adapter.stream({ provider: 'commandcode', model: 'claude-sonnet-5', messages: [withImage] }))

  const params = capturedBody!.params as Record<string, unknown>
  const userMsg = (params.messages as Record<string, unknown>[]).find((m) => m.role === 'user')!
  const parts = userMsg.content as Record<string, unknown>[]
  assert.equal(parts.length, 2)
  assert.deepEqual(parts[0], { type: 'text', text: 'what is in this image?' })
  assert.deepEqual(parts[1], {
    type: 'image',
    image: `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`,
    mimeType: 'image/png',
  })
})

// ---------------------------------------------------------------------------
// Request image versions and visual-token pricing (C2, C3)
//
// An attachment is stored NORMALIZED, not request-ready: a provider request must
// carry the REQUEST VERSION encoded to the route target (`readImageRequest()`).
// On this route that is not cosmetic — both transports inline every historical
// image as base64, so the version's bytes are what the body, the context window
// and the gateway's ~50 MB cap pay for, and the same target is what the
// visual-token price is computed at.
// ---------------------------------------------------------------------------

/** An AttachmentStore stub that answers a distinct request version and records every target. */
function versionedAttachments(
  images: Record<string, Uint8Array>,
  versionBytes: Uint8Array,
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' = 'image/png',
): { store: AttachmentStore; targets: { ref: ImageAttachmentRef; target: Record<string, number> }[] } {
  const targets: { ref: ImageAttachmentRef; target: Record<string, number> }[] = []
  const store = {
    ...(fakeAttachments(images) as unknown as Record<string, unknown>),
    async readImageRequest(ref: ImageAttachmentRef, target: Record<string, number>) {
      targets.push({ ref, target })
      return {
        ref,
        data: versionBytes,
        mediaType,
        bytes: versionBytes.length,
        width: target.width,
        height: target.height,
      }
    },
  } as unknown as AttachmentStore
  return { store, targets }
}

test('stream() sends the request version of an image at the documented target (C2)', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return okStream('cli')
  }) as unknown as typeof fetch

  // A 2880x1800 Retina screenshot whose stored payload and request version
  // differ, so which one reached the wire is unambiguous.
  const ref = { ...sizedImageRef(0, pngBytes.length), width: 2880, height: 1800 }
  const version = Uint8Array.from([...pngBytes, 9])
  const { store, targets } = versionedAttachments({ [ref.attachmentId]: sizedImageBytes(0) }, version)
  const adapter = makeAdapter({ fetchImpl, resolveAttachments: () => store })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'claude-sonnet-5',
    messages: [{
      id: messageId(),
      role: 'user',
      content: [{ type: 'text', text: 'shot' }, { type: 'image', attachment: ref }],
      source: { kind: 'user' },
    }],
  }))

  // 1568 px long edge with the aspect kept, plus the encoded-byte budget.
  assert.deepEqual(targets.map((call) => call.target), [{
    width: 1568,
    height: 980,
    maxBytes: 1024 * 1024,
    maxImageBytes: 1024 * 1024,
    imageTargetBytes: 1024 * 1024,
  }])
  const wire = (capturedBody!.params as { messages: Record<string, unknown>[] }).messages
  const part = (wire.find((m) => m.role === 'user')!.content as Record<string, unknown>[])[1]!
  assert.equal(part.image, `data:image/png;base64,${Buffer.from(version).toString('base64')}`)
  assert.equal(part.mimeType, 'image/png')
})

for (const protocol of ['cli', 'openai'] as const) {
  test(`${protocol} labels a transcoded request image with its actual media type`, async () => {
    let capturedBody: Record<string, unknown> | undefined
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body))
      return okStream(protocol)
    }) as unknown as typeof fetch
    const ref = imageRef() // Stored as PNG; the request version is JPEG.
    const version = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])
    const { store } = versionedAttachments({ [ref.attachmentId]: pngBytes }, version, 'image/jpeg')
    const adapter = makeAdapter({
      fetchImpl,
      resolveAttachments: () => store,
      ...(protocol === 'openai' ? { options: OPENAI_OPTIONS } : {}),
    })
    await collect(adapter.stream({
      provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash',
      messages: [{ id: messageId(), role: 'user', content: [{ type: 'image', attachment: ref }], source: { kind: 'user' } }],
    }))
    assert.ok(capturedBody)
    const [part] = userParts(capturedBody, protocol)
    assert.ok(part)
    const expectedUrl = `data:image/jpeg;base64,${Buffer.from(version).toString('base64')}`
    if (protocol === 'cli') {
      assert.deepEqual(part, { type: 'image', image: expectedUrl, mimeType: 'image/jpeg' })
    } else {
      assert.deepEqual(part, { type: 'image_url', image_url: { url: expectedUrl } })
    }
  })
}

test('openai protocol sends the request version too (C2)', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return okStream('openai')
  }) as unknown as typeof fetch

  const ref = { ...sizedImageRef(0, pngBytes.length), width: 2880, height: 1800 }
  const version = Uint8Array.from([...pngBytes, 9])
  const { store } = versionedAttachments({ [ref.attachmentId]: sizedImageBytes(0) }, version)
  const adapter = makeAdapter({ fetchImpl, options: OPENAI_OPTIONS, resolveAttachments: () => store })
  await collect(adapter.stream({
    provider: 'commandcode',
    // Not a Claude id: those are Messages-only, so they take the CLI transport even
    // under a forced `'openai'` preference (see `resolveProtocol()`).
    model: 'gpt-5.4',
    messages: [{
      id: messageId(),
      role: 'user',
      content: [{ type: 'text', text: 'shot' }, { type: 'image', attachment: ref }],
      source: { kind: 'user' },
    }],
  }))

  const part = userParts(capturedBody!, 'openai').find((entry) => entry.type === 'image_url')!
  assert.equal(
    (part.image_url as { url: string }).url,
    `data:image/png;base64,${Buffer.from(version).toString('base64')}`,
  )
})

test('imageRequestPricing() prices a retained image at its request target (C3)', () => {
  const pricing = makeAdapter().imageRequestPricing('commandcode', 'claude-sonnet-5')
  assert.ok(pricing !== undefined)
  const ref = { ...sizedImageRef(0, pngBytes.length), width: 2880, height: 1800 }
  const [price] = pricing!.priceImages([{ type: 'image', attachment: ref }])
  // Anthropic's rule at the target this route would send: 1568x980.
  assert.equal(price!.visualTokens, Math.ceil((1568 * 980) / 750))
  // The pixels are inlined, so a retained occurrence carries no model-visible text.
  assert.equal(price!.text, '')
  // The token meter throws unless one price comes back per occurrence, in order.
  assert.equal(pricing!.priceImages([
    { type: 'image', attachment: ref },
    { type: 'image', attachment: ref },
  ]).length, 2)
})

test('imageRequestTarget() reports the request target, not the normalized original (C3)', () => {
  const adapter = makeAdapter()
  const ref = { ...sizedImageRef(0, pngBytes.length), width: 2880, height: 1800 }
  // 路由把每张请求图重新编码到 1568 长边 + 1 MiB 上限，基类默认却回答归一化原图
  //（2880x1800 与原始字节数）。宿主的截图调用方走 ctx.llm.imageRequestTarget()，
  // 所以要暴露请求侧真正使用的目标，且必须与请求侧逐字一致。
  assert.deepEqual(adapter.imageRequestTarget('commandcode', 'claude-sonnet-5', ref), requestImageTarget(ref))
  const target = adapter.imageRequestTarget('commandcode', 'claude-sonnet-5', ref)
  assert.equal(target.width, 1568)
  assert.equal(target.height, 980)
  assert.equal(target.maxBytes, 1024 * 1024)
  assert.equal(target.maxImageBytes, 1024 * 1024)
  assert.equal(target.imageTargetBytes, 1024 * 1024)
})

test('imageRequestPricing() prices an offloaded occurrence as its placeholder (C3)', () => {
  const pricing = makeAdapter().imageRequestPricing('commandcode', 'claude-sonnet-5')!
  const ref = sizedImageRef(0, pngBytes.length)
  const [price] = pricing.priceImages([{ type: 'image', attachment: ref, offloaded: true }])
  // The surface renders this one as text in every later request, so it costs no
  // vision tokens and is priced by the caller's text estimator instead.
  assert.equal(price!.visualTokens, 0)
  assert.match(price!.text, /image omitted to fit request image limits/)
  // A retained occurrence still costs at least one token rather than rounding
  // to zero, even for a 1x1 image.
  const [retained] = pricing.priceImages([{ type: 'image', attachment: ref }])
  assert.equal(retained!.visualTokens, 1)
  assert.equal(retained!.text, '')
})

test('imageRequestPricing() prices a text-only route as placeholder text (C3)', () => {
  const model = 'deepseek/deepseek-v4-pro'
  assert.ok(!KNOWN_IMAGE_MODELS.has(model), 'the case under test needs a model outside the Vision snapshot')
  const pricing = makeAdapter().imageRequestPricing('commandcode', model)!
  const ref = sizedImageRef(0, pngBytes.length)
  const [price] = pricing.priceImages([{ type: 'image', attachment: ref }])
  assert.equal(price!.visualTokens, 0)
  assert.match(price!.text, /accepts text only/)
})

// ---------------------------------------------------------------------------
// Request image budget (issue #37)
//
// Both transports inline every historical image and the gateway caps a whole
// request body (measured ~50.17 MB, undocumented), so a session that crossed it
// failed EVERY later request on this route with 413. These tests pin the budget
// that keeps the recent tail and turns the oldest images into model-visible
// placeholders instead.
// ---------------------------------------------------------------------------

/** The core helper's eviction placeholder, as it opens in both transports. */
const PLACEHOLDER_PREFIX = '[image omitted to fit request image limits'

/**
 * An image reference DECLARING `bytes` normalized bytes: the budget accounts
 * declared sizes, so a test crosses the cap without allocating megabytes. The
 * stored payload's last byte is the index, which is how a test names the
 * occurrences that survived.
 */
function sizedImageRef(index: number, bytes: number): ImageAttachmentRef {
  return {
    attachmentId: AttachmentId(`sha256:budget-image-${index}`),
    mediaType: 'image/png',
    bytes,
    width: 4,
    height: 4,
  }
}

/** The stored bytes of `sizedImageRef(index, …)`; the last byte is the index. */
function sizedImageBytes(index: number): Uint8Array {
  return Uint8Array.from([...pngBytes, index])
}

/** One user message per image, oldest first — the shape a screenshot loop builds. */
function imageHistory(sizes: number[]): { messages: Message[]; images: Record<string, Uint8Array> } {
  const messages: Message[] = []
  const images: Record<string, Uint8Array> = {}
  for (const [index, bytes] of sizes.entries()) {
    const ref = sizedImageRef(index, bytes)
    images[ref.attachmentId] = sizedImageBytes(index)
    messages.push({
      id: messageId(),
      role: 'user',
      content: [{ type: 'text', text: `shot ${index}` }, { type: 'image', attachment: ref }],
      source: { kind: 'user' },
    })
  }
  return { messages, images }
}

/**
 * Drive one history through a transport against a fetch stub whose answer depends
 * on the attempt number, returning every request body the adapter issued plus the
 * error `stream()` ended with (undefined on success). What each ATTEMPT carried
 * is the observable the 413 ladder is about, so a success-only capture helper
 * cannot express these tests.
 */
async function runAttempts(
  protocol: 'cli' | 'openai',
  messages: Message[],
  images: Record<string, Uint8Array>,
  status: (attempt: number) => number = () => 200,
  imageOffload?: SurfaceImagePolicy,
  offloadSeenImagesForCache = false,
): Promise<{ bodies: Record<string, unknown>[]; error?: unknown }> {
  const bodies: Record<string, unknown>[] = []
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    const code = status(bodies.length)
    return code === 200
      ? okStream(protocol)
      : new Response('{"error":{"message":"request entity too large"}}', { status: code })
  }) as unknown as typeof fetch
  const adapter = makeAdapter({
    fetchImpl,
    resolveAttachments: () => fakeAttachments(images),
    ...(imageOffload === undefined ? {} : { imageOffload }),
    ...(protocol === 'openai' || offloadSeenImagesForCache
      ? { options: () => ({ ...OPENAI_OPTIONS(), protocol, offloadSeenImagesForCache }) }
      : {}),
  })
  let error: unknown
  try {
    await collect(adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      messages,
    }))
  } catch (thrown) {
    error = thrown
  }
  return { bodies, error }
}

test('opt-in CLI cache mitigation durably offloads only images this model has already seen', async () => {
  const first = sizedImageRef(0, pngBytes.length)
  const second = sizedImageRef(1, pngBytes.length)
  const images = { [first.attachmentId]: sizedImageBytes(0), [second.attachmentId]: sizedImageBytes(1) }
  const makeHistory = (oldOffloaded: boolean): Message[] => [
    { id: messageId(), role: 'user', content: [
      { type: 'text', text: 'first image' },
      { type: 'image', attachment: first, ...(oldOffloaded ? { offloaded: true as const } : {}) },
    ], source: { kind: 'user' } },
    { id: messageId(), role: 'assistant', content: [{ type: 'text', text: 'I saw it.' }],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' } },
    { id: messageId(), role: 'user', content: [
      { type: 'text', text: 'second image' }, { type: 'image', attachment: second },
    ], source: { kind: 'user' } },
  ]
  const pending = await runAttempts('cli', makeHistory(false), images, undefined, undefined, true)
  assert.equal(pending.bodies.length, 0, 'surface must commit the offload before any request is sent')
  assert.equal((pending.error as { code?: string }).code, 'IMAGE_OFFLOAD_REQUIRED')
  assert.match((pending.error as { message?: string }).message ?? '', /1 already-seen oldest image/)

  const retried = await runAttempts('cli', makeHistory(true), images, undefined, undefined, true)
  assert.equal(retried.error, undefined)
  assert.deepEqual(survivingImageIndices(retried.bodies[0]!, 'cli'), [1])
  assert.equal(placeholderTexts(retried.bodies[0]!, 'cli').length, 1)

  const disabled = await runAttempts('cli', makeHistory(false), images)
  assert.equal(disabled.error, undefined)
  assert.deepEqual(survivingImageIndices(disabled.bodies[0]!, 'cli'), [0, 1])
  const providerApi = await runAttempts('openai', makeHistory(false), images, undefined, undefined, true)
  assert.equal(providerApi.error, undefined)
  assert.deepEqual(survivingImageIndices(providerApi.bodies[0]!, 'openai'), [0, 1])
})

test('cache mitigation does not offload an image before the selected model has seen it', async () => {
  const ref = sizedImageRef(0, pngBytes.length)
  const image = { id: messageId(), role: 'user' as const,
    content: [{ type: 'image' as const, attachment: ref }], source: { kind: 'user' as const } }
  const otherModel = { id: messageId(), role: 'assistant' as const,
    content: [{ type: 'text' as const, text: 'another model answered' }],
    source: { kind: 'model' as const, provider: 'commandcode', model: 'another-model' } }
  for (const messages of [[image], [image, otherModel]]) {
    const result = await runAttempts('cli', messages, { [ref.attachmentId]: sizedImageBytes(0) }, undefined, undefined, true)
    assert.equal(result.error, undefined)
    assert.deepEqual(survivingImageIndices(result.bodies[0]!, 'cli'), [0])
  }
})

test('cache mitigation does not count image blocks the engine cannot durably offload', async () => {
  const ref = sizedImageRef(0, pngBytes.length)
  const assistantWithImage: Message = {
    id: messageId(), role: 'assistant',
    content: [{ type: 'image', attachment: ref }],
    source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' },
  }
  const answer: Message = {
    id: messageId(), role: 'assistant', content: [{ type: 'text', text: 'Done.' }],
    source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' },
  }
  const result = await runAttempts('cli', [assistantWithImage, answer, userMessage('Continue')],
    { [ref.attachmentId]: sizedImageBytes(0) }, undefined, undefined, true)
  assert.equal(result.error, undefined)
  assert.equal(result.bodies.length, 1)
})

test('Go-plan Provider API fallback requests durable image offload before posting CLI history', async () => {
  const ref = sizedImageRef(0, pngBytes.length)
  const paths: string[] = []
  const adapter = makeAdapter({
    options: () => ({ ...OPENAI_OPTIONS(), offloadSeenImagesForCache: true }),
    resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: sizedImageBytes(0) }),
    fetchImpl: (async (input: RequestInfo | URL) => {
      paths.push(new URL(String(input)).pathname)
      return new Response(JSON.stringify({ error: { code: 'upgrade_required', message: 'Go plan has no API access' } }), {
        status: 403, headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch,
  })
  const messages: Message[] = [
    { id: messageId(), role: 'user', content: [{ type: 'image', attachment: ref }], source: { kind: 'user' } },
    { id: messageId(), role: 'assistant', content: [{ type: 'text', text: 'I saw it.' }],
      source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' } },
    userMessage('Continue'),
  ]
  await assert.rejects(collect(adapter.stream({
    provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages,
  })), (error: unknown) => (error as { code?: string }).code === 'IMAGE_OFFLOAD_REQUIRED')
  assert.deepEqual(paths, ['/provider/v1/chat/completions'])
})

/** The parts of every user message in one captured body, either transport. */
function userParts(
  body: Record<string, unknown>,
  protocol: 'cli' | 'openai',
): Record<string, unknown>[] {
  const messages = (protocol === 'openai'
    ? body.messages
    : (body.params as Record<string, unknown>).messages) as Record<string, unknown>[]
  return messages
    .filter((m) => m.role === 'user' && Array.isArray(m.content))
    .flatMap((m) => m.content as Record<string, unknown>[])
}

/** The `sizedImageRef` indices a captured body still carries as real pixels. */
function survivingImageIndices(
  body: Record<string, unknown>,
  protocol: 'cli' | 'openai',
): number[] {
  return userParts(body, protocol)
    .filter((p) => p.type === 'image' || p.type === 'image_url')
    .map((p) => {
      const data = p.type === 'image'
        ? (p.image as string).split(',')[1]!
        : (p.image_url as { url: string }).url.split(',')[1]!
      const bytes = Buffer.from(data, 'base64')
      return bytes[bytes.length - 1]!
    })
}

/** The eviction placeholders a captured body carries, in wire order. */
function placeholderTexts(
  body: Record<string, unknown>,
  protocol: 'cli' | 'openai',
): string[] {
  return userParts(body, protocol)
    .filter((p) => p.type === 'text')
    .map((p) => p.text as string)
    .filter((text) => text.startsWith(PLACEHOLDER_PREFIX))
}

test('stream() sends every image while the history is inside the image budget', async () => {
  // Twenty small screenshots: far below both the count and the byte budget, so
  // the projection must be a no-op and the wire byte-identical to before.
  const { messages, images } = imageHistory(Array.from({ length: 20 }, () => pngBytes.length))
  const { bodies, error } = await runAttempts('cli', messages, images)

  assert.equal(error, undefined)
  assert.equal(bodies.length, 1)
  assert.equal(placeholderTexts(bodies[0]!, 'cli').length, 0)
  assert.deepEqual(survivingImageIndices(bodies[0]!, 'cli'), [...Array(20).keys()])
})

test('stream() asks for an offload once the history exceeds the image-count budget (issue #37)', async () => {
  // 61 images: one past the 60-image budget, and the 30-count quantum names the
  // oldest 30 at once. The route reports the shortfall so the session can record
  // the omission durably rather than evicting on its own.
  const { messages, images } = imageHistory(Array.from({ length: 61 }, () => pngBytes.length))
  const { bodies, error } = await runAttempts('cli', messages, images)

  assert.equal(bodies.length, 0, 'nothing is sent until the surface has recorded the omission')
  const e = error as { code?: string; failure?: { offloadImages?: number } }
  assert.equal(e.code, 'IMAGE_OFFLOAD_REQUIRED')
  assert.equal(e.failure?.offloadImages, 30)
})

test('stream() counts the encoded bytes of the request rung (issue #37)', async () => {
  // Ten images of 4 MiB each: ~53 MiB of base64, past the 32 MiB budget. The byte
  // accounting is the encoded size the wire carries, not the stored one, so the
  // shortfall is real regardless of the count budget.
  const { messages, images } = imageHistory(Array.from({ length: 10 }, () => 4 * 1024 * 1024))
  const { bodies, error } = await runAttempts('cli', messages, images)

  assert.equal(bodies.length, 0)
  const e = error as { code?: string; failure?: { offloadImages?: number } }
  assert.equal(e.code, 'IMAGE_OFFLOAD_REQUIRED')
  assert.ok((e.failure?.offloadImages ?? 0) > 0, 'a history past the byte budget must name occurrences to offload')
})

test('stream() counts images nested in a tool result (issue #37)', async () => {
  // A vision self-check loop's history in miniature: one huge `read_image` result.
  // It counts like any other occurrence, so the route reports it rather than
  // sending a body the gateway would refuse.
  const toolRef = sizedImageRef(0, 40 * 1024 * 1024)
  const { bodies, error } = await runAttempts(
    'cli',
    [userMessage('what is in /tmp/a.png?'), ...readImageTurn(toolRef)],
    { [toolRef.attachmentId]: sizedImageBytes(0) },
  )

  assert.equal(bodies.length, 0)
  const e = error as { code?: string; failure?: { offloadImages?: number } }
  assert.equal(e.code, 'IMAGE_OFFLOAD_REQUIRED')
  assert.ok((e.failure?.offloadImages ?? 0) > 0)
})

test('openai protocol applies the same image budget (issue #37)', async () => {
  const { messages, images } = imageHistory(Array.from({ length: 61 }, () => pngBytes.length))
  const { bodies, error } = await runAttempts('openai', messages, images)

  assert.equal(bodies.length, 0)
  assert.equal((error as { code?: string }).code, 'IMAGE_OFFLOAD_REQUIRED')
})

test('stream() reports a 413 as a request-size failure and never resends an image-free body (issue #37)', async () => {
  // No images: there is nothing for the budget to evict, so a second attempt
  // would send a byte-identical body and only burn a round trip.
  const { bodies, error } = await runAttempts('cli', [userMessage('hello there')], {}, () => 413)

  assert.equal(bodies.length, 1)
  const e = error as { code?: string; message?: string; failure?: { status?: number } }
  assert.equal(e.code, 'PROVIDER_HTTP_ERROR')
  assert.equal(e.failure?.status, 413)
  assert.match(e.message ?? '', /413/)
  assert.match(e.message ?? '', /size limit/)
  // Bilingual, like the 401 branch: the harness renders it verbatim.
  assert.match(e.message ?? '', /请求体超过服务端的体积上限/)
})

// ---------------------------------------------------------------------------
// Request image offload on the >=0.1.6 durable contract (issue #43)
//
// dsh 0.1.6 moved the offload set from the adapter to the session surface:
// `projectOffloadedImages` renders the durable marks, and an over-budget history
// FAILS with `IMAGE_OFFLOAD_REQUIRED` + the count to offload instead of being
// edited inside the adapter. A default profile answers that failure with
// `dsh-compaction-image-offload`, which records one `image/offload` event, marks
// the oldest occurrences, and retries the step.
//
// These tests inject the two helpers, so they pin the CONTRACT the adapter
// speaks — which rung it reports, in what encoding, with which byte callback, and
// that it never evicts on its own there — rather than the core arithmetic, which
// the injected fake deliberately does not implement.
// ---------------------------------------------------------------------------

/** Recorded calls of {@link makeSurfacePolicy}, so a test can assert the contract. */
interface SurfacePolicyCalls {
  projected: number
  required: number
  budgets: Record<string, unknown>[]
  versionBytes: number[]
}

/**
 * Stand-in for the >=0.1.6 core helpers. `count` is what `requiredImageOffload`
 * answers (a number, or a function of the rung's budget so the 413 ladder can
 * answer per rung); every call's arguments are recorded.
 */
function makeSurfacePolicy(
  count: number | ((budget: Record<string, unknown>) => number) = 0,
): { policy: SurfaceImagePolicy; calls: SurfacePolicyCalls } {
  const calls: SurfacePolicyCalls = { projected: 0, required: 0, budgets: [], versionBytes: [] }
  // One cast at the seam: the engine's helpers are overloaded on Message vs
  // RequestMessage, which a single stub implementation cannot satisfy.
  const policy = {
    projectOffloadedImages(messages: readonly RequestMessage[], placeholder: (ref: ImageAttachmentRef) => string) {
      calls.projected += 1
      return messages.map((message) => {
        const content = message.content.map((block) =>
          block.type === 'image' && (block as { offloaded?: true }).offloaded === true
            ? { type: 'text' as const, text: placeholder(block.attachment) }
            : block)
        return content.every((block, index) => block === message.content[index])
          ? message
          : { ...message, content }
      })
    },
    requiredImageOffload(
      messages: readonly RequestMessage[],
      budget: Parameters<SurfaceImagePolicy['requiredImageOffload']>[1],
      versionBytes: Parameters<SurfaceImagePolicy['requiredImageOffload']>[2],
    ) {
      calls.required += 1
      calls.budgets.push(budget)
      for (const message of messages) {
        for (const block of message.content) {
          if (block.type === 'image' && (block as { offloaded?: true }).offloaded !== true) {
            calls.versionBytes.push(versionBytes(block))
          }
        }
      }
      return typeof count === 'function' ? count(budget) : count
    },
  } as unknown as SurfaceImagePolicy
  return { policy, calls }
}

test('stream() asks the surface to offload when a 0.1.6 engine reports an over-budget history (issue #43)', async () => {
  const { messages, images } = imageHistory(Array.from({ length: 61 }, () => pngBytes.length))
  const { policy, calls } = makeSurfacePolicy(30)
  const { bodies, error } = await runAttempts('cli', messages, images, () => 200, policy)

  // Nothing was sent: the route reports the shortfall instead of guessing, so
  // the harness can record the omission and retry with the surface updated.
  assert.equal(bodies.length, 0)
  const e = error as { code?: string; message?: string }
  assert.equal(e.code, 'IMAGE_OFFLOAD_REQUIRED')
  // The count travels twice: in `failure.offloadImages`, which is what
  // `dsh-compaction-image-offload` reads, and in the message — the only one observable here; the field itself is pinned by scripts/verify-engine-load.mjs.
  assert.match(e.message ?? '', /30 more oldest occurrence/)
  // The adapter speaks the STANDING rung, in the encoded form the wire carries,
  // and hands the counter the declared normalized size it would inline.
  assert.equal(calls.projected, 1)
  assert.equal(calls.required, 1)
  assert.deepEqual(calls.budgets[0], {
    representation: 'base64',
    maxBytes: 24 * 1024 * 1024,
    maxImages: 60,
    byteQuantum: 12 * 1024 * 1024,
    countQuantum: 30,
  })
  assert.deepEqual([...new Set(calls.versionBytes)], [pngBytes.length])
})

test("stream() renders the surface's durable offload marks as placeholders (issue #43)", async () => {
  // One image the surface already offloaded, one still retained. The marked one must
  // travel as placeholder text even though the history is far inside the budget —
  // a mark the adapter ignored would re-send evicted pixels.
  const goneRef = sizedImageRef(0, pngBytes.length)
  const keptRef = sizedImageRef(1, pngBytes.length)
  const gone = { type: 'image', attachment: goneRef, offloaded: true } as unknown as ContentBlock
  const messages: Message[] = [
    { id: messageId(), role: 'user', content: [{ type: 'text', text: 'first' }, gone], source: { kind: 'user' } },
    {
      id: messageId(),
      role: 'user',
      content: [{ type: 'text', text: 'second' }, { type: 'image', attachment: keptRef }],
      source: { kind: 'user' },
    },
  ]
  const { policy } = makeSurfacePolicy(0)
  const { bodies, error } = await runAttempts('cli', messages, {
    [goneRef.attachmentId]: sizedImageBytes(0),
    [keptRef.attachmentId]: sizedImageBytes(1),
  }, () => 200, policy)

  assert.equal(error, undefined)
  assert.equal(bodies.length, 1)
  assert.deepEqual(survivingImageIndices(bodies[0]!, 'cli'), [1])
  const placeholders = placeholderTexts(bodies[0]!, 'cli')
  assert.equal(placeholders.length, 1)
  assert.match(placeholders[0]!, /sha256:budget-image-0/)
})

test('stream() asks for the stricter rung when a 413 arrives on a 0.1.6 engine (issue #43)', async () => {
  const { messages, images } = imageHistory(Array.from({ length: 61 }, () => pngBytes.length))
  // Rung 0 fits (the fake answers 0); the gateway refuses the body anyway, so the
  // RETRY rung's shortfall is what the surface is asked to offload. The omission is
  // recorded on the session instead of being a local edit, which is why the
  // request is NOT resent from here.
  const { policy, calls } = makeSurfacePolicy((budget) => (budget.maxImages === 12 ? 47 : 0))
  const { bodies, error } = await runAttempts('cli', messages, images, () => 413, policy)

  assert.equal(bodies.length, 1)
  const e = error as { code?: string; message?: string }
  assert.equal(e.code, 'IMAGE_OFFLOAD_REQUIRED')
  assert.match(e.message ?? '', /47 more oldest occurrence/)
  assert.deepEqual(calls.budgets.map((budget) => budget.maxImages), [60, 12])
})

test('stream() reports the 413 itself when a 0.1.6 surface has nothing left to offload (issue #43)', async () => {
  // Once the surface reports no shortfall at the strictest rung the body is simply
  // too large (text and tool bytes share the gateway cap), and asking for another
  // offload would loop.
  const { messages, images } = imageHistory(Array.from({ length: 61 }, () => pngBytes.length))
  const { policy } = makeSurfacePolicy(0)
  const { bodies, error } = await runAttempts('cli', messages, images, () => 413, policy)

  assert.equal(bodies.length, 1)
  const e = error as { code?: string; failure?: { status?: number }; message?: string }
  assert.equal(e.code, 'PROVIDER_HTTP_ERROR')
  assert.equal(e.failure?.status, 413)
  assert.match(e.message ?? '', /请求体超过服务端的体积上限/)
  assert.match(e.message ?? '', /32 MiB/)
})

// ---------------------------------------------------------------------------
// Image capability advertisement
// ---------------------------------------------------------------------------

test('resolveModel() advertises plan tier, deal, Image, and context', async () => {
  // A dedicated cache path keeps this test free of any on-disk catalog cache.
  const cachePath = join(tmpdir(), `cc-test-${process.pid}-${Date.now()}.json`)
  try {
    const adapter = makeAdapter({
      fetchImpl: fetchReturning(200, JSON.stringify({ object: 'list', data: [] })),
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
    })
    // Without a catalog entry the context window is unknown; the description
    // still carries plan, deal, and Image markers.
    const vision = await adapter.resolveModel('commandcode', 'claude-sonnet-5')
    assert.equal(vision.toolUpdate, 'addition-only')
    assert.deepEqual(vision.inputModalities, ['text', 'image'])
    assert.equal(vision.description, 'Pro · Image')
    const textOnly = await adapter.resolveModel('commandcode', 'deepseek/deepseek-v4-flash')
    assert.deepEqual(textOnly.inputModalities, ['text'])
    // Text-only DeepSeek models carry a time-of-day pricing marker (Peak/Half
    // by current UTC hour) instead of an Image marker.
    assert.ok(textOnly.description !== undefined, 'a resolved model describes its capabilities')
    assert.match(textOnly.description, /^Go · (?:Peak|Half)$/)
    // A model with a permanent deal shows its discount.
    const deal = await adapter.resolveModel('commandcode', 'MiniMaxAI/MiniMax-M3')
    assert.equal(deal.description, 'Go · 50% off · Image')
    // A provider-tier model with a context window shows all four parts.
    const provider = await adapter.resolveModel('commandcode', 'claude-opus-5')
    assert.equal(provider.description, 'Provider · Image')
    // Unknown models fall back to the bare plan-less summary (empty here).
    const unknown = await adapter.resolveModel('commandcode', 'some-future-model')
    assert.equal(unknown.toolUpdate, 'addition-only')
    assert.deepEqual(unknown.inputModalities, ['text'])
    assert.equal(unknown.description, '')
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('listModels() annotates catalog models with plan, deal, Image, context', async () => {
  const catalog = {
    object: 'list',
    data: [
      { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', context_length: 1_000_000 },
      { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro', context_length: 1_000_000 },
      { id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash', context_length: 1_000_000 },
      { id: 'recursive/flint-v1.1:free', name: 'Flint 1.1', context_length: 262_144 },
    ],
  }
  const adapter = makeAdapter({ fetchImpl: fetchReturning(200, JSON.stringify(catalog)) })
  const models = await adapter.listModels('commandcode')
  const byId = new Map(models.map((m) => [m.id, m]))
  assert.deepEqual(byId.get('claude-sonnet-5')!.inputModalities, ['text', 'image'])
  assert.equal(byId.get('claude-sonnet-5')!.description, 'Pro · Image · 1M')
  // DeepSeek V4 Pro's 75% off deal lapsed on 2026-08-16 and left KNOWN_DEALS, so
  // the description is deal-free. DeepSeek models carry time-of-day pricing, so
  // the Peak/Half marker depends on the current UTC hour; the rest is fixed.
  const v4Pro = byId.get('deepseek/deepseek-v4-pro')!
  assert.ok(v4Pro.description !== undefined)
  assert.match(v4Pro.description, /^Go · (?:Peak|Half) · 1M$/)
  const v4Flash = byId.get('deepseek/deepseek-v4-flash')!
  assert.deepEqual(v4Flash.inputModalities, ['text'])
  assert.ok(v4Flash.description !== undefined)
  assert.match(v4Flash.description, /^Go · (?:Peak|Half) · 1M$/)
  // The free Flint row is Go-tier and 262K: the FREE deal leads the picker.
  // (Inkling 2 Small held this case until its 2026-11-25 retirement; the
  // text-only row carries no Image marker.)
  assert.equal(byId.get('recursive/flint-v1.1:free')!.description, 'Go · FREE · 262K')
  // Picker order: free models, then Go, then Pro, alphabetically within a tier
  // (the fixture's input order is deliberately shuffled).
  assert.deepEqual(
    models.map((m) => m.id),
    [
      'recursive/flint-v1.1:free',
      'deepseek/deepseek-v4-flash',
      'deepseek/deepseek-v4-pro',
      'claude-sonnet-5',
    ],
  )
})

test('listModels() advertises deal and release badges and leaves unmarked models without the field', async () => {
  const cachePath = join(tmpdir(), `cc-badge-${process.pid}-${Date.now()}.json`)
  try {
    const catalog = {
      object: 'list',
      data: [
        { id: 'recursive/flint-v1.1:free', name: 'Flint 1.1', context_length: 262_144 },
        { id: 'MiniMaxAI/MiniMax-M3', name: 'MiniMax M3', context_length: 1_000_000 },
        { id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash (latest)', context_length: 1_000_000 },
        { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro', context_length: 1_000_000 },
      ],
    }
    const adapter = makeAdapter({
      fetchImpl: fetchReturning(200, JSON.stringify(catalog)),
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        protocol: 'cli' as const,
      }),
    })
    const byId = new Map((await adapter.listModels('commandcode')).map((model) => [model.id, model]))
    const badgeOf = (id: string): unknown => (byId.get(id) as { badge?: unknown }).badge
    // A free promo: the selector renders a `success`-toned FREE Tag and the host
    // resolves the localized text through its own locale service.
    assert.deepEqual(badgeOf('recursive/flint-v1.1:free'), {
      text: { en: 'FREE', zh: '免费' },
      tone: 'success',
    })
    // A percentage-off promo: same tone, the discount itself as the text.
    assert.deepEqual(badgeOf('MiniMaxAI/MiniMax-M3'), {
      text: { en: '50% off', zh: '5折' },
      tone: 'success',
    })
    // A maintained release marker: `info` keeps the version distinct from a
    // promo, and the catalog name stays untouched.
    assert.deepEqual(badgeOf('deepseek/deepseek-v4.1-flash'), {
      text: '1214',
      tone: 'info',
    })
    assert.equal(byId.get('deepseek/deepseek-v4.1-flash')!.name, 'DeepSeek V4.1 Flash (latest) (CC)')
    // No deal and no release marker, no field at all — an explicit `undefined` would still be carried
    // through the catalog projection and would render an empty Tag.
    assert.equal(Object.hasOwn(byId.get('deepseek/deepseek-v4-pro')!, 'badge'), false)
  } finally {
    rmSync(cachePath, { force: true })
  }
})

// ---------------------------------------------------------------------------
// 图片预算门与凭据解析的顺序（PR #98 审查修复 R1/R2）
//
// 预算门只能在凭据与真实通道落定之后抛：否则一次根本发不出去的请求会先让
// 宿主把最老的图片持久化卸载（不可逆），然后才暴露「没有凭据」。预算门与
// 缓存门还必须一次算全、一次抛出，否则宿主会多跑一轮卸载往返，并把
// cache 溢出报成 budget。
// ---------------------------------------------------------------------------

/** 61 张 1 MiB 的图：数量超 60、base64 字节超 32 MiB，预算门必触发。 */
function oversizedImageHistory() {
  return imageHistory(Array.from({ length: 61 }, () => 1024 * 1024))
}

test('凭据缺失时图片预算门不抢跑：先报 MISSING_CREDENTIAL，不发请求', async () => {
  const { messages, images } = oversizedImageHistory()
  let fetched = false
  const adapter = makeAdapter({
    resolveApiKey: async () => { throw new LlmError('未配置 Command Code API 密钥', 'MISSING_CREDENTIAL') },
    resolveAttachments: () => fakeAttachments(images),
    fetchImpl: (async () => { fetched = true; return okStream('openai') }) as unknown as typeof fetch,
    options: OPENAI_OPTIONS,
  })
  let error: unknown
  try {
    await collect(adapter.stream({
      provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages,
    }))
  } catch (thrown) { error = thrown }
  assert.equal((error as { code?: string }).code, 'MISSING_CREDENTIAL',
    '凭据错误必须先于图片错误：否则宿主的持久化卸载会先发生')
  assert.equal(fetched, false, '凭据缺失的请求不应走到网络')
})

test('预算与缓存门同时超限只报一次，且报两者较大的缺数', async () => {
  const { messages, images } = oversizedImageHistory()
  // 让这 61 张图都落在「当前模型已看过」的区间里：缓存门 count = 61 > 预算门。
  const answered: Message[] = [...messages, {
    id: messageId(), role: 'assistant', content: [{ type: 'text', text: '都看过了' }],
    source: { kind: 'model', provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' },
  }]
  const result = await runAttempts('cli', answered, images, undefined, undefined, true)
  assert.equal(result.bodies.length, 0, '门未通过前不得发出任何请求')
  assert.equal((result.error as { code?: string }).code, 'IMAGE_OFFLOAD_REQUIRED')
  // 旧实现先报预算门、重试后才报缓存门 61；一次算全时直接报两者的最大值 61。
  assert.match((result.error as { message?: string }).message ?? '', /61 already-seen oldest image/
  )
})

// ---------------------------------------------------------------------------
// getUsage(): the one fast retry behind the account card
// ---------------------------------------------------------------------------

test('getUsage() 对 5xx 重试一次：第二次成功就不把瞬时故障写进失败明细', async () => {
  // 账户卡片没有聊天路径那套重试/轮换，一次 5xx 曾直接变成「部分端点数据不可用」。
  let whoamiCalls = 0
  const adapter = makeAdapter({ fetchImpl: (async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/whoami') {
      whoamiCalls += 1
      if (whoamiCalls === 1) return new Response('{}', { status: 503 })
      return Response.json({ user: { id: 'u1' }, org: null })
    }
    if (url.pathname === '/v1/billing/credits') return Response.json({ credits: { monthlyCredits: 5 } })
    if (url.pathname === '/v1/billing/subscriptions') {
      return Response.json({ data: { planId: 'individual-go', status: 'active' } })
    }
    assert.equal(url.pathname, '/v1/usage/summary')
    return Response.json({ totalCount: 3 })
  }) as typeof fetch })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(whoamiCalls, 2, '第一次 5xx 之后再试一次')
  assert.equal(report.failures.length, 0, '重试成功后不得留下失败记录')
  assert.equal(report.usage?.totalCount, 3, '汇总仍是真实读取的结果')
})

test('getUsage() 不对 4xx 重试：失效密钥只答一次', async () => {
  // 401/400 的第二次答案不会不同，重试只会让卡片多等一拍。
  let whoamiCalls = 0
  const adapter = makeAdapter({ fetchImpl: (async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/whoami') {
      whoamiCalls += 1
      return new Response('{}', { status: 401 })
    }
    if (url.pathname === '/v1/billing/credits') return Response.json({ credits: { monthlyCredits: 5 } })
    if (url.pathname === '/v1/billing/subscriptions') return Response.json({ data: {} })
    return Response.json({ totalCount: 0 })
  }) as typeof fetch })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(whoamiCalls, 1, '4xx 不重试')
  assert.equal(report.failures.length, 1)
  assert.match(report.failures[0] ?? '', /HTTP 401/)
})

test('getUsage() 对传输失败重试一次，第二次成功即恢复', async () => {
  let whoamiCalls = 0
  const adapter = makeAdapter({ fetchImpl: (async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/whoami') {
      whoamiCalls += 1
      if (whoamiCalls === 1) throw new TypeError('fetch failed')
      return Response.json({ user: { id: 'u1' }, org: null })
    }
    if (url.pathname === '/v1/billing/credits') return Response.json({ credits: { monthlyCredits: 5 } })
    if (url.pathname === '/v1/billing/subscriptions') return Response.json({ data: {} })
    return Response.json({ totalCount: 1 })
  }) as typeof fetch })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(whoamiCalls, 2)
  assert.deepEqual(report.failures, [])
})

test('getUsage() 对超时不重试：调用方预算已经花完，再发一次只会让等待翻倍', async () => {
  let whoamiCalls = 0
  const adapter = makeAdapter({ fetchImpl: (async (input) => {
    const url = new URL(String(input))
    if (url.pathname === '/v1/whoami') {
      whoamiCalls += 1
      const timeout = new Error('The operation was aborted due to timeout')
      timeout.name = 'TimeoutError'
      throw timeout
    }
    if (url.pathname === '/v1/billing/credits') return Response.json({ credits: { monthlyCredits: 5 } })
    if (url.pathname === '/v1/billing/subscriptions') return Response.json({ data: {} })
    return Response.json({ totalCount: 0 })
  }) as typeof fetch })
  const report = await adapter.getUsage('user_test_key')
  assert.equal(whoamiCalls, 1, '超时不重试')
  assert.equal(report.failures.length, 1)
})

test('目录服务端公布的 effort 列表直接进入 resolveModel()，快照不再是唯一来源', async () => {
  // The reported gap: the host builds the effort picker from resolveModel()
  // alone, and that used to read only the hand-synced snapshot. A model the
  // gateway serves levels for must get its picker even when the snapshot has
  // no row for it (a catalog-first arrival), and the gateway's exact list wins
  // over a stale snapshot row.
  const cachePath = join(tmpdir(), `cc-live-efforts-${process.pid}-${Date.now()}.json`)
  try {
    const routing = {
      object: 'list',
      data: [
        { id: 'catalog-first/model', name: 'Catalog First', context_length: 1_000_000 },
        { id: 'subquadratic/subq-savant-1.4:free', name: 'SubQ Savant 1.4', context_length: 4_194_304 },
        { id: 'no-levels/model', name: 'No Levels', context_length: 1_000_000 },
      ],
    }
    const client = {
      object: 'list',
      data: [
        { id: 'catalog-first/model', reasoningEfforts: ['medium', 'high'] },
        // The snapshot says low/high/max; the gateway now says two of them.
        { id: 'subquadratic/subq-savant-1.4:free', reasoningEfforts: ['low', 'max'] },
        { id: 'no-levels/model', reasoningEfforts: null },
        // Retired hidden row the routing view does not list: never offered.
        { id: 'retired/model', hidden: true, reasoningEfforts: ['max'] },
      ],
    }
    const adapter = makeAdapter({
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input)
        return Response.json(url.endsWith('?view=client') ? client : routing)
      }) as typeof fetch,
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
    })
    const levels = async (id: string) => (await adapter.resolveModel('commandcode', id)).reasoning?.efforts.map((effort) => effort.id)
    assert.deepEqual(await levels('catalog-first/model'), ['medium', 'high'], 'a catalog-first model gets its picker')
    assert.deepEqual(await levels('subquadratic/subq-savant-1.4:free'), ['low', 'max'], 'the gateway list wins over the snapshot')
    assert.equal(await levels('no-levels/model'), undefined, 'an explicit null advertises no picker')
    assert.equal(await levels('retired/model'), undefined, 'a hidden row the routing view omits is never offered')
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('能力视图读取失败时 effort 回落到快照，目录本身照常可用', async () => {
  const cachePath = join(tmpdir(), `cc-efforts-fallback-${process.pid}-${Date.now()}.json`)
  try {
    const adapter = makeAdapter({
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('?view=client')) return new Response('boom', { status: 500 })
        return Response.json({ object: 'list', data: [{ id: 'subquadratic/subq-savant-1.4', name: 'SubQ Savant 1.4', context_length: 4_194_304 }] })
      }) as typeof fetch,
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
    })
    const models = await adapter.listModels('commandcode', { unfiltered: true })
    assert.equal(models.length, 1)
    assert.deepEqual((await adapter.resolveModel('commandcode', 'subquadratic/subq-savant-1.4')).reasoning?.efforts.map((effort) => effort.id), ['low', 'high', 'max'])
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('服务端公布 effort 的模型才会把该档位发到线上', async () => {
  // The picker is only half the contract: a level must also reach the wire.
  // `catalog-first/model` has no snapshot row, so before the capability view it
  // could neither be offered nor sent.
  const cachePath = join(tmpdir(), `cc-efforts-wire-${process.pid}-${Date.now()}.json`)
  try {
    const sent: Array<Record<string, unknown>> = []
    const adapter = makeAdapter({
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('?view=client')) return Response.json({ object: 'list', data: [{ id: 'catalog-first/model', reasoningEfforts: ['low', 'high'] }] })
        if (url.endsWith('/provider/v1/models')) return Response.json({ object: 'list', data: [{ id: 'catalog-first/model', name: 'Catalog First', context_length: 1_000_000 }] })
        sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
      }) as typeof fetch,
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        protocol: 'openai' as const,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      }),
    })
    const send = async (reasoningEffort: string) => collect(adapter.stream({
      provider: 'commandcode', model: 'catalog-first/model', reasoningEffort: ReasoningEffortId(reasoningEffort), messages: [userMessage('hi')],
    }))
    // The host resolves the model before it sends a turn, which is what warms the
    // catalog; the request path itself only reads the local snapshot.
    await adapter.resolveModel('commandcode', 'catalog-first/model')
    await send('high')
    await send('medium')
    assert.equal(sent[0]?.reasoning_effort, 'high', 'a served level reaches the wire')
    assert.equal(sent[1]?.reasoning_effort, undefined, 'an unserved level is still dropped')
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('#144: an explicitly empty gateway list overrides the snapshot for the replay placeholder', async () => {
  // Review item on PR #153: `resolveModel()` and `effortOnWire()` honor an
  // explicit `reasoningEfforts: null`/`[]` from the gateway, so the replay
  // gate must answer the same way. Falling back to `KNOWN_EFFORTS` here would
  // synthesize a reasoning part for a model the gateway no longer lists as
  // effort-capable, disagreeing with the picker on the same turn.
  const cachePath = join(tmpdir(), `cc-live-null-${process.pid}-${Date.now()}.json`)
  try {
    let capturedBody: Record<string, unknown> | undefined
    const adapter = makeAdapter({
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('?view=client')) {
          return Response.json({ object: 'list', data: [{ id: 'deepseek/deepseek-v4.1-flash', reasoningEfforts: null }] })
        }
        if (url.endsWith('/provider/v1/models')) {
          return Response.json({ object: 'list', data: [{ id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', context_length: 1_000_000 }] })
        }
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }) as typeof fetch,
      options: () => ({
        apiBase: 'https://api.commandcode.ai',
        workingDir: '/tmp/project',
        modelsCachePath: cachePath,
        requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
        protocol: 'openai' as const,
      }),
    })
    // Warm the catalog the way the host does before a turn.
    await adapter.resolveModel('commandcode', 'deepseek/deepseek-v4.1-flash')
    await collect(adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [
        userMessage('hi'),
        {
          id: messageId(),
          role: 'assistant',
          content: [{ type: 'text', text: 'answered before' }],
          source: { kind: 'model', provider: 'commandcode', model: 'm' },
        },
        userMessage('go on'),
      ],
    }))
    const wireMessages = capturedBody!.messages as Record<string, unknown>[]
    const assistant = wireMessages.find((m) => m.role === 'assistant')!
    assert.equal(assistant.reasoning_content, undefined, 'the explicit null must win over the snapshot row')
    assert.equal(assistant.content, 'answered before')
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('#158: 双端点模型在 /messages 拒绝含图请求时自动回退 /chat/completions，纯文本仍走 /messages，短 TTL 过期后重新探测', async () => {
  const cachePath = join(tmpdir(), `cc-msg-img-fallback-${process.pid}-${Date.now()}.json`)
  const ref = imageRef()
  const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const model = 'deepseek/deepseek-v4.1-flash'
  const imageErrorBody = JSON.stringify({
    type: 'error',
    error: { type: 'invalid_request_error', message: 'The provider rejected this request (type: invalid_request_error).' },
  })
  const openAiOk = () => new Response(
    'data: {"choices":[{"delta":{"content":"seen"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
  const messagesOk = () => new Response(
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
  const calls: { path: string; body: Record<string, unknown> }[] = []
  let rejectImagesOnMessages = true
  const realNow = Date.now
  let clock = 1_765_800_000_000
  Date.now = () => clock
  try {
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://msg-img-fallback.invalid', modelsCachePath: cachePath }),
      resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
      fetchImpl: (async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname === '/provider/v1/models') {
          return Response.json({
            object: 'list',
            data: [{ id: model, name: 'DeepSeek V4.1 Flash', context_length: 1_000_000, supported_endpoints: ['/chat/completions', '/responses', '/messages'] }],
          })
        }
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        calls.push({ path: url.pathname, body })
        if (url.pathname === '/provider/v1/messages') {
          const raw = JSON.stringify(body.messages)
          if (rejectImagesOnMessages && raw.includes('"type":"image"')) {
            return new Response(imageErrorBody, { status: 400 })
          }
          return messagesOk()
        }
        if (url.pathname === '/provider/v1/chat/completions') return openAiOk()
        return new Response('unexpected', { status: 500 })
      }) as typeof fetch,
    })
    await adapter.resolveModel('commandcode', model)
    const imageTurn = [{ id: messageId(), role: 'user' as const, source: { kind: 'user' as const }, content: [{ type: 'text' as const, text: 'what is this?' }, { type: 'image' as const, attachment: ref }] }]

    // 第 1 轮含图：先试 /messages 收到 400 invalid_request_error，自动回退 /chat/completions 成功。
    const first = await collect(adapter.stream({ provider: 'commandcode', model, messages: imageTurn }))
    assert.ok(first.length > 0)
    assert.deepEqual(calls.map((c) => c.path), ['/provider/v1/messages', '/provider/v1/chat/completions'])
    assert.match(JSON.stringify(calls[1]!.body.messages), /"type":"image_url"/)

    // 短 TTL 内第 2 轮含图：直接走 /chat/completions，不再多打一次 400。
    calls.length = 0
    await collect(adapter.stream({ provider: 'commandcode', model, messages: imageTurn }))
    assert.deepEqual(calls.map((c) => c.path), ['/provider/v1/chat/completions'])

    // 同一模型的纯文本会话：仍走 /messages 保住 Prompt Cache。
    calls.length = 0
    await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('plain text')] }))
    assert.deepEqual(calls.map((c) => c.path), ['/provider/v1/messages'])

    // 短 TTL 过期且上游恢复后：重新探测 /messages 并自动切回。
    clock += MESSAGES_IMAGE_FALLBACK_TTL_MS + 1
    rejectImagesOnMessages = false
    calls.length = 0
    await collect(adapter.stream({ provider: 'commandcode', model, messages: imageTurn }))
    assert.deepEqual(calls.map((c) => c.path), ['/provider/v1/messages'])
  } finally {
    Date.now = realNow
    rmSync(cachePath, { force: true })
  }
})

test('#158: read_image 工具结果带图触发 /messages 400 时同样自动回退 /chat/completions', async () => {
  const cachePath = join(tmpdir(), `cc-msg-tool-img-${process.pid}-${Date.now()}.json`)
  const ref = imageRef()
  const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const model = 'deepseek/deepseek-v4.1-flash'
  const paths: string[] = []
  try {
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://msg-tool-img.invalid', modelsCachePath: cachePath }),
      resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
      fetchImpl: (async (input) => {
        const url = new URL(String(input))
        if (url.pathname === '/provider/v1/models') {
          return Response.json({
            object: 'list',
            data: [{ id: model, name: 'DeepSeek V4.1 Flash', context_length: 1_000_000, supported_endpoints: ['/chat/completions', '/messages'] }],
          })
        }
        paths.push(url.pathname)
        if (url.pathname === '/provider/v1/messages') {
          return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'rejected' } }, { status: 400 })
        }
        return new Response(
          'data: {"choices":[{"delta":{"content":"read ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        )
      }) as typeof fetch,
    })
    await adapter.resolveModel('commandcode', model)
    const history = [
      userMessage('read the screenshot'),
      {
        id: messageId(),
        role: 'assistant' as const,
        content: [{ type: 'tool-call' as const, id: ToolCallId('call_read_1'), name: 'read_image', arguments: '{}' }],
        source: { kind: 'model' as const, provider: 'commandcode', model },
      },
      toolMessage(ToolCallId('call_read_1'), [{ type: 'text' as const, text: 'loaded' }, { type: 'image' as const, attachment: ref }], false),
    ]
    await collect(adapter.stream({ provider: 'commandcode', model, messages: history }))
    assert.deepEqual(paths, ['/provider/v1/messages', '/provider/v1/chat/completions'])
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('#158: 纯 /messages 模型（如 Claude）与显式 protocol: messages 不自动回退，后者给出针对性提示', async () => {
  const cachePath = join(tmpdir(), `cc-msg-img-guards-${process.pid}-${Date.now()}.json`)
  const ref = imageRef()
  const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const imageTurn = [{ id: messageId(), role: 'user' as const, source: { kind: 'user' as const }, content: [{ type: 'text' as const, text: 'see' }, { type: 'image' as const, attachment: ref }] }]
  try {
    // 1. 纯 /messages 模型不切 /chat/completions。
    const claudePaths: string[] = []
    const claudeAdapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://msg-only-img.invalid', modelsCachePath: cachePath }),
      resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
      fetchImpl: (async (input) => {
        const url = new URL(String(input))
        if (url.pathname === '/provider/v1/models') {
          return Response.json({ object: 'list', data: [{ id: 'claude-sonnet-4-6', name: 'Claude', context_length: 200_000, supported_endpoints: ['/messages'] }] })
        }
        claudePaths.push(url.pathname)
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'bad image' } }, { status: 400 })
      }) as typeof fetch,
    })
    await claudeAdapter.resolveModel('commandcode', 'claude-sonnet-4-6')
    await assert.rejects(collect(claudeAdapter.stream({ provider: 'commandcode', model: 'claude-sonnet-4-6', messages: imageTurn })))
    assert.deepEqual(claudePaths, ['/provider/v1/messages'])

    // 2. 双端点模型在用户显式 protocol: messages 下不违背偏好，但提示具体原因。
    const forcedPaths: string[] = []
    const forcedAdapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: 'messages', apiBase: 'https://forced-msg-img.invalid', modelsCachePath: cachePath }),
      resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
      fetchImpl: (async (input) => {
        const url = new URL(String(input))
        if (url.pathname === '/provider/v1/models') {
          return Response.json({ object: 'list', data: [{ id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek', context_length: 1_000_000, supported_endpoints: ['/chat/completions', '/messages'] }] })
        }
        forcedPaths.push(url.pathname)
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'rejected' } }, { status: 400 })
      }) as typeof fetch,
    })
    await forcedAdapter.resolveModel('commandcode', 'deepseek/deepseek-v4.1-flash')
    await assert.rejects(
      collect(forcedAdapter.stream({ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash', messages: imageTurn })),
      (error: unknown) => {
        const actual = error as LlmError
        assert.match(actual.message, /Messages 接口拒绝了含图请求.*protocol: messages.*auto 或 openai/u)
        return true
      },
    )
    assert.deepEqual(forcedPaths, ['/provider/v1/messages'])
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('#158: 回退 /chat/completions 仍失败时不记入缓存且在错误文案中留痕；非图片类 400 不触发回退', async () => {
  const cachePath = join(tmpdir(), `cc-msg-img-fail-${process.pid}-${Date.now()}.json`)
  const ref = imageRef()
  const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const model = 'deepseek/deepseek-v4.1-flash'
  const imageTurn = [{ id: messageId(), role: 'user' as const, source: { kind: 'user' as const }, content: [{ type: 'text' as const, text: 'see' }, { type: 'image' as const, attachment: ref }] }]
  const paths: string[] = []
  let mode: 'both-fail' | 'context-overflow' | 'insufficient-credits' = 'both-fail'
  try {
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://msg-img-fail.invalid', modelsCachePath: cachePath }),
      resolveAttachments: () => fakeAttachments({ [ref.attachmentId]: pngBytes }),
      fetchImpl: (async (input) => {
        const url = new URL(String(input))
        if (url.pathname === '/provider/v1/models') {
          return Response.json({ object: 'list', data: [{ id: model, name: 'DeepSeek', context_length: 1_000_000, supported_endpoints: ['/chat/completions', '/messages'] }] })
        }
        paths.push(url.pathname)
        if (mode === 'context-overflow') {
          return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 1200000 tokens > 1000000 maximum' } }, { status: 400 })
        }
        if (mode === 'insufficient-credits') {
          return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'You have insufficient credits for this request' } }, { status: 400 })
        }
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'bad request' } }, { status: 400 })
      }) as typeof fetch,
    })
    await adapter.resolveModel('commandcode', model)

    // 1. 回退后 Chat Completions 也失败：错误里保留先前 /messages 拒绝记录。
    await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model, messages: imageTurn })), (error: unknown) => {
      const actual = error as LlmError
      assert.match(actual.message, /此前 Messages 接口以 invalid_request_error 拒绝含图请求，已回退 Chat Completions，仍未成功/u)
      return true
    })
    assert.deepEqual(paths, ['/provider/v1/messages', '/provider/v1/chat/completions'])

    // 因为回退未成功，不能写入短 TTL 缓存：下一次含图仍先走 /messages。
    paths.length = 0
    mode = 'context-overflow'
    await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model, messages: imageTurn })), (error: unknown) => {
      assert.equal((error as LlmError).code, 'CONTEXT_WINDOW_EXCEEDED')
      return true
    })
    assert.deepEqual(paths, ['/provider/v1/messages'])

    // 额度不足的 400 也不触发含图回退。
    paths.length = 0
    mode = 'insufficient-credits'
    await assert.rejects(collect(adapter.stream({ provider: 'commandcode', model, messages: imageTurn })), (error: unknown) => {
      assert.match((error as LlmError).message, /账户额度不足/u)
      return true
    })
    assert.deepEqual(paths, ['/provider/v1/messages'])
  } finally {
    rmSync(cachePath, { force: true })
  }
})

test('双端点模型在 /messages 返回 503 overloaded_error 时临时回退 /chat/completions 且不写图片旁路缓存', async () => {
  const cachePath = join(tmpdir(), `cc-msg-overloaded-${process.pid}-${Date.now()}.json`)
  const model = 'deepseek/deepseek-v4.1-flash'
  const overloadedBody = JSON.stringify({
    type: 'error',
    error: { type: 'overloaded_error', message: 'No Messages lane can serve this model right now.' },
  })
  const openAiOk = () => new Response(
    'data: {"choices":[{"delta":{"content":"recovered"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
  const messagesOk = () => new Response(
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"primary"}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  )
  const calls: Array<{ path: string; sessionId: string | null }> = []
  let mode: 'overloaded-once' | 'both-503' = 'overloaded-once'
  let messagesAttempts = 0
  try {
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: 'auto', apiBase: 'https://msg-overloaded.invalid', modelsCachePath: cachePath }),
      fetchImpl: (async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname === '/provider/v1/models') {
          return Response.json({ object: 'list', data: [{ id: model, name: 'DeepSeek', context_length: 1_000_000, supported_endpoints: ['/chat/completions', '/messages'] }] })
        }
        calls.push({ path: url.pathname, sessionId: new Headers(init?.headers).get('CommandCode-Session-Id') })
        if (url.pathname === '/provider/v1/messages') {
          messagesAttempts++
          if (mode === 'both-503' || messagesAttempts === 1) return new Response(overloadedBody, { status: 503 })
          return messagesOk()
        }
        if (mode === 'both-503') return Response.json({ error: { type: 'server_error', message: 'busy' } }, { status: 503 })
        return openAiOk()
      }) as typeof fetch,
    })
    await adapter.resolveModel('commandcode', model)

    // 1. /messages 过载回退 /chat/completions 成功，且在同次调用内复用同一个 CommandCode-Session-Id。
    const firstChunks = await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('hi')] }))
    assert.equal(firstChunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'recovered')
    assert.deepEqual(calls.map((c) => c.path), ['/provider/v1/messages', '/provider/v1/chat/completions'])
    assert.ok(calls[0]!.sessionId !== null)
    assert.equal(calls[0]!.sessionId, calls[1]!.sessionId)

    // 2. 过载是瞬时拥塞，不写入旁路缓存：下一轮仍先走 /messages。
    calls.length = 0
    const secondChunks = await collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('next')] }))
    assert.equal(secondChunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'primary')
    assert.deepEqual(calls.map((c) => c.path), ['/provider/v1/messages'])

    // 3. 回退后 Chat Completions 也 503：保留 SERVER 可重试失败码并在诊断文案中注明过载回退。
    calls.length = 0
    mode = 'both-503'
    await assert.rejects(
      collect(adapter.stream({ provider: 'commandcode', model, messages: [userMessage('still busy')] })),
      (error: unknown) => {
        const actual = error as LlmError
        assert.equal(actual.code, 'SERVER')
        assert.match(actual.message, /此前 Messages 接口因 overloaded_error 通道过载，已回退 Chat Completions，仍未成功/u)
        return true
      },
    )
    assert.deepEqual(calls.map((c) => c.path), ['/provider/v1/messages', '/provider/v1/chat/completions'])

    // 4. 仅 /messages 模型（Claude）与显式 protocol: messages 永不回退。
    for (const guard of [
      { modelId: 'claude-sonnet-4-6', protocol: 'auto' as const, endpoints: ['/messages'] },
      { modelId: model, protocol: 'messages' as const, endpoints: ['/chat/completions', '/messages'] },
    ]) {
      const seenPaths: string[] = []
      const guardAdapter = makeAdapter({
        options: () => ({ ...OPENAI_OPTIONS(), protocol: guard.protocol, apiBase: `https://guard-${guard.protocol}.invalid`, modelsCachePath: cachePath }),
        fetchImpl: (async (input) => {
          const url = new URL(String(input))
          if (url.pathname === '/provider/v1/models') {
            return Response.json({ object: 'list', data: [{ id: guard.modelId, name: guard.modelId, context_length: 200_000, supported_endpoints: guard.endpoints }] })
          }
          seenPaths.push(url.pathname)
          return new Response(overloadedBody, { status: 503 })
        }) as typeof fetch,
      })
      await guardAdapter.resolveModel('commandcode', guard.modelId)
      await assert.rejects(
        collect(guardAdapter.stream({ provider: 'commandcode', model: guard.modelId, messages: [userMessage('hi')] })),
        (error: unknown) => (error as LlmError).code === 'SERVER',
      )
      assert.deepEqual(seenPaths, ['/provider/v1/messages'])
    }
  } finally {
    rmSync(cachePath, { force: true })
  }
})
