/**
 * Transport-retry budget tests (issue #39, second report).
 *
 * The route policy is near-unbounded by design (`maxRetries: 1000`), which is
 * right for the failures a provider ASKS to have retried and wrong for a
 * connection that cannot be established. These pin the budget that stops it —
 * (a) only `TRANSPORT` is ever consumed and (b) exhaustion SURFACES the
 * failure instead of answering the waterfall with another retry.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_TRANSPORT_MAX_RETRIES,
  MAX_TRANSPORT_MAX_RETRIES,
  TRANSPORT_FAILURE_CODE,
  absorbTransportFailure,
  resetTransportFailures,
  transportBudgetMessage,
  transportResetAction,
} from '../src/transport-retry.ts'

/** Minimally-shaped stand-ins for the harness's agent and waterfall contract. */
interface FakeAgent { readonly id: string }
/**
 * What the listener hands back to the waterfall. `retry` is not a decision the
 * handler mints itself — it is `next()`, i.e. "the downstream retry executor
 * decides". Verified separately in `hands a budgeted retry to dsh-llm-retry`.
 */
type Decision = 'downstream' | undefined

/**
 * The plugin's listener, reduced to its decision logic. Kept structurally
 * parallel to the real one in `src/index.ts` — the cancellation check comes
 * BEFORE the budget, so an aborted turn neither retries nor spends a slot.
 */
function respond(agent: FakeAgent, code: string, signal: AbortSignal, maxRetries: number): Decision {
  if (signal.aborted) return undefined
  const decision = absorbTransportFailure(agent, code, maxRetries)
  if (decision === 'ignored') return undefined
  if (decision === 'retry') return 'downstream'
  throw new Error(transportBudgetMessage('Command Code API request failed: fetch failed', maxRetries))
}

const live = (): AbortSignal => new AbortController().signal

test('a non-transport code is never consumed by the budget', () => {
  const agent: FakeAgent = { id: 'main' }
  // Codes the route policy retries on its own window plus the ones that must
  // stay terminal: none may spend (or be stopped by) this budget.
  for (const code of ['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'EMPTY_RESPONSE', 'CONTEXT_WINDOW_EXCEEDED', 'INVALID_CREDENTIAL']) {
    assert.equal(absorbTransportFailure(agent, code, 0), 'ignored', `${code} must be ignored`)
  }
})

test('transport failures are absorbed while the budget has room, then exhausted', () => {
  const agent: FakeAgent = { id: 'main' }
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.equal(absorbTransportFailure(agent, TRANSPORT_FAILURE_CODE, 3), 'retry', `attempt ${attempt}`)
  }
  // The 4th failure is past a budget of 3, and stays exhausted: repeated
  // failures must never render as "retry" again, or the cap would not hold.
  assert.equal(absorbTransportFailure(agent, TRANSPORT_FAILURE_CODE, 3), 'exhausted')
  assert.equal(absorbTransportFailure(agent, TRANSPORT_FAILURE_CODE, 3), 'exhausted')
})

test('a zero budget surfaces the first transport failure', () => {
  assert.equal(absorbTransportFailure({ id: 'main' }, TRANSPORT_FAILURE_CODE, 0), 'exhausted')
})

test('the budget is per agent', () => {
  const first: FakeAgent = { id: 'first' }
  const second: FakeAgent = { id: 'second' }
  absorbTransportFailure(first, TRANSPORT_FAILURE_CODE, 1)
  assert.equal(absorbTransportFailure(first, TRANSPORT_FAILURE_CODE, 1), 'exhausted')
  // A second agent still has its own budget: one conversation's outage must
  // not disable another's retries.
  assert.equal(absorbTransportFailure(second, TRANSPORT_FAILURE_CODE, 1), 'retry')
})

test('a reset restores the budget', () => {
  const agent: FakeAgent = { id: 'main' }
  absorbTransportFailure(agent, TRANSPORT_FAILURE_CODE, 1)
  assert.equal(absorbTransportFailure(agent, TRANSPORT_FAILURE_CODE, 1), 'exhausted')
  resetTransportFailures(agent)
  // `agent/status` → idle (and the user's own resend) land here.
  assert.equal(absorbTransportFailure(agent, TRANSPORT_FAILURE_CODE, 1), 'retry')
})

test('only a new step resets the budget, and only turn/end forgets the mapping', () => {
  // `agent/status` → `idle` is NOT a reset: `setPhase` emits it only on a status
  // CHANGE and a turn's steps share one `running` phase. Every other event —
  // including `assistant/attempt`, appended BEFORE `agent/request-error` — must
  // leave the budget alone, or the cap would refill on every failure.
  assert.equal(transportResetAction('step/start'), 'reset')
  assert.equal(transportResetAction('turn/end'), 'forget')
  for (const type of ['assistant/attempt', 'assistant/message', 'step/end', 'turn/start', 'llm/retry']) {
    assert.equal(transportResetAction(type), 'none', `${type} must not touch the budget`)
  }
})

test('the listener retries within budget and throws once it is spent', () => {
  const agent: FakeAgent = { id: 'main' }
  const signal = live()
  const decisions: Decision[] = []
  for (let attempt = 0; attempt < DEFAULT_TRANSPORT_MAX_RETRIES; attempt += 1) {
    decisions.push(respond(agent, TRANSPORT_FAILURE_CODE, signal, DEFAULT_TRANSPORT_MAX_RETRIES))
  }
  assert.deepEqual(decisions, Array.from({ length: DEFAULT_TRANSPORT_MAX_RETRIES }, () => 'downstream'))
  // Spent: throwing is the ONLY way to stop `dsh-llm-retry`, and it happens on
  // the next failure rather than after the 1000-attempt budget.
  assert.throws(
    () => respond(agent, TRANSPORT_FAILURE_CODE, signal, DEFAULT_TRANSPORT_MAX_RETRIES),
    /still failed after 5 automatic retries/,
  )
})

test('a cancelled turn is never retried and never spends the budget', () => {
  const agent: FakeAgent = { id: 'main' }
  const controller = new AbortController()
  controller.abort()
  assert.equal(respond(agent, TRANSPORT_FAILURE_CODE, controller.signal, 1), undefined)
  // The cancellation did not consume the single slot.
  assert.equal(respond(agent, TRANSPORT_FAILURE_CODE, live(), 1), 'downstream')
})

test('hands a budgeted retry to dsh-llm-retry instead of short-circuiting the waterfall', async () => {
  // Regression (2026-11-28): answering with a bare `{ kind: 'retry' }` skipped
  // the downstream retry executor, so the absorbed attempts ran back-to-back
  // (six attempts in 140 ms on a real proxy outage) and could never outlast the
  // multi-second blip the budget is meant to cover. The listener must call
  // `next()` for an in-budget transport failure — exactly like the transient
  // branch — so the host keeps owning the wait between attempts.
  //
  const { registerRetryHooks } = await import('../src/host-retry.ts')
  const event = {
    agent: {}, provider: 'commandcode', signal: new AbortController().signal,
    failure: { code: TRANSPORT_FAILURE_CODE, message: 'offline' },
  }
  type Listener = (input: typeof event, next: () => Promise<string>) => Promise<string>
  let downstream = 0
  // 已先注册的宿主可以直接返回，模拟其不调用 next 的正常路径。
  const listeners: Listener[] = [async () => { downstream++; return 'handled by host' }]
  const host = {
    on(name: string, fn: Listener, opts?: { prepend?: boolean }) {
      if (name === 'agent/request-error') opts?.prepend ? listeners.unshift(fn) : listeners.push(fn)
    },
    logger: { warn() {} },
  }
  registerRetryHooks(host as unknown as Parameters<typeof registerRetryHooks>[0], event.provider, () => 1)
  const dispatch = (i = 0): Promise<string> => listeners[i]!(event, () => dispatch(i + 1))
  assert.equal(await dispatch(), 'handled by host')
  await assert.rejects(dispatch(), /offline/)
  assert.equal(downstream, 1)
})

test('the 0.4 agent/request-finish waterfall gets the same budgets, and successful attempts delegate untouched', async () => {
  // DSH 0.4.0-alpha.1 removed `agent/request-error` and dispatches
  // `agent/request-finish` for EVERY attempt (config.provider + reason).
  // Before this hook existed, the budgets were silently dead on 0.4: every
  // outage rode the route policy's near-unbounded backoff.
  const { registerRetryHooks } = await import('../src/host-retry.ts')
  type Listener = (...args: any[]) => unknown
  const listeners = new Map<string, Listener[]>()
  const host = {
    on(name: string, fn: Listener, opts?: { prepend?: boolean }) {
      const list = listeners.get(name) ?? []
      if (opts?.prepend) list.unshift(fn)
      else list.push(fn)
      listeners.set(name, list)
    },
    logger: { warn() {} },
  }
  registerRetryHooks(host as unknown as Parameters<typeof registerRetryHooks>[0], 'commandcode', () => 1)
  assert.equal(listeners.get('agent/request-error')?.length, 1, '0.3 hosts still receive the old listener')
  const finish = listeners.get('agent/request-finish') ?? []
  assert.equal(finish.length, 1, '0.4 hosts receive the request-finish listener')

  const agent = { session: {} }
  const signal = new AbortController().signal
  let downstream = 0
  const next = async () => { downstream++; return 'handled by host' as const }
  const dispatch = (payload: object): Promise<unknown> => {
    const call = (index: number): Promise<unknown> => {
      const fn = finish[index]
      return fn === undefined ? next() : Promise.resolve(fn(payload, () => call(index + 1)))
    }
    return call(0)
  }
  const aborted = new AbortController()
  aborted.abort()
  const failed = (code: string, message: string) => ({
    agent,
    config: { provider: 'commandcode' },
    reason: { kind: 'error', failure: { code, message } },
    signal,
  })

  // A successful attempt must never be retried or spend a slot. Repeating it
  // many times would exhaust any budget that wrongly consumed success.
  for (let i = 0; i < 10; i += 1) {
    assert.equal(await dispatch({ agent, config: { provider: 'commandcode' }, reason: { kind: 'stop' }, signal }), 'handled by host')
  }
  // Wrong provider and cancelled turns delegate without spending budget.
  assert.equal(await dispatch({ agent, config: { provider: 'other' }, reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'offline' } }, signal }), 'handled by host')
  assert.equal(await dispatch({ ...failed('TRANSPORT', 'offline'), signal: aborted.signal }), 'handled by host')
  assert.equal(downstream, 12)

  // Transport budget = 1: the first TRANSPORT failure delegates to the
  // official executor, the next one surfaces with the budget diagnosis.
  assert.equal(await dispatch(failed(TRANSPORT_FAILURE_CODE, 'offline')), 'handled by host')
  await assert.rejects(dispatch(failed(TRANSPORT_FAILURE_CODE, 'offline')), /still failed after 1 automatic retries/)
  assert.equal(downstream, 13)
  // A new step clears the transport count; a fresh agent has its own.
  for (const listener of listeners.get('session/event') ?? []) listener(agent.session, { type: 'step/start' })
  assert.equal(await dispatch(failed(TRANSPORT_FAILURE_CODE, 'offline')), 'handled by host')

  // Ordinary transient budget is enforced through the same event too.
  const transientAgent = { session: {} }
  const transient = (code: string, message: string) => ({
    agent: transientAgent,
    config: { provider: 'commandcode' },
    reason: { kind: 'error', failure: { code, message } },
    signal,
  })
  for (let i = 0; i < 3; i += 1) {
    assert.equal(await dispatch(transient('SERVER', 'HTTP 520')), 'handled by host')
  }
  await assert.rejects(dispatch(transient('SERVER', 'HTTP 520')), /3 次自动重试.*SERVER.*HTTP 520/)
})

test('the Host schema bound is the ceiling the module exports', async () => {
  // The client bundle cannot import this node-side module, so the settings page
  // mirrors the bound as a literal: one below this rejects a value the Host
  // accepts, one above lets a draft through the Host then refuses.
  const { Config } = await import('../src/index.ts')
  const field = (Config as unknown as { dict: Record<string, { meta?: { min?: number; max?: number } }> })
    .dict.transportMaxRetries
  assert.equal(field?.meta?.min, 0)
  assert.equal(field?.meta?.max, MAX_TRANSPORT_MAX_RETRIES)
})

test('the capped failure names the budget, the proxy check, and is bilingual', () => {
  const message = transportBudgetMessage('Command Code API request to https://api.commandcode.ai failed: fetch failed', 5)
  // The provider's own failure text survives: this replaces the retry chrome,
  // not the diagnosis.
  assert.match(message, /fetch failed/)
  assert.match(message, /5 automatic retries/)
  // Two facts a reporter needs: this is connectivity and not a context/size
  // rejection, and DSH reads the proxy from the environment only.
  assert.match(message, /HTTPS_PROXY/)
  assert.match(message, /not a context-window or request-size rejection/)
  assert.match(message, /已停止重试/)
  assert.match(message, /系统代理\/PAC/)
})
