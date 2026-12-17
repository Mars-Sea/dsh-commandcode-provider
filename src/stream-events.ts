import { isRecord, stringValue, recordOrEmpty, numberValue } from './wire-guards.ts'
import { type TokenUsage, type StreamChunk, ToolCallId, type FinishReason } from '@deepseek-ai/dsh-llm'
import { reasoningTextWithoutPlaceholder, isEmptyReasoning } from './reasoning-text.ts'
import { randomUUID } from 'node:crypto'
import { bilingual, streamErrorToLlmError } from './provider-errors.ts'

/**
 * Endpoint protocol selected for one generate call.
 *
 * `messages` is the Anthropic Messages surface at
 * `{apiBase}/provider/v1/messages`, the only Provider API route the Claude
 * family answers (posted to `/chat/completions` they refuse with `400 Model
 * "<id>" must be called via /provider/v1/messages`). `openai` is the
 * documented Chat Completions surface; `cli` is Command Code's private
 * `/v1/generate` transport, kept for Go-plan keys (the one plan without
 * Provider API access) and as the `upgrade_required` fallback.
 */
export type CommandCodeProtocol = 'cli' | 'openai' | 'messages'

/**
 * Thinking text carried by an OpenRouter-shaped `reasoning_details` array,
 * concatenated in the order the gateway sent it.
 *
 * Entries are read by their own text members rather than filtered on `type`:
 * DeepSeek sends `{ type: 'reasoning.text', text }` while the OpenAI family
 * sends `{ type: 'reasoning.summary', summary }` — the same summary text the
 * scalar `delta.reasoning` carries. A `type` filter would drop one family, and
 * losing thinking is the failure this exists to prevent. `text` wins per entry,
 * but an EMPTY `text` must not shadow a populated `summary` (the Responses wire
 * emits `text: ''` placeholders), so the fallback tests for non-empty rather
 * than merely present. Encrypted-blob entries carry neither member and
 * contribute nothing; no entry carries both, so nothing is counted twice.
 *
 * Returns undefined when the array yields nothing, so the caller's `??` chain
 * keeps falling through instead of treating "no text" as a reasoning delta.
 */
function reasoningDetailsText(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  let text = ''
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const exact = stringValue(entry.text)
    const summary = stringValue(entry.summary)
    text += exact !== undefined && exact !== '' ? exact : (summary ?? '')
  }
  return text === '' ? undefined : text
}

/**
 * One SCALAR thinking delta, treating an empty string as "this chunk carries
 * none" — the same rule {@link reasoningDetailsText} applies inside the array.
 * The scalar and the array describe the same thinking, so an empty spelling of
 * one must not shadow populated text in the other (the Responses wire pads with
 * `text: ''`), and `??` alone cannot express that.
 */
function nonEmptyText(value: string | undefined): string | undefined {
  return value === undefined || value === '' ? undefined : value
}

/** 兼容逐行 JSON 与分行 SSE。损坏的数据不能被当成心跳跳过，否则工具实参会静默改变。 */
export function createEventParser() {
  let partial: string[] | undefined
  const invalid = () => bilingual('PROVIDER_PROTOCOL_ERROR',
    'Invalid Command Code stream data', '流式响应数据损坏，已停止本次请求')
  function parse(line: string): unknown {
    const trimmed = line.trim()
    if (/^(?::|event:|id:|retry:)/.test(trimmed)) return
    const data = trimmed.startsWith('data:')
    const payload = data ? trimmed.slice(5).trim() : trimmed
    if (partial) {
      if (data && payload !== '[DONE]') { partial.push(payload); return }
      if (trimmed) throw invalid()
      const joined = partial.join('\n')
      partial = undefined
      try { return JSON.parse(joined) as unknown } catch { throw invalid() }
    }
    if (!payload || payload === '[DONE]') return
    try { return JSON.parse(payload) as unknown }
    catch {
      if (!data) throw invalid()
      partial = [payload]
    }
  }
  return parse
}

const tokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
const optionalCounts = (...values: unknown[]): boolean => values.every(v => v === undefined || tokenCount(v))

/**
 * One emitted block's replay metadata, stored in the terminal chunk's
 * `replayState.blocks` and handed back on the next request through the
 * assistant message's `source.replayState`.
 *
 * The Messages endpoint rejects a replayed `thinking` block without its
 * `signature` (`thinking.signature: Field required`), and a thinking block
 * with empty text is accepted, so the signature is the part that must
 * survive the round trip.
 */
interface MessagesReplayBlock {
  type: 'text' | 'reasoning' | 'tool-call'
  signature?: string
  /**
   * True when the block was an Anthropic `redacted_thinking` passthrough. The
   * `signature` then holds the gateway's opaque `data` payload, and the next
   * request must send it back as `redacted_thinking` rather than as a
   * `thinking` block — the encrypted payload is not signed thinking text.
   */
  redacted?: true
}

/**
 * 三种协议共享的块装配状态；正文与思考分别至多有一个正在输出的块。
 */
interface BlockAssembler {
  nextIndex: number
  textIndex: number
  textContent: string
  reasoningIndex: number
  reasoningContent: string
  sawContent: boolean
  /** Provider spelling, retained for terminal diagnostics rather than inferred from usage. */
  finishReason: string | undefined
  /**
   * command-code@1.65.2's standalone cache-write reading. The finish event's
   * totalUsage can report zero even though the request wrote cache entries;
   * the official CLI keeps this last valid event and uses it only as the
   * zero/missing fallback.
   */
  cliCacheWriteTokens: number | undefined
  /** Buffered OpenAI tool-call fragments, flushed at finish. */
  openAiToolCalls: Array<{ index: number; id?: string; name: string; arguments: string }>
  /** Messages-transport block state, keyed by the wire `index`. */
  messagesBlocks: Map<number, MessagesBlockState>
  /** Messages 的用量分散在开始与增量事件中，缺失字段保留此前累计值。 */
  messagesUsage: Partial<TokenUsage> | undefined
  openAiUsage?: TokenUsage
  /**
   * Per-emitted-block replay metadata, indexed by the harness chunk index.
   * Only the Messages transport records entries (the thinking `signature`);
   * the other two leave it empty, which is legal — an adapter whose metadata
   * is independent of block structure omits the field entirely.
   */
  replayBlocks: MessagesReplayBlock[]
}

/** One Messages content block while it streams. */
interface MessagesBlockState {
  type: 'text' | 'reasoning' | 'tool-call'
  text: string
  signature: string
  json: string
  id: string
  name: string
  /** True for a `redacted_thinking` block: opaque payload, replayed verbatim. */
  redacted: boolean
  /** The harness chunk index this block was opened under, or -1 before open. */
  chunkIndex: number
}

/**
 * The placeholder text a redacted thinking block shows in the Think row.
 *
 * Anthropic redacts thinking content under its safety rules and returns an
 * opaque encrypted payload instead of text. There is nothing to display, and
 * an empty block would render the same empty Think row this module exists to
 * prevent, so the block carries the marker `@earendil-works/pi-ai` uses for
 * the same case.
 */
const REDACTED_REASONING_TEXT = '[Reasoning redacted]'

/**
 * Record the signature a replayed reasoning block may carry, or drop it.
 *
 * A signature covers the exact bytes the gateway signed, and the emitted
 * reasoning text has the gateway's `" "` placeholder prefix stripped. A block
 * whose text was stripped therefore cannot keep the original signature:
 * Anthropic verifies the pair and rejects the mismatch (HTTP 400). Replaying
 * it unsigned is the honest spelling, and the replay side then omits the block
 * instead of sending one the gateway would discard.
 *
 * A redacted block is exempt: its signature slot holds the opaque payload the
 * gateway re-sends verbatim, and its text is a fixed display marker rather
 * than signed content.
 */
function recordReplaySignature(entry: MessagesReplayBlock, state: MessagesBlockState): void {
  const signedTextIntact = state.redacted || reasoningTextWithoutPlaceholder(state.text) === state.text
  if (state.signature !== '' && signedTextIntact) entry.signature = state.signature
  else delete entry.signature
}

/** Fresh block-assembly state for one stream. */
export function createBlockAssembler(): BlockAssembler {
  return {
    nextIndex: 0,
    textIndex: -1,
    textContent: '',
    reasoningIndex: -1,
    reasoningContent: '',
    sawContent: false,
    finishReason: undefined,
    cliCacheWriteTokens: undefined,
    openAiToolCalls: [],
    messagesBlocks: new Map(),
    messagesUsage: undefined,
    replayBlocks: [],
  }
}

function* closeText(asm: BlockAssembler): Generator<StreamChunk> {
  if (asm.textIndex < 0) return
  yield {
    type: 'block-end',
    index: asm.textIndex,
    block: { type: 'text', text: asm.textContent },
  }
  asm.textIndex = -1
  asm.textContent = ''
}

function* closeReasoning(asm: BlockAssembler): Generator<StreamChunk> {
  if (asm.reasoningIndex < 0) {
    // A discarded placeholder must not prefix the next reasoning block: the
    // gateway can open a new one without an explicit end for the placeholder.
    asm.reasoningContent = ''
    return
  }
  yield {
    type: 'block-end',
    index: asm.reasoningIndex,
    block: { type: 'reasoning', text: asm.reasoningContent },
  }
  asm.reasoningIndex = -1
  asm.reasoningContent = ''
}

/**
 * Append one reasoning delta and emit the chunks it produces.
 *
 * The block opens LAZILY. The gateway reports "no thinking to show" as a
 * placeholder whose text is `" "` (issue #145), and opening on the first delta
 * turned that into a collapsed Think row with no content. While the
 * accumulated text is placeholder-only nothing is emitted; the first delta
 * that carries real content opens the block and replays the accumulated text,
 * so no reasoning is lost. A leading `" "` placeholder is stripped at that
 * point, because the gateway also uses it as a prefix of real reasoning.
 */
function* reasoningChunks(asm: BlockAssembler, delta: string): Generator<StreamChunk> {
  if (delta === '') return
  asm.reasoningContent += delta
  if (asm.reasoningIndex >= 0) {
    yield { type: 'reasoning-delta', index: asm.reasoningIndex, text: delta }
    return
  }
  if (isEmptyReasoning(asm.reasoningContent)) return
  const text = reasoningTextWithoutPlaceholder(asm.reasoningContent)
  // Store the stripped text: `closeReasoning` emits `reasoningContent` as the
  // authoritative `block-end`, so leaving the placeholder in would put it back.
  asm.reasoningContent = text
  asm.reasoningIndex = asm.nextIndex++
  yield { type: 'block-start', index: asm.reasoningIndex, blockType: 'reasoning' }
  yield { type: 'reasoning-delta', index: asm.reasoningIndex, text }
}

function* emitOpenAiToolCalls(asm: BlockAssembler): Generator<StreamChunk> {
  for (const call of asm.openAiToolCalls) {
    const id = call.id ?? randomUUID()
    const name = call.name ?? ''
    const args = call.arguments || '{}'
    const index = asm.nextIndex++
    asm.sawContent = true
    yield { type: 'block-start', index, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index, id: ToolCallId(id), name, argumentsDelta: args }
    yield {
      type: 'block-end',
      index,
      block: { type: 'tool-call', id: ToolCallId(id), name, arguments: args },
    }
  }
  asm.openAiToolCalls.length = 0
}


/**
 * Handle one CLI-transport (`/v1/generate`) stream event, appending
 * harness StreamChunks. Pure over the passed assembler — no stream() locals.
 */
function handleCliEvent(asm: BlockAssembler, event: unknown): StreamChunk[] {
  const chunks: StreamChunk[] = []
  if (!isRecord(event)) return chunks

  switch (event.type) {
    case 'text-delta': {
      chunks.push(...closeReasoning(asm))
      if (asm.textIndex < 0) {
        asm.textIndex = asm.nextIndex++
        chunks.push({ type: 'block-start', index: asm.textIndex, blockType: 'text' })
      }
      const delta = stringValue(event.text) ?? ''
      asm.textContent += delta
      if (delta.trim() !== '') asm.sawContent = true
      chunks.push({ type: 'text-delta', index: asm.textIndex, text: delta })
      break
    }
    case 'reasoning-delta': {
      chunks.push(...closeText(asm))
      const delta = stringValue(event.text) ?? ''
      chunks.push(...reasoningChunks(asm, delta))
      break
    }
    case 'reasoning-start':
      chunks.push(...closeText(asm))
      // The gateway can start a new reasoning block without an explicit end for
      // a placeholder one, so drop any accumulated placeholder text here.
      if (asm.reasoningIndex < 0) asm.reasoningContent = ''
      break
    case 'reasoning-end':
      chunks.push(...closeReasoning(asm))
      break
    case 'tool-call': {
      chunks.push(...closeText(asm), ...closeReasoning(asm))
      const id = stringValue(event.toolCallId) ?? randomUUID()
      const name = stringValue(event.toolName) ?? ''
      const args = JSON.stringify(recordOrEmpty(event.input ?? event.args ?? event.arguments))
      const index = asm.nextIndex++
      asm.sawContent = true
      chunks.push(
        { type: 'block-start', index, blockType: 'tool-call' },
        { type: 'tool-call-delta', index, id: ToolCallId(id), name, argumentsDelta: args },
        {
          type: 'block-end',
          index,
          block: { type: 'tool-call', id: ToolCallId(id), name, arguments: args },
        },
      )
      break
    }
    case 'cache-write-tokens': {
      const cacheWrite = numberValue(event.cacheWriteTokens)
      if (cacheWrite !== undefined && cacheWrite >= 0) asm.cliCacheWriteTokens = cacheWrite
      break
    }
    case 'finish': {
      asm.finishReason = stringValue(event.finishReason)
      chunks.push(...closeText(asm), ...closeReasoning(asm))
      const usage = isRecord(event.totalUsage) ? event.totalUsage : undefined
      const capturedCacheWrite = asm.cliCacheWriteTokens
      const details = isRecord(usage?.inputTokenDetails) ? usage.inputTokenDetails : undefined
      const outputDetails = isRecord(usage?.outputTokenDetails) ? usage.outputTokenDetails : undefined
      // CLI 可以单独报告缓存写入，或只知道输出量。空对象本身没有可计量的事实。
      if (tokenCount(usage?.outputTokens)
        && optionalCounts(usage?.inputTokens, details?.noCacheTokens, details?.cacheReadTokens, details?.cacheWriteTokens,
          outputDetails?.reasoningTokens, usage?.reasoningTokens)) {
        const totalInput = numberValue(usage?.inputTokens) ?? 0
        const cacheRead = numberValue(details?.cacheReadTokens) ?? 0
        const reportedCacheWrite = numberValue(details?.cacheWriteTokens) ?? 0
        const cacheWrite = reportedCacheWrite === 0 && capturedCacheWrite !== undefined
          ? capturedCacheWrite
          : reportedCacheWrite
        // Harness TokenUsage counts are disjoint: uncached input only.
        const tokenUsage: TokenUsage = {
          inputTokens:
            numberValue(details?.noCacheTokens) ?? Math.max(0, totalInput - cacheRead - cacheWrite),
          outputTokens: numberValue(usage?.outputTokens) ?? 0,
          cacheReadTokens: cacheRead,
          cacheWriteTokens: cacheWrite,
        }
        const reasoningTokens = numberValue(outputDetails?.reasoningTokens) ?? numberValue(usage?.reasoningTokens)
        if (reasoningTokens !== undefined) tokenUsage.reasoningTokens = reasoningTokens
        chunks.push({ type: 'usage', usage: tokenUsage })
      } else if (capturedCacheWrite !== undefined) {
        chunks.push({ type: 'usage', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: capturedCacheWrite } })
      }
      chunks.push({ type: 'finish', reason: mapFinishReason(event.finishReason) })
      break
    }
    case 'error': {
      // Classification lives in streamErrorToLlmError, shared with the
      // Provider API transport's own in-band error member so the two cannot
      // drift: a stream error that is explicitly non-retryable, carries a
      // terminal marker (quota/plan/credits), or reports a non-retryable HTTP
      // status is a hard failure, and a context-window rejection is the
      // harness's CONTEXT_WINDOW_EXCEEDED (compact and retry). Anything else
      // is a transient mid-stream drop the retry policy should repeat.
      throw streamErrorToLlmError(event.error, stringValue(event.message))
    }
  }
  return chunks
}

/**
 * Handle one OpenAI-transport (`/provider/v1/chat/completions`) SSE event.
 * Same assembler contract as {@link handleCliEvent}; tool-call fragments
 * buffer on the assembler and flush at finish.
 */
function handleOpenAIEvent(asm: BlockAssembler, event: unknown): StreamChunk[] {
  const chunks: StreamChunk[] = []
  if (!isRecord(event)) return chunks
  // The Provider API transport reports a mid-stream failure as an `error` member
  // of an SSE chunk rather than as an event type of its own; ignoring it let
  // the stream end with no finish event, so a context-window or quota rejection
  // surfaced only as a generic EMPTY_RESPONSE (which the retry policy repeats)
  // and the real cause was lost.
  if (event.error !== undefined) throw streamErrorToLlmError(event.error, stringValue(event.message))
  // Usage belongs to the event, independently of its choices or finish reason.
  // The gateway also sends tail usage with an empty delta and a null finish_reason.
  if (isRecord(event.usage)) {
    const usage = mapOpenAIUsage(event.usage, asm.openAiUsage)
    if (usage) {
      asm.openAiUsage = usage
      chunks.push({ type: 'usage', usage })
    }
  }
  const choices = event.choices
  if (!Array.isArray(choices) || choices.length === 0) return chunks
  const choice = isRecord(choices[0]) ? choices[0] : {}
  const delta = isRecord(choice.delta) ? choice.delta : {}

  // Thinking text arrives under a different field per model family, and the
  // gateway does not normalize the spelling: DeepSeek answers with the scalar
  // `reasoning` PLUS a `reasoning_details` array, GLM/Qwen/Kimi with the
  // DeepSeek-native `reasoning_content`, and the OpenAI family with the scalar
  // `reasoning` PLUS a `reasoning_details` array whose entry is
  // `{ type: 'reasoning.summary', summary }` (measured live 2026-09-18 on
  // gpt-5.6-luna, 6/6 rounds: the scalar and the array's `summary` carried the
  // identical text every time). All three spellings are read here, in that
  // order, so no family's thinking is dropped; the scalar wins over the array,
  // which is a forward guard rather than the live path for any family (every
  // family that sends the array also sends a scalar alongside it). See
  // {@link reasoningDetailsText} for the array's two vocabularies.
  const reasoningDelta =
    nonEmptyText(stringValue(delta.reasoning))
    ?? nonEmptyText(stringValue(delta.reasoning_content))
    ?? reasoningDetailsText(delta.reasoning_details)
    ?? ''
  if (reasoningDelta !== '') {
    chunks.push(...closeText(asm))
    chunks.push(...reasoningChunks(asm, reasoningDelta))
  }

  const contentDelta = stringValue(delta.content) ?? ''
  if (contentDelta !== '') {
    chunks.push(...closeReasoning(asm))
    if (asm.textIndex < 0) {
      asm.textIndex = asm.nextIndex++
      chunks.push({ type: 'block-start', index: asm.textIndex, blockType: 'text' })
    }
    asm.textContent += contentDelta
    if (contentDelta.trim() !== '') asm.sawContent = true
    chunks.push({ type: 'text-delta', index: asm.textIndex, text: contentDelta })
  }

  if (Array.isArray(delta.tool_calls)) {
    for (const rawCall of delta.tool_calls) {
      if (!isRecord(rawCall)) continue
      asm.sawContent = true
      const callIndex = numberValue(rawCall.index) ?? 0
      let existing = asm.openAiToolCalls.find((call) => call.index === callIndex)
      const fn = isRecord(rawCall.function) ? rawCall.function : undefined
      const id = stringValue(rawCall.id)
      const name = fn === undefined ? undefined : stringValue(fn.name)
      const argDelta = fn === undefined
        ? undefined
        : (stringValue(fn.arguments) ?? (fn.arguments === undefined ? '' : JSON.stringify(fn.arguments)))
      if (!existing) {
        existing = {
          index: callIndex,
          name: name ?? '',
          arguments: argDelta ?? '',
        }
        if (id !== undefined) existing.id = id
        asm.openAiToolCalls.push(existing)
      } else {
        if (id !== undefined && existing.id === undefined) existing.id = id
        if (name !== undefined && existing.name === '') existing.name = name
        if (argDelta !== undefined) existing.arguments += argDelta
      }
    }
  }

  if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
    asm.finishReason = stringValue(choice.finish_reason)
    chunks.push(...closeText(asm), ...closeReasoning(asm), ...emitOpenAiToolCalls(asm))
    chunks.push({ type: 'finish', reason: mapFinishReason(choice.finish_reason) })
  }
  return chunks
}

/**
 * Messages `usage` → the harness meter.
 *
 * The field names are the Anthropic ones, and unlike Chat Completions
 * `input_tokens` already excludes cache reads and writes, so it is mapped
 * as-is rather than reduced (the shape `dsh-llm-deepseek` implements).
 * Measured 2026-09-29: `{ input_tokens, cache_creation_input_tokens,
 * cache_read_input_tokens, output_tokens, output_tokens_details:
 * { thinking_tokens } }`, plus gateway additions the meter ignores.
 */
function mapMessagesUsage(raw: unknown, asm: BlockAssembler): TokenUsage | undefined {
  if (!isRecord(raw) || !optionalCounts(raw.input_tokens, raw.output_tokens, raw.cache_read_input_tokens,
    raw.cache_creation_input_tokens)) return undefined
  const previous = asm.messagesUsage
  const inputTokens = numberValue(raw.input_tokens) ?? previous?.inputTokens
  const outputTokens = numberValue(raw.output_tokens) ?? previous?.outputTokens
  const cacheRead = numberValue(raw.cache_read_input_tokens) ?? previous?.cacheReadTokens ?? 0
  const cacheWrite = numberValue(raw.cache_creation_input_tokens) ?? previous?.cacheWriteTokens ?? 0
  const details = isRecord(raw.output_tokens_details) ? raw.output_tokens_details : undefined
  if (!optionalCounts(details?.thinking_tokens)) return undefined
  const reasoningTokens = numberValue(details?.thinking_tokens) ?? previous?.reasoningTokens
  if (inputTokens === undefined || outputTokens === undefined) {
    // message_start 可能只带输入，直到 message_delta 到达才构成可结算样本。
    asm.messagesUsage = {
      ...(inputTokens === undefined ? {} : { inputTokens }), ...(outputTokens === undefined ? {} : { outputTokens }),
      cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite,
    }
    return undefined
  }
  const usage: TokenUsage = {
    inputTokens,
    outputTokens,
    cacheReadTokens: cacheRead,
  }
  if (cacheWrite > 0) usage.cacheWriteTokens = cacheWrite
  if (reasoningTokens !== undefined) usage.reasoningTokens = reasoningTokens
  return usage
}

/** The harness block type one Messages content block maps to. */
function messagesBlockType(native: Record<string, unknown>): MessagesBlockState['type'] | undefined {
  if (native.type === 'text') return 'text'
  // Anthropic redacts thinking content under its safety rules and sends an
  // opaque `redacted_thinking` block instead. It maps to a reasoning block so
  // the payload survives the round trip; the wire branch that sends it back
  // is `redacted_thinking`, not `thinking`.
  if (native.type === 'thinking' || native.type === 'redacted_thinking') return 'reasoning'
  if (native.type === 'tool_use') return 'tool-call'
  return undefined
}

/**
 * Open a Messages thinking block that was held back while it was
 * placeholder-only, allocating its harness index and its replay entry.
 *
 * The emitted delta carries the text accumulated so far, with a leading `" "`
 * placeholder stripped, so nothing that arrived before the open is lost. The
 * replay entry is created here rather than at `content_block_start` so
 * `replayBlocks` stays dense and index-aligned with the emitted blocks — DSH
 * discards the whole envelope when the two lengths disagree.
 */
function openMessagesReasoning(
  asm: BlockAssembler,
  state: MessagesBlockState,
): StreamChunk[] {
  const text = reasoningTextWithoutPlaceholder(state.text)
  const chunkIndex = asm.nextIndex++
  state.chunkIndex = chunkIndex
  const entry: MessagesReplayBlock = { type: 'reasoning' }
  recordReplaySignature(entry, state)
  if (state.redacted) entry.redacted = true
  asm.replayBlocks[chunkIndex] = entry
  return [
    { type: 'block-start', index: chunkIndex, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: chunkIndex, text },
  ]
}

/**
 * Handle one Messages-transport stream event, appending harness StreamChunks.
 *
 * The event sequence is the Anthropic one measured on 2026-09-29:
 * `message_start`, then per content block `content_block_start` /
 * `content_block_delta`* / `content_block_stop`, then `message_delta`
 * (carrying `stop_reason` and the final usage) and `message_stop`. A `ping`
 * keepalive interleaves freely and carries no content. The terminal chunks are
 * NOT emitted here: `stream()` holds the success finish until it has validated
 * the assembled answer, and it attaches the replay envelope.
 */
function handleMessagesEvent(asm: BlockAssembler, event: unknown): StreamChunk[] {
  const chunks: StreamChunk[] = []
  if (!isRecord(event)) return chunks

  switch (event.type) {
    case 'message_start': {
      const message = isRecord(event.message) ? event.message : undefined
      const usage = mapMessagesUsage(message?.usage, asm)
      if (usage) {
        asm.messagesUsage = usage
        chunks.push({ type: 'usage', usage })
      }
      break
    }
    case 'content_block_start': {
      const wireIndex = numberValue(event.index)
      const native = isRecord(event.content_block) ? event.content_block : undefined
      const type = native ? messagesBlockType(native) : undefined
      if (wireIndex === undefined || type === undefined) break
      // A thinking block opens LAZILY: the gateway reports "no thinking to
      // show" as a `" "` placeholder (issue #145), and allocating a harness
      // index here would render an empty Think row. The index is allocated by
      // the first delta that carries real content, or at block stop.
      if (type === 'reasoning') {
        const redacted = native?.type === 'redacted_thinking'
        asm.messagesBlocks.set(wireIndex, {
          type,
          // A thinking block's initial text lives in `thinking`; `text` is the
          // spelling every other block type uses. A redacted block carries no
          // text at all: its payload is opaque and only ever replayed.
          text: redacted
            ? REDACTED_REASONING_TEXT
            : stringValue(native?.thinking) ?? stringValue(native?.text) ?? '',
          // A redacted block's opaque `data` rides the signature slot, which is
          // exactly where the next request reads it from to resend the block.
          signature: stringValue(redacted ? native?.data : native?.signature) ?? '',
          json: '',
          id: '',
          name: '',
          redacted,
          chunkIndex: -1,
        })
        break
      }
      // Allocate the harness index only for a block this route can represent,
      // so replayBlocks stays aligned with the emitted block count.
      const chunkIndex = asm.nextIndex++
      const state: MessagesBlockState = {
        type,
        text: stringValue(native?.text) ?? '',
        signature: stringValue(native?.signature) ?? '',
        json: '',
        id: stringValue(native?.id) ?? '',
        name: stringValue(native?.name) ?? '',
        redacted: false,
        chunkIndex,
      }
      asm.messagesBlocks.set(wireIndex, state)
      asm.replayBlocks[chunkIndex] = { type }
      chunks.push({ type: 'block-start', index: chunkIndex, blockType: type })
      if (type === 'tool-call' && state.id !== '') {
        chunks.push({
          type: 'tool-call-delta',
          index: chunkIndex,
          id: ToolCallId(state.id),
          name: state.name,
          argumentsDelta: '',
        })
      }
      break
    }
    case 'content_block_delta': {
      const wireIndex = numberValue(event.index)
      const state = wireIndex === undefined ? undefined : asm.messagesBlocks.get(wireIndex)
      const delta = isRecord(event.delta) ? event.delta : undefined
      if (!state || !delta) break
      const index = state.chunkIndex
      if (delta.type === 'text_delta' && state.type === 'text') {
        const text = stringValue(delta.text) ?? ''
        state.text += text
        if (text.trim() !== '') asm.sawContent = true
        chunks.push({ type: 'text-delta', index, text })
      } else if (delta.type === 'thinking_delta' && state.type === 'reasoning') {
        const text = stringValue(delta.thinking) ?? ''
        state.text += text
        if (index >= 0) {
          chunks.push({ type: 'reasoning-delta', index, text })
        } else if (!isEmptyReasoning(state.text)) {
          // First real content: open the block and replay what accumulated
          // while it was still placeholder-only.
          chunks.push(...openMessagesReasoning(asm, state))
        }
      } else if (delta.type === 'signature_delta' && state.type === 'reasoning') {
        // Not model-visible content: it rides the replay envelope so the next
        // request can send the block back, never a reasoning delta.
        state.signature += stringValue(delta.signature) ?? ''
        const entry = index < 0 ? undefined : asm.replayBlocks[index]
        if (entry) recordReplaySignature(entry, state)
      } else if (delta.type === 'input_json_delta' && state.type === 'tool-call') {
        const fragment = stringValue(delta.partial_json) ?? ''
        state.json += fragment
        chunks.push({
          type: 'tool-call-delta',
          index,
          id: ToolCallId(state.id),
          name: state.name,
          argumentsDelta: fragment,
        })
      }
      break
    }
    case 'content_block_stop': {
      const wireIndex = numberValue(event.index)
      if (wireIndex === undefined) break
      const state = asm.messagesBlocks.get(wireIndex)
      if (!state) break
      asm.messagesBlocks.delete(wireIndex)
      if (state.type === 'text') {
        if (state.text.trim() !== '') asm.sawContent = true
        chunks.push({ type: 'block-end', index: state.chunkIndex, block: { type: 'text', text: state.text } })
      } else if (state.type === 'reasoning') {
        // A block that never opened and holds nothing but the placeholder is
        // dropped entirely: no block, no replay entry, no empty Think row.
        if (state.chunkIndex < 0 && isEmptyReasoning(state.text)) break
        if (state.chunkIndex < 0) chunks.push(...openMessagesReasoning(asm, state))
        const text = reasoningTextWithoutPlaceholder(state.text)
        const entry = asm.replayBlocks[state.chunkIndex]
        if (entry) recordReplaySignature(entry, state)
        chunks.push({ type: 'block-end', index: state.chunkIndex, block: { type: 'reasoning', text } })
      } else {
        if (state.id !== '') asm.sawContent = true
        chunks.push({
          type: 'block-end',
          index: state.chunkIndex,
          block: { type: 'tool-call', id: ToolCallId(state.id), name: state.name, arguments: state.json || '{}' },
        })
      }
      break
    }
    case 'message_delta': {
      const delta = isRecord(event.delta) ? event.delta : undefined
      const reason = stringValue(delta?.stop_reason)
      if (reason !== undefined) asm.finishReason = reason
      const usage = mapMessagesUsage(event.usage, asm)
      if (usage) {
        asm.messagesUsage = usage
        chunks.push({ type: 'usage', usage })
      }
      break
    }
    case 'message_stop':
      chunks.push({ type: 'finish', reason: mapFinishReason(asm.finishReason) })
      break
    case 'ping':
      break
    case 'error':
      throw streamErrorToLlmError(event.error ?? event, stringValue(event.message))
    default:
      break
  }
  return chunks
}

export function handleEvent(asm: BlockAssembler, protocol: CommandCodeProtocol, event: unknown): StreamChunk[] {
  if (protocol === 'cli') return handleCliEvent(asm, event)
  return protocol === 'messages' ? handleMessagesEvent(asm, event) : handleOpenAIEvent(asm, event)
}

/** 三种协议的结束原因统一映射为宿主分类，保留线上名称用于诊断。 */
export function mapFinishReason(reason: unknown): FinishReason {
  if (reason === 'tool-calls' || reason === 'tool_calls' || reason === 'tool_use') return { kind: 'tool-calls' }
  if (
    reason === 'length' ||
    reason === 'max_tokens' ||
    reason === 'max-tokens' ||
    reason === 'max_output_tokens'
  ) {
    return { kind: 'max-tokens' }
  }
  return { kind: 'stop' }
}

/** Map an OpenAI Chat Completions usage payload to harness disjoint counts. */
function mapOpenAIUsage(source: Record<string, unknown>, previous?: TokenUsage): TokenUsage | undefined {
  if (!tokenCount(source.completion_tokens) || !optionalCounts(source.prompt_tokens, source.total_tokens)) return undefined
  // 断流前可能只有一次输出读数；零散的尾包不能替换已有的完整结算。
  if (previous && source.prompt_tokens === undefined) return undefined
  const promptTokens = numberValue(source.prompt_tokens) ?? 0
  const outputTokens = numberValue(source.completion_tokens) ?? 0
  const totalTokens = numberValue(source.total_tokens)
  const promptDetails = isRecord(source.prompt_tokens_details) ? source.prompt_tokens_details : undefined
  if (!optionalCounts(promptDetails?.cached_tokens, promptDetails?.cache_creation_input_tokens)) return undefined
  const cacheRead = numberValue(promptDetails?.cached_tokens) ?? 0
  const cacheWrite = numberValue(promptDetails?.cache_creation_input_tokens) ?? 0
  const completionDetails = isRecord(source.completion_tokens_details) ? source.completion_tokens_details : undefined
  if (!optionalCounts(completionDetails?.reasoning_tokens)) return undefined
  const reasoningTokens = numberValue(completionDetails?.reasoning_tokens)
  const usageOut: TokenUsage = {
    inputTokens: Math.max(0, promptTokens - cacheRead - cacheWrite),
    outputTokens,
    cacheReadTokens: cacheRead,
  }
  if (cacheWrite > 0) usageOut.cacheWriteTokens = cacheWrite
  if (reasoningTokens !== undefined) usageOut.reasoningTokens = reasoningTokens
  if (totalTokens !== undefined) usageOut.totalTokens = totalTokens
  return usageOut
}
