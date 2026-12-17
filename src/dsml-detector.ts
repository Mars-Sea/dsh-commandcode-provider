// 只保留一个候选标签。连续空白和竖线分别折成一个字符，最长合法标签由语法决定。
const TAG = /^<\/? ?\|DSML\| ?(?:function_calls|calls|invoke|parameter)$/i
const MAX_TAG = '</ |DSML| function_calls'.length

/** 每个增量只处理一次。引号和标签可能在任意字节边界被切开。 */
export class DsmlDetector {
  private candidate = ''
  private delimiter = ''
  private run = 0
  private quote = ''
  private quoteLength = 0
  private quotedTag = false
  private indent = 0
  private atLineStart = false
  private fenced = false
  private closing = false

  private clearQuote(): void {
    this.quote = ''
    this.quoteLength = 0
    this.quotedTag = this.fenced = this.closing = false
  }

  private settleDelimiter(): void {
    if (!this.run) return
    if (this.quote) {
      if (this.delimiter === this.quote) {
        // 围栏只能在行首关闭，后面还需确认到行尾都只有空白。
        if (this.fenced) this.closing = this.atLineStart && this.run >= this.quoteLength
        else if (this.run === this.quoteLength) this.clearQuote()
      }
    } else if (this.delimiter === '`' || (this.run >= 3 && this.atLineStart)) {
      this.fenced = this.run >= 3 && this.atLineStart
      this.quote = this.delimiter
      this.quoteLength = this.run
    }
    this.run = 0
  }

  push(text: string): boolean {
    for (const char of text) {
      if (char !== this.delimiter) this.settleDelimiter()
      const newline = char === '\n' || char === '\r'
      if (this.closing) {
        if (newline) this.clearQuote()
        else if (char !== ' ' && char !== '\t') this.closing = false
      }
      if (!this.run) this.atLineStart = this.indent <= 3
      this.indent = newline ? 0 : char === ' ' && this.indent < 4 ? this.indent + 1 : 4
      // 必须见到词边界才可判定，避免把尚未收完的 invoked 当作 invoke。
      if (this.candidate && !/\w/.test(char) && TAG.test(this.candidate)) {
        if (!this.quote) return true
        this.quotedTag = true
      }
      if (char === '`' || char === '~') {
        this.candidate = ''
        this.delimiter = char
        this.run++
        continue
      }
      if (newline && !this.fenced && this.quote) {
        if (this.quotedTag) return true
        this.clearQuote()
      }
      if (char === '<') this.candidate = '<'
      else if (this.candidate) {
        const token = /\s/.test(char) ? ' ' : char === '｜' ? '|' : char
        if ((token === ' ' || token === '|') && this.candidate.endsWith(token)) continue
        this.candidate = this.candidate.length < MAX_TAG ? this.candidate + token : ''
      }
    }
    return false
  }

  finish(): boolean {
    this.settleDelimiter()
    if (this.closing) this.clearQuote()
    // 到结算时仍未闭合的代码引用不能掩盖真实泄漏。
    return this.quotedTag || TAG.test(this.candidate)
  }
}

export function containsLeakedDsmlToolCall(text: string): boolean {
  if (!text.includes('<')) return false
  const detector = new DsmlDetector()
  return detector.push(text) || detector.finish()
}
