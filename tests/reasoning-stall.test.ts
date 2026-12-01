/** Streaming reasoning repetition-loop early-stop tests (#137). */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReasoningStallDetector, REASONING_STALL_MIN_CHARS } from '../src/reasoning-stall.ts'
import { settleStreamResponse } from '../src/stream-response.ts'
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

test('detects periodic English repetition loop once volume threshold is reached', () => {
  const detector = createReasoningStallDetector()
  const unit = 'Let me write. Go. OK. '
  let matched = undefined
  for (let i = 0; i < 1200; i++) {
    matched = detector.push(unit)
    if (matched) break
  }
  assert.ok(matched, 'expected periodic loop to be detected')
  assert.equal(matched.kind, 'periodic')
  assert.ok(matched.reasoningChars >= REASONING_STALL_MIN_CHARS)
  assert.ok(matched.coverage >= 0.8)
  assert.ok(matched.repetitions >= 24)
})

test('detects periodic Chinese repetition loop', () => {
  const detector = createReasoningStallDetector()
  const unit = '让我再想想。好的。继续。'
  let matched = undefined
  for (let i = 0; i < 2000; i++) {
    matched = detector.push(unit)
    if (matched) break
  }
  assert.ok(matched, 'expected CJK periodic loop to be detected')
  assert.equal(matched.kind, 'periodic')
  assert.ok(matched.reasoningChars >= REASONING_STALL_MIN_CHARS)
})

test('detects non-periodic shuffled short-phrase loop (2026-11-13 trace pattern)', () => {
  const detector = createReasoningStallDetector()
  const phrases = ['Let me write.', 'Go.', 'OK.', 'Let me write.']
  let matched = undefined
  // Pseudo-random non-periodic shuffling of 3 phrases.
  let seed = 1337
  for (let i = 0; i < 4000; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const phrase = phrases[seed % phrases.length]!
    matched = detector.push(`${phrase} `)
    if (matched) break
  }
  assert.ok(matched, 'expected shuffled phrase loop to be detected')
  assert.equal(matched.kind, 'phrase-loop')
  assert.ok(matched.coverage >= 0.85)
})

test('does not trigger below minimum volume threshold', () => {
  const detector = createReasoningStallDetector()
  const unit = 'Let me write. Go. OK. '
  const count = Math.floor((REASONING_STALL_MIN_CHARS - 200) / unit.length)
  for (let i = 0; i < count; i++) {
    assert.equal(detector.push(unit), undefined)
  }
})

test('does not false-positive on 40K+ chars of legitimate deep reasoning with code and transitions', () => {
  const detector = createReasoningStallDetector()
  for (let step = 0; step < 300; step++) {
    const paragraph = [
      `Step ${step}: Let me check module_${step}.ts and verify branch ${step * 7 % 97}.`,
      `Wait. If input_${step} has length ${step + 12}, then hash_${step} = ${(step * 2654435761) >>> 0}.`,
      `OK. Moving to edge case ${step + 1} with constraint alpha_${step} < beta_${step + 3}.`,
    ].join(' ')
    assert.equal(detector.push(`${paragraph}\n`), undefined)
  }
})

for (const protocol of ['openai', 'cli'] as const) {
  test(`${protocol}: settleStreamResponse stops early with REASONING_LIMIT and cancels upstream reader`, async () => {
    let chunksProduced = 0
    let streamCancelled = false
    const encoder = new TextEncoder()
    const unit = 'Let me write. Go. OK. '.repeat(40)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksProduced += 1
        const payload = protocol === 'openai'
          ? { choices: [{ delta: { reasoning_content: unit } }] }
          : { type: 'reasoning-delta', text: unit }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
      },
      cancel() {
        streamCancelled = true
      },
    })
    const { trace, events } = makeTrace()
    const seen: string[] = []
    await assert.rejects(async () => {
      for await (const chunk of settleStreamResponse(new Response(body), {
        protocol,
        signal: undefined,
        maxTokens: 131_072,
        apiBase: 'https://api.commandcode.ai',
        streamIdleTimeoutMs: 30_000,
        responseMetadata: { protocol, headers: {} },
        trace,
        timing: makeTiming(),
        cleanup() {},
      })) {
        seen.push(chunk.type)
      }
    }, (error: unknown) => {
      const e = error as { code: string; message: string }
      assert.equal(e.code, 'REASONING_LIMIT')
      assert.match(e.message, /repetition loop|重复循环/)
      return true
    })
    assert.equal(seen.includes('finish'), false, 'must not emit success finish')
    assert.equal(streamCancelled, true, 'must cancel underlying reader to stop upstream billing')
    assert.ok(chunksProduced < 40, `should abort well before 65K tokens, produced ${chunksProduced} chunks`)
    assert.equal(events.some(e => e.event === 'reasoning-stall'), true)
  })
}

test('settleStreamResponse does not abort repeated reasoning after visible answer content has started', async () => {
  const encoder = new TextEncoder()
  const lines = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'Answer starts here.' } }] })}\n\n`,
    ...Array.from({ length: 30 }, () => `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Let me write. Go. OK. '.repeat(40) } }] })}\n\n`),
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
  ]
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line))
      controller.close()
    },
  })
  const { trace, events } = makeTrace()
  const chunks: string[] = []
  for await (const chunk of settleStreamResponse(new Response(body), {
    protocol: 'openai',
    signal: undefined,
    maxTokens: 131_072,
    apiBase: 'https://api.commandcode.ai',
    streamIdleTimeoutMs: 30_000,
    responseMetadata: { protocol: 'openai', headers: {} },
    trace,
    timing: makeTiming(),
    cleanup() {},
  })) {
    chunks.push(chunk.type)
  }
  assert.equal(chunks.includes('finish'), true)
  assert.equal(events.some(e => e.event === 'reasoning-stall'), false)
})
