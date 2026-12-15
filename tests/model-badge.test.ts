/**
 * Model selector badge tests (node:test, zero deps). Run with `npm test`.
 *
 * A badge is the short Tag DSH's model selector draws beside a model name
 * (`LlmModelInfo.badge`); the plugin derives it from the vendored deal
 * snapshot or a maintained release marker, so these cases pin the things that
 * could silently regress: WHICH models get a badge (active deals first, then
 * release markers; deals expire on the same clock as the description marker),
 * WHAT it says (localized text with an English fallback for labels the
 * translation table does not know), and that only the exact catalog row is
 * marked.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { KNOWN_DEALS, dealBadgeText, modelBadge } from '../src/capabilities.ts'

test('a free promo advertises a localized FREE badge', () => {
  // `recursive/flint-v1.1:free` is an undated free row in the snapshot (the
  // free Inkling 2 Small row was retired on 2026-11-25, Crouton Alpha on
  // 2026-11-13, Beam 1.0 on 2026-11-10 and Laguna S 2.1 on 2026-11-06; they
  // all left `KNOWN_DEALS`).
  assert.deepEqual(modelBadge('recursive/flint-v1.1:free'), {
    text: { en: 'FREE', zh: '免费' },
    tone: 'success',
  })
})

test('a percentage-off deal advertises the discount, not FREE', () => {
  // MiniMax M3 carries the only percentage-off label the pricing page uses.
  assert.deepEqual(modelBadge('MiniMaxAI/MiniMax-M3'), {
    text: { en: '50% off', zh: '5折' },
    tone: 'success',
  })
})

test('DeepSeek V4.1 Flash advertises its maintained 1214 release marker', () => {
  assert.deepEqual(modelBadge('deepseek/deepseek-v4.1-flash'), {
    text: '1214',
    tone: 'info',
  })
  // The marker belongs to that exact catalog row, not its Fast/Ultrafast siblings.
  assert.equal(modelBadge('deepseek/deepseek-v4.1-flash-fast'), undefined)
  assert.equal(modelBadge('deepseek/deepseek-v4.1-flash-ultrafast'), undefined)
})

test('a live deal keeps the badge slot, then the release marker returns after expiry', () => {
  const id = 'deepseek/deepseek-v4.1-flash'
  const expiry = Date.parse('2026-12-16T00:00:00Z')
  Object.assign(KNOWN_DEALS, { [id]: { label: 'FREE', free: true, expiresAt: '2026-12-16T00:00:00Z' } })
  try {
    assert.deepEqual(modelBadge(id, expiry - 1), {
      text: { en: 'FREE', zh: '免费' },
      tone: 'success',
    })
    assert.deepEqual(modelBadge(id, expiry), { text: '1214', tone: 'info' })
  } finally {
    delete (KNOWN_DEALS as Record<string, unknown>)[id]
  }
})

test('a lapsed deal advertises nothing, on the same clock as the description', () => {
  // The snapshot no longer carries a dated promo (the Ling 3.1 Flash 1019 free
  // row left `KNOWN_DEALS` when its `2026-11-03T16:00Z` window ended), so the
  // expiry clock is pinned with a synthetic row; the badge must disappear
  // exactly when `dealLabel` stops returning the label.
  const id = 'test/dated-promo'
  const expiry = Date.parse('2026-11-03T16:00:00Z')
  Object.assign(KNOWN_DEALS, { [id]: { label: 'FREE', free: true, expiresAt: '2026-11-03T16:00:00Z' } })
  try {
    assert.ok(modelBadge(id, expiry - 1) !== undefined, 'one millisecond before the end is live')
    assert.equal(modelBadge(id, expiry), undefined, 'the end instant itself is over')
    assert.equal(modelBadge(id, expiry + 86_400_000), undefined)
  } finally {
    delete (KNOWN_DEALS as Record<string, unknown>)[id]
  }
})

test('a model with neither a deal nor a release marker advertises nothing', () => {
  assert.equal(modelBadge('deepseek/deepseek-v4-pro'), undefined)
  // Unknown ids (a catalog row newer than the snapshot) are not an error.
  assert.equal(modelBadge('some-future-model'), undefined)
})

test('an unmapped deal label falls back to its English literal', () => {
  // A future upstream label the translation table does not know still renders
  // rather than dropping the badge; only the Chinese translation is missing.
  assert.equal(dealBadgeText('2× usage'), '2× usage')
  assert.equal(dealBadgeText('70% off'), '70% off')
})
