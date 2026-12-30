/**
 * Vendored price-table tests (node:test, zero deps). Run with `npm test`.
 *
 * The JOIN with the catalog is what matters: a catalog model the table cannot
 * reach shows no cost at all, indistinguishable from "this model is free".
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { modelAllowanceFor, allowanceTierForWeight, modelPriceTable } from '../src/model-prices.ts'
import { KNOWN_PLANS, PEAK_HOUR_RANGES, dealLabel, isFreeModel } from '../src/capabilities.ts'

const table = modelPriceTable()
const byId = new Map(table.models.map((price) => [price.id, price]))

test('every catalog model is either priced or explicitly free', () => {
  const unreachable = Object.keys(KNOWN_PLANS).filter((id) => {
    if (isFreeModel(id) || id.endsWith(':free')) return false
    return byId.get(id) === undefined
  })
  // A new catalog model without a price row fails HERE rather than rendering no
  // cost: sync `MODEL_PRICE_ROWS` (see the dsh-commandcode-upstream skill) or
  // record the model below.
  assert.deepEqual(unreachable, [])
})

test('free catalog models carry zero rates and the free flag', () => {
  for (const id of Object.keys(KNOWN_PLANS)) {
    if (!isFreeModel(id) && !id.endsWith(':free')) continue
    const price = byId.get(id)
    assert.ok(price, `${id} should be served explicitly`)
    assert.equal(price.free, true)
    assert.equal(price.inputCost, 0)
    assert.equal(price.outputCost, 0)
    assert.equal(price.cacheReadCost, 0)
  }
})

test('a missing cache-write rate stays undefined rather than becoming zero', () => {
  // DeepSeek V4 Pro publishes no cache-write rate; a `0` here would render
  // cache-write tokens as free, which they are not.
  const pro = byId.get('deepseek/deepseek-v4-pro')
  assert.ok(pro)
  assert.equal(pro.cacheWriteCost, undefined)
  assert.equal(pro.inputCost, 0.66)
})

test('a published cache-write rate survives the table', () => {
  const sonnet = byId.get('claude-sonnet-4-6')
  assert.ok(sonnet, 'claude-sonnet-4-6 should be priced')
  assert.equal(sonnet.cacheWriteCost, 3.75)
  // 2026-10-09 官网将 Sonnet 5.5 缓存读取降至 $0.10/百万词元，其余费率不变。
  const sonnet55 = byId.get('claude-sonnet-5-5')
  assert.ok(sonnet55)
  assert.deepEqual(
    [sonnet55.inputCost, sonnet55.outputCost, sonnet55.cacheReadCost, sonnet55.cacheWriteCost],
    [2, 10, 0.1, 2.5],
  )
})

test('time-of-day models carry a peak override and flat models do not', () => {
  const pro = byId.get('deepseek/deepseek-v4-pro')
  assert.ok(pro?.peak, 'the hourly-priced model keeps its peak block')
  assert.equal(pro.peak.inputCost, 1.32)
  // The table stores only the override: the top-level rates ARE the off-peak
  // half `ratesAt()` prices with outside the windows.
  assert.equal(pro.inputCost, 0.66)

  // `deepseek-v4-flash-fast` is flat-priced and must stay out of the peak set.
  const fast = byId.get('deepseek/deepseek-v4-flash-fast')
  assert.ok(fast)
  assert.equal(fast.peak, undefined)
})

test('the peak windows travel with the table', () => {
  assert.deepEqual(
    table.peakHours,
    PEAK_HOUR_RANGES.map(([start, end]) => [start, end]),
  )
  assert.deepEqual(table.peakHours, [[1, 4], [6, 10]])
})

test('price rows no catalog model claims are still served, keyed by slug', () => {
  const slugs = new Set(table.models.map((price) => price.slug))
  // The page names models the catalog snapshot has not learned yet; serving
  // them by slug lets a session on such a model still price.
  assert.ok(slugs.size > 0)
  for (const price of table.models) {
    assert.equal(typeof price.slug, 'string')
    assert.notEqual(price.slug, '')
    assert.equal(typeof price.inputCost, 'number')
    assert.equal(typeof price.outputCost, 'number')
    assert.equal(typeof price.cacheReadCost, 'number')
  }
})

test('a vendor-prefixed catalog id resolves to the page\'s unprefixed slug', () => {
  // `Qwen/Qwen3.8-Max-0902` → the page's `qwen-3.8-max-0902`: the vendor
  // segment is dropped AND a hyphen is inserted, which is exactly the drift
  // `priceSlugCandidates()` exists to absorb.
  const qwen = byId.get('Qwen/Qwen3.8-Max-0902')
  assert.ok(qwen, 'the catalog id must be the lookup key a session reports')
  assert.equal(qwen.slug, 'qwen-3.8-max-0902')
  assert.equal(qwen.inputCost, 2)
})

test('a dated catalog id resolves to the page\'s undated slug', () => {
  const haiku = byId.get('claude-haiku-4-5-20251001')
  assert.ok(haiku, 'the dated catalog id should reach the undated price row')
  assert.equal(haiku.slug, 'claude-haiku-4-5')
  assert.equal(haiku.inputCost, 1)
})

test('a row with no deal serves its rates and never reverts', () => {
  // Grok 4.7's 40%-off launch promotion ran 2026-09-21 → 2026-09-27T23:59:59.999Z
  // and the pricing page has since dropped it (command-code@1.72.1): the model
  // now publishes at list price, so its row carries plain `rates` and NO
  // `listRates`. Every clock therefore reads the same figures.
  const before = modelPriceTable(Date.parse('2026-09-21T00:00:00Z')).models.find((m) => m.id === 'xai/grok-4.7')
  const after = modelPriceTable(Date.parse('2026-09-28T00:00:00Z')).models.find((m) => m.id === 'xai/grok-4.7')
  assert.ok(before && after)

  assert.deepEqual(
    [before.inputCost, before.outputCost, before.cacheReadCost],
    [2, 6, 0.5],
    'the promotional figures are gone from the page, so list is what is charged',
  )
  assert.deepEqual(
    [after.inputCost, after.outputCost, after.cacheReadCost],
    [2, 6, 0.5],
    'past the old expiry nothing changes — there is no listRates to fall back to',
  )
  // Context bands are flat too: the row used to switch 1.2/2.4 with the deal.
  assert.deepEqual(before.contextTiers?.map((t) => t.inputCost), [2, 4])
  assert.deepEqual(after.contextTiers?.map((t) => t.inputCost), [2, 4])
})

test('the badge and the price revert on the same instant', () => {
  // The picker hides a lapsed deal through `dealLabel()`; the composer prices
  // through this table. One clock, or a user sees "no discount" next to a
  // discounted number. The boundary is inclusive on the expiry side.
  //
  // Grok 4.7 used to be the row carrying a dated deal. Its promotion lapsed
  // (command-code@1.72.1), so this boundary pins the "already lapsed" path: the
  // row is inert on BOTH sides. The live dated deal added on 2026-10-20 (the
  // MiniMax M3.1 Flash free twin) is pinned by the next test.
  const boundary = Date.parse('2026-09-27T23:59:59.999Z')
  for (const at of [boundary - 1, boundary, boundary + 1]) {
    const price = modelPriceTable(at).models.find((m) => m.id === 'xai/grok-4.7')
    assert.ok(price)
    assert.equal(dealLabel('xai/grok-4.7', at) !== undefined, false, `badge at ${at}`)
    assert.equal(price.inputCost, 2, `rate at ${at}`)
  }
})

test('the retired MiniMax M3.1 Flash free twin no longer resolves at all', () => {
  // 2026-10-23 sync: its dated launch promo lapsed (`2026-10-22T10:45Z`), the
  // row went `hidden` in `?view=client`, and it left the default catalog view,
  // the pricing page and the models docs page. Both sources dropped it — the
  // badge map (`KNOWN_DEALS`) and the vendored price rows — so no clock can
  // resurrect a FREE badge or a zero price for it. The mechanism itself stays
  // covered by the lapsed-deal boundary test above.
  const id = 'minimax/minimax-m3.1-flash:free'
  for (const at of [
    Date.parse('2026-10-22T10:44:59.999Z'),
    Date.parse('2026-10-22T10:45:00Z'),
    Date.parse('2030-01-01T00:00:00Z'),
  ]) {
    assert.equal(dealLabel(id, at), undefined, `badge at ${at}`)
    assert.equal(modelPriceTable(at).models.find((m) => m.id === id), undefined, `row at ${at}`)
  }
  // The paid sibling is priced from the page and carries no deal.
  const paid = modelPriceTable(Date.parse('2030-01-01T00:00:00Z')).models.find(
    (m) => m.id === 'minimax/minimax-m3.1-flash',
  )
  assert.ok(paid)
  assert.deepEqual([paid.inputCost, paid.outputCost, paid.cacheReadCost], [0.15, 0.6, 0.015])
  assert.equal(dealLabel('minimax/minimax-m3.1-flash'), undefined)
})

test('a deal with no expiry never reverts', () => {
  // MiniMax M3 carries a 50% off percentage deal with no published end date.
  // Its `listRates` (0.6/2.4/0.12) are real data but must stay dormant: a
  // permanent deal never lapses, so the promotional rates are still the charged
  // ones. MiMo V2.5 was the second such row until the 2026-10-23 sync retired
  // it (MiMo V2.6 took over its promotional rate as the regular one).
  const far = Date.parse('2030-01-01T00:00:00Z')
  const promo = modelPriceTable(far).models.find((m) => m.id === 'MiniMaxAI/MiniMax-M3')
  assert.ok(promo)
  assert.deepEqual([promo.inputCost, promo.outputCost, promo.cacheReadCost], [0.3, 1.2, 0.06])
})

test('per-model allowances resolve by the same slug rules as prices', () => {
  // MiniMax M3 is the row the pricing page documents in prose — "The deal is
  // baked into MiniMax M3's boosted per-model allowance: $47 of monthly usage on
  // GOAT, $57 on Pro" — so the snapshot and the page check each other.
  assert.deepEqual(modelAllowanceFor('MiniMaxAI/MiniMax-M3'), { go: 8, goat: 47, pro: 57 })
  // Vendor-prefixed catalog id → the page's unprefixed slug.
  assert.deepEqual(modelAllowanceFor('xai/grok-4.7'), { go: 6, goat: 20, pro: 30 })
  assert.deepEqual(modelAllowanceFor('claude-sonnet-5-5'), { go: 6, goat: 10, pro: 20 })
  // 2026-10-09 定价页与 GOAT/Pro 套餐页一致；额度按目录 ID 提供给设置页。
  assert.deepEqual(modelAllowanceFor('claude-haiku-5-5'), { go: 6, goat: 20, pro: 30 })
  assert.deepEqual(modelAllowanceFor('moonshotai/Kimi-K3'), { go: 8, goat: 20, pro: 30 })
  // Unknown ids answer undefined rather than a neighbouring model's figure.
  assert.equal(modelAllowanceFor('a-model-from-the-future'), undefined)
  assert.equal(modelAllowanceFor(''), undefined)
})

test('2026-12-21 sync: Gemini Helium carries the official rates and allowance', () => {
  const price = byId.get('google/gemini-helium')
  assert.ok(price)
  assert.deepEqual(
    [price.inputCost, price.outputCost, price.cacheReadCost, price.cacheWriteCost],
    [1.5, 7.5, 0.075, undefined],
  )
  assert.deepEqual(modelAllowanceFor('google/gemini-helium'), { go: 6, goat: 15, pro: 25 })
})

test('2026-12-22 sync: new Claude/SubQ rows, Ergo cache-write, and the merged DeepSeek slug', () => {
  for (const [id, rates, allowance] of [
    ['claude-opus-5-6', [4, 20, 0.2, 5], { go: 6, goat: 20, pro: 20 }],
    ['claude-sonnet-5-6', [2, 10, 0.1, 2.5], { go: 6, goat: 10, pro: 20 }],
    ['subquadratic/subq-savant-1.5', [0.1, 0.5, 0.01, undefined], { go: 6, goat: 30, pro: 40 }],
  ] as const) {
    const price = byId.get(id)
    assert.ok(price, `${id} should be priced`)
    assert.deepEqual(
      [price.inputCost, price.outputCost, price.cacheReadCost, price.cacheWriteCost],
      rates,
    )
    assert.deepEqual(modelAllowanceFor(id), allowance)
  }
  // Ergo 1.0 gained a published cache-write rate; the other buckets stay put.
  const ergo = byId.get('amazon/ergo-1.0')
  assert.ok(ergo)
  assert.deepEqual([ergo.inputCost, ergo.outputCost, ergo.cacheReadCost, ergo.cacheWriteCost], [1, 3, 0.03, 1.25])
  // The pricing page now prints "DeepSeek V4.1 Flash 1214 (latest)" under its
  // canonical slug; the separate ...-1214 row is gone. The catalog id still
  // resolves through the canonical slug, with unchanged rates and allowance.
  const flash = byId.get('deepseek/deepseek-v4.1-flash')
  assert.ok(flash)
  assert.equal(flash.slug, 'deepseek-v4.1-flash')
  assert.deepEqual([flash.inputCost, flash.outputCost, flash.cacheReadCost], [0.15, 0.6, 0.003])
  assert.deepEqual(flash.peak, { inputCost: 0.3, outputCost: 1.2, cacheReadCost: 0.006 })
  assert.deepEqual(modelAllowanceFor('deepseek/deepseek-v4.1-flash'), { go: 10, goat: 100, pro: 110 })
  assert.equal(byId.get('deepseek-v4.1-flash-1214'), undefined)
})

test('2026-12-24 sync: Tencent Hy4.1 Flash and the docs-only SubQ Snap 1.3 price', () => {
  const hy41 = byId.get('tencent/hy4.1-flash')
  assert.ok(hy41)
  assert.deepEqual(
    [hy41.inputCost, hy41.outputCost, hy41.cacheReadCost, hy41.cacheWriteCost],
    [0.07, 0.281, 0.003, undefined],
  )
  assert.deepEqual(modelAllowanceFor('tencent/hy4.1-flash'), { go: 6, goat: 15, pro: 25 })
  // The pricing page publishes this Provider-API-only decision model; it is
  // absent from both live catalog views and must not enter the picker.
  const snap = byId.get('subquadratic/subq-snap-1.3')
  assert.ok(snap)
  assert.deepEqual(
    [snap.inputCost, snap.outputCost, snap.cacheReadCost, snap.cacheWriteCost],
    [0.02, 0, 0.02, undefined],
  )
  assert.deepEqual(modelAllowanceFor('subquadratic/subq-snap-1.3'), { go: 6, goat: 10, pro: 20 })
  assert.equal(KNOWN_PLANS['subquadratic/subq-snap-1.3'], undefined)
})

test('2026-12-30 sync: Kimi K3.2 Flash, Gemini 4 rate refresh, and retired Kimi K2.6', () => {
  const kimi = byId.get('moonshotai/Kimi-K3.2-Flash')
  assert.ok(kimi, 'Kimi K3.2 Flash should be priced')
  assert.deepEqual(
    [kimi.inputCost, kimi.outputCost, kimi.cacheReadCost, kimi.cacheWriteCost],
    [0.3, 1.2, 0.006, 0.3],
  )
  assert.deepEqual(modelAllowanceFor('moonshotai/Kimi-K3.2-Flash'), { go: 6, goat: 15, pro: 25 })
  assert.equal(byId.get('moonshotai/Kimi-K2.6'), undefined)
  // The pricing page doubled the Gemini 4 Argon/Carbon rates while their
  // allowances stayed put.
  for (const [id, allowance] of [
    ['google/gemini-4-argon', { go: 6, goat: 20, pro: 20 }],
    ['google/gemini-4-carbon', { go: 6, goat: 20, pro: 30 }],
  ] as const) {
    const price = byId.get(id)
    assert.ok(price, `${id} should be priced`)
    assert.deepEqual([price.inputCost, price.outputCost, price.cacheReadCost], [4, 20, 0.2])
    assert.deepEqual(modelAllowanceFor(id), allowance)
  }
})

test('every priced catalog model carries the three published allowance brackets', () => {
  // 本轮官网为三个套餐分别发布额度；缺项可能是同步丢失，不能以相邻档替代。
  const missing: string[] = []
  for (const id of Object.keys(KNOWN_PLANS)) {
    if (isFreeModel(id) || id.endsWith(':free')) continue
    const allowance = modelAllowanceFor(id)
    if (allowance === undefined || !Number.isFinite(allowance.go) || !Number.isFinite(allowance.goat) || !Number.isFinite(allowance.pro)) {
      missing.push(id)
    }
  }
  assert.deepEqual(missing, [])
})

test('Go, GOAT and Pro map to their own allowance brackets', () => {
  // Tier weights are the `KNOWN_SUBSCRIPTION_PLANS` scale (go 0 · goat 1 ·
  // pro 2 · provider 3 · max/ultra 4). Answering for Provider/Max would be a
  // fabricated figure: the page has no allowance for those plans at all.
  assert.equal(allowanceTierForWeight(1), 'goat')
  assert.equal(allowanceTierForWeight(2), 'pro')
  assert.equal(allowanceTierForWeight(0), 'go')
  assert.equal(allowanceTierForWeight(3), undefined)
  assert.equal(allowanceTierForWeight(4), undefined)
  assert.equal(allowanceTierForWeight(undefined), undefined)
})
