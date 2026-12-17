import { discardResponse, waitForResult } from './abortable.ts'
import { isRecord } from './wire-guards.ts'
import { MODELS_TIMEOUT_MS } from './connection-defaults.ts'

const ACCOUNT_FACTS_TTL_MS = 30_000
const ACCOUNT_ENDPOINT_RETRY_DELAY_MS = 500
export interface JsonAnswer { status: number; record?: Record<string, unknown>; responseFailure?: string }

/** 仅在宿主内部区分阶段；报告继续通过既有 failures 文本传递，避免更改严格远端协议。 */
type JsonResponseFailure =
  | { stage: 'read'; identifiers: readonly string[]; timedOut: boolean }
  | { stage: 'parse' }
  | { stage: 'shape'; shape: string }

const JSON_READ_ERROR_NAMES = new Set(['Error', 'TypeError', 'SyntaxError', 'AbortError', 'TimeoutError'])
const JSON_READ_ERROR_CODES = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_INVALID_STATE',
  'UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_ABORTED', 'Z_DATA_ERROR', 'Z_BUF_ERROR',
])
const JSON_CONTENT_TYPES = new Set([
  'application/json', 'application/problem+json', 'text/html', 'text/plain', 'application/octet-stream',
])
const JSON_CONTENT_ENCODINGS = new Set(['identity', 'gzip', 'x-gzip', 'deflate', 'br', 'zstd'])

/** 原异常消息可能包含正文、账号或地址，只保留白名单标识，并有界读取 cause 链。 */
function jsonReadErrorIdentifiers(error: unknown): string[] {
  const identifiers = new Set<string>()
  const seen = new Set<unknown>()
  let current = error
  for (let depth = 0; depth < 4 && isRecord(current) && !seen.has(current); depth++) {
    seen.add(current)
    if (typeof current.name === 'string' && JSON_READ_ERROR_NAMES.has(current.name)) identifiers.add(current.name)
    if (typeof current.code === 'string' && JSON_READ_ERROR_CODES.has(current.code)) identifiers.add(current.code)
    current = current.cause
  }
  return [...identifiers]
}

/** 响应头只作为线索：不据此拒绝可解析正文，也不把未经筛选的头值放入账号报告。 */
function jsonResponseMetadata(response: Response): string[] {
  const metadata: string[] = []
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (contentType) metadata.push(`内容类型：${JSON_CONTENT_TYPES.has(contentType) ? contentType : '其他'}`)
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase()
  if (encoding) metadata.push(`内容编码：${JSON_CONTENT_ENCODINGS.has(encoding) ? encoding : '其他'}`)
  return metadata
}

function jsonResponseFailureDetail(response: Response, failure: JsonResponseFailure): string {
  let detail: string
  if (failure.stage === 'read') {
    const reason = failure.timedOut ? '读取响应正文超时' : '响应正文读取中断'
    detail = `${reason}${failure.identifiers.length === 0 ? '' : `（${failure.identifiers.join(' / ')}）`}`
  } else if (failure.stage === 'parse') {
    detail = '响应正文不是有效的 JSON（结构化数据解析失败；SyntaxError）'
  } else {
    detail = `响应 JSON 顶层应为对象，实际为${failure.shape}`
  }
  const metadata = jsonResponseMetadata(response)
  return `${detail}${metadata.length === 0 ? '' : `；${metadata.join('；')}`}`
}

// 网络异常和 5xx 共用一个重试名额。第二次结果直接交还调用方。
async function readWithRetry(read: () => Promise<JsonAnswer>, retryOnce: boolean): Promise<JsonAnswer> {
  if (!retryOnce) return read()
  try {
    const result = await read()
    if (result.status < 500 || result.status >= 600) return result
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) throw error
  }
  await new Promise(resolve => setTimeout(resolve, ACCOUNT_ENDPOINT_RETRY_DELAY_MS))
  return read()
}

/** 成功结果跨预算复用，尚未完成的读取必须预算与重试策略都相同。 */
export class AccountHttp {
  private readonly records = new Map<string, { record: Record<string, unknown>; expires: number }>()
  // 不同超时预算可以并行读取同一缓存槽，仅最后启动的请求有权发布结果。
  private readonly latest = new Map<string, symbol>()
  private readonly pending = new Map<string, Promise<JsonAnswer>>()

  constructor(private readonly fetchImpl: typeof fetch) {}

  async get(identity: string, url: string, headers: Record<string, string>, timeoutMs: number, share = true, retryOnce = false): Promise<JsonAnswer> {
    const read = () => readWithRetry(() => this.fetchJson(url, headers, timeoutMs), retryOnce)
    if (!share) return read()
    const key = JSON.stringify([identity, url])
    const now = Date.now()
    const hit = this.records.get(key)
    if (hit && hit.expires > now) return { status: 200, record: hit.record }
    const operation = JSON.stringify([key, timeoutMs, retryOnce])
    const pending = this.pending.get(operation)
    if (pending) return pending
    for (const [id, entry] of this.records) if (entry.expires <= now) this.records.delete(id)
    const ticket = Symbol()
    this.latest.set(key, ticket)
    const request = read().then(result => {
      if (result.record && this.latest.get(key) === ticket) this.records.set(key, { record: result.record, expires: Date.now() + ACCOUNT_FACTS_TTL_MS })
      return result
    }).finally(() => {
      this.pending.delete(operation)
      if (this.latest.get(key) === ticket) this.latest.delete(key)
    })
    this.pending.set(operation, request)
    return request
  }

  /**
   * Fetch one JSON GET and return its HTTP status with a parsed record. The
   * catalog, billing probe, and usage report each apply their own failure
   * policy. Non-2xx and unusable bodies come back without a record; only
   * a failure before receiving the response propagates to the caller.
   * 正文读取、JSON 解析与顶层结构分别诊断，不能把已收到响应后的断流当成格式错误。
   *
   * `timeoutMs` is the caller's budget, unless it provides its own signal.
   * The usage report passes the connection's request budget rather than the
   * catalog/picker's shorter default.
   */
  async fetchJson(
    url: string,
    headers: Record<string, string>,
    timeoutMs: number = MODELS_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<JsonAnswer> {
    const requestSignal = signal ?? AbortSignal.timeout(timeoutMs)
    requestSignal.throwIfAborted()
    const response = await waitForResult(this.fetchImpl(url, {
      headers,
      // A hung account endpoint must not stall the picker / usage card forever.
      signal: requestSignal,
    }), requestSignal, discardResponse)
    if (!response.ok) {
      // 失败仅使用状态码，不等待底层清理，避免拖住重试或取消。
      discardResponse(response)
      return { status: response.status }
    }
    let text: string
    try {
      text = await waitForResult(response.text(), requestSignal)
    } catch (error: unknown) {
      const identifiers = jsonReadErrorIdentifiers(error)
      if (requestSignal.aborted) {
        for (const identifier of jsonReadErrorIdentifiers(requestSignal.reason)) {
          if (!identifiers.includes(identifier)) identifiers.push(identifier)
        }
      }
      const timedOut = identifiers.includes('TimeoutError') || identifiers.includes('ETIMEDOUT')
        || identifiers.includes('UND_ERR_BODY_TIMEOUT')
      return {
        status: response.status,
        responseFailure: jsonResponseFailureDetail(response, { stage: 'read', identifiers, timedOut }),
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return {
        status: response.status,
        // JSON.parse 的原异常会回显正文片段；只保留解析阶段与固定异常名。
        responseFailure: jsonResponseFailureDetail(response, { stage: 'parse' }),
      }
    }
    if (isRecord(parsed)) return { status: response.status, record: parsed }
    const shape = parsed === null ? '空值' : Array.isArray(parsed) ? '数组'
      : typeof parsed === 'string' ? '字符串' : typeof parsed === 'number' ? '数字' : '布尔值'
    return {
      status: response.status,
      responseFailure: jsonResponseFailureDetail(response, { stage: 'shape', shape }),
    }
  }
}
