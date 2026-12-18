import { createHash, randomUUID } from 'node:crypto'
import type { CommandCodeProtocol } from './stream-response.ts'
import { MAX_TIMEOUT_SECONDS } from './timeout-limits.ts'
import { LlmError, errorChain, attributionHeaders } from '@deepseek-ai/dsh-llm'
import { bilingual, parseRetryAfterMs } from './provider-errors.ts'
import { discardResponse, waitForResult } from './abortable.ts'
import { apiRoute } from './api-routes.ts'
import { readableErrorText } from './readable-error.ts'
import type { GenerateOptions, CommandCodeConnectionOptions } from './request-options.ts'
import type { RequestTiming } from './request-timing.ts'
import { zdrModeFor } from './zdr.ts'
import { IDENTITY_ENCODING_HEADER } from './response-encoding.ts'
import { COMMAND_CODE_CLI_VERSION } from './connection-defaults.ts'

/**
 * Command Code Provider API 要求的会话头名称。
 *
 * 职责：把同一对话的多轮请求稳定绑定到同一个会话标识，供服务端路由、缓存与
 * 配额统计使用；2026-12-23 00:00 UTC 起，GOAT / Pro / Max 套餐发往
 * `/provider/v1/chat/completions`、`/provider/v1/responses`、`/provider/v1/messages`
 * 的请求若缺少会话标识，将直接返回 HTTP 400 `session_id_required`。
 */
export const PROVIDER_SESSION_HEADER = 'CommandCode-Session-Id'

// 规范要求：最多 256 个可打印 ASCII 字符（0x20–0x7E）。首尾收紧为可见字符
// （0x21–0x7E），防止 HTTP 传输层对首尾空白做 OWS 裁剪后造成不同输入碰撞。
const PRINTABLE_ASCII_SESSION_ID = /^[\x21-\x7e](?:[\x20-\x7e]{0,254}[\x21-\x7e])?$/

/**
 * 将宿主的 `GenerateOptions.sessionId` 规范化为 Provider API 可接受的会话头值。
 *
 * 数据来源：DSH 主会话、子代理、标题生成、上下文压缩与自动风控均传入稳定的
 * `options.sessionId`；少数一次性辅助调用（如 Timeline 报告或独立探针脚本）
 * 可能省略该字段。
 *
 * - 合法的 1..256 字符可打印 ASCII（首尾无空白）原样透传；
 * - 超长或含控制字符 / 非 ASCII / 首尾空白的值退化为确定性 SHA-256 摘要，既保证
 *   同会话多轮一致，又避免 Fetch 构造非法 Header 抛错或被网关拒收；
 * - 缺失或全空白时生成一次临时 UUID，由调用层在同一次 `stream()` 的重试与换号间复用。
 */
export function providerSessionId(sessionId: string | undefined): string {
  if (sessionId === undefined || sessionId.trim() === '') return randomUUID()
  if (PRINTABLE_ASCII_SESSION_ID.test(sessionId)) return sessionId
  return `sha256-${createHash('sha256').update(sessionId).digest('hex')}`
}

/**
 * The advice floor for a Provider-API timeout: doubling a 60 s budget is still
 * short for a slow upstream first token, so the suggestion never goes below 5
 * minutes. 提示上限与页面可编辑范围相同，重试退避上限不约束单次请求。
 */
const MIN_SUGGESTED_TIMEOUT_MS = 300_000

/**
 * Why one attempt saw no response headers, and what the user can do about it.
 *
 * The TRANSPORT is the reliable signal; the request size is not — and the
 * mechanism is read straight out of the official CLI rather than inferred from
 * a timing. `createNodeTransport` passes only the caller's `signal` and sets no
 * timeout, so the two routes differ in WHO answers the headers:
 * `/v1/generate` has the gateway answer them before the model starts, while
 * `/provider/v1/chat/completions` cannot answer until its upstream emits a
 * first token, so whatever that upstream is doing is charged to the header
 * wait. Measured 2026-09-28 (26 250-token prompt, `max_tokens: 16`):
 * `/alpha/generate` 2.12 / 2.56 / 2.75 s, `/provider/v1/chat/completions`
 * 5.52 / 2.98 / 3.70 s — a ~1.1 s median gap, with the Provider API route
 * swinging across 2.5 s where the CLI route moved 0.6 s. A larger prompt moves
 * neither, which is why an earlier draft that branched on a 1 MiB body
 * threshold was wrong: size is not the variable here. Only the route decides.
 *
 * @param protocol - the transport the attempt used.
 * @param timeoutMs - the header budget that just expired.
 */
export function headersTimeoutAdvice(
  protocol: CommandCodeProtocol,
  timeoutMs: number,
): { cause: 'gateway' | 'upstream-first-token'; suggestionMs?: number } {
  if (protocol === 'openai') {
    const suggestionMs = Math.min(MAX_TIMEOUT_SECONDS * 1000, Math.max(timeoutMs * 2, MIN_SUGGESTED_TIMEOUT_MS))
    return {
      cause: 'upstream-first-token',
      // That route charges the upstream's time-to-first-token to this wait, so
      // a larger budget is the one thing that can help when it expires.
      ...(suggestionMs > timeoutMs ? { suggestionMs } : {}),
    }
  }
  return { cause: 'gateway' }
}

/** UTF-8 byte length, computed only on the timeout path so a large body is encoded once, not per attempt. */
function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * The thrown headers timeout, worded for the cause it actually has.
 *
 * Every earlier version of this message said "通常是网络或代理问题" for both
 * transports, which is actively wrong for a large `/provider/v1/chat/completions`
 * prompt: there the model simply needs longer than any budget, and a user sent
 * to check their proxy never finds anything. The code stays `TIMEOUT` (still
 * retryable) in both branches — only the diagnosis and the advice change.
 */
function headersTimeoutError(input: {
  protocol: CommandCodeProtocol
  endpoint: string
  body: string
  timeoutMs: number
  cause: unknown
}): LlmError {
  const { protocol, endpoint, timeoutMs, cause } = input
  const bytes = utf8ByteLength(input.body)
  const megabytes = `${(bytes / 1_048_576).toFixed(1)} MB`
  const advice = headersTimeoutAdvice(protocol, timeoutMs)
  if (advice.cause === 'upstream-first-token') {
    const suggestion = advice.suggestionMs ?? timeoutMs
    return bilingual(
      'TIMEOUT',
      `Command Code API request to ${readableErrorText(endpoint)} did not respond within ${timeoutMs}ms: this route withholds response headers until the upstream model emits its first token, and it did not start within the budget. Raise "Request timeout" in the plugin's advanced settings to ${suggestion}ms, or compact the session or start a new one. The request body was ${megabytes}, but size is not the cause here — a slow upstream is. ${readableErrorText(errorChain(cause))}`,
      `Command Code API 请求在 ${timeoutMs} 毫秒内未收到响应：该路由要等上游模型吐出第一个 token 才返回响应头，而上游在预算内没有开始作答。可在插件「高级」设置里把「请求超时」调到 ${suggestion} 毫秒，或压缩上下文 / 新开会话。本次请求体约 ${megabytes}，但体积不是原因——慢的是上游。（${readableErrorText(errorChain(cause))}）`,
      { cause },
    )
  }
  return bilingual(
    'TIMEOUT',
    `Command Code API request to ${readableErrorText(endpoint)} did not respond within ${timeoutMs}ms: the gateway returned no response headers at all — it answers headers itself before the model replies. This is usually provider queueing, a Go-plan capacity limit, or a network/proxy path problem; a longer timeout will not help, but retrying usually recovers. The request body was ${megabytes}, and size is not the cause on this route. ${readableErrorText(errorChain(cause))}`,
    `Command Code API 请求在 ${timeoutMs} 毫秒内未收到响应：网关完全没有返回响应头——它会在模型开始回答前先返回响应头。这通常是服务商排队、Go 套餐容量限制，或网络/代理链路问题；调大超时不会有帮助，重试通常可恢复。本次请求体约 ${megabytes}，而在该路由上体积不是原因。（${readableErrorText(errorChain(cause))}）`,
    { cause },
  )
}

export function projectSlugFromPath(pathName: string): string {
  const slug = pathName
    .toLowerCase()
    .replace(/^[a-z]:/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    // Trim leading/trailing separators. This must stay linear: the classic
    // `/^-+|-+$/` form is ambiguous — on `a<200k dashes>b` the unanchored
    // `-+$` retries every start position, giving O(n^2) matching (CodeQL
    // js/polynomial-redos). The negative lookbehind `(?<!-)` restricts `-+$`
    // to the first dash of the trailing run, so only one start position is
    // tried. Verified empirically: ~14.5s -> ~0ms on a 200k-dash input.
    .replace(/^-+|(?<!-)-+$/g, '')
  return slug || 'project'
}

/** 同一适配器跨宿主重试保留记录。只统计真正发出的连接，只保留请求体和账号的摘要。 */
export class HeaderTimeoutHistory {
  private readonly streaks = new Map<string, { fingerprint: string; count: number }>()

  scope(session: string | undefined, endpoint: string, timeoutMs: number, credential: string): string {
    return createHash('sha256').update(JSON.stringify([session, endpoint, timeoutMs])).update(credential).digest('hex')
  }

  answered(scope: string): void {
    this.streaks.delete(scope)
  }

  timeout(scope: string, input: Parameters<typeof headersTimeoutError>[0]): LlmError {
    const { timeoutMs } = input
    const fingerprint = createHash('sha256').update(input.body).digest('hex')
    const last = this.streaks.get(scope)
    const count = last?.fingerprint === fingerprint ? last.count + 1 : 1
    this.streaks.delete(scope)
    if (count < 3) {
      // 重新插入会将活跃项排到队尾，最多保留 200 个未结束的计数。
      if (this.streaks.size >= 200) {
        const oldest = this.streaks.keys().next().value
        if (oldest !== undefined) this.streaks.delete(oldest)
      }
      this.streaks.set(scope, { fingerprint, count })
      return headersTimeoutError(input)
    }
    return bilingual(
      'PROVIDER_HTTP_ERROR',
      `Command Code API stopped retrying: the gateway returned no response headers on ${count} consecutive attempts at the same request, each after the full ${timeoutMs}ms budget, so this is not a network blip — it is provider queueing, a Go-plan capacity limit, or a network/proxy path problem. Resending the identical payload again is unlikely to help; wait for the provider to recover, or switch model or account.`,
      `Command Code API 已停止重试：同一请求连续 ${count} 次在 ${timeoutMs} 毫秒内都没有收到任何响应头，这不是网络抖动，而是服务商排队、Go 套餐容量限制或网络/代理链路问题。继续原样重发同一个请求通常无济于事——可以等服务商恢复，或换模型/换账号。`,
    )
  }
}

/** The generate endpoint one protocol posts to. */
function protocolEndpoint(protocol: CommandCodeProtocol, apiBase: string): string {
  // Only the CLI route moved to `/v1`; the Provider API has always lived at
  // `/provider/v1/...` and is untouched by the 1.95.0 rename.
  if (protocol === 'cli') return `${apiBase}${apiRoute(apiBase, '/generate')}`
  return protocol === 'messages'
    ? `${apiBase}/provider/v1/messages`
    : `${apiBase}/provider/v1/chat/completions`
}

export interface GenerateConnectDeps {
  options: GenerateOptions
  connection: CommandCodeConnectionOptions
  /** 本次调用解析好的 Provider API 会话标识；单次 `stream()` 内的重试与换号复用同一值。 */
  sessionId: string
  fetchImpl: typeof fetch
  timing: RequestTiming
  headerTimeouts: HeaderTimeoutHistory
  /** Observe headers even on rejected attempts before rotation/fallback. */
  onResponse: (response: Response, endpoint: string) => void
}

/** 错误正文只供诊断与分类使用，不能让坏网关占满内存或无限拖住重试。 */
async function readGenerateErrorBody(response: Response, abort: AbortController, timeoutMs: number): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  const limit = 64 * 1024
  let removeAbort: () => void = () => undefined
  const stopped = new Promise<undefined>((resolve) => {
    if (abort.signal.aborted) resolve(undefined)
    else abort.signal.addEventListener('abort', onAbort, { once: true })
    function onAbort() { resolve(undefined) }
    removeAbort = () => abort.signal.removeEventListener('abort', onAbort)
  })
  // 独立约束错误正文；正常长时间生成仍只受流空闲期限控制。
  const timer = setTimeout(() => abort.abort(), Math.min(timeoutMs, 30_000))
  timer.unref?.()
  try {
    while (bytes < limit) {
      // 超时或取消跳出后，releaseLock 会拒绝挂起的 reader.read()；提前挂接空回调防止未处理拒绝。
      const pending = reader.read()
      void pending.catch(() => undefined)
      const read = await Promise.race([pending, stopped])
      if (read === undefined || read.done) break
      const remaining = limit - bytes
      text += decoder.decode(read.value.subarray(0, remaining), { stream: true })
      bytes += read.value.byteLength
    }
    return text + decoder.decode()
  } catch {
    // 已收到的片段仍可能带有账户拒绝或限流证据，读取失败不丢掉它。
    return text + decoder.decode()
  } finally {
    clearTimeout(timer)
    removeAbort()
    // cancel 的底层实现也可能挂起，不能把资源清理变成另一处无限等待。
    void reader.cancel().catch(() => undefined)
    try { reader.releaseLock() } catch { /* 读锁已释放或流已失效时忽略 */ }
  }
}

/**
 * One pre-stream connect attempt: POST the body and wait for response
 * headers only (`requestTimeoutMs` must never bound the body stream). Returns
 * the live response plus its cleanup, or the rejection facts for the rotation
 * loop to classify. Every failure path cleans up before returning or throwing;
 * on success the caller-abort listener outlives the connect phase (it aborts a
 * stalled body read), so the streaming tail calls cleanup.
 */
export async function connectGenerate(
  deps: GenerateConnectDeps,
  key: string,
  protocol: CommandCodeProtocol,
  serializedBody: string,
): Promise<{ response: Response; cleanup: () => void } | { endpoint: string; status: number; errText: string; retryAfterMs?: number }> {
  const { options, connection, fetchImpl } = deps
  const connectAbort = new AbortController()
  let connectTimedOut = false
  const endpoint = protocolEndpoint(protocol, connection.apiBase)
  const scope = deps.headerTimeouts.scope(options.sessionId, endpoint, connection.requestTimeoutMs, key)
  const connectTimer = setTimeout(() => {
    connectTimedOut = true
    connectAbort.abort(
      new DOMException(
        `Command Code API request to ${readableErrorText(endpoint)} did not respond within ${connection.requestTimeoutMs}ms`,
        'TimeoutError',
      ),
    )
  }, connection.requestTimeoutMs)
  const onCallerAbort = () => {
    connectAbort.abort(options.signal?.reason)
  }
  if (options.signal) {
    if (options.signal.aborted) {
      onCallerAbort()
    } else {
      options.signal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }
  const cleanup = () => {
    clearTimeout(connectTimer)
    if (options.signal) {
      options.signal.removeEventListener('abort', onCallerAbort)
    }
  }

  let response: Response
  // Enforce ZDR on every chat request when selected, except a model the user
  // explicitly exempted via `zdrOverrides` (issue #155). The provider is the
  // routing authority: an unsupported model (or unavailable ZDR capacity)
  // fails with 422 rather than sending the prompt through a retaining upstream.
  // Never omit the header based on a client-side capability snapshot.
  const zdr = zdrModeFor(connection, options.model) === 'on'
  const sharedHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...IDENTITY_ENCODING_HEADER,
    Authorization: `Bearer ${key}`,
    ...(zdr ? { 'x-cmd-zdr': '1' } : {}),
    ...attributionHeaders(),
  }
  if (protocol === 'cli') {
    // command-code@1.96.0's gateway admits the CLI route only for a client
    // that presents itself as the official CLI: `User-Agent: cli` plus the
    // CLI version and environment headers (issue #157). attributionHeaders()
    // is the lower-case `user-agent`, so it must be REMOVED — shadowing it
    // with a `User-Agent` entry makes fetch join both values and the gateway
    // still refuses the request.
    delete sharedHeaders['user-agent']
  }
  const headers = protocol === 'cli'
    ? {
        ...sharedHeaders,
        'User-Agent': 'cli',
        'x-command-code-version': COMMAND_CODE_CLI_VERSION,
        'x-cli-environment': 'production',
        'x-project-slug': projectSlugFromPath(connection.workingDir),
        'x-taste-learning': 'false',
        'x-co-flag': 'false',
      }
    : {
        ...sharedHeaders,
        Accept: 'text/event-stream',
        [PROVIDER_SESSION_HEADER]: deps.sessionId,
        // Deliberately no x-command-code-version / x-cli-environment on either
        // documented Provider API surface: those identify the CLI transport,
        // not a public API client. ZDR is shared by both surfaces, while
        // CommandCode-Session-Id is the Provider API's conversation header
        // (the CLI route carries threadId in its JSON body instead).
      }
  // 请求体由调用层缓存，同协议换账号只替换请求头，不重复序列化历史。
  const finishHeaders = deps.timing.attempt(protocol, Buffer.byteLength(serializedBody))
  try {
    connectAbort.signal.throwIfAborted()
    response = await waitForResult(fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: serializedBody,
      signal: connectAbort.signal,
    }), connectAbort.signal, discardResponse)
    finishHeaders(response.status)
    clearTimeout(connectTimer)
  } catch (error: unknown) {
    finishHeaders()
    cleanup()
    if (options.signal?.aborted) {
      throw error
    }
    if (connectTimedOut || (error instanceof DOMException && error.name === 'TimeoutError')) {
      throw deps.headerTimeouts.timeout(scope, {
        protocol, endpoint, body: serializedBody,
        timeoutMs: connection.requestTimeoutMs, cause: error,
      })
    }
    // fetch wraps every transport failure (DNS, refused connection, TLS,
    // proxy, reset) in a bare `TypeError: fetch failed` whose actionable
    // detail lives on `cause`. Include the full chain so the failure reason
    // shown in the web UI (which renders only the message, not `cause`)
    // names the real root cause instead of a generic wrapper.
    throw bilingual(
      'TRANSPORT',
      `Command Code API request to ${readableErrorText(endpoint)} failed: ${readableErrorText(errorChain(error))}`,
      'Command Code API 请求连接失败——通常是网络或代理问题，请检查网络或代理设置后重试',
      { cause: error },
    )
  }

  deps.headerTimeouts.answered(scope)
  deps.onResponse(response, endpoint)
  if (!response.ok) {
    let errText: string
    try {
      errText = await readGenerateErrorBody(response, connectAbort, connection.requestTimeoutMs)
      if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('已取消请求', 'AbortError')
    } finally {
      cleanup()
    }
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
    // exactOptionalPropertyTypes: the key must be absent, not undefined.
    return retryAfterMs === undefined
      ? { endpoint, status: response.status, errText }
      : { endpoint, status: response.status, errText, retryAfterMs }
  }
  return { response, cleanup }
}
