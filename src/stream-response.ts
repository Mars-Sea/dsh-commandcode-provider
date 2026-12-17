/** 单次成功连接后的响应过程：拥有读取、协议终止、取消、最终用量和本地释放。
 * 字节和行由 stream-reader 管理，三协议事件由 stream-events 装配。 */
import { type CommandCodeProtocol, createBlockAssembler, handleEvent, createEventParser, mapFinishReason } from './stream-events.ts'
export type { CommandCodeProtocol } from './stream-events.ts'
import { containsLeakedDsmlToolCall, DsmlDetector } from './dsml-detector.ts'
export { containsLeakedDsmlToolCall } from './dsml-detector.ts'
import { LlmError, ProviderRequestId, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm'
import { bilingual } from './provider-errors.ts'
import { providerError } from './llm-error.ts'
import { isRecord } from './wire-guards.ts'
import { createStreamReader } from './stream-reader.ts'
import { STREAM_TRACE_ENV, type StreamTrace } from './stream-trace.ts'
import type { RequestTiming } from './request-timing.ts'
import { createReasoningStallDetector } from './reasoning-stall.ts'

/** 仅供本次消费生命周期使用，不作为服务商错误或用户取消向外传播。 */
class ConsumerStreamClosed extends Error {}

/**
 * 异步生成器的 return 会排在正在等待的 next 后面，因此必须先通过独立信号
 * 唤醒当前读取，再让生成器执行 finally。消费方已结束时不再交付用量或错误。
 */
export function ownedResponseStream(
  callerSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => AsyncIterable<StreamChunk>,
): AsyncIterable<StreamChunk> {
  const consumer = new AbortController()
  const signal = callerSignal ? AbortSignal.any([callerSignal, consumer.signal]) : consumer.signal
  const source = run(signal)[Symbol.asyncIterator]()
  let closed = false
  const done = (): IteratorResult<StreamChunk> => ({ done: true, value: undefined })
  const iterator: AsyncIterableIterator<StreamChunk> = {
    [Symbol.asyncIterator]() { return this },
    async next() {
      if (closed) return done()
      try {
        const result = await source.next()
        return closed ? done() : result
      } catch (error) {
        if (closed) return done()
        throw error
      }
    },
    async return() {
      if (!closed) {
        closed = true
        consumer.abort(new ConsumerStreamClosed('消费方已结束读取'))
      }
      await source.return?.()
      return done()
    },
  }
  return iterator
}

export interface StreamResponseContext {
  protocol: CommandCodeProtocol
  signal: AbortSignal | undefined
  maxTokens: number
  apiBase: string
  streamIdleTimeoutMs: number
  responseMetadata: ResponseMetadata
  trace: StreamTrace
  timing: RequestTiming
  /** Whether the outgoing request declared tools (gates DSML tool-call leak detection). */
  hasTools?: boolean
  /** 解除连接阶段转交的取消监听；任何退出路径均调用一次。 */
  cleanup(): void
}

/** 唯一过程入口；诊断或释放失败不能在成功结束后再制造第二个结束。 */
export async function* settleStreamResponse(response: Response, context: StreamResponseContext): AsyncIterable<StreamChunk> {
  try { yield* readResponse(response, context) }
  finally {
    try { context.cleanup() } catch { /* 本地连接监听释放失败不改变模型结果。 */ }
    context.trace.close()
  }
}

async function* readResponse(response: Response, context: StreamResponseContext): AsyncIterable<StreamChunk> {
  const { protocol, signal, maxTokens, apiBase, responseMetadata, trace, hasTools = false } = context
  if (!response.body) {
    trace.record('end', { outcome: 'empty', code: 'PROVIDER_PROTOCOL_ERROR' })
    throw failureWithRequestId(providerError('Command Code API returned no response body', 'PROVIDER_PROTOCOL_ERROR'), responseMetadata)
  }

  const asm = createBlockAssembler()
  const reasoningStall = createReasoningStallDetector()
  let finish: Extract<StreamChunk, { type: 'finish' }> | undefined
  const input = createStreamReader(response.body, context, () => finish !== undefined)
  let usage: TokenUsage | undefined
  let usageEmitted = false
  let sawToolCall = false
  let assistantText = ''
  let reasoningDsml = new DsmlDetector()
  let reasoningChars = 0
  let endRecorded = false
  let protocolStopped = false
  // Do not publish success until the assembled answer has been checked.
  // DSH converts an adapter throw into an error finish; throwing AFTER a
  // success finish would violate its single-terminal-event contract.
  function* handle(event: unknown): Generator<StreamChunk> {
    captureResponseIdentifiers(responseMetadata, event)
    if (isRecord(event) && ((protocol === 'messages' && event.type === 'message_stop')
      || (protocol === 'cli' && event.type === 'finish'))) protocolStopped = true
    const chunks = handleEvent(asm, protocol, event)
    // 一个线上事件已经解析完毕后，先保存其结束与用量事实。消费者可在
    // 任意块片段处取消；取消只停止交付，不能丢掉此时已经解析到的用量。
    for (const chunk of chunks) {
      if (chunk.type === 'finish') finish = chunk
      else if (chunk.type === 'usage') usage = chunk.usage
    }
    for (const chunk of chunks) {
      if (chunk.type === 'finish' || chunk.type === 'usage') continue
      signal?.throwIfAborted()
      if (chunk.type === 'tool-call-delta' || (chunk.type === 'block-end' && chunk.block.type === 'tool-call')) sawToolCall = true
      else if (chunk.type === 'text-delta') assistantText += chunk.text
      // Raw DSML in the reasoning stream is rejected here rather than only at
      // the end of the turn (issue #145). Two reasons the end-of-stream check
      // cannot cover it: the model finishes its fake tool loop INSIDE the
      // thinking block and then emits clean Markdown, so the answer text never
      // contains the markup (`assistantText` stays clean while `reasoning`
      // holds hundreds of fake calls); and one observed turn burned 258 KB of
      // reasoning across 866 fabricated invocations, so waiting until finish
      // means paying for all of it before the retry.
      //
      // Deliberately NOT gated on `!sawToolCall`: a partial leak (some real
      // calls parsed, more fabricated ones left in the prose) still means the
      // model believes it executed commands that never ran, which is exactly
      // the hallucination this check exists to stop.
      if (chunk.type === 'reasoning-delta') {
        reasoningChars += chunk.text.length
        if (hasTools && reasoningDsml.push(chunk.text)) {
          trace.record('dsml-in-reasoning', {
            reasoningChars,
            chunks: input.chunkCount,
            bytes: input.totalBytes,
            totalMs: Date.now() - input.streamStartedAt,
          })
          throw dsmlToolLeakError('reasoning')
        }
      } else if (chunk.type === 'block-end' && chunk.block.type === 'reasoning') {
        // 独立的思考块各自结算并重置检测器，避免前一块未闭合反引号影响后续思考块。
        if (hasTools && reasoningDsml.finish()) {
          trace.record('dsml-in-reasoning', {
            reasoningChars,
            chunks: input.chunkCount,
            bytes: input.totalBytes,
            totalMs: Date.now() - input.streamStartedAt,
          })
          throw dsmlToolLeakError('reasoning')
        }
        reasoningDsml = new DsmlDetector()
      }
      if (chunk.type === 'reasoning-delta' && !asm.sawContent) {
        const stall = reasoningStall.push(chunk.text)
        if (stall !== undefined) {
          trace.record('reasoning-stall', {
            ...stall,
            chunks: input.chunkCount,
            bytes: input.totalBytes,
            totalMs: Date.now() - input.streamStartedAt,
          })
          const pct = Math.round(stall.coverage * 100)
          throw bilingual(
            'REASONING_LIMIT',
            `Command Code reasoning entered a repetition loop (${stall.kind}, ${stall.reasoningChars} reasoning chars, ${pct}% repeated over ${stall.windowChars} chars; trace: ${STREAM_TRACE_ENV}). Stopping early to retry`,
            `模型思考陷入重复循环（${stall.reasoningChars} 字符，尾部重复占比 ${pct}%；排查抓包：${STREAM_TRACE_ENV}），已提前中止以便重试`,
          )
        }
      }
      yield chunk
    }
  }
  const parseStreamEventLine = createEventParser()
  function* handleLine(line: string): Generator<StreamChunk> {
    signal?.throwIfAborted()
    if (protocol === 'openai' && line.trim().replace(/^data:\s*/, '') === '[DONE]') {
      yield* handle(parseStreamEventLine(''))
      protocolStopped = true
      return
    }
    yield* handle(parseStreamEventLine(line))
  }
  try {
    for await (const { lines, buffered } of input.batches()) {
      for (const [index, line] of lines.entries()) {
        yield* handleLine(line)
        if (protocolStopped) {
          let ignoredLines = 0
          for (let rest = index + 1; rest < lines.length; rest++) if (lines[rest]?.trim()) ignoredLines++
          if (ignoredLines > 0 || buffered > 0) trace.record('protocol-stop', { protocol, ignoredLines, buffered })
          break
        }
      }
      // OpenAI 的 finish_reason 之后还可能有独立用量包；Messages 在
      // message_stop 才结束。CLI 的 finish 则本身就是协议终止事件。
      if (protocolStopped) break
    }
    signal?.throwIfAborted()
    if (!protocolStopped) yield* handle(parseStreamEventLine(''))
    // Preserve the provider's usage even when this attempt fails. Usage is
    // cumulative, so only the latest sample is emitted, before the terminal.
    if (usage !== undefined) {
      usageEmitted = true
      yield { type: 'usage', usage }
    }
    signal?.throwIfAborted()
    if (finish !== undefined) {
      // Two leak shapes, and they are not symmetric (issue #145):
      //
      // - Text: the model meant to call a tool but the markup came through
      //   as prose, so a turn that DID parse a structured call alongside a
      //   leftover leak is still suspect — hence the `!sawToolCall` gate, kept
      //   from #139/#142 only for this stream.
      // - Reasoning: the model narrated a whole tool loop inside its thinking
      //   and then wrote a clean answer, so `sawToolCall` says nothing about
      //   whether the commands in the reasoning actually ran, and the answer
      //   text is clean by construction. No gate applies.
      //
      // The reasoning branch is mostly a backstop: a leaked invocation there
      // usually trips the streaming check above long before finish.
      const leakedInText = hasTools && !sawToolCall && containsLeakedDsmlToolCall(assistantText)
      const leakedInReasoning = hasTools && reasoningDsml.finish()
      const leakedDsml = asm.sawContent && (leakedInText || leakedInReasoning)
      const failure = asm.sawContent
        ? leakedDsml
          ? dsmlToolLeakError(leakedInText ? 'text' : 'reasoning')
          : undefined
        : emptyCompletionError(asm.finishReason, maxTokens, usage)
      trace.record('end', {
        outcome: failure === undefined
          ? 'finished'
          : leakedDsml
            ? 'dsml-tool-leak'
          : failure.code === 'OUTPUT_TOKEN_LIMIT'
            ? 'output-token-limit'
            : failure.code === 'REASONING_LIMIT'
              ? 'reasoning-limit'
              : 'empty',
        finishReason: asm.finishReason,
        ...(failure === undefined ? {} : { code: failure.code }),
        maxTokens,
        ...(usage === undefined ? {} : { usage }),
        chunks: input.chunkCount,
        bytes: input.totalBytes,
        totalMs: Date.now() - input.streamStartedAt,
        sawContent: asm.sawContent,
        responseMetadata,
      })
      endRecorded = true
      if (failure !== undefined) throw failure
      // One envelope for both halves: response-level correlation ids and,
      // on the Messages transport, the per-block thinking signature the next
      // request must replay. DSH discards the whole envelope when `blocks`
      // does not line up with the emitted block count, so the array is
      // indexed by the same chunk index that was allocated at block-start.
      const replayBlocks = asm.replayBlocks
      const carryReplay = hasResponseIdentifiers(responseMetadata) || replayBlocks.length > 0
      yield carryReplay
        ? {
            ...finish,
            replayState: {
              response: responseMetadata,
              ...(replayBlocks.length > 0 ? { blocks: replayBlocks } : {}),
            },
          }
        : finish
    } else {
      // 未收到生成结束原因的 EOF 不能伪造成功；正文或工具片段存在时
      // 按断流处理，纯思考或空白仍按空响应处理，保留既有重试分类。
      const elapsed = Date.now() - input.streamStartedAt
      const detail = `${input.chunkCount} chunk(s), ${input.totalBytes} bytes, ${elapsed}ms`
      trace.record('end', {
        outcome: asm.sawContent ? 'stream-closed' : 'empty',
        chunks: input.chunkCount,
        bytes: input.totalBytes,
        totalMs: elapsed,
        sawContent: asm.sawContent,
        responseMetadata,
      })
      endRecorded = true
      if (!asm.sawContent) {
        // Nothing usable came out of it (no visible text, no tool call): the
        // request has no tool action to replay, and this code is in the retry
        // policy's whitelist — the cut is absorbed instead of surfaced. A cut
        // during a long thinking phase lands here.
        throw bilingual('EMPTY_RESPONSE', 'Command Code returned an empty response', 'Command Code 返回了空响应，重试通常可恢复')
      }
      throw bilingual(
        'STREAM_CLOSED',
        `Command Code API stream from ${apiBase} ended before its finish event (${detail})`
        + ' — the response was closed mid-generation, so this is not the model stopping by itself',
        'Command Code API 流式响应在结束事件之前被关闭（生成中途断流），并非模型主动结束——请重试'
        + `；若频繁出现，可用 ${STREAM_TRACE_ENV}=<文件路径> 抓取原始流以定位断流原因`,
      )
    }
  } catch (error: unknown) {
    // A later read/provider error must not discard usage already received.
    if (!usageEmitted && usage !== undefined) yield { type: 'usage', usage }
    if (!endRecorded) {
      trace.record('end', {
        outcome: signal?.aborted ? signal.reason instanceof ConsumerStreamClosed ? 'cancelled' : 'aborted' : 'error',
        code: error instanceof LlmError ? error.code : 'unknown',
        finishReason: asm.finishReason,
        maxTokens,
        ...(usage === undefined ? {} : { usage }),
        sawContent: asm.sawContent,
        chunks: input.chunkCount,
        bytes: input.totalBytes,
        totalMs: Date.now() - input.streamStartedAt,
        responseMetadata,
      })
    }
    endRecorded = true
    signal?.throwIfAborted()
    throw failureWithRequestId(error, responseMetadata)
  } finally {
    // 消费者提前结束没有继续接收的能力，不能在 finally 强行交付用量。
    if (!endRecorded) trace.record('end', { outcome: signal?.aborted && !(signal.reason instanceof ConsumerStreamClosed) ? 'aborted' : 'cancelled',
      ...(usage === undefined ? {} : { usage }), chunks: input.chunkCount, bytes: input.totalBytes, responseMetadata })
    input.close()
  }
}

/** Only provider correlation headers, never a wholesale response-header dump. */
const RESPONSE_ID_HEADERS = ['x-request-id', 'request-id', 'x-trace-id', 'x-generation-id', 'traceparent'] as const

export function responseIdentifiers(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  for (const name of RESPONSE_ID_HEADERS) {
    const value = diagnosticId(headers.get(name))
    if (value !== undefined) result[name] = value
  }
  return result
}

function diagnosticId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 ? value : undefined
}

/** Small, JSON-only response facts that DSH can retain on the assistant source. */
export interface ResponseMetadata {
  protocol: CommandCodeProtocol
  headers: Record<string, string>
  responseId?: string
  generationId?: string
  providerRequestId?: string
  traceId?: string
}

function captureResponseIdentifiers(metadata: ResponseMetadata, event: unknown): void {
  if (!isRecord(event)) return
  // An OpenAI completion id or an AI SDK response-metadata id names the
  // response. A tool-call id does not, so never collect generic CLI event ids.
  if ((metadata.protocol === 'openai' && Array.isArray(event.choices)) || event.type === 'response-metadata') {
    const id = diagnosticId(event.id)
    if (id !== undefined) metadata.responseId = id
  }
  for (const name of ['generationId', 'providerRequestId', 'traceId'] as const) {
    const id = diagnosticId(event[name])
    if (id !== undefined) metadata[name] = id
  }
}

function hasResponseIdentifiers(metadata: ResponseMetadata): boolean {
  return Object.keys(metadata.headers).length > 0 || metadata.responseId !== undefined
    || metadata.generationId !== undefined || metadata.providerRequestId !== undefined || metadata.traceId !== undefined
}

/** Keep the provider's request id on DSH's durable failure, when it supplied one. */
export function failureWithRequestId(error: unknown, metadata: ResponseMetadata): unknown {
  const id = metadata.providerRequestId ?? metadata.headers['x-request-id'] ?? metadata.headers['request-id']
  if (!(error instanceof LlmError) || error.failure.requestId !== undefined || id === undefined) return error
  return providerError(error.message, error.code, {
    ...error.failure,
    requestId: ProviderRequestId(id),
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  })
}

/** A terminal marker without text or tools is a failed attempt, not a completed turn. */
function emptyCompletionError(
  reason: string | undefined, maxTokens: number, usage: TokenUsage | undefined,
): LlmError {
  const detail = `finish_reason=${reason ?? 'unknown'}, max_tokens=${maxTokens}, outputTokens=${usage?.outputTokens ?? 'unknown'}, reasoningTokens=${usage?.reasoningTokens ?? 'unknown'}`
  if (mapFinishReason(reason).kind === 'max-tokens') {
    // A `length` finish below the budget we sent is not budget exhaustion: the
    // upstream stopped the model for its own reason. Measured 2026-11-13 on
    // `deepseek/deepseek-v4.1-flash` at `reasoningEffort: max`, the model
    // degenerated into a repetition loop ("Let me write. / Go. / OK." 7 265
    // times, 87 % of 208 766 reasoning chars) and was cut at 65 536 reasoning
    // tokens — exactly half of the 131 072 sent. Calling that
    // OUTPUT_TOKEN_LIMIT told the user to raise a budget that was never
    // reached, and hid the real failure. Retryable: a sampling loop is
    // stochastic, so a fresh attempt usually produces an answer.
    if (usage !== undefined && usage.outputTokens < maxTokens) {
      return bilingual(
        'REASONING_LIMIT',
        `Command Code ended generation before producing answer text or a tool call (${detail}). Reasoning may have stalled (trace: ${STREAM_TRACE_ENV})`,
        `模型未生成正文或工具调用就提前结束（${detail}）。思考可能陷入停滞（排查抓包：${STREAM_TRACE_ENV}）`,
      )
    }
    // Preserve the provider's limit signal, but do not present it as measured
    // exhaustion of our request budget: the gateway can omit usage entirely.
    // Keep this outside the retry whitelist: replaying the identical budget
    // can repeatedly charge for reasoning without ever producing an answer. A
    // genuine context-window rejection has its own upstream wording and is
    // classified separately by `generateHttpError()`'s `isContextOverflowDetail`
    // branch / `streamErrorToLlmError()`'s in-band equivalent — not inferred
    // here from a client-side estimate (see 决策记录 for why the estimate-based
    // `requestContextBudget()`/`floored` signal this branch used to read was
    // removed, issue #74).
    return bilingual(
      'OUTPUT_TOKEN_LIMIT',
      `Command Code returned no answer text or tool call and reported a token-limit finish reason (${detail}). `
        + 'max_tokens is the output budget, not measured token usage. '
        + (usage === undefined ? 'The provider supplied no usage, so actual token consumption cannot be confirmed. ' : '')
        + `If this was unexpected, capture the raw stream with ${STREAM_TRACE_ENV} to diagnose the upstream response`,
      'Command Code 未生成正文或工具调用，上游报告输出截断；max_tokens 表示输出预算，并非已消耗 token 数。'
        + (usage === undefined ? '上游未返回用量，无法确认实际消耗。' : '')
        + '若确认预算耗尽，可降低思考强度或在模型和接口上限内增加预算；'
        + `若与实际情况不符，请通过 ${STREAM_TRACE_ENV} 抓取原始流以排查上游响应`,
    )
  }
  if (reason === 'content_filter' || reason === 'content-filter') {
    return bilingual('CONTENT_FILTER', `Command Code filtered the response (${detail})`, 'Command Code 拦截了响应，未生成正文或工具调用')
  }
  return bilingual(
    'EMPTY_RESPONSE',
    `Command Code finished without producing answer text or a tool call (${detail})`,
    'Command Code 返回了空响应（可能只有思考内容），重试通常可恢复',
  )
}

function dsmlToolLeakError(where: 'text' | 'reasoning' = 'text'): LlmError {
  const channel = where === 'reasoning' ? 'its reasoning block' : 'assistant text'
  const channelZh = where === 'reasoning' ? '思考块' : '纯文本正文'
  return bilingual(
    'EMPTY_RESPONSE',
    `Command Code leaked raw DSML tool-call markup into ${channel} instead of emitting a structured tool call (trace: ${STREAM_TRACE_ENV}). Rejecting turn to retry`,
    `上游将原始 DSML 工具调用标记泄漏到${channelZh}而非结构化工具调用（排查抓包：${STREAM_TRACE_ENV}），已拒绝本轮以便自动重试`,
  )
}
