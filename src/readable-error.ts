/**
 * Readable error text for the settings page AND the Host-side failure paths.
 *
 * @module dsh-commandcode-provider/readable-error
 */

/**
 * Turn a caught value into readable text.
 *
 * `error instanceof Error ? error.message : String(error)` degrades to the
 * literal string `[object Object]` for a plain object with no `Error`
 * prototype — which is exactly what a Remote call across the webview/host
 * boundary can hand back: `dsh-typert-protocol` serializes a rejection for
 * the wire, and a structurally-cloned value loses its prototype chain even
 * when the host threw a real `Error` (issue #74). Reading a `message` string
 * off the plain object first recovers the original text in that case; only a
 * value with neither an `Error` prototype nor a usable `message` field falls
 * through to a JSON dump.
 *
 * Shared by both halves on purpose. The browser client needs it for rejections
 * that crossed the RPC boundary, and the Host needs it for values that reached
 * it from a transport, a JSON body, or a user-thrown non-Error — the same
 * degradation, one owner.
 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  if (error !== null && typeof error === 'object') {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message !== '') return message
    try {
      return JSON.stringify(error) ?? Object.prototype.toString.call(error)
    } catch {
      return Object.prototype.toString.call(error)
    }
  }
  return String(error)
}

/** 代理异常可能把整条请求地址或认证头拼进 message，RPC 的普通对象也要经过同一出口。 */
export function readableErrorText(error: unknown): string {
  return messageOf(error)
    .replace(/https?:\/\/[^\s"'<>]+/gi, address => {
      try {
        const url = new URL(address)
        return url.username || url.password || url.search || url.hash ? url.origin : address
      } catch { return '[URL]' }
    })
    .replace(/\b(authorization|proxy-authorization|x-api-key|api[_-]?key|access_token)["']?\s*[:=]\s*["']?(?:bearer\s+|basic\s+)?[^\s"',}]+/gi, '$1 [redacted]')
    .replace(/\b(bearer)\s+[^\s"',}]+/gi, '$1 [redacted]')
}
