/**
 * Placeholder-only thinking blocks.
 *
 * The gateway sometimes completes a `thinking` block whose whole text is the
 * three characters `" "` — a quote, a space, and a quote. It carries no
 * reasoning and, on the Messages transport, it never carries a `signature`, so
 * it cannot replay anything either. Forwarding it only makes the host render an
 * empty "Think" row and hands the next request a reasoning part that says
 * nothing.
 *
 * These tests pin the adapter's behaviour on all three transports: a
 * placeholder block is dropped whole, real reasoning survives unchanged, and
 * the replay envelope keeps one entry per emitted block.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CommandCodeAdapter, type CommandCodeConnectionOptions } from '../src/adapter.ts'
import { MessageId, type Message } from '@deepseek-ai/dsh-llm'

const API_BASE = 'https://api.commandcode.ai'
const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`

function userMessage(text: string): Message {
  return { id: MessageId('placeholder-reasoning-user'), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

/** An adapter whose single response is the supplied SSE body. */
function adapterFor(protocol: 'messages' | 'openai' | 'cli', body: string): CommandCodeAdapter {
  const connection = (): CommandCodeConnectionOptions => ({
    apiBase: API_BASE,
    workingDir: '/tmp',
    modelsCachePath: '',
    requestTimeoutMs: 1000,
    streamIdleTimeoutMs: 1000,
    protocol,
  })
  return new CommandCodeAdapter({
    options: connection,
    resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async () => new Response(body)) as typeof fetch,
  })
}

/** A model this route may serve on the given transport; Claude is Messages-only. */
const modelFor = (protocol: 'messages' | 'openai' | 'cli') =>
  protocol === 'messages' ? 'claude-sonnet-5-5' : 'deepseek/deepseek-v4.1-flash'

async function collect(protocol: 'messages' | 'openai' | 'cli', body: string) {
  const adapter = adapterFor(protocol, body)
  const chunks: Array<Record<string, unknown>> = []
  for await (const chunk of adapter.stream({ provider: 'commandcode', model: modelFor(protocol), messages: [userMessage('hi')] })) {
    chunks.push(chunk as unknown as Record<string, unknown>)
  }
  return chunks
}

/** One Messages response whose first block is the supplied thinking text, split into deltas. */
function messagesWithThinking(deltas: string[], trailing: 'none' | 'tool' = 'none') {
  const events: unknown[] = [
    { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    ...deltas.map(text => ({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: text } })),
    { type: 'content_block_stop', index: 0 },
  ]
  if (trailing === 'tool') {
    events.push(
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'read', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path":"a.txt"}' } },
      { type: 'content_block_stop', index: 1 },
    )
  }
  events.push(
    { type: 'message_delta', delta: { stop_reason: trailing === 'tool' ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  )
  return events.map(sse).join('')
}

const blockStarts = (chunks: Array<Record<string, unknown>>) =>
  chunks.filter(chunk => chunk.type === 'block-start') as Array<{ index: number; blockType: string }>
const blockEnds = (chunks: Array<Record<string, unknown>>) =>
  chunks.filter(chunk => chunk.type === 'block-end') as Array<{ index: number; block: { type: string; text?: string } }>
const replayBlocks = (chunks: Array<Record<string, unknown>>) => {
  const finish = chunks.find(chunk => chunk.type === 'finish') as { replayState?: { blocks?: Array<{ type: string }> } } | undefined
  return finish?.replayState?.blocks
}

test('messages: a placeholder-only thinking block is dropped instead of shown', async () => {
  const chunks = await collect('messages', messagesWithThinking(['"', ' "'], 'tool'))
  assert.deepEqual(blockStarts(chunks), [{ type: 'block-start', index: 0, blockType: 'tool-call' }])
  assert.deepEqual(blockEnds(chunks).map(block => block.block.type), ['tool-call'])
  assert.deepEqual(replayBlocks(chunks), [{ type: 'tool-call' }], 'the dropped block must not leave a replay entry')
})

test('messages: real reasoning keeps its text and its block', async () => {
  const chunks = await collect('messages', messagesWithThinking(['Let me', ' read the file.'], 'tool'))
  assert.deepEqual(blockStarts(chunks).map(block => block.blockType), ['reasoning', 'tool-call'])
  assert.deepEqual(blockEnds(chunks).map(block => block.block.text ?? block.block.type), ['Let me read the file.', 'tool-call'])
  assert.deepEqual(replayBlocks(chunks), [{ type: 'reasoning' }, { type: 'tool-call' }])
})

test('messages: reasoning that opens with a quote is not mistaken for the placeholder', async () => {
  // `"` alone is placeholder-only, so the block stays closed until `Now` proves
  // it holds reasoning; the opening quote must still reach the block text.
  const chunks = await collect('messages', messagesWithThinking(['"', 'Now let me look', ' at the files."'], 'tool'))
  assert.deepEqual(blockStarts(chunks).map(block => block.blockType), ['reasoning', 'tool-call'])
  assert.equal(blockEnds(chunks)[0]?.block.text, '"Now let me look at the files."')
  const streamed = chunks
    .filter(chunk => chunk.type === 'reasoning-delta')
    .map(chunk => String(chunk.text))
    .join('')
  assert.equal(streamed, '"Now let me look at the files."', 'streamed deltas must match the closing block')
})

test('messages: a signature keeps riding the replay envelope on a real block', async () => {
  const chunks = await collect('messages', [
    { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'real thought' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-value' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ].map(sse).join(''))
  assert.deepEqual(replayBlocks(chunks), [{ type: 'reasoning', signature: 'sig-value' }, { type: 'text' }])
})

test('openai: a placeholder-only reasoning stream opens no reasoning block', async () => {
  const body = [
    { choices: [{ delta: { reasoning_content: '"' } }] },
    { choices: [{ delta: { reasoning_content: ' "' } }] },
    { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } },
  ].map(sse).join('') + 'data: [DONE]\n\n'
  const chunks = await collect('openai', body)
  assert.deepEqual(blockStarts(chunks).map(block => block.blockType), ['text'])
  assert.equal(blockEnds(chunks).length, 1)
})

test('openai: real reasoning still streams unchanged', async () => {
  const body = [
    { choices: [{ delta: { reasoning_content: 'Let me ' } }] },
    { choices: [{ delta: { reasoning_content: 'check the file.' } }] },
    { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } },
  ].map(sse).join('') + 'data: [DONE]\n\n'
  const chunks = await collect('openai', body)
  assert.deepEqual(blockStarts(chunks).map(block => block.blockType), ['reasoning', 'text'])
  const streamed = chunks.filter(chunk => chunk.type === 'reasoning-delta').map(chunk => String(chunk.text)).join('')
  assert.equal(streamed, 'Let me check the file.')
  assert.equal(blockEnds(chunks)[0]?.block.text, 'Let me check the file.')
})

test('cli: a placeholder-only reasoning stream opens no reasoning block', async () => {
  const body = [
    { type: 'reasoning-delta', text: '"' },
    { type: 'reasoning-delta', text: ' "' },
    { type: 'text-delta', text: 'ok' },
    { type: 'finish', finishReason: 'stop' },
  ].map(sse).join('')
  const chunks = await collect('cli', body)
  assert.deepEqual(blockStarts(chunks).map(block => block.blockType), ['text'])
  assert.deepEqual(blockEnds(chunks).map(block => block.block.type), ['text'])
})

test('messages: thinking text carried in content_block_start is not lost', async () => {
  // Anthropic puts the first thinking text in deltas, but a gateway is free to
  // send it with the block header. Deferring the open must not discard it.
  const body = [
    { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'Reasoning from the header.', signature: '' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ].map(sse).join('')
  const chunks = await collect('messages', body)
  assert.deepEqual(blockStarts(chunks).map(block => block.blockType), ['reasoning', 'text'])
  assert.equal(blockEnds(chunks)[0]?.block.text, 'Reasoning from the header.')
  assert.deepEqual(replayBlocks(chunks), [{ type: 'reasoning' }, { type: 'text' }])
})
