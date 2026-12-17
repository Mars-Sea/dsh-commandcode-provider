/** DSML tool-call leakage into the reasoning block (issue #145). */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { containsLeakedDsmlToolCall, settleStreamResponse } from '../src/stream-response.ts'
import type { StreamTrace } from '../src/stream-trace.ts'
import type { RequestTiming } from '../src/request-timing.ts'

function makeTrace() {
  const events: Array<{ event: string; fields: Record<string, unknown> }> = []
  const trace: StreamTrace = {
    enabled: true,
    record(event, fields) { events.push({ event, fields: { ...fields } }) },
    close() {},
  }
  return { trace, events }
}

function makeTiming(): RequestTiming {
  return {
    first() {},
    finish() { return {} as never },
  } as unknown as RequestTiming
}

/**
 * One fabricated tool call, spelled the way DeepSeek's native DSML markup is
 * written. The tags are assembled from parts so this file never contains a
 * literal tag the detectors could match at a distance.
 */
const LT = '<'
const TAG_OPEN = (name: string): string => `${LT}|DSML|${name}>`
const TAG_CLOSE = (name: string): string => `${LT}/|DSML|${name}>`

function fakeInvoke(command = 'Get-ChildItem'): string {
  return [
    `${TAG_OPEN('invoke')} name="pwsh"`,
    `${TAG_OPEN('parameter')} name="command"${TAG_CLOSE('parameter')}${command}${TAG_CLOSE('parameter')}`,
    TAG_CLOSE('invoke'),
  ].join('\n')
}

function streamOf(lines: string[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line))
      controller.close()
    },
  })
  return new Response(body)
}

function openaiReasoning(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: text } }] })}\n\n`
}

function openaiText(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`
}

function openaiFinish(reason = 'stop'): string {
  return `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] })}\n\n`
}
test('推理中的代码引用和真实泄漏不受分片位置影响', async () => {
  const run = async (chunks: string[]) => {
    const response = streamOf([...chunks.map(openaiReasoning), openaiText('ok'), openaiFinish()])
    for await (const _ of settleStreamResponse(response, {
      protocol: 'openai', signal: undefined, maxTokens: 2048, apiBase: 'https://test.invalid',
      streamIdleTimeoutMs: 1000, responseMetadata: { protocol: 'openai', headers: {} },
      hasTools: true, trace: makeTrace().trace, timing: makeTiming(), cleanup() {},
    })) { /* 必须完成结算。 */ }
  }
  const raw = TAG_OPEN('invoke')
  for (const quoted of ['`' + raw + '`', '```xml\n' + raw + '\n```', '~~~\n' + raw + '\n~~~',
    '```js\nconst ticks = "```";\nconst doc = "' + raw + '";\n  ```  \n', '```' + raw + '```', TAG_OPEN('invoked')]) {
    for (let i = 1; i < quoted.length; i++) await run([quoted.slice(0, i), quoted.slice(i)])
    await run([...quoted])
  }
  for (const bare of [raw, '</｜DSML｜parameter>', '```\n' + raw, '~~~\n' + raw + '\n~~~ nope', '```\n' + raw + '\n    ```',
    '```foo``` ' + raw + '\n```\n']) {
    for (let i = 1; i < bare.length; i++) await assert.rejects(run([bare.slice(0, i), bare.slice(i)]), /DSML/i)
  }
})

test('the detector matches the raw DSML tool-call tags it must reject', () => {
  assert.equal(containsLeakedDsmlToolCall(fakeInvoke()), true)
  assert.equal(containsLeakedDsmlToolCall('plain prose with no markup'), false)
  // Quoting the syntax inside Markdown must not trip the detector.
  assert.equal(containsLeakedDsmlToolCall('```\n' + fakeInvoke() + '\n```'), false)
  // An inline code span is single-line, so the fixture must be too.
  const inline = `${TAG_OPEN('invoke')} name="pwsh"${TAG_CLOSE('invoke')}`
  assert.equal(containsLeakedDsmlToolCall('see `' + inline + '`'), false)
  assert.equal(containsLeakedDsmlToolCall('bare ' + inline), true)
})

test('openai: a DSML leak in reasoning rejects the turn even though the answer text is clean', async () => {
  // The shape the issue reports: the model narrates a whole fake tool loop in
  // its thinking, then writes a clean report, so `assistantText` never carries
  // the markup and the pre-#145 end-of-stream check saw nothing wrong.
  const { trace, events } = makeTrace()
  const chunks: string[] = []
  const response = streamOf([
    openaiReasoning('Let me check the files.\n' + fakeInvoke()),
    openaiText('All 37 tests passed. Deployment complete.'),
    openaiFinish(),
  ])
  await assert.rejects(async () => {
    for await (const chunk of settleStreamResponse(response, {
      protocol: 'openai',
      signal: undefined,
      maxTokens: 131_072,
      apiBase: 'https://api.commandcode.ai',
      streamIdleTimeoutMs: 30_000,
      hasTools: true,
      responseMetadata: { protocol: 'openai', headers: {} },
      trace,
      timing: makeTiming(),
      cleanup() {},
    })) {
      chunks.push(chunk.type)
    }
  }, (error: unknown) => {
    const e = error as { code: string; message: string }
    assert.equal(e.code, 'EMPTY_RESPONSE')
    assert.match(e.message, /reasoning block|思考块/)
    return true
  })
  assert.equal(chunks.includes('finish'), false, 'must not emit a success finish')
  assert.equal(events.some((e) => e.event === 'dsml-in-reasoning'), true)
})

test('openai: reasoning DSML aborts early instead of burning the whole output budget', async () => {
  // The 258K-char / 866-invocation turn from the issue: the stream must stop
  // near the first leaked tag rather than paying for every fabricated call.
  let chunksProduced = 0
  let streamCancelled = false
  const encoder = new TextEncoder()
  const payload = openaiReasoning(fakeInvoke())
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksProduced += 1
      controller.enqueue(encoder.encode(payload))
    },
    cancel() {
      streamCancelled = true
    },
  })
  const { trace } = makeTrace()
  await assert.rejects(async () => {
    for await (const _chunk of settleStreamResponse(new Response(body), {
      protocol: 'openai',
      signal: undefined,
      maxTokens: 131_072,
      apiBase: 'https://api.commandcode.ai',
      streamIdleTimeoutMs: 30_000,
      hasTools: true,
      responseMetadata: { protocol: 'openai', headers: {} },
      trace,
      timing: makeTiming(),
      cleanup() {},
    })) {
      // Drain: the throw is the assertion.
    }
  }, (error: unknown) => {
    const e = error as { code: string }
    assert.equal(e.code, 'EMPTY_RESPONSE')
    return true
  })
  assert.equal(streamCancelled, true, 'must cancel the upstream reader to stop billing')
  assert.ok(chunksProduced < 20, `should abort early, produced ${chunksProduced} chunks`)
})

test('未声明工具的纯对话在思考块中讨论 DSML 标记时不会误触发拒绝', async () => {
  const response = streamOf([
    openaiReasoning('分析模型行为：' + fakeInvoke()),
    openaiText('这是纯文本解释。'),
    openaiFinish(),
  ])
  const types: string[] = []
  for await (const chunk of settleStreamResponse(response, {
    protocol: 'openai',
    signal: undefined,
    maxTokens: 4096,
    apiBase: 'https://api.commandcode.ai',
    streamIdleTimeoutMs: 30_000,
    hasTools: false,
    responseMetadata: { protocol: 'openai', headers: {} },
    trace: makeTrace().trace,
    timing: makeTiming(),
    cleanup() {},
  })) {
    types.push(chunk.type)
  }
  assert.equal(types.includes('finish'), true)
})

test('messages: 跨独立思考块各自重置 DSML 检测状态，前块未闭合反引号不能掩盖后块泄漏', async () => {
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  const response = streamOf([
    sse('message_start', { type: 'message_start', message: { id: 'm1', usage: { input_tokens: 10, output_tokens: 1 } } }),
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '```\n普通备注未闭合' } }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'thinking', thinking: '' } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: fakeInvoke() + '\n```\n' } }),
    sse('content_block_stop', { type: 'content_block_stop', index: 1 }),
    sse('content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } }),
    sse('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'done' } }),
    sse('content_block_stop', { type: 'content_block_stop', index: 2 }),
    sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } }),
    sse('message_stop', { type: 'message_stop' }),
  ])
  await assert.rejects(async () => {
    for await (const _ of settleStreamResponse(response, {
      protocol: 'messages',
      signal: undefined,
      maxTokens: 4096,
      apiBase: 'https://api.commandcode.ai',
      streamIdleTimeoutMs: 30_000,
      hasTools: true,
      responseMetadata: { protocol: 'messages', headers: {} },
      trace: makeTrace().trace,
      timing: makeTiming(),
      cleanup() {},
    })) { /* 预期在第二块思考块内即抛出 */ }
  }, /DSML/i)
})

