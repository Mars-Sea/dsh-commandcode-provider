import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import { checkSessionLog } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createCostProjection, createTurnCostProjection, installCostProjection } from '../src/cost-projection.ts'
import { modelPriceTable } from '../src/model-prices.ts'
import { COST_TOKEN_KEYS, costGroupKey, pricingKey, zeroCostTokens } from '../src/cost-facts.ts'
import { buildSessionCostView } from '../src/client/session-cost.ts'
import type { CommandCodePriceTable } from '../src/usage-wire.ts'

const table: CommandCodePriceTable = { peakHours: [[1, 4]], models: [
  { id: 'expensive', slug: 'expensive', inputCost: 10, outputCost: 50, cacheReadCost: 1 },
  { id: 'cheap', slug: 'cheap', inputCost: .2, outputCost: 1, cacheReadCost: .02 },
  { id: 'free', slug: 'free', inputCost: 0, outputCost: 0, cacheReadCost: 0, free: true },
  { id: 'hourly', slug: 'hourly', inputCost: .15, outputCost: .6, cacheReadCost: .003, peak: { inputCost: .3, outputCost: 1.2, cacheReadCost: .006 } },
] }
const off = Date.parse('2026-09-14T00:30Z'), peak = Date.parse('2026-09-14T01:30Z')

test('group classification follows price rows changed in place', () => {
  const prices: CommandCodePriceTable = { models: [], peakHours: [] }
  const group = { provider: 'commandcode', model: 'model', at: off, contextTokens: 1, tokens: zeroCostTokens() }
  const unpriced = costGroupKey(group, prices)
  prices.models.push({ id: 'model', slug: 'model', inputCost: 1, outputCost: 2, cacheReadCost: 0 })
  const priced = costGroupKey(group, prices)
  assert.notEqual(priced, unpriced)
  prices.models[0] = { id: 'other', slug: 'other', inputCost: 1, outputCost: 2, cacheReadCost: 0 }
  assert.equal(costGroupKey(group, prices), unpriced)
})

function harness(prices = table) {
  const unit = createCostProjection(prices)
  let state = unit.init()
  const send = (type: string, data: unknown, time = off) => { state = unit.apply(state, { type, data, time }) }
  const start = (model: string, turn = 1, at = off, provider = 'commandcode') => {
    send('step/start', { turn, step: 1 }, at)
    send('request/header', { header: { config: { provider, model } } }, at)
  }
  const usage = (inputTokens: number, turn = 1, extra = {}) => send('assistant/message', { turn, step: 1, usage: { inputTokens, outputTokens: 0, ...extra } })
  /** 压缩器自己发的一次摘要调用：没有 turn/step，用量只落在这个事件上。 */
  const summary = (model: string, summaryUsage: { inputTokens: number; outputTokens?: number }, at = off, provider = 'commandcode') =>
    send('compaction/summary', { provider, model, usage: { outputTokens: 0, ...summaryUsage } }, at)
  const view = (now = off) => {
    const facts = unit.wire.view(state), totals = zeroCostTokens()
    for (const g of facts.groups) for (const k of COST_TOKEN_KEYS) totals[k] += g.tokens[k]
    // 宿主的 `tokenUsage` 只统计 `assistant/*` 结算，摘要调用不在其内；这里按同样的
    // 口径剔除，复现真实的两投影对账，而不是让测试绕开它。
    for (const k of COST_TOKEN_KEYS) totals[k] -= facts.summaryTokens[k]
    return buildSessionCostView({ usage: totals, facts, table: prices, selection: undefined, now })
  }
  return { unit, send, start, usage, summary, view, state: () => state }
}

test('会话计费和模型分析都回看本次请求内最后一条有效用量', async () => {
  const { foldRequests } = await import('../src/analytics.ts')
  for (const inputs of [[18, 42, -1], [-1]]) {
    const h = harness()
    const events = [
      { type: 'step/start', data: { turn: 1, step: 1 } },
      { type: 'request/header', data: { header: { config: { provider: 'commandcode', model: 'cheap' } } } },
      { type: 'assistant/message', data: { turn: 1, step: 1, stream: inputs.map(inputTokens => ({
        type: 'chunk', chunk: { type: 'usage', usage: { inputTokens, outputTokens: 0 } },
      })) } },
    ].map((event, seq) => ({ ...event, time: off, seq }))
    for (const e of events) h.send(e.type, e.data)
    const expected = inputs.length === 1 ? undefined : 42
    assert.equal(foldRequests('test', { events, inheritedEventCount: 0 })[0]?.tokens?.uncachedInputTokens, expected)
    assert.equal(h.unit.wire.view(h.state()).groups[0]?.tokens.uncachedInputTokens, expected)
  }
})

test('a compaction summary is priced and kept out of the harness usage reconciliation', () => {
  const h = harness()
  h.start('expensive'); h.usage(1_000_000)
  h.summary('expensive', { inputTokens: 500_000 })
  const facts = h.unit.wire.view(h.state())
  assert.equal(facts.summaryTokens.uncachedInputTokens, 500_000, '摘要用量单独记账，供读数端对账时扣除')
  // 宿主合计不含摘要，扣除后仍与投影相等 —— 否则读数会整块消失。
  assert.ok(Math.abs(h.view()!.total - 15) < 1e-10, '摘要的 50 万输入 token 也按同一费率计价')
})

test('a summary from another provider is never priced as Command Code', () => {
  const h = harness()
  h.start('expensive'); h.usage(1_000_000)
  h.summary('expensive', { inputTokens: 1_000_000 }, off, 'other')
  assert.ok(Math.abs(h.view()!.total - 10) < 1e-10, '别的路由写的摘要不进 Command Code 小计')
})

test('a summary that reports no usage leaves the fold untouched', () => {
  const h = harness()
  h.start('expensive'); h.usage(1_000_000)
  h.send('compaction/summary', { provider: 'commandcode', model: 'expensive' })
  assert.deepEqual(h.unit.wire.view(h.state()).summaryTokens, zeroCostTokens(), '没有 usage 就不编造用量')
  assert.ok(Math.abs(h.view()!.total - 10) < 1e-10)
})

test('state persisted before summaryTokens existed still parses', () => {
  const unit = createCostProjection(table)
  const legacy = {
    selection: null, at: null, last: null,
    facts: {
      pricingKey: pricingKey(table),
      groups: [{ provider: 'commandcode', model: 'expensive', at: off, contextTokens: 1, tokens: { ...zeroCostTokens(), uncachedInputTokens: 1 } }],
    },
  }
  const state = unit.stateSchema.parse(legacy)
  assert.deepEqual(state.facts.summaryTokens, zeroCostTokens(), '旧状态补零而不是被拒绝')
  assert.equal(state.facts.groups.length, 1)
})

test('model switches and free models retain the costs of earlier requests', () => {
  const h = harness()
  h.start('expensive'); h.usage(1_000_000)
  h.start('cheap', 2); h.usage(1_000, 2)
  assert.ok(Math.abs(h.view()!.total - 10.0002) < 1e-10)
  h.start('free', 3); h.usage(1_000_000, 3)
  assert.equal(h.view()!.free, false)
  assert.ok(Math.abs(h.view()!.total - 10.0002) < 1e-10)
})

test('request-time rates survive reopening a session in another pricing window', () => {
  const h = harness()
  h.start('hourly'); h.usage(1_000_000)
  assert.equal(h.view(off)!.total, .15)
  assert.equal(h.view(peak)!.total, .15)
  h.start('hourly', 2, peak); h.usage(1_000_000, 2)
  assert.ok(Math.abs(h.view(off)!.total - .45) < 1e-10)
})

test('other providers and unknown models are excluded and explicitly mark a subtotal', () => {
  const h = harness()
  h.start('expensive', 1, off, 'other'); h.usage(1_000_000)
  assert.equal(h.view(), undefined)
  h.start('cheap', 2); h.usage(1_000_000, 2)
  h.start('unknown', 3); h.usage(1_000_000, 3)
  assert.equal(h.view()!.total, .2)
  assert.match(h.view()!.value, /^≥/)
  assert.match(h.view()!.title, /subtotal/)
})

test('v1 usage samples replace within an attempt; retries add instead of double counting', () => {
  const h = harness()
  h.start('cheap')
  h.send('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 100, outputTokens: 0 } } })
  h.usage(200)
  assert.equal(h.state().facts.groups[0]!.tokens.uncachedInputTokens, 200)
  const before = h.state(); h.usage(200); assert.equal(h.state(), before)
  h.send('llm/retry-started', { turn: 1, step: 1 }, peak)
  h.usage(300)
  assert.equal(h.state().facts.groups[0]!.tokens.uncachedInputTokens, 500)
})

test('v2 successful and failed settlements use the last compact-stream usage sample', () => {
  const h = harness(); h.start('cheap')
  h.send('assistant/attempt', { turn: 1, step: 1, stream: [
    { type: 'chunk', time: off, chunk: { type: 'usage', usage: { inputTokens: 100, outputTokens: 0 } } },
    { type: 'chunk', time: off, chunk: { type: 'usage', usage: { inputTokens: 200, outputTokens: 0 } } },
  ] })
  h.send('llm/retry-started', { turn: 1, step: 1 })
  h.send('assistant/message', { turn: 1, step: 1, stream: [{ type: 'chunk', time: off, chunk: { type: 'usage', usage: { inputTokens: 300, outputTokens: 0 } } }] })
  assert.equal(h.state().facts.groups[0]!.tokens.uncachedInputTokens, 500)
})

test('context bands use all request input buckets, inclusive boundaries, and never session totals', () => {
  const prices = modelPriceTable()
  for (const [tokens, rate] of [[272000, .2], [272001, .4]] as const) {
    const h = harness(prices); h.start('gpt-5.6-luna'); h.usage(tokens)
    assert.ok(Math.abs(h.view()!.total - tokens * rate / 1e6) < 1e-10)
  }
  const h = harness(prices)
  h.start('gpt-5.6-luna'); h.usage(200000)
  h.start('gpt-5.6-luna', 2); h.usage(200000, 2)
  assert.equal(h.view()!.total, .08)
  assert.equal(h.state().facts.groups.length, 1, 'equal rates aggregate rather than sending every request')
  h.start('gpt-5.6-luna', 3); h.usage(1, 3, { cacheReadTokens: 272000 })
  assert.ok(Math.abs(h.view()!.total - (.08 + .4 / 1e6 + 272000 * .04 / 1e6)) < 1e-10)
})

test('a revised same-attempt sample crossing a tier subtracts the old rate group', () => {
  const h = harness(modelPriceTable()); h.start('gpt-5.6-luna'); h.usage(272000); h.usage(272001)
  assert.equal(h.state().facts.groups.length, 1)
  assert.ok(Math.abs(h.view()!.total - 272001 * .4 / 1e6) < 1e-10)
})

function turnHarness() {
  const unit = createTurnCostProjection(table)
  let state = unit.init()
  const send = (type: string, data: unknown, time = off) => { state = unit.apply(state, { type, data, time }) }
  const start = (turn: number, model = 'hourly', at = off, provider = 'commandcode') => {
    send('step/start', { turn, step: 1 }, at)
    send('request/header', { header: { config: { provider, model } } }, at)
  }
  const usage = (turn: number, inputTokens: number, cacheReadTokens = 0, extra = {}) => send('assistant/message', {
    turn, step: 1, usage: { inputTokens, outputTokens: 0, cacheReadTokens, ...extra },
  })
  const end = (turn: number) => send('turn/end', { turn, reason: { kind: 'completed' } })
  return { unit, send, start, usage, end, estimates: () => unit.wire.view(state), state: () => state }
}

test('turn estimates keep equal-rate rounds distinct and publish only on turn/end', () => {
  const h = turnHarness()
  h.start(1); h.usage(1, 1_000_000)
  assert.deepEqual(h.estimates(), {})
  h.end(1)
  assert.deepEqual(h.estimates(), { 1: .15 })
  const first = h.estimates()
  h.start(2); h.usage(2, 0, 1_000_000)
  assert.equal(h.estimates(), first, 'a live turn does not republish costs for the previous turns')
  h.end(2)
  assert.deepEqual(h.estimates(), { 1: .15, 2: .003 })
  assert.deepEqual(first, { 1: .15 })
})

test('a turn replaces revised samples, adds retries at their own rate and excludes compaction', () => {
  const h = turnHarness()
  h.start(1)
  h.send('assistant/chunk', { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 500_000, outputTokens: 0 } } })
  h.usage(1, 1_000_000); h.usage(1, 1_000_000)
  h.send('llm/retry-started', { turn: 1, step: 1 }, peak)
  h.send('assistant/attempt', { turn: 1, step: 1, stream: [{ type: 'chunk', time: peak, chunk: { type: 'usage', usage: { inputTokens: 1_000_000, outputTokens: 0 } } }] })
  h.send('compaction/summary', { provider: 'commandcode', model: 'hourly', usage: { inputTokens: 1_000_000, outputTokens: 0 } }, peak)
  h.end(1)
  assert.ok(Math.abs(h.estimates()[1]! - .45) < 1e-10)
  assert.deepEqual(h.unit.stateSchema.parse(JSON.parse(JSON.stringify(h.state()))), h.state())
})

test('a turn with missing rates is hidden and a revised unpriced sample can become priced', () => {
  const h = turnHarness()
  h.start(1, 'missing'); h.usage(1, 1_000); h.end(1)
  h.start(2, 'hourly', off, 'other'); h.usage(2, 1_000); h.end(2)
  h.start(3); h.usage(3, 0, 0, { cacheWriteTokens: 1 }); h.end(3)
  h.start(4, 'free'); h.usage(4, 1_000); h.end(4)
  h.start(5); h.usage(5, 0, 0, { cacheWriteTokens: 1 }); h.usage(5, 1_000_000); h.end(5)
  h.start(6); h.usage(6, 0); h.end(6)
  assert.deepEqual(h.estimates(), { 4: 0, 5: .15 })
})

test('old Hosts and mismatched projection cuts do not produce invented costs', () => {
  assert.equal(buildSessionCostView({ usage: { uncachedInputTokens: 10 }, table, selection: { lastUsed: { provider: 'commandcode', model: 'cheap' }, next: null }, now: off }), undefined)
  const h = harness(); h.start('cheap'); h.usage(100)
  assert.equal(buildSessionCostView({ usage: { uncachedInputTokens: 101 }, facts: h.state().facts, table, selection: undefined, now: off }), undefined)
  assert.equal(buildSessionCostView({ usage: { uncachedInputTokens: 100 }, facts: h.state().facts, table: { ...table, peakHours: [] }, selection: undefined, now: off }), undefined)
})
/**
 * The sessionData provider the projection test mounts: it only ever creates a
 * fresh Session from a synthetic log, never opens stored data.
 *
 * dsh 0.3 makes ArraySessionData take the service that created it as a second
 * argument (state reads go through it), while older engines take the log alone.
 * ArraySessionData declares no constructor of its own, so its length is 0 — the
 * inherited arity is the only way to tell the two shapes apart.
 */
function memorySessionData() {
  const bindsService = Object.getPrototypeOf(ArraySessionData.prototype).constructor.length >= 2
  return class extends SessionDataService {
    protected async createData(header: any, options: any) {
      const log = checkSessionLog('cost-facts' as never, header, options.seed, options.inheritedEventCount, 'snapshot')
      return bindsService ? new ArraySessionData(log, this as never) : new ArraySessionData(log as never, this as never)
    }
    async open(): Promise<any> { throw new Error('the projection test only creates sessions') }
  }
}


test('real registry replays history, checkpoints/forks and removes the optional projection', async () => {
  const ctx = new Context()
  const store = await ctx.plugin(SessionStore)
  // dsh 0.3 turned `dsh-session` into a library: the Session the store owns is now
  // built from `ctx.sessionData` data (`prepare` + `enter` + `announce`) instead of
  // from a Store-side id. memorySessionData() mounts that data provider.
  const data = await ctx.plugin(memorySessionData())
  const projections = await ctx.plugin(SessionProjectionRegistry)
  const fiber = await ctx.plugin({ apply: installCostProjection })
  await new Promise(resolve => setTimeout(resolve, 0))
  const unit = createCostProjection()
  const registry = ctx.sessionProjections
  // Replaying the persisted log is what the projection folds; no browser or
  // session-memory accumulator stands in for the recorded usage.
  const events = [
    { type: 'step/start', time: off, seq: 0, data: { turn: 1, step: 1 } },
    { type: 'request/header', time: off, seq: 1, data: { reason: 'initial', header: { config: { provider: 'commandcode', model: 'gpt-5.6-luna' } } } },
    {
      type: 'assistant/message',
      time: off,
      seq: 2,
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        stream: [],
        usage: { inputTokens: 100, outputTokens: 0 },
        message: {
          id: 'm1',
          role: 'assistant',
          source: { kind: 'model', provider: 'commandcode', model: 'gpt-5.6-luna' },
          content: [{ type: 'text', text: 'ok' }],
        },
      },
    },
    { type: 'turn/end', time: off, seq: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const log = checkSessionLog('cost-facts' as never, undefined, events as never, 0 as never, 'snapshot')
  const session = ctx.sessions.prepare(new ArraySessionData(log as never, ctx.sessionData as never), { mode: 'create' })
  const detach = ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  const values = registry.getProjections(session).values as Record<string, unknown>
  assert.ok(values.commandCodeCost)
  assert.deepEqual(values.commandCodeTurnCost, { 1: .00002 })
  assert.throws(() => unit.stateSchema.parse({ facts: { pricingKey: 1, groups: [{ tokens: { outputTokens: -1 } }] } }))
  await fiber.dispose()
  assert.equal((registry.snapshot(session).values as Record<string, unknown>).commandCodeCost, undefined)
  assert.equal((registry.snapshot(session).values as Record<string, unknown>).commandCodeTurnCost, undefined)
  detach()
  await projections.dispose()
  await data.dispose()
  await store.dispose()
})

test('free usage does not turn unpriced groups into a confident zero subtotal', () => {
  for (const [model, provider, extra] of [
    ['cheap', 'other', {}],
    ['unknown', 'commandcode', {}],
    ['cheap', 'commandcode', { cacheWriteTokens: 100 }],
  ] as const) {
    const h = harness(); h.start('free'); h.usage(100)
    assert.equal(h.view()!.value, 'Free')
    h.start(model, 2, off, provider); h.usage(model === 'cheap' && provider === 'commandcode' ? 0 : 100, 2, extra)
    assert.equal(h.view(), undefined, `${provider}/${model} cannot establish zero spending`)
    h.start('cheap', 3); h.usage(1000, 3)
    assert.ok(h.view()!.total > 0, 'a paid subtotal remains visible')
  }
})

test('历史用量算法变更让旧检查点失效，但会话仍携带实际价格版本', () => {
  const cost = createCostProjection(table)
  const turn = createTurnCostProjection(table)
  assert.notEqual(cost.stateVersion, pricingKey(table, 'commandCodeCost-v1'))
  assert.notEqual(turn.stateVersion, pricingKey(table, 'commandCodeTurnCost-v1'))
  assert.equal(cost.wire.view(cost.init()).pricingKey, pricingKey(table))
})
