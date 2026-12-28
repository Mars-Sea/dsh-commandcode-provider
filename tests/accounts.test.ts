/**
 * Multi-account pool tests (node:test, zero deps). Run with `npm test`.
 *
 * Pins the rotation state machine: which account serves, how 429/401 marks
 * behave, the window-probe revival path, and the exact errors thrown when no
 * account can serve.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { AccountHttp } from '../src/account-http.ts'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { CommandCodeAccountPool, accountUsable, matchModelRule, selectAccountForModel } from '../src/accounts.ts'
import type { CommandCodeAccountSlot, CommandCodeModelAccountRule, AccountWindowProbe, ResolvedAccount } from '../src/accounts.ts'

/** The implicit first account, as the plugin entry builds it. */
function defaultSlot(over: Partial<CommandCodeAccountSlot> = {}): CommandCodeAccountSlot {
  return {
    id: 'default',
    label: 'Default',
    ref: credentialRef('COMMANDCODE_API_KEY'),
    allowAuthFile: true,
    ...over,
  }
}

/** One extra account slot, as the plugin entry builds it. */
function extraSlot(n: number, over: Partial<CommandCodeAccountSlot> = {}): CommandCodeAccountSlot {
  return {
    id: `account-${n}`,
    label: `Account ${n}`,
    ref: credentialRef(`COMMANDCODE_API_KEY_${n}`),
    allowAuthFile: false,
    ...over,
  }
}

interface PoolFixture {
  slots?: CommandCodeAccountSlot[]
  /** Credential-reference name -> resolved key. */
  keys?: Record<string, string | undefined>
  /** The official CLI auth-file key. */
  authFile?: string | undefined
  /** API key -> window probe result. */
  probes?: Record<string, AccountWindowProbe | undefined>
  /** The manually preferred slot id. */
  preferredId?: string
  /** Model → account routing rules. */
  rules?: CommandCodeModelAccountRule[]
  /** The pool's clock (the explicit-probe throttle); defaults to `Date.now`. */
  now?: () => number
}

/** A pool whose seams each test scripts; probe calls are recorded. */
function makePool(fixture: PoolFixture): { pool: CommandCodeAccountPool; probeCalls: string[] } {
  const probeCalls: string[] = []
  const pool = new CommandCodeAccountPool({
    slots: () => fixture.slots ?? [defaultSlot()],
    resolveRef: async (ref) => fixture.keys?.[String(ref)],
    authFileKey: () => fixture.authFile,
    probeWindow: async (apiKey) => {
      probeCalls.push(apiKey)
      return fixture.probes?.[apiKey]
    },
    preferredId: () => fixture.preferredId,
    modelAccountRules: () => fixture.rules ?? [],
    ...(fixture.now === undefined ? {} : { now: fixture.now }),
  })
  return { pool, probeCalls }
}

test('同凭据的两行只读取一份报告，等待中更换凭据的行不沿用旧数据', async () => {
  const { readAccountReports } = await import('../src/account-reports.ts')
  const slots = [defaultSlot(), extraSlot(2)]
  const keys = { COMMANDCODE_API_KEY: 'first', COMMANDCODE_API_KEY_2: 'first' }
  const { pool } = makePool({ slots, keys })
  let count = 0
  const result = await readAccountReports(pool, slots, async () => {
    count++
    keys.COMMANDCODE_API_KEY_2 = 'second'
    return { failures: [], account: { id: 'a', name: 'one', userName: 'one' } }
  })
  assert.equal(count, 1)
  assert.equal(result.accounts.length, 2)
  assert.equal(result.accounts[0]?.report.account?.id, 'a')
  assert.equal(result.accounts[1]?.configured, true)
  assert.equal(result.accounts[1]?.report.account, undefined)
  assert.equal(result.accounts[1]?.report.failures.length, 1)
})

test('迟到的限流不会把已失效凭据重新变成可探测状态', async () => {
  const { pool } = makePool({ keys: { COMMANDCODE_API_KEY: 'first' } })
  pool.markRejected('first', 'invalid-credential')
  pool.markRejected('first', 'throttled')
  assert.equal((await pool.describeAccounts())[0]?.state?.kind, 'disabled')
})

test('旧额度探测不能让并发判定无效的凭据重新参与选择', async () => {
  for (const mode of ['全池', '固定', '专用模型']) {
    const { pool } = makePool({ keys: { COMMANDCODE_API_KEY: 'first', COMMANDCODE_API_KEY_2: 'second' } })
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    let start!: () => void
    const started = new Promise<void>(resolve => { start = resolve })
    const scoped = pool.scope({
      apiBase: 'https://race.invalid',
      slots: mode === '全池' ? [defaultSlot()] : [defaultSlot(), extraSlot(2)],
      ...(mode === '固定' && { preferredId: 'default' }),
      modelAccountRules: mode === '专用模型' ? [{ models: ['demo'], account: 'default' }] : [],
      probeWindow: async () => { start(); await pending; return { exceeded: false, resetAt: 0 } },
    })
    scoped.markRejected('first', 'throttled')
    const choice = scoped.resolveKey({ model: 'demo' })
    await started
    scoped.markRejected('first', 'invalid-credential')
    release()
    if (mode === '全池') await assert.rejects(choice, { code: 'INVALID_CREDENTIAL' })
    else assert.equal((await choice)?.slot.id, 'account-2')
    assert.equal((await scoped.describeAccounts())[0]?.state?.kind, 'disabled')
  }
})

test('hands out the default account key', async () => {
  const { pool } = makePool({ keys: { COMMANDCODE_API_KEY: 'key-1' } })
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'key-1')
  assert.equal(resolved?.slot.id, 'default')
})

test('同网关同密钥共享禁用状态，不同网关互不污染', async () => {
  const fixture: PoolFixture = { keys: { COMMANDCODE_API_KEY: 'synthetic-shared' } }
  const { pool } = makePool(fixture)
  const selection = { slots: [defaultSlot()], modelAccountRules: [], probeWindow: async () => undefined }
  const a = pool.scope({ ...selection, apiBase: 'https://account-a.invalid' })
  const b = pool.scope({ ...selection, apiBase: 'https://account-b.invalid' })
  a.markRejected('synthetic-shared', 'invalid-credential')
  await assert.rejects(a.resolveKey(), { code: 'INVALID_CREDENTIAL' })
  assert.equal((await b.resolveKey())?.key, 'synthetic-shared')
  await assert.rejects(pool.scope({ ...selection, apiBase: 'https://account-a.invalid' }).resolveKey(), { code: 'INVALID_CREDENTIAL' })
})

test('作用域固定账号规则与列表，但后续解析读取新凭据', async () => {
  const fixture: PoolFixture = { keys: { COMMANDCODE_API_KEY: 'synthetic-default', COMMANDCODE_API_KEY_2: 'synthetic-old' } }
  const { pool } = makePool(fixture)
  const slots = [defaultSlot(), extraSlot(2)]
  const rules = [{ models: ['synthetic/model'], account: 'account-2' }]
  const scoped = pool.scope({ apiBase: 'https://account-config.invalid', slots, modelAccountRules: rules, probeWindow: async () => undefined })
  slots.pop()
  rules[0]!.models.length = 0
  assert.equal((await scoped.resolveKey({ model: 'synthetic/model' }))?.key, 'synthetic-old')
  fixture.keys!.COMMANDCODE_API_KEY_2 = 'synthetic-new'
  assert.equal((await scoped.resolveKey({ model: 'synthetic/model' }))?.key, 'synthetic-new')
  delete fixture.keys!.COMMANDCODE_API_KEY_2
  assert.equal((await scoped.resolveKey({ model: 'synthetic/model' }))?.key, 'synthetic-default')
})

test('显式恢复探测与节流按网关隔离，旧作用域探测结果只清旧网关', async () => {
  const fixture: PoolFixture = { keys: { COMMANDCODE_API_KEY: 'synthetic-default', COMMANDCODE_API_KEY_2: 'synthetic-extra' }, now: () => 1000 }
  const { pool } = makePool(fixture)
  const calls: string[] = []
  const selection = { slots: [defaultSlot(), extraSlot(2)], preferredId: 'account-2', modelAccountRules: [] }
  const scope = (apiBase: string) => pool.scope({ ...selection, apiBase, probeWindow: async () => { calls.push(apiBase); return { exceeded: false, resetAt: 0 } } })
  const a = scope('https://probe-a.invalid'), b = scope('https://probe-b.invalid')
  a.markRejected('synthetic-extra', 'rate-limit')
  b.markRejected('synthetic-extra', 'rate-limit')
  assert.equal((await a.resolveKey())?.key, 'synthetic-extra')
  assert.equal((await b.activeAccount())?.key, 'synthetic-extra')
  a.markRejected('synthetic-extra', 'rate-limit')
  assert.equal((await scope('https://probe-a.invalid').resolveKey())?.key, 'synthetic-default')
  assert.deepEqual(calls, ['https://probe-a.invalid', 'https://probe-b.invalid'])
  assert.equal((await scope('https://probe-b.invalid').resolveKey())?.key, 'synthetic-extra')
})

test('a literal key wins over the credential reference and the auth file', async () => {
  const { pool } = makePool({
    slots: [defaultSlot({ literal: 'literal-key' })],
    keys: { COMMANDCODE_API_KEY: 'ref-key' },
    authFile: 'file-key',
  })
  assert.equal((await pool.resolveKey())?.key, 'literal-key')
})

test('the auth file backs the default slot only', async () => {
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: {},
    authFile: 'file-key',
  })
  assert.equal((await pool.resolveKey())?.key, 'file-key')
  const accounts = await pool.resolvedAccounts()
  assert.equal(accounts.length, 1)
  assert.equal(accounts[0]?.slot.id, 'default')
})

test('rotates past a rate-limited key to the next account', async () => {
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2' },
  })
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  pool.markRejected('key-1', 'rate-limit')
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'key-2')
  assert.equal(resolved?.slot.id, 'account-2')
})

test('rotates past a disabled (401) key', async () => {
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2' },
  })
  pool.markRejected('key-1', 'invalid-credential')
  assert.equal((await pool.resolveKey())?.key, 'key-2')
})

test('deduplicates slots resolving to the same key', async () => {
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2, { ref: credentialRef('COMMANDCODE_API_KEY') })],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
  })
  const accounts = await pool.resolvedAccounts()
  assert.equal(accounts.length, 1)
  // Marking the shared key exhausts every slot that resolves to it.
  pool.markRejected('key-1', 'rate-limit')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error,
  )
  // Bilingual: English first, then the Chinese reading the harness UI renders
  // verbatim in its retry chrome.
  assert.match(error.message, /exhausted/)
  assert.match(error.message, /已用尽全部/)
})

test('revives an account whose window probe reports no longer exceeded', async () => {
  const { pool, probeCalls } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2' },
    probes: { 'key-1': { exceeded: false, resetAt: 0 }, 'key-2': { exceeded: true, resetAt: Date.now() + 3_600_000 } },
  })
  pool.markRejected('key-1', 'rate-limit')
  pool.markRejected('key-2', 'rate-limit')
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'key-1')
  assert.deepEqual(probeCalls.sort(), ['key-1', 'key-2'])
  // The revived key's mark is cleared: the next resolution skips probing.
  probeCalls.length = 0
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.equal(probeCalls.length, 0)
})

test('throws RATE_LIMIT naming the earliest reset when every window is exceeded', async () => {
  const reset1 = Date.now() + 2 * 3_600_000
  const reset2 = Date.now() + 3_600_000
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2' },
    probes: {
      'key-1': { exceeded: true, resetAt: reset1 },
      'key-2': { exceeded: true, resetAt: reset2 },
    },
  })
  pool.markRejected('key-1', 'rate-limit')
  pool.markRejected('key-2', 'rate-limit')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.equal(error.code, 'RATE_LIMIT')
  assert.match(error.message, /all 2 Command Code account/)
  assert.ok(error.message.includes(new Date(reset2).toLocaleString()))
})

test('a cooldown account becomes usable again once its reset time passes', async () => {
  const past = Date.now() - 60_000
  const { pool } = makePool({
    slots: [defaultSlot()],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
    probes: { 'key-1': { exceeded: true, resetAt: past } },
  })
  pool.markRejected('key-1', 'rate-limit')
  assert.equal((await pool.resolveKey())?.key, 'key-1')
})

test('a failed probe keeps the mark and reports no reset time', async () => {
  const { pool } = makePool({
    slots: [defaultSlot()],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
    probes: { 'key-1': undefined },
  })
  pool.markRejected('key-1', 'rate-limit')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.equal(error.code, 'RATE_LIMIT')
  assert.doesNotMatch(error.message, /resets at/)
  // The mark came from a provider that named a window, so the message may still
  // claim one is spent — it just has to admit the reset time is unknown.
  assert.match(error.message, /exhausted their usage window/)
  assert.match(error.message, /published no reset time/)
  assert.match(error.message, /服务商未公布重置时间/)
})

test('a bare 429 is reported as a throttle, never as an exhausted usage window', async () => {
  // Issue #54: a bare 429 marks the key and stays probe-eligible, but must never
  // be reported as a spent usage window the billing probe never confirmed — the
  // report's account panel showed the five-hour window at 2% and the weekly one
  // at 10% while the turn failed claiming an exhausted usage window.
  const { pool, probeCalls } = makePool({
    slots: [defaultSlot()],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
    probes: { 'key-1': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-1', 'throttled')
  // A probe that finds the window open revives the key on that very attempt.
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.deepEqual(probeCalls, ['key-1'])

  // And when the probe cannot answer, the pool says "rate limited" rather than
  // inventing a spent window.
  const stubborn = makePool({
    slots: [defaultSlot()],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
    probes: { 'key-1': undefined },
  })
  stubborn.pool.markRejected('key-1', 'throttled')
  const error = await stubborn.pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.equal(error.code, 'THROTTLED')
  assert.match(error.message, /are rate limited \(429\)/)
  assert.match(error.message, /did not report an exhausted usage window/)
  assert.match(error.message, /全部 1 个 Command Code 账户被限流/)
  assert.doesNotMatch(error.message, /exhausted their usage window/)
  assert.doesNotMatch(error.message, /已用尽全部/)
})

test('a probe that confirms an exceeded window turns a throttle mark into a window verdict', async () => {
  // The other half of #54: a throttle mark stays probe-eligible precisely so a
  // REAL window behind it is discovered — the probe upgrades the mark's cause,
  // and the diagnosis then reports the window with the provider's own reset.
  const reset = Date.now() + 3 * 3_600_000
  const { pool } = makePool({
    slots: [defaultSlot()],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
    probes: { 'key-1': { exceeded: true, resetAt: 0 } },
  })
  pool.markRejected('key-1', 'throttled')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.equal(error.code, 'RATE_LIMIT')
  assert.match(error.message, /exhausted their usage window/)

  const withReset = makePool({
    slots: [defaultSlot()],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
    probes: { 'key-1': { exceeded: true, resetAt: reset } },
  })
  withReset.pool.markRejected('key-1', 'throttled')
  const stamped = await withReset.pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.match(stamped.message, /earliest window resets at/)
  assert.ok(stamped.message.includes(new Date(reset).toLocaleString()))
})

test('a probe that publishes no reset never throws away a known cooldown', async () => {
  // The provider's own reset beats "unknown": the cooldown end survives, so the
  // diagnosis still names it and the account returns by the clock.
  const known = Date.now() + 3_600_000
  const { pool } = makePool({
    slots: [defaultSlot()],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
    probes: { 'key-1': { exceeded: true, resetAt: 0 } },
  })
  pool.markRejected('key-1', 'rate-limit', known)
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.match(error.message, /earliest window resets at/)
  assert.ok(error.message.includes(new Date(known).toLocaleString()))
  assert.equal((await pool.resolvedAccounts())[0]?.state?.until, known)
})

test('a throwing probe counts as unknown and still throws RATE_LIMIT', async () => {
  const pool = new CommandCodeAccountPool({
    slots: () => [defaultSlot()],
    resolveRef: async () => 'key-1',
    authFileKey: () => undefined,
    probeWindow: async () => { throw new Error('probe transport blew up') },
    preferredId: () => undefined,
    modelAccountRules: () => [],
  })
  pool.markRejected('key-1', 'rate-limit')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.equal(error.code, 'RATE_LIMIT')
})

test('throws INVALID_CREDENTIAL when every account was rejected with 401', async () => {
  const { pool, probeCalls } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2' },
  })
  pool.markRejected('key-1', 'invalid-credential')
  pool.markRejected('key-2', 'invalid-credential')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.equal(error.code, 'INVALID_CREDENTIAL')
  // Disabled keys are never probed.
  assert.equal(probeCalls.length, 0)
})

test('returns undefined when no account resolves any key', async () => {
  const { pool } = makePool({ slots: [defaultSlot(), extraSlot(2)], keys: {} })
  assert.equal(await pool.resolveKey(), undefined)
})

test('accountUsable maps every rotation state', () => {
  assert.equal(accountUsable(undefined), true)
  assert.equal(accountUsable({ kind: 'unknown', cause: 'throttle', reason: 'rate limited (429)', until: 0 }), false)
  assert.equal(accountUsable({ kind: 'disabled', cause: 'auth', reason: 'invalid API key (401)', until: 0 }), false)
  assert.equal(accountUsable({ kind: 'cooldown', cause: 'window', reason: 'x', until: Date.now() + 60_000 }), false)
  assert.equal(accountUsable({ kind: 'cooldown', cause: 'window', reason: 'x', until: Date.now() - 60_000 }), true)
  assert.equal(accountUsable({ kind: 'cooldown', cause: 'window', reason: 'x', until: 0 }), false)
})

// Manual (preferred) account selection

const TWO_ACCOUNTS = {
  slots: [defaultSlot(), extraSlot(2)],
  keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2' },
}

test('the preferred account serves while usable', async () => {
  const { pool } = makePool({ ...TWO_ACCOUNTS, preferredId: 'account-2' })
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'key-2')
  assert.equal(resolved?.slot.id, 'account-2')
})

test('an exhausted preferred account falls back to the first usable slot', async () => {
  const { pool } = makePool({ ...TWO_ACCOUNTS, preferredId: 'account-2' })
  pool.markRejected('key-2', 'rate-limit')
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'key-1')
  assert.equal(resolved?.slot.id, 'default')
})

test('a revived preferred account serves again', async () => {
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-1': { exceeded: true, resetAt: Date.now() + 3_600_000 }, 'key-2': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  pool.markRejected('key-1', 'rate-limit')
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'key-2')
  assert.equal(resolved?.slot.id, 'account-2')
})

// activeAccount(): the display badge (settings page card, sidebar stats)
// must self-heal the same way resolveKey() does, or a page left open with
// no chat activity keeps showing the wrong account long after a real
// request would have quietly recovered (issue #51's follow-up report).

test('activeAccount revives a rejected pin the same way resolveKey does', async () => {
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  const active = await pool.activeAccount()
  assert.equal(active?.key, 'key-2')
  assert.equal(active?.slot.id, 'account-2')
  assert.deepEqual(probeCalls, ['key-2'])
})

test('activeAccount reflects a genuine fallback when the probe confirms exhaustion', async () => {
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: true, resetAt: Date.now() + 3_600_000 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  const active = await pool.activeAccount()
  assert.equal(active?.key, 'key-1')
  assert.equal(active?.slot.id, 'default')
})

test('activeAccount shares the explicit-probe throttle with resolveKey', async () => {
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: true, resetAt: Date.now() + 3_600_000 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  await pool.resolveKey()
  probeCalls.length = 0
  const active = await pool.activeAccount()
  assert.equal(active?.key, 'key-1')
  assert.deepEqual(probeCalls, [], 'the badge read must not buy a second probe within the interval')
})

test('activeAccount batch-revives when nothing currently resolves', async () => {
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    probes: { 'key-1': { exceeded: false, resetAt: 0 }, 'key-2': { exceeded: true, resetAt: Date.now() + 3_600_000 } },
  })
  pool.markRejected('key-1', 'rate-limit')
  pool.markRejected('key-2', 'rate-limit')
  const active = await pool.activeAccount()
  assert.equal(active?.key, 'key-1')
})

test('activeAccount neither throws nor picks anything when every account is truly exhausted', async () => {
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    probes: {
      'key-1': { exceeded: true, resetAt: Date.now() + 3_600_000 },
      'key-2': { exceeded: true, resetAt: Date.now() + 3_600_000 },
    },
  })
  pool.markRejected('key-1', 'rate-limit')
  pool.markRejected('key-2', 'rate-limit')
  const active = await pool.activeAccount()
  assert.equal(active, undefined)
})

// noteWindowReport(): the usage report's own window facts (issue #105) — an
// exhausted weekly window must take the account out of auto selection and the
// badge before any request is rejected, without costing a probe.

test('a usage report with an exceeded window moves auto selection and the badge to the next account', async () => {
  const { pool, probeCalls } = makePool(TWO_ACCOUNTS)
  const resetAt = Date.now() + 3 * 86_400_000
  pool.noteWindowReport('key-1', { exceeded: true, resetAt })
  assert.equal((await pool.activeAccount())?.slot.id, 'account-2')
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  const marked = (await pool.describeAccounts()).find((account) => account.key === 'key-1')
  assert.deepEqual(marked?.state && { kind: marked.state.kind, cause: marked.state.cause, until: marked.state.until }, {
    kind: 'cooldown',
    cause: 'window',
    until: resetAt,
  })
  assert.deepEqual(probeCalls, [], 'the report already carries the window; no probe is bought')
})

test('a report-stamped cooldown returns the account by the clock', async () => {
  const { pool } = makePool(TWO_ACCOUNTS)
  pool.noteWindowReport('key-1', { exceeded: true, resetAt: Date.now() - 1 })
  // A reset already in the past: the cooldown is expired on arrival.
  assert.equal((await pool.resolveKey())?.key, 'key-1')
})

test('a usage report never clears a mark and never touches a disabled key', async () => {
  const { pool } = makePool(TWO_ACCOUNTS)
  pool.markRejected('key-1', 'throttled')
  pool.noteWindowReport('key-1', { exceeded: false, resetAt: 0 })
  pool.noteWindowReport('key-1', undefined)
  assert.equal((await pool.resolveKey())?.key, 'key-2', 'an open window cannot clear a throttle mark')
  pool.markRejected('key-2', 'invalid-credential')
  pool.noteWindowReport('key-2', { exceeded: true, resetAt: Date.now() + 3_600_000 })
  const disabled = (await pool.describeAccounts()).find((account) => account.key === 'key-2')
  assert.equal(disabled?.state?.kind, 'disabled')
})

test('a usage report without a trusted reset leaves an unknown window mark', async () => {
  const { pool } = makePool(TWO_ACCOUNTS)
  pool.noteWindowReport('key-1', { exceeded: true, resetAt: 0 })
  const marked = (await pool.describeAccounts()).find((account) => account.key === 'key-1')
  assert.equal(marked?.state?.kind, 'unknown')
  assert.equal(marked?.state?.cause, 'window')
  assert.equal((await pool.resolveKey())?.key, 'key-2')
})

// noteSubscriptionReport(): the usage report's subscription facts (issue #163)
// — an expired subscription must not keep the "current" badge, the sidebar
// card, or auto selection on that account while another account can serve.

test('an expired subscription moves auto selection and the badge to the next account', async () => {
  const { pool, probeCalls } = makePool(TWO_ACCOUNTS)
  pool.noteSubscriptionReport('key-1', false)
  assert.equal((await pool.activeAccount())?.slot.id, 'account-2')
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  assert.deepEqual(probeCalls, [], 'a subscription fact is not a window probe')
  // 软降级不写 states：账号仍可服务免费模型，也不被标成不可用。
  const marked = (await pool.describeAccounts()).find((account) => account.key === 'key-1')
  assert.equal(marked?.state, undefined)
})

test('a healthy subscription report clears the expired preference', async () => {
  const { pool } = makePool(TWO_ACCOUNTS)
  pool.noteSubscriptionReport('key-1', false)
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  pool.noteSubscriptionReport('key-1', true)
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.equal((await pool.activeAccount())?.slot.id, 'default')
})

test('an unknown subscription report leaves the expired preference untouched', async () => {
  const { pool } = makePool(TWO_ACCOUNTS)
  pool.noteSubscriptionReport('key-1', false)
  pool.noteSubscriptionReport('key-1', undefined)
  assert.equal((await pool.resolveKey())?.key, 'key-2')
})

test('an expired subscription is a preference, not a ban', async () => {
  const { pool } = makePool(TWO_ACCOUNTS)
  pool.noteSubscriptionReport('key-1', false)
  pool.noteSubscriptionReport('key-2', false)
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.equal((await pool.activeAccount())?.slot.id, 'default')
})

test('an expired preferred account falls back to a live one', async () => {
  const { pool } = makePool({ ...TWO_ACCOUNTS, preferredId: 'default' })
  pool.noteSubscriptionReport('key-1', false)
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  assert.equal((await pool.activeAccount())?.slot.id, 'account-2')
})

test('an expired account is still offered when the live one is hard-marked', async () => {
  const { pool } = makePool(TWO_ACCOUNTS)
  pool.noteSubscriptionReport('key-1', false)
  pool.markRejected('key-2', 'invalid-credential')
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.equal((await pool.activeAccount())?.slot.id, 'default')
})

test('a model rule pointing at an expired account falls back to a live one', async () => {
  const { pool } = makePool({ ...TWO_ACCOUNTS, rules: [{ models: ['demo'], account: 'default' }] })
  pool.noteSubscriptionReport('key-1', false)
  assert.equal((await pool.resolveKey({ model: 'demo' }))?.key, 'key-2')
})

test('the expired-subscription preference expires by the clock', async () => {
  let now = 1_000_000
  const { pool } = makePool({ ...TWO_ACCOUNTS, now: () => now })
  pool.noteSubscriptionReport('key-1', false)
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  now += 31 * 60_000
  assert.equal((await pool.resolveKey())?.key, 'key-1')
})

test('用量报告读到订阅到期后，当前使用徽标切到仍有效的账号（issue #163）', async () => {
  const { readAccountReports } = await import('../src/account-reports.ts')
  const slots = [defaultSlot(), extraSlot(2)]
  const { pool } = makePool({ slots, keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2' } })
  const now = Date.now()
  const result = await readAccountReports(pool, slots, async (key) => key === 'key-1'
    ? {
        failures: [],
        // 状态仍写着 active、账期已经结束：到期账号同样不能继续占着「当前使用」。
        plan: { planId: 'individual-pro', name: 'Pro', status: 'active', monthlyCredits: 30, currentPeriodEnd: now - 60_000 },
        credits: { monthlyCredits: 0, purchasedCredits: 0, freeCredits: 0, monthlyReported: true },
      }
    : {
        failures: [],
        plan: { planId: 'individual-pro', name: 'Pro', status: 'active', monthlyCredits: 30, currentPeriodEnd: now + 86_400_000 },
        credits: { monthlyCredits: 12, purchasedCredits: 0, freeCredits: 0, monthlyReported: true },
        todayUsage: {
          totalCount: 1, completedCount: 1, failedCount: 0, totalCost: 0.5, totalCredits: 0.5,
          totalTokensIn: 10, totalTokensOut: 5, successRate: 100, periodBasis: 'billing-period',
        },
      })
  assert.equal(result.accounts[0]?.active, false)
  assert.equal(result.accounts[1]?.active, true)
})

test('activeAccount on an empty pool resolves to undefined', async () => {
  const { pool } = makePool({ slots: [] })
  assert.equal(await pool.activeAccount(), undefined)
})

test('an unknown preferred id falls back to rotation order', async () => {
  const { pool } = makePool({ ...TWO_ACCOUNTS, preferredId: 'no-such-account' })
  assert.equal((await pool.resolveKey())?.key, 'key-1')
})

test('the all-exhausted RATE_LIMIT carries the wait until the earliest reset', async () => {
  // dsh-llm-retry waits exactly providerRetryAfterMs, so the policy sleeps
  // through the window instead of polling at its backoff cadence.
  const resetAt = Date.now() + 60_000
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    probes: {
      'key-1': { exceeded: true, resetAt },
      'key-2': { exceeded: true, resetAt: resetAt + 30_000 },
    },
  })
  pool.markRejected('key-1', 'rate-limit')
  pool.markRejected('key-2', 'rate-limit')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as LlmError,
  )
  assert.equal(error.code, 'RATE_LIMIT')
  const wait = error.failure.providerRetryAfterMs ?? 0
  assert.ok(wait >= 59_000 && wait <= 60_000, `expected ~60s wait, got ${wait}`)
})

test('a reset further out than the retry cap is not attached', async () => {
  // The executor ABANDONs a retry whose attached wait exceeds
  // backoff.maxDelayMs, so a 2-hour reset must ride the capped local cadence
  // (and the probe revival) instead of killing the retry.
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    probes: {
      'key-1': { exceeded: true, resetAt: Date.now() + 7_200_000 },
      'key-2': { exceeded: true, resetAt: Date.now() + 7_230_000 },
    },
  })
  pool.markRejected('key-1', 'rate-limit')
  pool.markRejected('key-2', 'rate-limit')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as LlmError,
  )
  assert.equal(error.code, 'RATE_LIMIT')
  assert.equal(error.failure.providerRetryAfterMs, undefined)
})

test('the probe pass never re-offers a tried (just-rejected) key', async () => {
  // Single account whose 429 arrives exactly as its window resets: the probe
  // would revive the key, but the rotation path marks it tried so the adapter
  // is never offered an already-used key. The NEXT resolution picks it up.
  const { pool, probeCalls } = makePool({
    keys: { COMMANDCODE_API_KEY: 'key-1' },
    probes: { 'key-1': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-1', 'rate-limit')
  const error = await pool.resolveKey({ tried: ['key-1'] }).then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as Error & { code?: string },
  )
  assert.equal(error.code, 'RATE_LIMIT')
  assert.equal(probeCalls.length, 0) // a tried key is not even probed
  // A later request (nothing tried yet) probes, revives, and serves it.
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.deepEqual(probeCalls, ['key-1'])
})

test('describeAccounts reports slots sharing one credential individually', async () => {
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2, { ref: credentialRef('COMMANDCODE_API_KEY') })],
    keys: { COMMANDCODE_API_KEY: 'key-1' },
  })
  // The serving path dedups…
  assert.equal((await pool.resolvedAccounts()).length, 1)
  // …but the usage view sees both slots as configured.
  const described = await pool.describeAccounts()
  assert.equal(described.length, 2)
  assert.ok(described.every((account) => account.key === 'key-1'))
})

// Model → account routing rules

test('matchModelRule matches a listed model id', () => {
  const rule = matchModelRule('deepseek/deepseek-v4-pro', [
    { models: ['deepseek/deepseek-v4-pro'], account: 'default' },
  ])
  assert.equal(rule?.account, 'default')
})

test('matchModelRule matches any listed model, first rule wins', () => {
  const rules = [
    { models: ['deepseek/deepseek-v4-flash-vision-exp', 'deepseek/deepseek-v4-pro'], account: 'COMMANDCODE_API_KEY_2' },
    { models: ['deepseek/deepseek-v4-flash-vision-exp'], account: 'default' },
  ]
  assert.equal(matchModelRule('deepseek/deepseek-v4-pro', rules)?.account, 'COMMANDCODE_API_KEY_2')
  assert.equal(matchModelRule('deepseek/deepseek-v4-flash-vision-exp', rules)?.account, 'COMMANDCODE_API_KEY_2')
  assert.equal(matchModelRule('tencent/hy4-preview', rules), undefined)
})

test('matchModelRule ignores empty model lists and returns undefined without rules', () => {
  assert.equal(matchModelRule('anything', undefined), undefined)
  assert.equal(matchModelRule('anything', []), undefined)
  assert.equal(matchModelRule('anything', [{ models: [], account: 'default' }]), undefined)
})

test('selectAccountForModel picks the routed account when usable', () => {
  const accounts: ResolvedAccount[] = [
    { slot: defaultSlot(), key: 'key-1', state: undefined },
    { slot: extraSlot(2), key: 'key-2', state: undefined },
  ]
  const picked = selectAccountForModel(accounts, 'deepseek/deepseek-v4-pro', [
    { models: ['deepseek/deepseek-v4-pro'], account: 'account-2' },
  ])
  assert.equal(picked?.slot.id, 'account-2')
})

test('selectAccountForModel ignores a routed account that is not usable', () => {
  const accounts: ResolvedAccount[] = [
    { slot: defaultSlot(), key: 'key-1', state: undefined },
    { slot: extraSlot(2), key: 'key-2', state: { kind: 'disabled', cause: 'auth', reason: '401', until: 0 } },
  ]
  const picked = selectAccountForModel(accounts, 'deepseek/deepseek-v4-pro', [
    { models: ['deepseek/deepseek-v4-pro'], account: 'account-2' },
  ])
  assert.equal(picked, undefined)
})

test('resolveKey routes by model before the preferred/rotation selection', async () => {
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'default',
    rules: [{ models: ['deepseek/deepseek-v4-pro'], account: 'account-2' }],
  })
  // Without a model the preferred account serves…
  assert.equal((await pool.resolveKey())?.slot.id, 'default')
  // …with a matching model the routed account serves instead.
  const routed = await pool.resolveKey({ model: 'deepseek/deepseek-v4-pro' })
  assert.equal(routed?.slot.id, 'account-2')
  assert.equal(routed?.key, 'key-2')
})

test('resolveKey falls back to rotation when the routed account is exhausted', async () => {
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    rules: [{ models: ['deepseek/deepseek-v4-pro'], account: 'account-2' }],
  })
  pool.markRejected('key-2', 'rate-limit')
  const routed = await pool.resolveKey({ model: 'deepseek/deepseek-v4-pro' })
  assert.equal(routed?.slot.id, 'default')
  assert.equal(routed?.key, 'key-1')
})

test('resolveKey routes through the rotation hook after a rejection', async () => {
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    rules: [{ models: ['deepseek/deepseek-v4-pro'], account: 'default' }],
  })
  // First request for the model uses the routed default account; once it is
  // rejected the next resolution for the same model serves the fallback.
  assert.equal((await pool.resolveKey({ model: 'deepseek/deepseek-v4-pro' }))?.key, 'key-1')
  pool.markRejected('key-1', 'rate-limit')
  const next = await pool.resolveKey({ model: 'deepseek/deepseek-v4-pro', tried: ['key-1'] })
  assert.equal(next?.key, 'key-2')
})

// Walking the pool within one request (issue #51's follow-up)

test('a request can walk the whole pool through the tried set', async () => {
  // A rejection that marks nothing (no credits, a model outside the account's
  // plan) must still let the request reach the accounts behind it: without the
  // tried set the pool re-offers the same key and a four-account pool behaves
  // like a one-account pool.
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2), extraSlot(3)],
    keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2', COMMANDCODE_API_KEY_3: 'key-3' },
  })
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.equal((await pool.resolveKey({ tried: ['key-1'] }))?.key, 'key-2')
  assert.equal((await pool.resolveKey({ tried: ['key-1', 'key-2'] }))?.key, 'key-3')
  // Every account tried and none marked: the caller's own rejection is the
  // honest answer, never a synthetic "all accounts exhausted".
  assert.equal(await pool.resolveKey({ tried: ['key-1', 'key-2', 'key-3'] }), undefined)
})

test('an all-tried, all-marked pool still names the earliest reset', async () => {
  const resetAt = Date.now() + 60_000
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    probes: {
      'key-1': { exceeded: true, resetAt },
      'key-2': { exceeded: true, resetAt: resetAt + 30_000 },
    },
  })
  // The provider's own reset makes the mark a self-expiring cooldown instead of
  // an open-ended "unknown".
  pool.markRejected('key-1', 'rate-limit', resetAt)
  pool.markRejected('key-2', 'rate-limit', resetAt + 30_000)
  const error = await pool.resolveKey({ tried: ['key-1', 'key-2'] }).then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as LlmError,
  )
  assert.equal(error.code, 'RATE_LIMIT')
  assert.match(error.message, /earliest window resets/)
  const wait = error.failure.providerRetryAfterMs ?? 0
  assert.ok(wait > 0 && wait <= 60_000, `expected a wait until the reset, got ${wait}`)
})

test('a tried account that is merely unmarked keeps the caller’s own rejection', async () => {
  // The pool's diagnosis must not speak for a rejection it did not make. An
  // `unavailable` rejection (no credits, a model outside this account's plan)
  // marks nothing, so its account is still USABLE — and when that was the only
  // account the request could reach, "every configured account was rejected with
  // 401" is a lie. Same rule as the no-account-left branch: return undefined.
  const { pool } = makePool({ ...TWO_ACCOUNTS })
  pool.markRejected('key-2', 'invalid-credential')
  assert.equal(await pool.resolveKey({ tried: ['key-1'] }), undefined)
})

test('an exhausted remainder does not turn a tried-unmarked account into a rate limit', async () => {
  // The same rule with the other mark: key-2 sits in a cooldown while key-1 —
  // the account the request already used and got a plan rejection from — is
  // fine. Synthesizing RATE_LIMIT would hand dsh-llm-retry the reset of an
  // account the request will not use, turning a PERMANENT failure into a wait
  // of up to the policy's 15-minute ceiling.
  const { pool } = makePool({
    ...TWO_ACCOUNTS,
    probes: { 'key-2': { exceeded: true, resetAt: Date.now() + 900_000 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  assert.equal(await pool.resolveKey({ tried: ['key-1'] }), undefined)
})

test('a diagnosis that loses its second resolution still describes the pool', async () => {
  // resolvedAccounts() runs the host's async seams twice per resolution, so the
  // second pass can come back empty (a transient credential-store miss). The
  // diagnosis must still name the accounts the pool HAS.
  let resolutions = 0
  const pool = new CommandCodeAccountPool({
    slots: () => [defaultSlot()],
    resolveRef: async () => (++resolutions === 1 ? 'key-1' : undefined),
    authFileKey: () => undefined,
    probeWindow: async () => ({ exceeded: true, resetAt: Date.now() + 600_000 }),
  })
  pool.markRejected('key-1', 'rate-limit')
  const error = await pool.resolveKey().then(
    () => assert.fail('expected resolveKey to throw'),
    (caught: unknown) => caught as LlmError,
  )
  assert.equal(error.code, 'RATE_LIMIT')
  assert.match(error.message, /all 1 Command Code account/)
  assert.doesNotMatch(error.message, /\(0\)/)
})

test('a rate-limit mark carrying an already-passed reset stays probe-eligible', async () => {
  // A stale `reset` (or none) must not become a never-expiring cooldown: it
  // stays an `unknown` mark, which is what the revival probe exists to re-check.
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'rate-limit', Date.now() - 1000)
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  assert.deepEqual(probeCalls, ['key-2'])
})

test('a probe that publishes no reset time leaves the mark probe-eligible', async () => {
  // `cooldown` with `until: 0` reads as "never usable again" to `accountUsable`,
  // which would take the account out of service for the whole process.
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: true, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  // The pinned account is probed, still exceeded, and no reset is published.
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.deepEqual(probeCalls, ['key-2'])
  const marked = (await pool.resolvedAccounts()).find((account) => account.key === 'key-2')
  assert.equal(marked?.state?.kind, 'unknown', 'no never-expiring cooldown is stamped')
})

// Explicit-selection revival (issue #51)

test('a pinned account whose window cleared serves again right after the 429', async () => {
  // Issue #51: a 429 marks the key `unknown` and the only probe pass was the
  // all-marked one, which never runs while another account can serve — so one
  // 429 demoted the pin until a restart. Now the pinned account is probed before
  // the fallback takes over.
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'key-2')
  assert.equal(resolved?.slot.id, 'account-2')
  // The probe answered for good: the mark is gone, so the next resolution costs
  // no API call.
  assert.deepEqual(probeCalls, ['key-2'])
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  assert.deepEqual(probeCalls, ['key-2'])
})

test('a probe that confirms exhaustion stamps the reset, and the pin returns by the clock', async () => {
  const resetAt = Date.now() + 30
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: true, resetAt } },
  })
  pool.markRejected('key-2', 'rate-limit')
  // Genuinely exhausted: the fallback serves and the mark carries the provider's
  // own reset instead of staying unknown forever.
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  await new Promise((resolve) => setTimeout(resolve, 120))
  // Past the reset the cooldown expires on its own — no second probe.
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  assert.deepEqual(probeCalls, ['key-2'])
})

test('a failed probe keeps the pin marked and is retried at most once per interval', async () => {
  // A probe endpoint that is down must not turn every request into an extra
  // billing call: the attempt is throttled and the mark stands.
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': undefined },
  })
  pool.markRejected('key-2', 'rate-limit')
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.deepEqual(probeCalls, ['key-2'])
})

test('a revived pin does not buy an immediate second probe when it is rejected again', async () => {
  // The probe reads `windowLimits` while a spend cap or a model-level limit
  // arrives as a `RATE_LIMITED` rejection it cannot see, so "probe says open →
  // revive → 429 again" is a real loop. The throttle stamp therefore SURVIVES
  // the revival; a revival that was right costs nothing anyway (a serving
  // account is never probed at all).
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  assert.deepEqual(probeCalls, ['key-2'])

  pool.markRejected('key-2', 'rate-limit') // the provider rejects it again
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.deepEqual(probeCalls, ['key-2'], 'the interval still bounds the retry')
})

test('the probe interval lets the pin be re-probed once it has elapsed', async () => {
  // The other half of the throttle: without a real clock comparison a pinned
  // account could never come back and every test above would still be green.
  let clock = 1_000_000
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: true, resetAt: 0 } },
    now: () => clock,
  })
  pool.markRejected('key-2', 'rate-limit')
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.deepEqual(probeCalls, ['key-2'])

  clock += 60_000
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.deepEqual(probeCalls, ['key-2', 'key-2'], 'past the interval the pin is re-checked')
})

test('the just-rejected key is not re-probed within the same request rotation', async () => {
  // The rotation hook resolves with `tried` — every key this request already
  // burned, the just-rejected one included; probing one costs a request for
  // nothing new.
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  assert.equal((await pool.resolveKey({ tried: ['key-2'] }))?.key, 'key-1')
  assert.deepEqual(probeCalls, [])
})

test('a 401-marked pin is never probed: an invalid key stays invalid', async () => {
  // Only a rate-limit mark is re-checked; a 401 clears when the stored
  // credential changes, never by a window probe.
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'invalid-credential')
  assert.equal((await pool.resolveKey())?.key, 'key-1')
  assert.deepEqual(probeCalls, [])
})

test('a usable explicit account costs no probe at all', async () => {
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'account-2',
    probes: { 'key-2': { exceeded: false, resetAt: 0 } },
  })
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  assert.deepEqual(probeCalls, [])
})

test('an ordinary rotation mark is not probed while another account can serve', async () => {
  // Nothing was explicitly asked for: an un-pinned marked account still waits
  // for the all-marked pass, so the steady state costs zero extra API calls.
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    probes: { 'key-1': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-1', 'rate-limit')
  assert.equal((await pool.resolveKey())?.key, 'key-2')
  assert.deepEqual(probeCalls, [])
})

test('a model-routed account is revived the same way, ahead of the pin', async () => {
  // Routing outranks the manual pin and is also the explicit revival target, so
  // a rule's account comes back when its window clears even with a pin set.
  const model = 'deepseek/deepseek-v4-pro'
  const { pool, probeCalls } = makePool({
    ...TWO_ACCOUNTS,
    preferredId: 'default',
    rules: [{ models: [model], account: 'account-2' }],
    probes: { 'key-2': { exceeded: false, resetAt: 0 } },
  })
  pool.markRejected('key-2', 'rate-limit')
  const routed = await pool.resolveKey({ model })
  assert.equal(routed?.slot.id, 'account-2')
  assert.equal(routed?.key, 'key-2')
  assert.deepEqual(probeCalls, ['key-2'])
})

// Credential normalization (marks must land on the key the adapter reports)

test('a key with surrounding whitespace is normalized before it is handed out', async () => {
  // The adapter sends every key through the harness's `assertUsableApiKey()`,
  // which trims it, and reports that trimmed form back as the rejected key —
  // handing out the raw value would file every mark under a string no later
  // lookup can find.
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: { COMMANDCODE_API_KEY: '  key-1\n', COMMANDCODE_API_KEY_2: 'key-2' },
  })
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'key-1')

  pool.markRejected('key-1', 'rate-limit')
  const next = await pool.resolveKey({ tried: ['key-1'] })
  assert.equal(next?.key, 'key-2', 'the marked account is skipped')
})

test('a whitespace-padded credential still shares one mark across slots', async () => {
  // Two slots resolving to the same credential (modulo whitespace) share one
  // rotation state, exactly as two identical strings do.
  const { pool, probeCalls } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-1 ' },
    probes: { 'key-1': { exceeded: true, resetAt: Date.now() + 60_000 } },
  })
  const accounts = await pool.resolvedAccounts()
  assert.equal(accounts.length, 1, 'deduplicated by the normalized key')
  assert.equal(accounts[0]?.key, 'key-1')

  pool.markRejected('key-1', 'rate-limit')
  await assert.rejects(
    () => pool.resolveKey(),
    (error: unknown) => error instanceof LlmError && error.code === 'RATE_LIMIT',
  )
  // The probe pass saw the normalized key, not the padded source value.
  assert.deepEqual(probeCalls, ['key-1'])
})

test('a credential that is blank after trimming counts as missing', async () => {
  const { pool } = makePool({ keys: { COMMANDCODE_API_KEY: '   \n' } })
  assert.deepEqual(await pool.resolvedAccounts(), [])
  assert.equal(await pool.resolveKey(), undefined)
})

test('a padded auth-file key is normalized too', async () => {
  const { pool } = makePool({ authFile: ' file-key\n' })
  const resolved = await pool.resolveKey()
  assert.equal(resolved?.key, 'file-key')
})

// ---------------------------------------------------------------------------
// Model-scoped unavailability (issue #51's remaining half)
//
// 现场实测（2026-10-21）：账户余额 $0.0874、两个窗口都正常时，所有付费模型
// 返回 400 BAD_REQUEST / "insufficient credits"，免费模型仍 200。该拒绝被
// classifyAccountRejection 归为 `unavailable`，而 host 有意不为它落永久标记
// （余额为空的账号仍要能跑免费模型），于是每一次新请求都会重新选中这个账号、
// 再吃一次 400；多账号池里最终会把「另一个账号的余额不足」当成用户看到的
// 失败原因，正对应反馈者的「选了还有额度的账号却被切到没余额账号」。
//
// 期望行为：`unavailable` 按「密钥 + 模型」记一条带时限的软标记，只影响
// 选择顺序（降级而非禁用）——同一模型的后续请求先跳过它，其它模型与免费
// 模型不受影响，且当它是唯一候选时仍然交出去。
// ---------------------------------------------------------------------------

test('an unavailable rejection is remembered per model: the next request skips that account', async () => {
  const { pool, probeCalls } = makePool({ ...TWO_ACCOUNTS })
  const model = 'claude-opus-5'
  assert.equal((await pool.resolveKey({ model }))?.key, 'key-1', '第一次请求取第一个账号')
  pool.markModelUnavailable('key-1', model)
  assert.equal((await pool.resolveKey({ model }))?.key, 'key-2', '同一模型的下一次请求不再重撞余额不足的账号')
  assert.deepEqual(probeCalls, [], '软标记不应触发额度探测')
})

test('the model-scoped mark leaves other models alone', async () => {
  const { pool } = makePool({ ...TWO_ACCOUNTS })
  pool.markModelUnavailable('key-1', 'claude-opus-5')
  // 余额为空的账号仍能服务免费模型 —— 这是 host 不为 unavailable 落永久
  // 标记的理由，软标记必须保留它。
  assert.equal((await pool.resolveKey({ model: 'stealth/glyph-cluster:free' }))?.key, 'key-1')
  assert.equal((await pool.resolveKey({ model: 'claude-opus-5' }))?.key, 'key-2')
})

test('a model-scoped mark on the only account still serves it instead of claiming exhaustion', async () => {
  const { pool } = makePool({ slots: [defaultSlot()], keys: { COMMANDCODE_API_KEY: 'key-1' } })
  pool.markModelUnavailable('key-1', 'claude-opus-5')
  // 降级而非禁用：没有别的账号时，它仍是唯一诚实的答案，不能变成
  // 「所有账号都不可用」的诊断或抛错。
  assert.equal((await pool.resolveKey({ model: 'claude-opus-5' }))?.key, 'key-1')
})

test('a model-scoped mark is a preference, not a ban', async () => {
  const { pool } = makePool({ ...TWO_ACCOUNTS })
  pool.markRejected('key-2', 'invalid-credential')
  pool.markModelUnavailable('key-1', 'claude-opus-5')
  // key-1 被软标记、key-2 被 401 禁用 —— 仍然交回 key-1，而不是报全池不可用。
  assert.equal((await pool.resolveKey({ model: 'claude-opus-5' }))?.key, 'key-1')
})

test('the model-scoped mark expires by the clock', async () => {
  let now = 1_000_000
  const { pool } = makePool({ ...TWO_ACCOUNTS, now: () => now })
  const model = 'claude-opus-5'
  pool.markModelUnavailable('key-1', model)
  assert.equal((await pool.resolveKey({ model }))?.key, 'key-2')
  // 假定 TTL 为 5 分钟：6 分钟后首选顺序恢复。
  now += 6 * 60_000
  assert.equal((await pool.resolveKey({ model }))?.key, 'key-1')
})

test('等待首选账户探测期间禁用候补，展示和请求都重选下一位', async () => {
  for (const display of [false, true]) {
    let start!: () => void, finish!: () => void
    const entered = new Promise<void>(resolve => { start = resolve })
    const waiting = new Promise<void>(resolve => { finish = resolve })
    const pool = new CommandCodeAccountPool({
      slots: () => [defaultSlot(), extraSlot(2), extraSlot(3)], preferredId: () => 'default',
      resolveRef: async ref => ref, authFileKey: () => undefined,
      probeWindow: async () => { start(); await waiting; return { exceeded: true, resetAt: 0 } },
    })
    pool.markRejected(defaultSlot().ref!, 'throttled')
    const pending = display ? pool.activeAccount() : pool.resolveKey()
    await entered
    pool.markRejected(extraSlot(2).ref!, 'invalid-credential')
    finish()
    assert.equal((await pending)?.slot.id, 'account-3')
  }
})

test('不同预算的在途查询各自返回，但旧组织不能覆盖新组织', async () => {
  let complete!: (value: Response) => void
  const first = new Promise<Response>(resolve => { complete = resolve })
  let calls = 0
  const http = new AccountHttp(async () => ++calls === 1 ? first : Response.json({ org: 'new' }))
  const read = (budget: number) => http.get('test', 'https://test.invalid/whoami', {}, budget)
  const old = read(3000)
  assert.equal((await read(1000)).record?.org, 'new')
  complete(Response.json({ org: 'old' }))
  assert.equal((await old).record?.org, 'old')
  assert.equal((await read(3000)).record?.org, 'new')
  assert.equal(calls, 2)
})

test('冷却和禁用在大量网关切换后仍有效，空闲网关不占用健康表', async () => {
  let now = Date.now()
  const { pool } = makePool({ keys: { COMMANDCODE_API_KEY: 'test-account' }, now: () => now })
  const scope = (id: number) => pool.scope({
    apiBase: 'https://test.invalid/path/' + id, slots: [defaultSlot()], modelAccountRules: [],
    probeWindow: async () => undefined,
  })
  const prior = scope(1)
  const stale = scope(2)
  prior.markRejected('test-account', 'invalid-credential')
  scope(3).markRejected('test-account', 'rate-limit', Date.now() + 60_000)
  for (let i = 4; i < 504; i++) assert.ok(await scope(i).resolveKey())
  scope(2).markRejected('test-account', 'invalid-credential')
  // 永久标记与大量已过期的模型偏好交错，轮查不能每次遇到永久项就漏收一个。
  for (let i = 4; i < 1004; i++) {
    scope(i).markModelUnavailable('test-account', 'example')
    now += 360_000
  }
  await assert.rejects(scope(1).resolveKey(), { code: 'INVALID_CREDENTIAL' })
  await assert.rejects(stale.resolveKey(), { code: 'INVALID_CREDENTIAL' })
  await assert.rejects(scope(3).resolveKey(), { code: 'RATE_LIMIT' })
  assert.ok(pool['scopedStates'].size <= 128)
})

test('在途报告不得缩短更新的周限额冷却，已知期限不能被同一窗口的短值覆盖', async () => {
  const { pool } = makePool({ keys: { COMMANDCODE_API_KEY: 'synthetic' } })
  const before = (await pool.describeAccounts())[0]!
  const reset = Date.now() + 3_600_000
  pool.markRejected(before.key, 'rate-limit', reset)
  const short = { exceeded: true, resetAt: reset - 3_480_000 }
  pool.noteWindowReport(before.key, short, before)
  assert.equal((await pool.activeAccount()), undefined)
  assert.equal((await pool.describeAccounts())[0]?.state?.until, reset)
  pool.noteWindowReport(before.key, short)
  assert.equal((await pool.describeAccounts())[0]?.state?.until, reset)
  pool.noteWindowReport(before.key, { exceeded: true, resetAt: reset + 1000 }, before)
  assert.equal((await pool.describeAccounts())[0]?.state?.until, reset)
})

test('已过期的冷却标记不能挡住后续无 resetAt 的超限报告与探测', async () => {
  let now = Date.now()
  const { pool } = makePool({
    slots: [defaultSlot(), extraSlot(2)],
    keys: { COMMANDCODE_API_KEY: 'key-1', COMMANDCODE_API_KEY_2: 'key-2' },
    now: () => now,
  })
  pool.noteWindowReport('key-1', { exceeded: true, resetAt: now - 10_000 })
  assert.equal((await pool.resolveKey())?.key, 'key-1', '已过期的冷却应恢复可用')
  pool.noteWindowReport('key-1', { exceeded: true, resetAt: 0 })
  const marked = (await pool.describeAccounts()).find(account => account.key === 'key-1')
  assert.equal(marked?.state?.kind, 'unknown')
  assert.equal((await pool.resolveKey())?.key, 'key-2', '无 resetAt 的超限报告应把账号移出可用池')
})
