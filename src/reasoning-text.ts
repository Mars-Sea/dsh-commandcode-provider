/**
 * Reasoning-text predicates shared by the stream boundary and the Messages
 * replay codec.
 *
 * The Messages gateway reports "the model produced no thinking to show" as a
 * placeholder block whose text is `" "` — three characters: a double quote, a
 * space, and a double quote (issue #145). It is not whitespace, so `trim()`
 * cannot see it, and materializing it renders a collapsed `Think` row with no
 * content. The same placeholder can also arrive as a PREFIX of real reasoning
 * when the gateway substitutes it for the first part of a block.
 *
 * The live stream needs the answer to "is this text actually empty?" before it
 * can decide whether a reasoning block exists at all, and it strips the prefix
 * before the text reaches the harness, so both predicates live in one module
 * that `stream-response.ts` imports.
 *
 * @module dsh-commandcode-provider/reasoning-text
 */

/** The exact placeholder the gateway emits for an empty reasoning block. */
export const REASONING_PLACEHOLDER = '" "'

/**
 * True when the text holds no character other than whitespace and quotes.
 *
 * Deliberately narrow: `String#trim()` does not see the `" "` placeholder
 * because the quotes are not whitespace, and a `trim()`-based check would keep
 * emitting the empty Think row. Treating quotes as empty is safe because a
 * reasoning block made only of quote characters carries no information, while
 * real reasoning that merely CONTAINS quotes (`He said "hello"`) still has
 * letters and passes.
 */
export function isEmptyReasoning(text: string): boolean {
  return !/[^\s"'`\u2018\u2019\u201c\u201d]/.test(text)
}

/**
 * The reasoning text with a leading `" "` placeholder removed.
 *
 * Only the exact placeholder prefix is stripped, and only when real reasoning
 * follows it: a block that is nothing but the placeholder (or whitespace)
 * normalizes to the empty string, which callers drop. A leading quote that is
 * part of legitimate quoted reasoning is left alone, because the rule matches
 * the placeholder's exact three characters rather than any leading quote run.
 */
export function reasoningTextWithoutPlaceholder(text: string): string {
  if (!text.startsWith(REASONING_PLACEHOLDER)) return text
  const rest = text.slice(REASONING_PLACEHOLDER.length)
  return isEmptyReasoning(rest) ? '' : rest
}
