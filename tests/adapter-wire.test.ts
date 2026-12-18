import { test } from 'node:test'
import { makeAdapter, collect, userMessage, messageId, OPENAI_OPTIONS, toolMessage, settlementFrames, okStream, messagesStream } from './adapter-fixtures.ts'
import assert from 'node:assert/strict'
import { type GenerateOptions, type Message, ToolCallId } from '@deepseek-ai/dsh-llm'
import { resetApiRoutePrefix, usingLegacyApiRoutes } from '../src/api-routes.ts'
import { DEFAULT_API_BASE, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS, COMMAND_CODE_CLI_VERSION } from '../src/adapter.ts'
import { supportsZeroDataRetention } from '../src/capabilities.ts'
import { PROVIDER_SESSION_HEADER, providerSessionId } from '../src/generate-connection.ts'

test('stream() sends the harness conversation in Command Code wire format', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4-flash',
    system: 'You are helpful.',
    messages: [
      userMessage('Hello'),
      { id: messageId(), role: 'assistant', content: [{ type: 'text', text: 'Hi' }], source: { kind: 'model', provider: 'commandcode', model: 'm' } },
      userMessage('How are you?'),
    ],
    tools: [{ name: 'bash', description: 'run a command', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } }],
    maxTokens: 100,
  }))

  assert.ok(capturedBody)
  const params = capturedBody.params as Record<string, unknown>
  assert.equal(params.model, 'deepseek/deepseek-v4-flash')
  assert.deepEqual(params.system, [{
    type: 'text',
    text: 'You are helpful.',
    cache_control: { type: 'ephemeral' },
  }])
  assert.equal(params.max_tokens, 100)
  assert.equal(params.stream, true)
  assert.equal((params.tools as unknown[]).length, 1)
  const tool = (params.tools as Record<string, unknown>[])[0]!
  assert.equal(tool.name, 'bash')
  assert.equal(tool.type, 'function')
  assert.deepEqual(
    (params.messages as { role: string }[]).map((m) => m.role),
    ['user', 'assistant', 'user'],
  )
  const capturedInit = (fetchImpl as unknown as { lastInit?: RequestInit }).lastInit
  void capturedInit
})

test('stream() reuses the loop session ID as the CLI thread ID', async () => {
  const bodies: Record<string, unknown>[] = []
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch
  const sessionId = '123e4567-e89b-42d3-a456-426614174000' as NonNullable<GenerateOptions['sessionId']>
  const adapter = makeAdapter({ fetchImpl })
  const request = {
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    sessionId,
    messages: [userMessage('first')],
  } satisfies GenerateOptions

  await collect(adapter.stream(request))
  await collect(adapter.stream({
    ...request,
    messages: [userMessage('second')],
  }))

  assert.equal(bodies.length, 2)
  assert.equal(bodies[0]!.threadId, sessionId)
  assert.equal(bodies[1]!.threadId, sessionId)
})

test('stream() gives prefixed DSH session IDs stable, distinct CLI thread IDs', async () => {
  const bodies: Record<string, unknown>[] = []
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch
  const adapter = makeAdapter({ fetchImpl })

  const request = {
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    sessionId: 'session-123e4567-e89b-42d3-a456-426614174000' as NonNullable<GenerateOptions['sessionId']>,
    messages: [userMessage('hello')],
  } satisfies GenerateOptions

  await collect(adapter.stream(request))
  await collect(adapter.stream({ ...request, messages: [userMessage('next turn')] }))
  await collect(adapter.stream({
    ...request,
    sessionId: 'session-123e4567-e89b-42d3-a456-426614174001' as NonNullable<GenerateOptions['sessionId']>,
  }))

  assert.equal(bodies.length, 3)
  assert.match(String(bodies[0]!.threadId), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  assert.equal(bodies[0]!.threadId, bodies[1]!.threadId)
  assert.notEqual(bodies[0]!.threadId, bodies[2]!.threadId)
})

for (const protocol of ['cli', 'openai'] as const) {
  test(`${protocol}: a growing tool loop preserves the serialized historical prefix`, async () => {
    const bodies: Record<string, unknown>[] = []
    const adapter = makeAdapter({ fetchImpl: (async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(protocol === 'cli'
        ? 'data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n'
        : 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n')
    }) as typeof fetch, options: () => ({ ...OPENAI_OPTIONS(), protocol }) })
    const messages: Message[] = [userMessage('inspect the project')]
    const request: GenerateOptions = {
      provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash',
      sessionId: '123e4567-e89b-42d3-a456-426614174000' as NonNullable<GenerateOptions['sessionId']>,
      system: 'Keep the stable instructions.', messages,
      tools: [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
    }
    for (let step = 0; step < 4; step++) {
      await collect(adapter.stream(request))
      const id = ToolCallId(`call-${step}`)
      messages.push({ id: messageId(), role: 'assistant', source: { kind: 'model', provider: 'commandcode', model: request.model }, content: [
        { type: 'reasoning', text: `Inspect file ${step}.` },
        { type: 'tool-call', id, name: 'read', arguments: JSON.stringify({ path: `file-${step}` }) },
      ] }, toolMessage(id, [{ type: 'text', text: `contents ${step}` }]))
    }
    const params = bodies.map((body) => (protocol === 'cli' ? body.params : body) as { messages: unknown[]; tools: unknown; system?: unknown })
    for (let step = 1; step < params.length; step++) {
      const previous = params[step - 1]!
      const current = params[step]!
      assert.equal(JSON.stringify(current.messages.slice(0, previous.messages.length)), JSON.stringify(previous.messages))
      assert.deepEqual(current.tools, previous.tools)
      assert.deepEqual(current.system, previous.system)
      if (protocol === 'cli') {
        assert.deepEqual(bodies[step]!.config, bodies[step - 1]!.config)
        assert.equal(bodies[step]!.threadId, bodies[step - 1]!.threadId)
      }
    }
  })
}

test('stream() replays reasoning blocks on the CLI transport', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }) as unknown as typeof fetch

  // Issue #34: the provider refuses a DeepSeek thinking-mode assistant turn whose
  // tool calls are replayed WITHOUT its thinking, which killed every tool-loop
  // turn on the CLI transport. The official CLI's `toWireMessages` replays each
  // thinking block as a `{ type: 'reasoning', text }` part, in content order.
  const callId = ToolCallId('call-think')
  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages: [
      userMessage('List files'),
      { id: messageId(),
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'I should list the files first.' },
          { type: 'text', text: 'Listing.' },
          { type: 'tool-call', id: callId, name: 'bash', arguments: '{"command":"ls"}' },
        ],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(callId, [{ type: 'text', text: 'file1' }]),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const assistant = messages.find((m) => m.role === 'assistant')!
  const parts = assistant.content as Record<string, unknown>[]
  // Order is preserved: the provider rebuilds the assistant turn from it.
  assert.deepEqual(parts.map((part) => part.type), ['reasoning', 'text', 'tool-call'])
  assert.equal(parts[0]!.text, 'I should list the files first.')
  assert.equal(parts[1]!.text, 'Listing.')
})

test('#144: a payload turn with no recorded reasoning gets a placeholder for a thinking model', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  // Issue #144: switching mid-session TO a thinking model used to fail every
  // later turn, because the turns recorded before the switch (or by a
  // non-thinking model) carry no reasoning while the gateway demands one on
  // every earlier assistant message. The placeholder is gated on the TARGET
  // model, so the same history stays untouched for a non-thinking one.
  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages: [
      userMessage('List files'),
      { id: messageId(),
        role: 'assistant',
        content: [{ type: 'text', text: 'No tool call here.' }],
        source: { kind: 'model', provider: 'commandcode', model: 'moonshotai/Kimi-K2.5' } },
      userMessage('and now?'),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const assistant = messages.find((m) => m.role === 'assistant')!
  const parts = assistant.content as Record<string, unknown>[]
  // The reasoning part leads, exactly where a recorded one would sit.
  assert.deepEqual(parts.map((part) => part.type), ['reasoning', 'text'])
  assert.equal(typeof parts[0]!.text, 'string')
  assert.notEqual(parts[0]!.text, '')
  assert.equal(parts[1]!.text, 'No tool call here.')
})

test('#144: a non-thinking model receives no synthesized reasoning part', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'moonshotai/Kimi-K2.5',
    messages: [
      userMessage('List files'),
      { id: messageId(),
        role: 'assistant',
        content: [{ type: 'text', text: 'No tool call here.' }],
        source: { kind: 'model', provider: 'commandcode', model: 'm' } },
      userMessage('and now?'),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const assistant = messages.find((m) => m.role === 'assistant')!
  const parts = assistant.content as Record<string, unknown>[]
  assert.deepEqual(parts.map((part) => part.type), ['text'])
})

test('a base URL that 404s the /v1 CLI route falls back to /alpha once, then stays there', async () => {
  resetApiRoutePrefix()
  try {
    const paths: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      paths.push(new URL(url).pathname)
      // A base URL that has not moved to /v1 yet serves only the legacy spelling.
      // command-code@1.95.0 renamed every route, so the plugin probes /v1 first
      // and must recover instead of failing the turn.
      if (url.includes('/v1/generate')) return new Response('no such route', { status: 404 })
      return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
    }) as unknown as typeof fetch
    const adapter = makeAdapter({ fetchImpl })
    const ask = () => collect(adapter.stream({
      provider: 'commandcode',
      model: 'deepseek/deepseek-v4.1-flash',
      messages: [userMessage('hi')],
    }))

    assert.ok((await ask()).length > 0, 'the fallback turn must succeed')
    assert.deepEqual(paths, ['/v1/generate', '/alpha/generate'])
    assert.equal(usingLegacyApiRoutes(DEFAULT_API_BASE), true)
    // 结论按网关记忆: the next turn goes straight to /alpha.
    await ask()
    assert.equal(paths.at(-1), '/alpha/generate')
  } finally {
    resetApiRoutePrefix()
  }
})

test('stream() normalizes tool schemas to an object root on the CLI transport', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4.1-flash',
    messages: [userMessage('go')],
    tools: [
      // Already object-rooted: untouched.
      { name: 'bash', description: 'run', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } },
      // A hand-written schema that never declared its root type (issue #35:
      // this is the `dispatch_task` shape the provider rejected).
      { name: 'dispatch_task', description: 'dispatch', parameters: { properties: { task: { type: 'string' } }, required: ['task'] } },
      // A generator's union root.
      {
        name: 'union_task',
        description: 'union',
        parameters: { anyOf: [
          { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
          { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
        ] },
      },
      // Nothing usable at the root: a permissive object keeps the request alive.
      { name: 'odd_task', description: 'odd', parameters: { type: 'array', items: { type: 'string' } } },
      // A union `type` at the root: collapsed to the string the provider wants.
      { name: 'nullable_task', description: 'nullable', parameters: { type: ['object', 'null'], properties: { y: { type: 'string' } } } },
      // A generated root `$ref`: resolved so the fields survive, not just the type.
      {
        name: 'ref_task',
        description: 'ref',
        parameters: {
          $ref: '#/$defs/Args',
          $defs: { Args: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } },
        },
      },
    ],
  }))

  const tools = (capturedBody!.params as Record<string, unknown>).tools as Record<string, unknown>[]
  const schemaOf = (name: string): Record<string, unknown> =>
    tools.find((tool) => tool.name === name)!.input_schema as Record<string, unknown>

  const bash = schemaOf('bash')
  assert.equal(bash.type, 'object')
  assert.deepEqual(bash.properties, { cmd: { type: 'string' } })

  const dispatch = schemaOf('dispatch_task')
  assert.equal(dispatch.type, 'object')
  assert.deepEqual(dispatch.properties, { task: { type: 'string' } })
  assert.deepEqual(dispatch.required, ['task'])

  // The union keeps every branch field; no branch's `required` is silently
  // imposed on the others, so the merged root requires nothing.
  const union = schemaOf('union_task')
  assert.equal(union.type, 'object')
  assert.deepEqual(Object.keys(union.properties as object), ['a', 'b'])
  assert.equal(union.required, undefined)

  const odd = schemaOf('odd_task')
  assert.equal(odd.type, 'object')
  assert.deepEqual(odd.properties, {})
  assert.equal(odd.additionalProperties, true)

  const ref = schemaOf('ref_task')
  assert.equal(ref.type, 'object')
  assert.equal(ref.$ref, undefined)
  assert.deepEqual(ref.properties, { x: { type: 'string' } })
  assert.deepEqual(ref.required, ['x'])

  assert.equal(schemaOf('nullable_task').type, 'object')
})

test('stream() normalizes tool schemas to an object root on the Provider API transport', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const adapter = makeAdapter({
    fetchImpl,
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
    messages: [userMessage('go')],
    tools: [
      { name: 'bash', description: 'run', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } },
      { name: 'dispatch_task', description: 'dispatch', parameters: { properties: { task: { type: 'string' } }, required: ['task'] } },
    ],
  }))

  const tools = capturedBody!.tools as { function: { name: string; parameters: Record<string, unknown> } }[]
  const parametersOf = (name: string): Record<string, unknown> =>
    tools.find((tool) => tool.function.name === name)!.function.parameters
  assert.equal(parametersOf('bash').type, 'object')
  assert.equal(parametersOf('dispatch_task').type, 'object')
  assert.deepEqual(parametersOf('dispatch_task').properties, { task: { type: 'string' } })
})

test('stream() replays only paired tool calls', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const callId = ToolCallId('call-123')
  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4-flash',
    messages: [
      userMessage('List files'),
      { id: messageId(),
        role: 'assistant',
        content: [
          { type: 'tool-call', id: callId, name: 'bash', arguments: '{"command":"ls"}' },
          { type: 'tool-call', id: ToolCallId('call-unanswered'), name: 'bash', arguments: '{}' },
        ],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(callId, [{ type: 'text', text: 'file1' }]),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const assistant = messages.find((m) => m.role === 'assistant')!
  const parts = assistant.content as Record<string, unknown>[]
  // A thinking model also gains its #144 reasoning part (pinned by the
  // dedicated test above); what this one asserts is that the UNPAIRED call
  // does not reach the wire.
  const toolCallParts = parts.filter((part) => part.type === 'tool-call')
  assert.equal(toolCallParts.length, 1)
  assert.equal((toolCallParts[0] as { toolCallId: string }).toolCallId, callId)
  // The tool result round-trips under role 'tool' with the real tool name
  // (Gemini rejects tool results whose function name is empty).
  const toolMsg = messages.find((m) => m.role === 'tool')!
  assert.ok(toolMsg)
  const resultPart = (toolMsg.content as Record<string, unknown>[])[0]!
  assert.equal(resultPart.type, 'tool-result')
  assert.equal(resultPart.toolCallId, callId)
  assert.equal(resultPart.toolName, 'bash')
})

test('stream() remaps overlong cross-provider tool-call ids to the gateway limit', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  // Issue #23: switching to Command Code mid-session can replay another
  // provider's tool id, which may exceed the gateway's `call_id <= 64` limit.
  // The adapter remaps it to a short per-request alias, correlated with its
  // own result.
  const longId = ToolCallId(`opencode-${'x'.repeat(80)}`)
  assert.ok(longId.length > 64)
  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4-flash',
    messages: [
      userMessage('List files'),
      { id: messageId(),
        role: 'assistant',
        content: [
          { type: 'tool-call', id: longId, name: 'bash-long', arguments: '{}' },
          { type: 'tool-call', id: ToolCallId('cc-1'), name: 'bash-alias-clash', arguments: '{}' },
          { type: 'tool-call', id: ToolCallId('call-short'), name: 'bash-short', arguments: '{}' },
        ],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(longId, [{ type: 'text', text: 'a' }], false),
      toolMessage(ToolCallId('cc-1'), [{ type: 'text', text: 'b' }], false),
      toolMessage(ToolCallId('call-short'), [{ type: 'text', text: 'c' }], false),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const assistant = messages.find((m) => m.role === 'assistant')!
  const calls = (assistant.content as Record<string, unknown>[]).filter((p) => p.type === 'tool-call')
  assert.equal(calls.length, 3)
  const byName = new Map(calls.map((c) => [c.toolName, c.toolCallId] as const))
  // The overlong id is replaced by a short alias (`cc-1` is already taken by
  // a real id, so the alias must skip past it), and short ids pass through.
  assert.equal(byName.get('bash-long'), 'cc-2')
  assert.equal(byName.get('bash-alias-clash'), 'cc-1')
  assert.equal(byName.get('bash-short'), 'call-short')
  // Every wire id fits the gateway limit, and each tool result carries the
  // same wire id as its call.
  const results = messages
    .filter((m) => m.role === 'tool')
    .map((m) => (m.content as Record<string, unknown>[])[0]!.toolCallId as string)
  assert.deepEqual([...results].sort(), ['call-short', 'cc-1', 'cc-2'])
})

test('stream() falls back to "unknown" for an empty tool-call name', async () => {
  let capturedBody: Record<string, unknown> | undefined
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body))
    return new Response('data: {"type":"text-delta","text":"ok"}\n\ndata: {"type":"finish","finishReason":"stop"}\n\n', { status: 200 })
  }) as unknown as typeof fetch

  const callId = ToolCallId('call-empty-name')
  const adapter = makeAdapter({ fetchImpl })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: 'deepseek/deepseek-v4-flash',
    messages: [
      userMessage('List files'),
      { id: messageId(),
        role: 'assistant',
        content: [{ type: 'tool-call', id: callId, name: '', arguments: '{}' }],
        source: { kind: 'model', provider: 'commandcode', model: 'm' },
      },
      toolMessage(callId, [{ type: 'text', text: 'file1' }]),
    ],
  }))

  const messages = (capturedBody!.params as Record<string, unknown>).messages as Record<string, unknown>[]
  const toolMsg = messages.find((m) => m.role === 'tool')!
  const resultPart = (toolMsg.content as Record<string, unknown>[])[0]!
  assert.equal(resultPart.toolName, 'unknown')
})

test('stream() rejects stop sequences (unsupported option)', async () => {
  const adapter = makeAdapter()
  await assert.rejects(
    collect(adapter.stream({
      provider: 'commandcode',
      model: 'm',
      messages: [userMessage('hi')],
      stop: ['END'],
    })),
    (err: unknown) => (err as { code?: string }).code === 'UNSUPPORTED_OPTION',
  )
})

for (const protocol of ['cli', 'openai', 'messages'] as const) {
  const cases = [
    { name: '调大全局窗口', catalog: 8192, global: 131_072, expected: 131_072 },
    { name: '按模型调大优先于全局', catalog: 8192, global: 32_768, perModel: 131_072, expected: 131_072 },
    { name: '调小窗口', catalog: 1_000_000, global: 32_768, expected: 32_768 },
    { name: '保留公布输出上限', catalog: 8192, global: 131_072, published: 16_384, expected: 16_384 },
    { name: '未设置保持目录预算', catalog: 8192, expected: 8192 },
  ] as const
  for (const scenario of cases) {
    test(`${protocol} 上下文预算：${scenario.name}同时作用于宿主默认值和实际请求`, async () => {
      const model = 'deepseek/deepseek-v4-flash'
      const sent: number[] = []
      const adapter = makeAdapter({
        options: () => ({ apiBase: `https://context-${protocol}-${scenario.name}.invalid`, workingDir: '/tmp', modelsCachePath: '',
          requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000, protocol,
          ...('global' in scenario ? { contextWindow: scenario.global } : {}),
          ...('perModel' in scenario ? { contextWindowOverrides: { [model]: scenario.perModel } } : {}),
        }),
        fetchImpl: (async (url, init) => {
          if (String(url).endsWith('/provider/v1/models')) return Response.json({ object: 'list', data: [{
            id: model, name: '合成窗口模型', context_length: scenario.catalog,
            supported_endpoints: [protocol === 'messages' ? '/messages' : '/chat/completions'],
            ...('published' in scenario ? { max_output_tokens: scenario.published } : {}),
          }] })
          const body = JSON.parse(String(init?.body))
          sent.push(protocol === 'cli' ? body.params.max_tokens : body.max_tokens)
          return new Response(settlementFrames(protocol).join(''))
        }) as typeof fetch,
      })
      const info = await adapter.resolveModel('commandcode', model)
      assert.equal(info.defaultMaxTokens, scenario.expected)
      // 显式上限可低于默认值，但不能绕过有效窗口或模型自身输出上限。
      const request = { provider: 'commandcode', model, messages: [userMessage('合成请求')] }
      for (const maxTokens of [undefined, 4096, 1_000_000]) {
        await collect(adapter.stream({ ...request, ...(maxTokens === undefined ? {} : { maxTokens }) }))
      }
      assert.deepEqual(sent, [scenario.expected, 4096, scenario.expected])
    })
  }

  test(`${protocol} 调大窗口后仍学习输出拒绝并仅降档一次`, async () => {
    const model = 'deepseek/deepseek-v4-flash'
    const sent: number[] = []
    const adapter = makeAdapter({
      options: () => ({ apiBase: `https://context-learning-${protocol}.invalid`, workingDir: '/tmp', modelsCachePath: '',
        requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000, protocol, contextWindow: 131_072 }),
      fetchImpl: (async (url, init) => {
        if (String(url).endsWith('/provider/v1/models')) return Response.json({ object: 'list', data: [{
          id: model, name: '合成窗口模型', context_length: 8192, max_output_tokens: 90_000,
          supported_endpoints: [protocol === 'messages' ? '/messages' : '/chat/completions'],
        }] })
        const body = JSON.parse(String(init?.body))
        sent.push(protocol === 'cli' ? body.params.max_tokens : body.max_tokens)
        if (sent.length === 1) return new Response(JSON.stringify({ error: { message:
          'max_tokens: 90000 > 20000, which is the maximum allowed number of output tokens' } }), { status: 400 })
        return new Response(settlementFrames(protocol).join(''))
      }) as typeof fetch,
    })
    assert.equal((await adapter.resolveModel('commandcode', model)).defaultMaxTokens, 90_000)
    const request = { provider: 'commandcode', model, messages: [userMessage('合成请求')] }
    await collect(adapter.stream(request))
    assert.deepEqual(sent, [90_000, 20_000])
    assert.equal((await adapter.resolveModel('commandcode', model)).defaultMaxTokens, 20_000)
    await collect(adapter.stream(request))
    assert.deepEqual(sent, [90_000, 20_000, 20_000])
  })
}

test('catalog and window probes ask for uncompressed Command Code responses', async () => {
  const paths: string[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    paths.push(path)
    assert.equal(new Headers(init?.headers).get('accept-encoding'), 'identity')
    return Response.json(path === '/provider/v1/models'
      ? { object: 'list', data: [] }
      : { windowLimits: { weekly: { used: 0, cap: 1, exceeded: false, resetAt: 0 } } })
  }) as unknown as typeof fetch
  const adapter = makeAdapter({ fetchImpl })
  await adapter.listModels('commandcode', { unfiltered: true })
  assert.deepEqual(await adapter.probeWindowLimits('user_test_key'), { exceeded: false, resetAt: 0 })
  // Two model reads: the routing list, then the capability view that supplies
  // each row's reasoningEfforts. Both must ask for identity encoding.
  assert.deepEqual(paths, ['/provider/v1/models', '/provider/v1/models', '/v1/billing/credits'])
})

// ---------------------------------------------------------------------------
// Zero data retention (the `zdr` connection option)
// ---------------------------------------------------------------------------

/** A model the maintained snapshot says HAS a ZDR-capable upstream. */
const ZDR_COVERED_MODEL = 'deepseek/deepseek-v4.1-flash'
/** A model on the provider's ZDR exception list (no ZDR-capable upstream). */
const ZDR_EXCLUDED_MODEL = 'stepfun/Step-3.7-Flash'

/**
 * Drive one request and return the headers its POST carried (the catalog GET's
 * headers are filtered out — only the generate call's decision matters).
 */
async function postedHeaders(
  protocol: 'cli' | 'openai',
  overrides: { zdr?: boolean; model?: string; zdrOverrides?: Record<string, boolean> },
): Promise<Record<string, string>> {
  let seen: Record<string, string> = {}
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      seen = { ...(init.headers as Record<string, string>) }
    }
    return okStream(protocol)
  }) as unknown as typeof fetch
  const adapter = makeAdapter({
    fetchImpl,
    options: () => ({
      apiBase: 'https://api.commandcode.ai',
      workingDir: '/tmp/project',
      modelsCachePath: '',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol,
      ...(overrides.zdr === undefined ? {} : { zdr: overrides.zdr }),
      ...(overrides.zdrOverrides === undefined ? {} : { zdrOverrides: overrides.zdrOverrides }),
    }),
  })
  await collect(adapter.stream({
    provider: 'commandcode',
    model: overrides.model ?? ZDR_COVERED_MODEL,
    messages: [userMessage('hello')],
  }))
  return seen
}

test('stream() sends x-cmd-zdr on both transports when zdr is on and the model is covered', async () => {
  for (const protocol of ['cli', 'openai'] as const) {
    const headers = await postedHeaders(protocol, { zdr: true })
    assert.equal(headers['x-cmd-zdr'], '1', `${protocol} transport carries the ZDR header`)
    // The provider's own opt-in is additive: the ordinary headers stay.
    assert.equal(headers.Authorization, 'Bearer user_test_key')
    assert.equal(headers['Content-Type'], 'application/json')
  }
})

test('the CLI transport identifies as the official CLI so the gateway admits it (issue #157)', async () => {
  // command-code@1.96.0 gates `/v1/generate` on `User-Agent: cli` together
  // with the CLI version and environment headers. The harness attribution is
  // lower-case `user-agent`, so it has to be removed rather than shadowed, or
  // fetch joins both values and the gateway still refuses the request.
  const cli = await postedHeaders('cli', {})
  assert.equal(cli['User-Agent'], 'cli')
  assert.equal(cli['user-agent'], undefined)
  assert.equal(new Headers(cli).get('user-agent'), 'cli', 'only the CLI value reaches the wire')
  assert.equal(cli['x-command-code-version'], COMMAND_CODE_CLI_VERSION)
  assert.equal(cli['x-cli-environment'], 'production')

  // The Provider API is not the CLI route: it keeps the harness attribution.
  const provider = await postedHeaders('openai', {})
  assert.match(provider['user-agent'] ?? '', /^deepseek-harness\//)
  assert.equal(provider['User-Agent'], undefined)
})

test('stream() leaves the ZDR header off by default, whatever the model', async () => {
  for (const protocol of ['cli', 'openai'] as const) {
    assert.equal((await postedHeaders(protocol, {}))['x-cmd-zdr'], undefined)
    assert.equal((await postedHeaders(protocol, { zdr: false }))['x-cmd-zdr'], undefined)
  }
})

test('stream() enforces ZDR even for a model without a ZDR upstream', async () => {
  // The provider must refuse this request with 422 instead of routing it to
  // an upstream that retains data. The client must never silently omit ZDR.
  assert.equal(supportsZeroDataRetention(ZDR_EXCLUDED_MODEL), false)
  for (const protocol of ['cli', 'openai'] as const) {
    const headers = await postedHeaders(protocol, { zdr: true, model: ZDR_EXCLUDED_MODEL })
    assert.equal(headers['x-cmd-zdr'], '1')
  }
})

test('stream() diagnoses a ZDR refusal as a ZDR problem, bilingual', async () => {
  const fetchImpl = (async () => new Response(
    JSON.stringify({ error: { code: 'cmd_zdr_no_providers', message: 'no ZDR-capable upstream available' } }),
    { status: 422 },
  )) as unknown as typeof fetch
  const adapter = makeAdapter({ fetchImpl, options: () => ({ ...OPENAI_OPTIONS(), zdr: true }) })
  let error: (Error & { failure?: { status?: number } }) | undefined
  try {
    await collect(adapter.stream({
      provider: 'commandcode',
      model: ZDR_COVERED_MODEL,
      messages: [userMessage('hello')],
    }))
  } catch (thrown) {
    error = thrown as Error & { failure?: { status?: number } }
  }
  assert.ok(error !== undefined)
  assert.equal(error.failure?.status, 422)
  assert.match(error.message ?? '', /zero data retention/i)
  assert.match(error.message ?? '', /零数据保留/)
})

test('stream() honors per-model ZDR exceptions: false omits the header for that model only (issue #155)', async () => {
  for (const protocol of ['cli', 'openai'] as const) {
    const exempt = await postedHeaders(protocol, {
      zdr: true,
      model: ZDR_COVERED_MODEL,
      zdrOverrides: { [ZDR_COVERED_MODEL]: false },
    })
    assert.equal(exempt['x-cmd-zdr'], undefined, `${protocol} exception model omits the ZDR header`)
    const other = await postedHeaders(protocol, {
      zdr: true,
      model: ZDR_EXCLUDED_MODEL,
      zdrOverrides: { [ZDR_COVERED_MODEL]: false },
    })
    assert.equal(other['x-cmd-zdr'], '1', `${protocol} other models keep the global ZDR header`)
    const explicitTrue = await postedHeaders(protocol, {
      zdr: true,
      model: ZDR_COVERED_MODEL,
      zdrOverrides: { [ZDR_COVERED_MODEL]: true },
    })
    assert.equal(explicitTrue['x-cmd-zdr'], '1', 'a true override keeps the global ZDR header')
  }
})

test('zdr: false makes the per-model override table inert (issue #155)', async () => {
  for (const protocol of ['cli', 'openai'] as const) {
    const headers = await postedHeaders(protocol, {
      zdr: false,
      zdrOverrides: { [ZDR_COVERED_MODEL]: true, [ZDR_EXCLUDED_MODEL]: false },
    })
    assert.equal(headers['x-cmd-zdr'], undefined, 'overrides cannot enable ZDR on their own')
  }
})

test('the ZDR 422 message distinguishes an exception model from a ZDR refusal (issue #155)', async () => {
  async function refusalMessage(zdr: boolean, zdrOverrides?: Record<string, boolean>): Promise<string> {
    const fetchImpl = (async () => new Response(
      JSON.stringify({ error: { code: 'cmd_zdr_no_providers', message: 'no ZDR-capable upstream available' } }),
      { status: 422 },
    )) as unknown as typeof fetch
    const adapter = makeAdapter({
      fetchImpl,
      options: () => ({
        ...OPENAI_OPTIONS(),
        zdr,
        ...(zdrOverrides === undefined ? {} : { zdrOverrides }),
      }),
    })
    try {
      await collect(adapter.stream({
        provider: 'commandcode',
        model: ZDR_COVERED_MODEL,
        messages: [userMessage('hello')],
      }))
    } catch (thrown) {
      return (thrown as Error).message
    }
    assert.fail('expected a 422 refusal')
  }
  const enforced = await refusalMessage(true)
  assert.match(enforced, /zero data retention is enforced/i)
  assert.match(enforced, /zdrOverrides/)
  assert.match(enforced, /at capacity/)
  const exempt = await refusalMessage(true, { [ZDR_COVERED_MODEL]: false })
  assert.match(exempt, /zdrOverrides/)
  assert.match(exempt, /did not carry the ZDR header/)
  assert.match(exempt, /关闭零数据保留/)
  assert.doesNotMatch(exempt, /zero data retention is enforced/i)
  const off = await refusalMessage(false)
  assert.match(off, /zero data retention was not enabled/i)
  assert.doesNotMatch(off, /zero data retention is enforced/i)
})

test('Provider API transports send CommandCode-Session-Id per conversation while CLI omits the header', async () => {
  const cases = [
    { protocol: 'openai' as const, model: ZDR_COVERED_MODEL, path: '/provider/v1/chat/completions', reply: () => okStream('openai') },
    { protocol: 'messages' as const, model: 'claude-opus-4-6', path: '/provider/v1/messages', reply: () => messagesStream('ok') },
  ]
  for (const item of cases) {
    const sent: Array<{ path: string; sessionId: string | null }> = []
    const adapter = makeAdapter({
      options: () => ({ ...OPENAI_OPTIONS(), protocol: item.protocol }),
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        if (init?.method === 'POST') {
          sent.push({ path: url.pathname, sessionId: new Headers(init.headers).get(PROVIDER_SESSION_HEADER) })
        }
        return item.reply()
      }) as unknown as typeof fetch,
    })
    const firstSession = 'session-123e4567-e89b-42d3-a456-426614174000' as NonNullable<GenerateOptions['sessionId']>
    const secondSession = 'session-123e4567-e89b-42d3-a456-426614174001' as NonNullable<GenerateOptions['sessionId']>

    await collect(adapter.stream({ provider: 'commandcode', model: item.model, sessionId: firstSession, messages: [userMessage('turn 1')] }))
    await collect(adapter.stream({ provider: 'commandcode', model: item.model, sessionId: firstSession, messages: [userMessage('turn 2')] }))
    await collect(adapter.stream({ provider: 'commandcode', model: item.model, sessionId: secondSession, messages: [userMessage('new chat')] }))

    assert.equal(sent.length, 3)
    assert.equal(sent[0]!.path, item.path)
    assert.equal(sent[0]!.sessionId, firstSession)
    assert.equal(sent[1]!.sessionId, firstSession)
    assert.equal(sent[2]!.sessionId, secondSession)
  }

  // CLI 通道通过请求体 threadId 标识会话，不混入 Provider API 会话头。
  const cliHeaders = await postedHeaders('cli', {})
  assert.equal(new Headers(cliHeaders).get(PROVIDER_SESSION_HEADER), null)
})

test('Provider API synthesizes a UUID CommandCode-Session-Id when omitted and reuses it across retries within one call', async () => {
  const seen: string[] = []
  let calls = 0
  const adapter = makeAdapter({
    options: OPENAI_OPTIONS,
    resolveApiKey: async () => 'key-1',
    rotateApiKey: async () => 'key-2',
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return okStream('openai')
      const header = new Headers(init.headers).get(PROVIDER_SESSION_HEADER)
      assert.ok(header !== null)
      seen.push(header)
      calls++
      if (calls === 1) return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'busy' } }), { status: 429 })
      return okStream('openai')
    }) as unknown as typeof fetch,
  })

  // 第一次调用缺省 sessionId 且触发 429 换号重试：两次尝试必须复用同一个兜底 UUID。
  await collect(adapter.stream({ provider: 'commandcode', model: ZDR_COVERED_MODEL, messages: [userMessage('one-shot 1')] }))
  // 第二次独立一次性调用必须生成新的 UUID，不能与上一次串会话。
  await collect(adapter.stream({ provider: 'commandcode', model: ZDR_COVERED_MODEL, messages: [userMessage('one-shot 2')] }))

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  assert.equal(seen.length, 3)
  assert.match(seen[0]!, uuidPattern)
  assert.equal(seen[0], seen[1], 'account rotation inside one stream() call reuses the fallback session ID')
  assert.match(seen[2]!, uuidPattern)
  assert.notEqual(seen[0], seen[2], 'distinct sessionless calls must not share one fallback session ID')
})

test('providerSessionId() enforces printable ASCII <= 256 chars and hashes invalid values deterministically', () => {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  assert.match(providerSessionId(undefined), uuidPattern)
  assert.match(providerSessionId(''), uuidPattern)
  assert.match(providerSessionId('   \t\n '), uuidPattern)

  // 合法边界：单字符、含内部空格、满 256 字符均原样透传。
  assert.equal(providerSessionId('a'), 'a')
  assert.equal(providerSessionId('session with space'), 'session with space')
  const maxLen = 'x'.repeat(256)
  assert.equal(providerSessionId(maxLen), maxLen)

  // 超长、含控制字符、首尾空白或非 ASCII 值均稳定哈希为 sha256-<64 hex>，且可直接放入 Fetch Headers。
  for (const raw of ['x'.repeat(257), 'bad\nheader', ' leading', 'trailing ', '会话-中文-1']) {
    const first = providerSessionId(raw)
    const second = providerSessionId(raw)
    assert.equal(first, second)
    assert.match(first, /^sha256-[0-9a-f]{64}$/)
    assert.equal(new Headers({ [PROVIDER_SESSION_HEADER]: first }).get(PROVIDER_SESSION_HEADER), first)
  }
  assert.notEqual(providerSessionId('会话-中文-1'), providerSessionId('会话-中文-2'))
  assert.notEqual(providerSessionId('abc'), providerSessionId(' abc'))
})
