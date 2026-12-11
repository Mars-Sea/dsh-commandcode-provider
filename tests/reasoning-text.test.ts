/**
 * Unit tests for the shared reasoning-text predicates (issue #145).
 *
 * The predicate is the whole fix for the empty Think row: `trim()` cannot see
 * the gateway's `" "` placeholder because the quotes are not whitespace, and a
 * predicate that is too broad would drop real reasoning that quotes something.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  REASONING_PLACEHOLDER,
  isEmptyReasoning,
  reasoningTextWithoutPlaceholder,
} from '../src/reasoning-text.ts'

test('the gateway placeholder is the exact three-character `" "`', () => {
  assert.equal(REASONING_PLACEHOLDER, '" "')
  assert.equal(REASONING_PLACEHOLDER.length, 3)
})

test('isEmptyReasoning sees the placeholder that trim() cannot', () => {
  for (const text of ['', ' ', '\n\t', '" "', '""', "''", '` `', '\u201c \u201d', '"', '" " " "']) {
    assert.equal(isEmptyReasoning(text), true, `${JSON.stringify(text)} must count as empty`)
  }
  // The reason a trim()-based check is wrong: the placeholder survives it.
  assert.equal(REASONING_PLACEHOLDER.trim(), REASONING_PLACEHOLDER)
})

test('isEmptyReasoning keeps real reasoning that merely contains quotes', () => {
  for (const text of ['He said "hello"', 'a', '" "real reasoning', '0', '—']) {
    assert.equal(isEmptyReasoning(text), false, `${JSON.stringify(text)} must count as content`)
  }
})

test('reasoningTextWithoutPlaceholder strips only the exact placeholder prefix', () => {
  assert.equal(reasoningTextWithoutPlaceholder('" "weighing options'), 'weighing options')
  // Placeholder-only and whitespace-only normalize to empty, which callers drop.
  assert.equal(reasoningTextWithoutPlaceholder('" "'), '')
  assert.equal(reasoningTextWithoutPlaceholder('" "   '), '')
  // A leading quote that is not the placeholder is legitimate quoted reasoning.
  assert.equal(reasoningTextWithoutPlaceholder('"hello" is what he said'), '"hello" is what he said')
  assert.equal(reasoningTextWithoutPlaceholder('weighing options'), 'weighing options')
  assert.equal(reasoningTextWithoutPlaceholder(''), '')
})
