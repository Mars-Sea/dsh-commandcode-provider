/** Bounded transient-retry budget tests (node:test, zero extra deps). */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  THROTTLED_CODE,
  TRANSIENT_MAX_RETRIES,
  absorbTransientFailure,
  resetTransientFailures,
  transientBudgetMessage,
} from '../src/transient-retry.ts'

test('TRANSIENT_MAX_RETRIES caps ordinary transient errors at 3 attempts per step', () => {
  assert.equal(TRANSIENT_MAX_RETRIES, 3)
  assert.equal(THROTTLED_CODE, 'THROTTLED')

  for (const code of ['EMPTY_RESPONSE', 'REASONING_LIMIT', 'SERVER', 'TIMEOUT', 'THROTTLED']) {
    const agent = {}
    assert.equal(absorbTransientFailure(agent, code), 'retry', `${code} #1`)
    assert.equal(absorbTransientFailure(agent, code), 'retry', `${code} #2`)
    assert.equal(absorbTransientFailure(agent, code), 'retry', `${code} #3`)
    assert.equal(absorbTransientFailure(agent, code), 'exhausted', `${code} #4`)
  }
})

test('rate-limit windows, transport failures, and non-retryable codes bypass the transient budget', () => {
  const agent = {}
  for (const code of ['RATE_LIMIT', 'TRANSPORT', 'CONTEXT_WINDOW_EXCEEDED', 'INVALID_CREDENTIAL', 'OUTPUT_TOKEN_LIMIT']) {
    assert.equal(absorbTransientFailure(agent, code), 'ignored', `${code} must not consume transient budget`)
  }
  // None of those consumed budget slots.
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'retry')
  assert.equal(absorbTransientFailure(agent, 'SERVER'), 'exhausted')
})

test('budgets are isolated per agent and cleared by resetTransientFailures', () => {
  const first = {}
  const second = {}
  for (let i = 0; i < TRANSIENT_MAX_RETRIES; i += 1) {
    assert.equal(absorbTransientFailure(first, 'TIMEOUT'), 'retry')
  }
  assert.equal(absorbTransientFailure(first, 'TIMEOUT'), 'exhausted')
  assert.equal(absorbTransientFailure(second, 'TIMEOUT'), 'retry')

  resetTransientFailures(first)
  assert.equal(absorbTransientFailure(first, 'TIMEOUT'), 'retry')
})

test('transientBudgetMessage includes the retry cap, error code, and underlying cause', () => {
  const text = transientBudgetMessage('SERVER', 'HTTP 520 upstream failure')
  assert.match(text, /3/)
  assert.match(text, /SERVER/)
  assert.match(text, /HTTP 520 upstream failure/)
})
