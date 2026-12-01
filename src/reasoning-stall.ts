/** 流式思考死循环早停检测：仅在尚无正文与工具调用时生效，宁可漏检也不误杀正常长思考。 */

/** 开始检测前的最小累计思考字符数（约 4K–5K tokens），避免干扰中短思考。 */
export const REASONING_STALL_MIN_CHARS = 16_384
/** 用于判定循环的尾部滑动窗口大小（字符数）。 */
export const REASONING_STALL_WINDOW_CHARS = 8_192
/** 每次增量累计这么多字符后才检查一次窗口，保持均摊 O(1) 开销。 */
const CHECK_STEP_CHARS = 2_048
const MIN_NORMALIZED_CHARS = 2_048

const PERIOD_ANCHOR_CHARS = 64
const PERIOD_MIN_LEN = 4
const PERIOD_MAX_LEN = 320
const PERIOD_MIN_REPETITIONS = 24
const PERIOD_MIN_COVERAGE = 0.8

const PHRASE_MIN_CLAUSES = 80
const PHRASE_TOP_K = 4
const PHRASE_MIN_CLAUSE_COVERAGE = 0.85
const PHRASE_MIN_TAIL_COVERAGE = 0.75
const CLAUSE_SPLIT = /[.!?\n。！？；;]+/u

export interface ReasoningStallMatch {
  kind: 'periodic' | 'phrase-loop'
  reasoningChars: number
  windowChars: number
  coverage: number
  repetitions: number
  sample: string
}

function truncateSample(text: string, maxLen = 80): string {
  return text.length <= maxLen ? text : `${text.slice(0, maxLen)}…`
}

/** 检测尾部是否存在严格周期性复读（如短句/短段连续重复几十次以上）。 */
function detectPeriodicLoop(tail: string, reasoningChars: number): ReasoningStallMatch | undefined {
  if (tail.length < MIN_NORMALIZED_CHARS) return undefined
  const anchor = tail.slice(tail.length - PERIOD_ANCHOR_CHARS)
  let searchFrom = tail.length - PERIOD_ANCHOR_CHARS - 1
  while (searchFrom >= 0) {
    const prev = tail.lastIndexOf(anchor, searchFrom)
    if (prev === -1) break
    const period = tail.length - PERIOD_ANCHOR_CHARS - prev
    if (period > PERIOD_MAX_LEN) break
    if (period >= PERIOD_MIN_LEN) {
      let matched = PERIOD_ANCHOR_CHARS
      let i = tail.length - PERIOD_ANCHOR_CHARS - 1
      while (i >= period && tail.charCodeAt(i) === tail.charCodeAt(i - period)) {
        matched += 1
        i -= 1
      }
      const suffixLen = matched + period
      const coverage = Math.min(1, suffixLen / tail.length)
      const repetitions = Math.floor(suffixLen / period)
      if (coverage >= PERIOD_MIN_COVERAGE && repetitions >= PERIOD_MIN_REPETITIONS) {
        return {
          kind: 'periodic',
          reasoningChars,
          windowChars: tail.length,
          coverage: Number(coverage.toFixed(3)),
          repetitions,
          sample: truncateSample(tail.slice(tail.length - period)),
        }
      }
    }
    searchFrom = prev - 1
  }
  return undefined
}

/** 检测非严格周期的短句打转（如 "Let me write. / Go. / OK." 乱序反复出现）。 */
function detectPhraseLoop(tail: string, reasoningChars: number): ReasoningStallMatch | undefined {
  if (tail.length < MIN_NORMALIZED_CHARS) return undefined
  const counts = new Map<string, { count: number; chars: number }>()
  let totalClauses = 0
  let totalClauseChars = 0
  for (const raw of tail.split(CLAUSE_SPLIT)) {
    const clause = raw.trim()
    if (!clause) continue
    totalClauses += 1
    totalClauseChars += clause.length
    const existing = counts.get(clause)
    if (existing !== undefined) {
      existing.count += 1
      existing.chars += clause.length
    } else {
      counts.set(clause, { count: 1, chars: clause.length })
    }
  }
  if (totalClauses < PHRASE_MIN_CLAUSES || totalClauseChars === 0) return undefined
  const top = [...counts.entries()]
    .sort((a, b) => b[1].chars - a[1].chars)
    .slice(0, PHRASE_TOP_K)
  let topChars = 0
  let topCount = 0
  for (const [, stat] of top) {
    topChars += stat.chars
    topCount += stat.count
  }
  const clauseCoverage = topChars / totalClauseChars
  const tailCoverage = topChars / tail.length
  if (clauseCoverage >= PHRASE_MIN_CLAUSE_COVERAGE && tailCoverage >= PHRASE_MIN_TAIL_COVERAGE) {
    return {
      kind: 'phrase-loop',
      reasoningChars,
      windowChars: tail.length,
      coverage: Number(clauseCoverage.toFixed(3)),
      repetitions: topCount,
      sample: truncateSample(top.map(([clause]) => clause).join(' / ')),
    }
  }
  return undefined
}

export interface ReasoningStallDetector {
  /** 追加思考增量；命中高置信度复读循环时返回诊断信息，否则返回 undefined。 */
  push(delta: string): ReasoningStallMatch | undefined
}

/** 为单次流式响应创建一个有界内存的思考循环检测器。 */
export function createReasoningStallDetector(): ReasoningStallDetector {
  let totalChars = 0
  let nextCheckAt = REASONING_STALL_MIN_CHARS
  let tail = ''
  return {
    push(delta: string): ReasoningStallMatch | undefined {
      if (!delta) return undefined
      totalChars += delta.length
      tail += delta
      if (tail.length > REASONING_STALL_WINDOW_CHARS * 2) {
        tail = tail.slice(tail.length - REASONING_STALL_WINDOW_CHARS)
      }
      if (totalChars < nextCheckAt) return undefined
      nextCheckAt = totalChars + CHECK_STEP_CHARS
      const windowText = tail.length > REASONING_STALL_WINDOW_CHARS
        ? tail.slice(tail.length - REASONING_STALL_WINDOW_CHARS)
        : tail
      const normalized = windowText.replace(/\s+/g, ' ').trim()
      return detectPeriodicLoop(normalized, totalChars) ?? detectPhraseLoop(normalized, totalChars)
    },
  }
}
