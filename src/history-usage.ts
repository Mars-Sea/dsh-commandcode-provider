import type { CostTokens } from './cost-facts.ts'
import { isRecord } from './wire-guards.ts'

const record = (v: unknown): Record<string, unknown> | undefined => isRecord(v) ? v : undefined
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

export function tokensOf(value: unknown): CostTokens | undefined {
  const u = record(value)
  if (!u || !finite(u.inputTokens) || !finite(u.outputTokens)) return undefined
  if (u.cacheReadTokens !== undefined && !finite(u.cacheReadTokens) || u.cacheWriteTokens !== undefined && !finite(u.cacheWriteTokens)) return undefined
  return { uncachedInputTokens: u.inputTokens, outputTokens: u.outputTokens, cacheReadTokens: u.cacheReadTokens as number ?? 0, cacheWriteTokens: u.cacheWriteTokens as number ?? 0 }
}

// 直接结算优先。只在当前请求的流内倒查，不能跨重试或摘要借用用量。
export function usageOf(type: string, data: Record<string, unknown>): CostTokens | undefined {
  if (type === 'assistant/chunk') {
    const chunk = record(data.chunk)
    return chunk?.type === 'usage' ? tokensOf(chunk.usage) : undefined
  }
  if (type !== 'assistant/message' && type !== 'assistant/attempt') return undefined
  const direct = tokensOf(data.usage)
  if (direct !== undefined) return direct
  if (!Array.isArray(data.stream)) return undefined
  for (let i = data.stream.length - 1; i >= 0; i--) {
    const item = record(data.stream[i])
    const chunk = item?.type === 'chunk' ? record(item.chunk) : undefined
    if (chunk?.type !== 'usage') continue
    const tokens = tokensOf(chunk.usage)
    if (tokens) return tokens
  }
  return undefined
}
