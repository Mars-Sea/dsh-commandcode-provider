/**
 * 宿主凭据、共享目录和第三方 fetch 可能不响应取消。只结束本次等待，仍接收底层
 * Promise 的迟到拒绝。独占请求把信号一并传到底层，并负责释放迟到的响应。
 */
export function waitForResult<T>(work: Promise<T>, signal?: AbortSignal, discard?: (result: T) => void): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    work.then(value => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) discard?.(value)
      else resolve(value)
    }, error => {
      signal.removeEventListener('abort', abort)
      reject(error)
    })
  })
}

export function discardResponse(response: Response): void {
  void response.body?.cancel().catch(() => undefined)
}
