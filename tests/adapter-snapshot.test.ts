import { test } from 'node:test'
import assert from 'node:assert/strict'
import { projectSlugFromPath, COMMAND_CODE_CLI_VERSION, DEFAULT_API_BASE, resolveAuthFileApiKey } from '../src/adapter.ts'
import {
  KNOWN_EFFORTS,
  KNOWN_THINKING_MODELS,
  KNOWN_PLANS,
  KNOWN_IMAGE_MODELS,
  KNOWN_NON_ZDR_MODELS,
  requiresMessagesEndpoint,
  MESSAGES_ONLY_MODELS,
  planLabel,
  isFreeModel,
  compareByPlan,
  KNOWN_DEALS,
  dealLabel,
  formatContext,
  capabilityDescription,
  KNOWN_PEAK_PRICING,
  peakPricingState,
  peakPricingLabel,
  isPeakPricingHour,
  PEAK_HOUR_RANGES,
} from '../src/capabilities.ts'

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

test('projectSlugFromPath lowercases and slugifies', () => {
  assert.equal(projectSlugFromPath('/Users/Me/My Project'), 'users-me-my-project')
  // The Windows drive letter is stripped.
  assert.equal(projectSlugFromPath(String.raw`C:\Users\Me\Proj`), 'users-me-proj')
  assert.equal(projectSlugFromPath('///'), 'project')
})

test('projectSlugFromPath trims surrounding separators from both ends', () => {
  assert.equal(projectSlugFromPath('--foo--'), 'foo')
  assert.equal(projectSlugFromPath('---'), 'project')
  assert.equal(projectSlugFromPath('-a-'), 'a')
  assert.equal(projectSlugFromPath('a-'), 'a')
  assert.equal(projectSlugFromPath('-a'), 'a')
  assert.equal(projectSlugFromPath('a'), 'a')
  assert.equal(projectSlugFromPath('foo---bar---'), 'foo-bar')
})

test('projectSlugFromPath is not vulnerable to ReDoS on long separator runs', () => {
  // Regression for CodeQL js/polynomial-redos (alert #1): the old `/^-+|-+$/`
  // alternation made the unanchored `-+$` retry every start position on
  // `a<dashes>b`, i.e. O(n^2) — ~14.5s for 200k dashes. The lookbehind trim is
  // linear, so 100k dashes must finish in well under a second.
  const longDashPath = `a${'-'.repeat(100_000)}b`
  const start = Date.now()
  assert.equal(projectSlugFromPath(longDashPath), 'a-b')
  assert.ok(Date.now() - start < 1_000, 'slugification of 100k dashes must stay linear')
})

test('known efforts snapshot covers the models the catalog advertises', () => {
  assert.ok(KNOWN_EFFORTS['deepseek/deepseek-v4-flash'])
  assert.ok(KNOWN_EFFORTS['claude-opus-5'])
  assert.deepEqual(KNOWN_EFFORTS['claude-fable-5-1'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['Qwen/Qwen3.8-27B'], ['low', 'medium', 'xhigh'])
  assert.deepEqual(KNOWN_EFFORTS['Qwen/Qwen3.8-Flash'], ['low', 'medium', 'xhigh'])
  assert.deepEqual(KNOWN_EFFORTS['Qwen/Qwen3.8-Max-0902'], ['low', 'medium', 'xhigh'])
  assert.deepEqual(KNOWN_EFFORTS['google/gemini-3.8-flash'], ['low', 'medium', 'high'])
  assert.deepEqual(KNOWN_EFFORTS['deepseek/deepseek-v4-flash-vision-exp'], ['off', 'high', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['z-ai/glm-5.3-flash'], ['low', 'high', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['z-ai/glm-5.3-flashx'], ['low', 'high', 'max'])
  assert.ok(!KNOWN_EFFORTS['stealth/ox-alpha'])
  assert.deepEqual(KNOWN_EFFORTS['deepseek/deepseek-v4-flash-fast'], ['low', 'high', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['deepseek/deepseek-v4.1-flash'], ['off', 'low', 'high', 'max'])
  assert.ok(!KNOWN_THINKING_MODELS.has('deepseek/deepseek-v4.1-flash'))
  // Synced from the command-code provider table; `src/capabilities.ts` owns the
  // table and is currently synced to command-code@1.79.1.
  // Every model the CLI's provider table ships effort levels for must be present, and
  // every model without them must stay out. The 0.2.0 snapshot wrongly added ten
  // models (Kimi K2.5, MiMo V2.5, Claude Haiku 4.5, MiniMax M2.5, Muse Spark 1.2
  // Contributor, Tencent Hy3, ...) that carry NO reasoningEfforts in that table.
  assert.ok(!KNOWN_EFFORTS['moonshotai/Kimi-K2.5'])
  assert.ok(!KNOWN_EFFORTS['xiaomi/mimo-v2.5'])
  assert.ok(!KNOWN_EFFORTS['xiaomi/mimo-v2.5-pro'])
  assert.ok(!KNOWN_EFFORTS['claude-haiku-4-5-20251001'])
  assert.ok(!KNOWN_EFFORTS['MiniMaxAI/MiniMax-M2.5'])
  assert.ok(!KNOWN_EFFORTS['tencent/hy3-paid'])
  assert.equal(KNOWN_EFFORTS['meta/muse-spark-1.2-contributor'], undefined)
  assert.deepEqual(KNOWN_EFFORTS['tencent/hy4-preview'], ['low', 'medium', 'high'])
  // 2026-11-16 (catalog-only sync): the two new Open Source Go-tier rows are
  // now named in the 1.89.2 artifact (field-for-field with `?view=client`, which
  // was the authority when they first entered). The Qwen flagship has four
  // levels including `off`; Hy4 Flash has only `off/high`.
  assert.deepEqual(KNOWN_EFFORTS['Qwen/Qwen4-Max'], ['off', 'low', 'high', 'xhigh'])
  assert.deepEqual(KNOWN_EFFORTS['tencent/hy4-flash'], ['off', 'high'])
  // 2026-11-18 (catalog + 1.89.3 artifact sync): the paid Hy4 flagship serves
  // the Preview trio's three levels; the OpenAI 6.2 pair serves the five-level
  // set of its `gpt-6.1-*` predecessors on `?view=client` alone.
  assert.deepEqual(KNOWN_EFFORTS['tencent/hy4'], ['low', 'medium', 'high'])
  assert.deepEqual(KNOWN_EFFORTS['gpt-6.2-astra'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['gpt-6.2-sol'], ['low', 'medium', 'high', 'xhigh', 'max'])
  // 2026-12-17 (command-code@1.99.0 + catalog sync): the GPT-6.3 flagship.
  assert.deepEqual(KNOWN_EFFORTS['gpt-6.3-astra'], ['low', 'medium', 'high', 'xhigh', 'max'])
  // 2026-11-25: Gemini 4 Neon has four levels; Inkling 2 Mini has five
  // including `off`, and both are named in the 1.93.3 artifact registry.
  assert.deepEqual(KNOWN_EFFORTS['google/gemini-4-neon'], ['low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(KNOWN_EFFORTS['thinkingmachines/inkling-2-mini'], ['off', 'low', 'medium', 'high', 'max'])
  // 2026-11-17: Flint thinks automatically with no selectable levels — the
  // catalog's `efforts: null` and the 1.89.2 registry row both agree.
  assert.ok(!KNOWN_EFFORTS['recursive/flint-v1.0:free'])
  assert.deepEqual(KNOWN_EFFORTS['MiniMaxAI/MiniMax-M3'], ['low', 'medium', 'high'])
  assert.ok(!KNOWN_EFFORTS['inclusionai/ling-3.0-flash-sante:free'])
  assert.deepEqual(KNOWN_EFFORTS['moonshotai/Kimi-K3'], ['low', 'high', 'max'])
  assert.equal(KNOWN_EFFORTS['stepfun/Step-5-Preview'], undefined)
  // 2026-12-03 (command-code@1.94.0): Ergo 1.0 and the paid Step 5 both took the
  // full five-level set, while GLM-5.4 stops at low/high/max.
  // 2026-12-22: the live catalog now serves `reasoningEfforts: null` for Ergo
  // 1.0, so it moved to the automatic-reasoning set and must offer no selector.
  assert.equal(KNOWN_EFFORTS['amazon/ergo-1.0'], undefined)
  assert.ok(KNOWN_THINKING_MODELS.has('amazon/ergo-1.0'))
  assert.deepEqual(KNOWN_EFFORTS['stepfun/Step-5'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['zai-org/GLM-5.4'], ['low', 'high', 'max'])
  // 2026-12-04 (catalog-only sync): MiniMax M4 and Beam 1.0 Contributor take
  // all five levels, Inkling 2 Small takes four (no `xhigh`), SubQ Savant 1.4
  // takes low/high/max, and Flint 1.1 reasons automatically without levels.
  assert.deepEqual(KNOWN_EFFORTS['minimax/minimax-m4'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['reflection/beam-contributor:free'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['thinkingmachines/inkling-2-small'], ['low', 'medium', 'high', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['subquadratic/subq-savant-1.4'], ['low', 'high', 'max'])
  // 2026-12-18 (catalog-first sync, CLI stays 1.99.0): the SubQ Savant :free
  // twin went hidden, and the new Mistral 5 pair takes the same three levels.
  assert.equal(KNOWN_EFFORTS['subquadratic/subq-savant-1.4:free'], undefined)
  assert.deepEqual(KNOWN_EFFORTS['mistral/mistral-5-flash'], ['low', 'high', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['mistral/mistral-5-nano'], ['low', 'high', 'max'])
  // 2026-12-21 (command-code@1.100.1 + catalog sync): Gemini Helium joins at
  // GOAT with four selectable levels (no `max`).
  assert.deepEqual(KNOWN_EFFORTS['google/gemini-helium'], ['low', 'medium', 'high', 'xhigh'])
  // 2026-12-22 (catalog-first sync, CLI stays 1.100.1): Claude Sonnet 5.6 and
  // Opus 5.6 take the Claude five-level set, SubQ Savant 1.5 keeps the three
  // levels of 1.4. Crux Alpha left after its FREE deal expired; on 2026-12-24
  // it returned when the deal was extended, and Tencent Hy4.1 Flash joined
  // with the same `off`/`high` set as hy4-flash.
  assert.deepEqual(KNOWN_EFFORTS['claude-sonnet-5-6'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['claude-opus-5-6'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['subquadratic/subq-savant-1.5'], ['low', 'high', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['stealth/crux-alpha:free'], ['off', 'high'])
  assert.deepEqual(KNOWN_EFFORTS['tencent/hy4.1-flash'], ['off', 'high'])
  assert.equal(KNOWN_EFFORTS['recursive/flint-v1.1:free'], undefined)
  assert.deepEqual(KNOWN_EFFORTS['xai/grok-4.7'], ['low', 'medium', 'high', 'xhigh'])
  // 2026-12-09 (command-code@1.96.1 sync): MiMo V2.6 Flash/Pro/Pro UltraSpeed
  // gained `/effort off` (`["off", "high"]`), and Muse Ember 1.1 joined with
  // all five levels; its `:free` twin retired on 2026-12-17.
  assert.deepEqual(KNOWN_EFFORTS['xiaomi/mimo-v2.6-flash'], ['off', 'high'])
  assert.deepEqual(KNOWN_EFFORTS['xiaomi/mimo-v2.6-pro'], ['off', 'high'])
  assert.deepEqual(KNOWN_EFFORTS['xiaomi/mimo-v2.6-pro-ultraspeed'], ['off', 'high'])
  assert.deepEqual(KNOWN_EFFORTS['meta/muse-ember-1.1'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(KNOWN_EFFORTS['meta/muse-ember-1.1:free'], undefined)
  // `stealth/space-bunny-alpha` (command-code@1.65.0, `max` added by 1.73.4)
  // was retired by command-code@1.74.3: the artifact ships the row as `hidden`
  // with no effort list, the catalog and pricing page dropped it, and the
  // official Desktop changelog says it left the model picker.
  assert.equal(KNOWN_EFFORTS['stealth/space-bunny-alpha'], undefined)
  // `stealth/pixel-canary` was retired by command-code@1.73.1 (the CLI hides it
  // past 2026-10-01T06:00:00Z and it left the catalog and the pricing page), so
  // it must not reappear in any snapshot table.
  assert.ok(!KNOWN_EFFORTS['stealth/pixel-canary'])
  // command-code@1.68.0 takes the Sonnet/Opus five-level set; 1.67.0's DeepSeek
  // V4.1 Flash Fast keeps the three-level set its `deepseek-v4.1-flash` sibling ships.
  assert.deepEqual(KNOWN_EFFORTS['claude-sonnet-5-5'], ['low', 'medium', 'high', 'xhigh', 'max'])
  // command-code@1.73.3 added `off` to both DeepSeek V4.1 models, taking them to
  // four levels; `deepseek-v4-flash-fast` alone stayed at three.
  assert.deepEqual(KNOWN_EFFORTS['deepseek/deepseek-v4.1-flash-fast'], ['off', 'low', 'high', 'max'])
  // 2026-11-07 (1.88.5 / catalog-only): the "High throughput V4.1 Flash"
  // sibling carries the same four DeepSeek levels; it is not an automatic-
  // reasoning model despite `reasoning:true` in the artifact registry.
  assert.deepEqual(KNOWN_EFFORTS['deepseek/deepseek-v4.1-flash-ultrafast'], ['off', 'low', 'high', 'max'])
  assert.ok(!KNOWN_THINKING_MODELS.has('deepseek/deepseek-v4.1-flash-ultrafast'))
  assert.equal(KNOWN_PLANS['deepseek/deepseek-v4.1-flash-ultrafast'], 'goat')
  assert.ok(KNOWN_IMAGE_MODELS.has('deepseek/deepseek-v4.1-flash-ultrafast'))
  assert.equal(KNOWN_NON_ZDR_MODELS.has('deepseek/deepseek-v4.1-flash-ultrafast'), false)
  // 2026-11-16 (catalog-only sync): the catalog marks Hy4 Flash `zdr:false`;
  // the new Qwen flagship is `zdr:true` and must stay outside the exception set.
  // 2026-11-18 reverses the Hy4 half: the Preview exception (since 1.86.1) and
  // the Flash row both flip to `zdr:true` in the catalog and leave the 1.89.3
  // artifact's negated set, so neither is an exception any more.
  assert.equal(KNOWN_NON_ZDR_MODELS.has('tencent/hy4-flash'), false)
  assert.equal(KNOWN_NON_ZDR_MODELS.has('tencent/hy4-preview'), false)
  assert.equal(KNOWN_NON_ZDR_MODELS.has('tencent/hy4'), false)
  assert.equal(KNOWN_NON_ZDR_MODELS.has('Qwen/Qwen4-Max'), false)
  assert.deepEqual(KNOWN_EFFORTS['deepseek/deepseek-v4-flash'], ['off', 'high', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['deepseek/deepseek-v4-pro'], ['off', 'high', 'max'])
  assert.ok(!KNOWN_THINKING_MODELS.has('claude-sonnet-5-5'))
  assert.ok(!KNOWN_THINKING_MODELS.has('deepseek/deepseek-v4.1-flash-fast'))
  // command-code@1.75.0 ("Add Mistral Large 4") — the only model the 1.74.3 ->
  // 1.77.0 train added. Three selectable levels; Vision and Go-tier
  // availability are pinned by their own snapshots above.
  assert.deepEqual(KNOWN_EFFORTS['mistral/mistral-large-4'], ['low', 'medium', 'high'])
  // command-code@1.78.0 ("Add Claude Haiku 5.5 (Pro and above)") and 1.79.0
  // ("Add Glyph Cluster as a free model, 100 requests a day") are the only
  // registry additions in the 1.77.0 -> 1.79.1 train. Both keep selectable
  // efforts, so neither belongs in KNOWN_THINKING_MODELS.
  assert.deepEqual(KNOWN_EFFORTS['claude-haiku-5-5'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(KNOWN_EFFORTS['stealth/glyph-cluster:free'], ['low', 'medium', 'high', 'xhigh'])
  assert.ok(!KNOWN_THINKING_MODELS.has('claude-haiku-5-5'))
  assert.ok(!KNOWN_THINKING_MODELS.has('stealth/glyph-cluster:free'))
  // 2026-10-24: Kimi K3.1 Pro was catalog-only in the 1.88.0 artifact (the CLI
  // registry names it from 1.88.1) and serves the same three selectable levels
  // as its K3 predecessor, so it belongs here and not in the thinking set.
  assert.deepEqual(KNOWN_EFFORTS['moonshotai/Kimi-K3.1-Pro'], ['low', 'high', 'max'])
  assert.ok(!KNOWN_THINKING_MODELS.has('moonshotai/Kimi-K3.1-Pro'))
  // 2026-10-27: GPT-6.1 Terra is catalog-only as well and serves the same
  // five selectable levels as its `gpt-6.1-sol` predecessor.
  assert.deepEqual(KNOWN_EFFORTS['gpt-6.1-terra'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.ok(!KNOWN_THINKING_MODELS.has('gpt-6.1-terra'))
})

test('known thinking snapshot covers reasoning models without effort levels', () => {
  assert.ok(!KNOWN_THINKING_MODELS.has('MiniMaxAI/MiniMax-M3'))
  assert.ok(KNOWN_THINKING_MODELS.has('Qwen/Qwen3.7-Max'))
  assert.ok(KNOWN_THINKING_MODELS.has('thinkingmachines/inkling'))
  // Retired models (the MiniMax free variants, stealth/ox-alpha) belong to neither set.
  assert.ok(!KNOWN_THINKING_MODELS.has('stealth/ox-alpha'))
  // Same provenance: `src/capabilities.ts`, synced to the command-code@1.73.0
  // provider table.
  // Every model that reasons automatically (reasoning:true, no selectable effort
  // levels) belongs in this set, and every model that gained selectable efforts has
  // moved out of it into KNOWN_EFFORTS.
  assert.ok(KNOWN_THINKING_MODELS.has('moonshotai/Kimi-K2.7-Code-Highspeed'))
  assert.ok(KNOWN_THINKING_MODELS.has('tencent/hy3-paid'))
  assert.ok(!KNOWN_THINKING_MODELS.has('tencent/hy4-preview'))
  assert.ok(!KNOWN_THINKING_MODELS.has('moonshotai/Kimi-K3'))
  assert.ok(!KNOWN_THINKING_MODELS.has('meta/muse-spark-1.2-contributor'))
  assert.ok(KNOWN_THINKING_MODELS.has('meituan/LongCat-2.0'))
  assert.ok(!KNOWN_THINKING_MODELS.has('meituan/LongCat-2.0:free'))
  // `inclusionai/ling-3.0-flash-sante:free` left every snapshot table on
  // 2026-10-16 with the command-code@1.82.4 catalog migration — it is gone from
  // the live catalog, the pricing page and the artifact's embedded snapshot.
  assert.ok(!KNOWN_THINKING_MODELS.has('inclusionai/ling-3.0-flash-sante:free'))
  // command-code@1.82.2: the `ling-3.1-flash:free` promo is retired — the CLI
  // ships the row `hidden`, drops its effort list, and the model left both the
  // public catalog and the pricing page — so no table in the snapshot names it
  // any more. Its paid graduation keeps the same three selectable levels, which
  // is why it sits in KNOWN_EFFORTS and not here.
  assert.ok(!KNOWN_THINKING_MODELS.has('inclusionai/ling-3.1-flash'))
  assert.equal(KNOWN_THINKING_MODELS.has('inclusionai/ling-3.1-flash:free'), false)
  assert.deepEqual(KNOWN_EFFORTS['inclusionai/ling-3.1-flash'], ['low', 'medium', 'high'])
  assert.equal(KNOWN_EFFORTS['inclusionai/ling-3.1-flash:free'], undefined)
  // 2026-11-04: the 1019 promo lapsed and the paid row graduated in place, so
  // the three selectable levels moved to the paid id and the `:free` sibling is
  // named nowhere any more.
  assert.deepEqual(KNOWN_EFFORTS['inclusionai/ling-3.1-flash-1019'], ['low', 'medium', 'high'])
  assert.equal(KNOWN_EFFORTS['inclusionai/ling-3.1-flash-1019:free'], undefined)
  assert.equal(KNOWN_THINKING_MODELS.has('inclusionai/ling-3.1-flash-1019'), false)
  assert.equal(KNOWN_THINKING_MODELS.has('inclusionai/ling-3.1-flash-1019:free'), false)
  // 2026-11-25: the free Inkling 2 Small row retired with the rest of the
  // picker-facing tables, but its `zdr:false` verdict is still served.
  assert.equal(KNOWN_EFFORTS['thinkingmachines/inkling-2-small:free'], undefined)
  assert.equal(KNOWN_THINKING_MODELS.has('thinkingmachines/inkling-2-small:free'), false)
  assert.equal(KNOWN_EFFORTS['thinkingmachines/inkling'], undefined)
  assert.equal(KNOWN_EFFORTS['thinkingmachines/inkling-small'], undefined)
  // 2026-12-04 (catalog-only sync): Flint 1.1 replaces the retired v1.0 as
  // the automatic-reasoning free row (`reasoning: true` with no efforts).
  assert.equal(KNOWN_THINKING_MODELS.has('recursive/flint-v1.0:free'), false)
  assert.equal(KNOWN_THINKING_MODELS.has('recursive/flint-v1.1:free'), true)
  assert.equal(KNOWN_EFFORTS['recursive/flint-v1.1:free'], undefined)
  // Crouton Alpha's five-level set left with its 2026-11-13 retirement.
  assert.equal(KNOWN_EFFORTS['stealth/crouton-alpha'], undefined)
  assert.ok(!KNOWN_THINKING_MODELS.has('meta/muse-spark-1.3'))
  assert.ok(!KNOWN_THINKING_MODELS.has('meta/muse-spark-1.3-contributor'))
  assert.ok(!KNOWN_EFFORTS['meituan/LongCat-2.0'])
  assert.deepEqual(KNOWN_EFFORTS['meta/muse-spark-1.3'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(KNOWN_EFFORTS['meta/muse-spark-1.3-contributor'], undefined)
  // command-code@1.80.0 ("Add Muse Wonder"): the Muse family's newest member and
  // the only registry addition in the 1.79.2 -> 1.81.0 train. Four selectable
  // levels like Muse Spark 1.1/1.2 (no `max`), so it is not an auto-reasoning
  // model either.
  assert.deepEqual(KNOWN_EFFORTS['meta/muse-wonder-1.0'], ['low', 'medium', 'high', 'xhigh'])
  assert.ok(!KNOWN_THINKING_MODELS.has('meta/muse-wonder-1.0'))
  // command-code@1.82.0 ("Gemini Argon"): the only registry addition in the
  // 1.81.0 -> 1.82.1 train. Three selectable levels like the Gemini Flash
  // family, so it is not an auto-reasoning model either.
  assert.deepEqual(KNOWN_EFFORTS['google/gemini-4-argon'], ['low', 'medium', 'high'])
  assert.ok(!KNOWN_THINKING_MODELS.has('google/gemini-4-argon'))
  // 2026-12-30 (catalog-only sync): Kimi K3.2 Flash arrives with the full
  // five-level set, replacing the retired Kimi K2.6 row.
  assert.deepEqual(KNOWN_EFFORTS['moonshotai/Kimi-K3.2-Flash'], ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(KNOWN_EFFORTS['moonshotai/Kimi-K2.6'], undefined)
  assert.ok(!KNOWN_THINKING_MODELS.has('moonshotai/Kimi-K3.2-Flash'))
  // GLM-5/5.1/5.2-Fast are NOT reasoning-capable (provider-table reasoning:false, docs
  // "Text input" only) — the 0.2.0 snapshot wrongly included them.
  assert.ok(!KNOWN_THINKING_MODELS.has('zai-org/GLM-5'))
  assert.ok(!KNOWN_THINKING_MODELS.has('zai-org/GLM-5.1'))
  assert.ok(!KNOWN_THINKING_MODELS.has('zai-org/GLM-5.2-Fast'))
  // Models with selectable efforts are not "auto" — they carry their own UI.
  assert.ok(!KNOWN_THINKING_MODELS.has('Qwen/Qwen3.8-27B'))
  assert.ok(!KNOWN_THINKING_MODELS.has('claude-opus-5'))
  assert.ok(!KNOWN_THINKING_MODELS.has('deepseek/deepseek-v4-flash'))
  assert.ok(!KNOWN_THINKING_MODELS.has('xiaomi/mimo-v2.5'))
})

test('the effort snapshot only contains well-formed level lists', () => {
  // Structural invariant instead of a captured-catalog pin: pinning all 135
  // served rows would break on every upstream sync that adds a model. What
  // must always hold here is that every row is a non-empty list of the level
  // spellings the transports know, so `resolveModel()` never advertises a
  // blank or invented level. Live levels come from the catalog view at
  // runtime; this guards the snapshot fallback.
  const knownLevels = new Set(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
  for (const [id, levels] of Object.entries(KNOWN_EFFORTS)) {
    assert.ok(levels.length > 0, `${id} must not advertise an empty list`)
    assert.equal(new Set(levels).size, levels.length, `${id} must not repeat a level`)
    for (const level of levels) assert.ok(knownLevels.has(level), `${id} publishes unknown level ${JSON.stringify(level)}`)
  }
})

test('the effort and automatic-thinking snapshots stay disjoint', () => {
  // KNOWN_EFFORTS is for selectable levels, KNOWN_THINKING_MODELS for models
  // that think automatically with no selectable levels. An id in both would
  // advertise a picker and an auto-reasoning model at once.
  const overlap = [...KNOWN_THINKING_MODELS].filter((id) => KNOWN_EFFORTS[id] !== undefined)
  assert.deepEqual(overlap, [])
})

test('Messages-only snapshot covers the Claude family and stays forward-compatible', () => {
  // Ids measured 2026-09-16 by posting every catalog model to `/provider/v1/chat/completions` and recording which refused with "must be called via /provider/v1/messages".
  for (const id of [
    'claude-sonnet-5',
    'claude-sonnet-4-6',
    'claude-fable-5-1',
    'claude-fable-5',
    'claude-opus-5',
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-haiku-4-5-20251001',
  ]) {
    assert.ok(requiresMessagesEndpoint(id), `${id} must route to the CLI transport`)
  }
  // The snapshot list and the predicate must not drift apart.
  for (const id of MESSAGES_ONLY_MODELS) assert.ok(requiresMessagesEndpoint(id))
  // A Claude id that ships after this plugin was built is still routed right.
  assert.ok(requiresMessagesEndpoint('claude-opus-6'))
  // Non-Claude models must stay on the Provider API: a false positive here silently
  // downgrades a working model to the legacy transport.
  assert.ok(!requiresMessagesEndpoint('deepseek/deepseek-v4.1-flash'))
  assert.ok(!requiresMessagesEndpoint('zai-org/GLM-5.3'))
  assert.ok(!requiresMessagesEndpoint('gpt-5.6-sol'))
  assert.ok(!requiresMessagesEndpoint(''))
})

test('known image models snapshot has stable anchor entries', () => {
  // Anchors that must never drift: a flagship vision model and a text-only
  // model (the latter is deliberately absent).
  assert.ok(KNOWN_IMAGE_MODELS.has('claude-sonnet-5'))
  assert.ok(KNOWN_IMAGE_MODELS.has('gpt-5.4'))
  assert.ok(KNOWN_IMAGE_MODELS.has('claude-fable-5-1'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('stealth/ox-alpha'))
  assert.ok(KNOWN_IMAGE_MODELS.has('deepseek/deepseek-v4-flash-vision-exp'))
  assert.ok(KNOWN_IMAGE_MODELS.has('Qwen/Qwen3.8-27B'))
  assert.ok(KNOWN_IMAGE_MODELS.has('Qwen/Qwen3.8-Flash'))
  assert.ok(KNOWN_IMAGE_MODELS.has('z-ai/glm-5.3-flash'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('deepseek/deepseek-v4-flash'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('deepseek/deepseek-v4-pro'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('zai-org/GLM-5.3'))
  assert.ok(KNOWN_IMAGE_MODELS.has('Qwen/Qwen3.8-Max-0902'))
  assert.ok(KNOWN_IMAGE_MODELS.has('google/gemini-3.8-flash'))
  assert.ok(KNOWN_IMAGE_MODELS.has('meta/muse-spark-1.3'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('meta/muse-spark-1.3-contributor'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('meta/muse-spark-1.2-contributor'))
  // command-code@1.80.0; Vision per the official registry and the CLI's
  // inputModalities ["text","image","file"].
  assert.ok(KNOWN_IMAGE_MODELS.has('meta/muse-wonder-1.0'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('meituan/LongCat-2.0'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('inclusionai/ling-3.0-flash-sante:free'))
  // 2026-11-04: the 1019 generation stays text-only on both ids per
  // `?view=client` `inputModalities: ["text"]`, so neither carries an Image
  // marker; its Crouton Alpha neighbour is the first stealth row that does.
  assert.ok(!KNOWN_IMAGE_MODELS.has('inclusionai/ling-3.1-flash-1019'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('inclusionai/ling-3.1-flash-1019:free'))
  // 2026-11-25: Inkling 2 Mini and Gemini 4 Neon are image-capable; the
  // retired free Inkling 2 Small and Crouton Alpha rows are not listed.
  assert.ok(!KNOWN_IMAGE_MODELS.has('thinkingmachines/inkling-2-small:free'))
  assert.ok(KNOWN_IMAGE_MODELS.has('thinkingmachines/inkling-2-mini'))
  assert.ok(KNOWN_IMAGE_MODELS.has('google/gemini-4-carbon'))
  assert.ok(KNOWN_IMAGE_MODELS.has('google/gemini-4-neon'))
  // 2026-12-30 (catalog-only sync): Kimi K3.2 Flash has image input, while the
  // retired Kimi K2.6 leaves the Vision set.
  assert.ok(KNOWN_IMAGE_MODELS.has('moonshotai/Kimi-K3.2-Flash'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('moonshotai/Kimi-K2.6'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('stealth/crouton-alpha'))
  assert.ok(KNOWN_IMAGE_MODELS.has('xai/grok-4.6'))
  assert.ok(KNOWN_IMAGE_MODELS.has('deepseek/deepseek-v4.1-flash'))
  // Both 1.67.0/1.68.0 additions declare inputModalities ["text","image"] and carry
  // the registry's Vision label.
  assert.ok(KNOWN_IMAGE_MODELS.has('claude-sonnet-5-5'))
  assert.ok(KNOWN_IMAGE_MODELS.has('deepseek/deepseek-v4.1-flash-fast'))
  assert.ok(KNOWN_IMAGE_MODELS.has('gpt-6-astra'))
  assert.ok(KNOWN_IMAGE_MODELS.has('xai/grok-4.7'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('stepfun/Step-5-Preview'))
  // 2026-12-03 (command-code@1.94.0): the Step 5 graduation keeps image input,
  // GLM-5.4 arrives with it, and Ergo 1.0 is the launch's one text-only row.
  assert.ok(KNOWN_IMAGE_MODELS.has('stepfun/Step-5'))
  assert.ok(KNOWN_IMAGE_MODELS.has('zai-org/GLM-5.4'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('amazon/ergo-1.0'))
  assert.ok(KNOWN_IMAGE_MODELS.has('xiaomi/mimo-v2.6-flash'))
  assert.ok(KNOWN_IMAGE_MODELS.has('xiaomi/mimo-v2.6-pro'))
  assert.ok(KNOWN_IMAGE_MODELS.has('xiaomi/mimo-v2.6-pro-ultraspeed'))
  // command-code@1.75.0; Vision per the official registry and inputModalities.
  assert.ok(KNOWN_IMAGE_MODELS.has('mistral/mistral-large-4'))
  // command-code@1.78.0; Vision per the official registry and the CLI's
  // inputModalities:["text","image"]. Its free Glyph Cluster sibling preview is
  // text-only, so it stays out of this set.
  assert.ok(KNOWN_IMAGE_MODELS.has('claude-haiku-5-5'))
  // command-code@1.82.0; Vision per the official registry, the CLI's
  // inputModalities:["text","image"] and the docs page's capability label.
  assert.ok(KNOWN_IMAGE_MODELS.has('google/gemini-4-argon'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('stealth/glyph-cluster:free'))
  // Both stealth previews are retired now — Pixel Canary on 2026-10-01 and
  // Space Bunny Alpha on 2026-10-06 — so neither may linger in the Vision set.
  assert.ok(!KNOWN_IMAGE_MODELS.has('stealth/pixel-canary'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('stealth/space-bunny-alpha'))
  // The MiMo V2.6 family now carries selectable efforts (`["off", "high"]`),
  // so it stays out of `KNOWN_THINKING_MODELS` (automatic-reasoning only).
  assert.ok(!KNOWN_THINKING_MODELS.has('xiaomi/mimo-v2.6-pro'))
  // 2026-12-09 (command-code@1.96.1 + catalog sync): Vision rows. Crux Alpha
  // returned on 2026-12-24 when its FREE deal was extended; Tencent Hy4.1
  // Flash is also image-capable in `?view=client`.
  assert.ok(KNOWN_IMAGE_MODELS.has('stealth/crux-alpha:free'))
  assert.ok(KNOWN_IMAGE_MODELS.has('tencent/hy4.1-flash'))
  assert.ok(KNOWN_IMAGE_MODELS.has('meta/muse-ember-1.1'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('meta/muse-ember-1.1:free'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('stealth/tinsel-alpha:free'))
  assert.ok(!KNOWN_IMAGE_MODELS.has('subquadratic/subq-savant-1.4:free'))
  assert.ok(KNOWN_IMAGE_MODELS.has('mistral/mistral-5-flash'))
  assert.ok(KNOWN_IMAGE_MODELS.has('mistral/mistral-5-nano'))
  // 2026-12-21: Gemini Helium is image-capable per `?view=client` and the
  // 1.100.1 registry row.
  assert.ok(KNOWN_IMAGE_MODELS.has('google/gemini-helium'))
  // 2026-12-22 (catalog-first sync): the three new rows advertise
  // inputModalities ["text","image"] in `?view=client`; none is in the
  // 1.100.1 registry yet.
  assert.ok(KNOWN_IMAGE_MODELS.has('claude-sonnet-5-6'))
  assert.ok(KNOWN_IMAGE_MODELS.has('claude-opus-5-6'))
  assert.ok(KNOWN_IMAGE_MODELS.has('subquadratic/subq-savant-1.5'))
  // 2026-10-24: inputModalities ["text","image"] in the live catalog, and both
  // the pricing page and the models docs page label the row Vision.
  assert.ok(KNOWN_IMAGE_MODELS.has('moonshotai/Kimi-K3.1-Pro'))
  // 2026-10-27: inputModalities ["text","image"] in the live catalog; the
  // pricing page (`caps.vision: true`) and the models docs page agree.
  assert.ok(KNOWN_IMAGE_MODELS.has('gpt-6.1-terra'))
  // 2026-11-16 (catalog-only sync): text + image modalities on both new rows.
  assert.ok(KNOWN_IMAGE_MODELS.has('Qwen/Qwen4-Max'))
  assert.ok(KNOWN_IMAGE_MODELS.has('tencent/hy4-flash'))
  // 2026-11-18: the paid Hy4 flagship takes image input (catalog, 1.89.3
  // registry row, pricing `caps.vision` and the docs page all agree), and the
  // OpenAI 6.2 pair is Vision per `?view=client` and both public pages.
  assert.ok(KNOWN_IMAGE_MODELS.has('tencent/hy4'))
  assert.ok(KNOWN_IMAGE_MODELS.has('gpt-6.2-astra'))
  assert.ok(KNOWN_IMAGE_MODELS.has('gpt-6.3-astra'))
  assert.ok(KNOWN_IMAGE_MODELS.has('gpt-6.2-sol'))
})

test('known plan snapshot tiers models by the official plan pages', () => {
  // Go: the entry plan covers open models + a few premium ones.
  assert.equal(KNOWN_PLANS['MiniMaxAI/MiniMax-M3'], 'go')
  assert.equal(KNOWN_PLANS['deepseek/deepseek-v4-flash'], 'go')
  assert.equal(KNOWN_PLANS['deepseek/deepseek-v4-flash-vision-exp'], 'go')
  assert.equal(KNOWN_PLANS['deepseek/deepseek-v4-flash-fast'], 'go')
  assert.equal(KNOWN_PLANS['Qwen/Qwen3.7-Max'], 'go')
  assert.equal(KNOWN_PLANS['gpt-5.6-luna'], 'go')
  assert.equal(KNOWN_PLANS['Qwen/Qwen3.8-27B'], 'go')
  assert.equal(KNOWN_PLANS['Qwen/Qwen3.8-Flash'], 'go')
  assert.equal(KNOWN_PLANS['z-ai/glm-5.3-flash'], 'go')
  assert.equal(KNOWN_PLANS['z-ai/glm-5.3-flashx'], 'go')
  assert.equal(KNOWN_PLANS['tencent/hy4-preview'], 'go')
  assert.equal(KNOWN_PLANS['stealth/ox-alpha'], undefined)
  // tencent/hy3-paid is the upstream rename of the old tencent/Hy3 id.
  assert.equal(KNOWN_PLANS['tencent/hy3-paid'], 'go')
  assert.equal(KNOWN_PLANS['tencent/Hy3'], undefined)
  assert.equal(KNOWN_PLANS['inclusionai/ling-3.0-flash-free'], undefined)
  assert.equal(KNOWN_PLANS['minimax/minimax-m3-free'], undefined)
  assert.equal(KNOWN_PLANS['minimax/minimax-m2.7-free'], undefined)
  // Qwen 3.8 Max 0902, LongCat 2.0 (a free promo until 2026-09-19, paid since) and Muse Spark 1.3 Contributor are all Go-tier.
  assert.equal(KNOWN_PLANS['Qwen/Qwen3.8-Max-0902'], 'go')
  assert.equal(KNOWN_PLANS['meituan/LongCat-2.0'], 'go')
  // The retired free id is gone from the snapshot with the promo.
  assert.equal(KNOWN_PLANS['meituan/LongCat-2.0:free'], undefined)
  // `inclusionai/ling-3.0-flash-sante:free` left the snapshot on 2026-10-16 with
  // the command-code@1.82.4 catalog migration: it is gone from the live
  // `?view=client` catalog, from the pricing page and from the 1.82.4 artifact's
  // own embedded snapshot, so no official source names it any more.
  assert.equal(KNOWN_PLANS['inclusionai/ling-3.0-flash-sante:free'], undefined)
  assert.equal(KNOWN_PLANS['deepseek/deepseek-v4.1-flash'], 'go')
  // command-code@1.67.0: the throughput variant is Go-tier like the rest of the family.
  assert.equal(KNOWN_PLANS['deepseek/deepseek-v4.1-flash-fast'], 'go')
  assert.equal(KNOWN_PLANS['meta/muse-spark-1.3-contributor'], undefined)
  assert.equal(KNOWN_PLANS['meta/muse-spark-1.2-contributor'], undefined)
  // command-code@1.75.0; Mistral Large 4 is on every tier, so its minimum is Go.
  assert.equal(KNOWN_PLANS['mistral/mistral-large-4'], 'go')
  // command-code@1.79.0; the free Glyph Cluster preview is on every tier too.
  assert.equal(KNOWN_PLANS['stealth/glyph-cluster:free'], 'go')
  assert.equal(KNOWN_PLANS['stepfun/Step-5-Preview'], undefined)
  // 2026-12-03 (command-code@1.94.0): Ergo 1.0 is Go, and both new Vision rows
  // start one tier higher at GOAT.
  assert.equal(KNOWN_PLANS['amazon/ergo-1.0'], 'go')
  assert.equal(KNOWN_PLANS['stepfun/Step-5'], 'goat')
  assert.equal(KNOWN_PLANS['zai-org/GLM-5.4'], 'goat')
  assert.equal(KNOWN_PLANS['xiaomi/mimo-v2.6-flash'], 'go')
  assert.equal(KNOWN_PLANS['xiaomi/mimo-v2.6-pro'], 'go')
  // Both retired stealth previews are out of the plan snapshot as well.
  assert.equal(KNOWN_PLANS['stealth/space-bunny-alpha'], undefined)
  assert.equal(KNOWN_PLANS['stealth/pixel-canary'], undefined)
  // GOAT adds a handful of closed/premium models.
  assert.equal(KNOWN_PLANS['google/gemini-3.7-flash'], 'goat')
  assert.equal(KNOWN_PLANS['xai/grok-4.6'], 'goat')
  assert.equal(KNOWN_PLANS['meta/muse-spark-1.2'], 'goat')
  assert.equal(KNOWN_PLANS['gpt-5.6-sol'], 'goat')
  // Grok 4.7 and MiMo V2.6 Pro UltraSpeed are "available on GOAT and above", which is
  // what keeps the GOAT -> Pro -> Provider tier chain a superset.
  assert.equal(KNOWN_PLANS['xai/grok-4.7'], 'goat')
  assert.equal(KNOWN_PLANS['xiaomi/mimo-v2.6-pro-ultraspeed'], 'goat')
  assert.equal(KNOWN_PLANS['google/gemini-3.8-flash'], 'goat')
  assert.equal(KNOWN_PLANS['meta/muse-spark-1.3'], 'goat')
  // command-code@1.68.0: Claude Sonnet 5.5 lands a tier ABOVE its `claude-sonnet-5`
  // predecessor (Pro, below) — individual-go false, individual-goat true.
  assert.equal(KNOWN_PLANS['claude-sonnet-5-5'], 'goat')
  // Pro adds Claude Sonnet/Haiku, GPT-5.x, Gemini 3.5/3.1.
  assert.equal(KNOWN_PLANS['claude-sonnet-5'], 'pro')
  // command-code@1.79.2 lowers Haiku 5.5's minimum plan from Pro to GOAT.
  assert.equal(KNOWN_PLANS['claude-haiku-5-5'], 'goat')
  assert.equal(planLabel('claude-haiku-5-5'), 'GOAT')
  assert.equal(KNOWN_PLANS['gpt-5.4'], 'pro')
  assert.equal(KNOWN_PLANS['google/gemini-3.5-flash'], 'pro')
  // Provider/Max: Claude Opus/Fable and Fugu Ultra are not on lower plans.
  assert.equal(KNOWN_PLANS['claude-opus-5'], 'provider')
  assert.equal(KNOWN_PLANS['claude-fable-5'], 'provider')
  // claude-fable-5-1 is Provider/Max exactly like claude-fable-5: the plan filter must
  // not fail open and show a Provider/Max model to every subscription.
  assert.equal(KNOWN_PLANS['claude-fable-5-1'], 'provider')
  assert.equal(KNOWN_PLANS['sakana/fugu-ultra'], 'provider')
  // command-code@1.71.0: GPT-6.1 Sol is the catalog's FIRST Max-minimum model —
  // every lower tier is false and only individual-max / individual-ultra /
  // teams-pro are true, one step above every Provider row above.
  assert.equal(KNOWN_PLANS['gpt-6.1-sol'], 'max')
  assert.equal(planLabel('gpt-6.1-sol'), 'Max')
  // It sorts strictly after every lower tier, so a Pro account's picker hides it:
  // `compareByPlan` ranks by PLAN_ORDER, and only a free model may outrank it.
  const highestTier = { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }
  assert.ok(
    Object.keys(KNOWN_PLANS).every((id) => id === 'gpt-6.1-sol' || isFreeModel(id) || compareByPlan(highestTier, { id, name: '' }) > 0),
    'a Max-minimum model must sort after every non-free model of lower minimum plan',
  )
  // Its predecessor stays Pro — the two must not collapse into one tier.
  assert.equal(KNOWN_PLANS['gpt-6-sol'], 'pro')
  // command-code@1.80.0: Muse Wonder joins it on Max ("Available on Max and
  // above." — every lower tier false, individual-max/ultra and teams-pro true).
  assert.equal(KNOWN_PLANS['meta/muse-wonder-1.0'], 'max')
  assert.equal(planLabel('meta/muse-wonder-1.0'), 'Max')
  // command-code@1.82.0: Gemini 4 Argon is the Gemini family's first Pro-gated
  // member — one tier ABOVE the Flash models, which stay on Go/GOAT.
  assert.equal(KNOWN_PLANS['google/gemini-4-argon'], 'pro')
  assert.equal(planLabel('google/gemini-4-argon'), 'Pro')
  // command-code@1.82.2: the paid `ling-3.1-flash` inherits the retired promo's
  // Go slot — the pricing page still grants every tier (individual-go through
  // teams-pro).
  assert.equal(KNOWN_PLANS['inclusionai/ling-3.1-flash'], 'go')
  assert.equal(planLabel('inclusionai/ling-3.1-flash'), 'Go')
  assert.equal(KNOWN_PLANS['inclusionai/ling-3.1-flash:free'], undefined)
  // 2026-11-04: the free 1019 promo lapsed and the paid row graduated in place;
  // `minimumPlan: "individual-go"` puts it on Go, and the retired `:free` id is
  // gone from the map.
  assert.equal(KNOWN_PLANS['inclusionai/ling-3.1-flash-1019'], 'go')
  assert.equal(planLabel('inclusionai/ling-3.1-flash-1019'), 'Go')
  assert.equal(KNOWN_PLANS['inclusionai/ling-3.1-flash-1019:free'], undefined)
  // 2026-11-25: Inkling 2 Mini is Go on every source and Gemini 4 Neon is
  // Pro-only like its Argon/Carbon siblings. The retired free Inkling 2 Small
  // and Crouton Alpha rows are absent from the picker-facing map.
  assert.equal(KNOWN_PLANS['thinkingmachines/inkling-2-small:free'], undefined)
  assert.equal(planLabel('thinkingmachines/inkling-2-small:free'), undefined)
  assert.equal(KNOWN_PLANS['thinkingmachines/inkling-2-mini'], 'go')
  assert.equal(planLabel('thinkingmachines/inkling-2-mini'), 'Go')
  assert.equal(KNOWN_PLANS['google/gemini-4-carbon'], 'pro')
  assert.equal(planLabel('google/gemini-4-carbon'), 'Pro')
  assert.equal(KNOWN_PLANS['google/gemini-4-neon'], 'pro')
  assert.equal(planLabel('google/gemini-4-neon'), 'Pro')
  assert.equal(KNOWN_PLANS['stealth/crouton-alpha'], undefined)
  // 2026-10-24: Kimi K3.1 Pro is Go on every source — `minimumPlan:
  // "individual-go"` in the live catalog and `"all": true` in the pricing page's
  // embedded availability, so it appears on the go/goat/pro plan pages alike.
  assert.equal(KNOWN_PLANS['moonshotai/Kimi-K3.1-Pro'], 'go')
  assert.equal(planLabel('moonshotai/Kimi-K3.1-Pro'), 'Go')
  // 2026-12-30 (catalog-only sync): Kimi K3.2 Flash lands on Go and the
  // retired Kimi K2.6 leaves the picker-facing map.
  assert.equal(KNOWN_PLANS['moonshotai/Kimi-K3.2-Flash'], 'go')
  assert.equal(planLabel('moonshotai/Kimi-K3.2-Flash'), 'Go')
  assert.equal(KNOWN_PLANS['moonshotai/Kimi-K2.6'], undefined)
  // 2026-10-27: GPT-6.1 Terra is Pro-only — `minimumPlan: "individual-pro"` in
  // the live catalog, go / go-v1 / goat false and Pro and above true.
  assert.equal(KNOWN_PLANS['gpt-6.1-terra'], 'pro')
  assert.equal(planLabel('gpt-6.1-terra'), 'Pro')
  // 2026-11-16 (catalog-only sync): Go on the pricing page and on both official
  // model pages ("Go and above"), with every lower tier available too.
  assert.equal(KNOWN_PLANS['Qwen/Qwen4-Max'], 'go')
  assert.equal(planLabel('Qwen/Qwen4-Max'), 'Go')
  assert.equal(KNOWN_PLANS['tencent/hy4-flash'], 'go')
  assert.equal(planLabel('tencent/hy4-flash'), 'Go')
  // 2026-12-04 (catalog-only sync): Flint 1.1 replaces retired v1.0, and all
  // five new catalog rows start at Go.
  assert.equal(KNOWN_PLANS['recursive/flint-v1.0:free'], undefined)
  assert.equal(KNOWN_PLANS['recursive/flint-v1.1:free'], 'go')
  assert.equal(planLabel('recursive/flint-v1.1:free'), 'Go')
  assert.equal(KNOWN_PLANS['minimax/minimax-m4'], 'go')
  assert.equal(KNOWN_PLANS['thinkingmachines/inkling-2-small'], 'go')
  assert.equal(KNOWN_PLANS['reflection/beam-contributor:free'], 'go')
  assert.equal(KNOWN_PLANS['subquadratic/subq-savant-1.4'], 'go')
  // 2026-12-09 (command-code@1.96.1 + catalog sync): all four new ids started
  // at Go. Crux Alpha returned on 2026-12-24 when its FREE deal was extended,
  // and Tencent Hy4.1 Flash also starts at Go.
  assert.equal(KNOWN_PLANS['stealth/crux-alpha:free'], 'go')
  assert.equal(planLabel('stealth/crux-alpha:free'), 'Go')
  assert.equal(KNOWN_PLANS['tencent/hy4.1-flash'], 'go')
  assert.equal(planLabel('tencent/hy4.1-flash'), 'Go')
  assert.equal(KNOWN_PLANS['meta/muse-ember-1.1'], 'go')
  assert.equal(KNOWN_PLANS['meta/muse-ember-1.1:free'], undefined)
  assert.equal(KNOWN_PLANS['stealth/tinsel-alpha:free'], undefined)
  assert.equal(KNOWN_PLANS['subquadratic/subq-savant-1.4:free'], undefined)
  assert.equal(KNOWN_PLANS['mistral/mistral-5-flash'], 'go')
  assert.equal(KNOWN_PLANS['mistral/mistral-5-nano'], 'go')
  // 2026-12-21 (command-code@1.100.1 + catalog sync): Gemini Helium requires
  // GOAT (`minimumPlan: "individual-goat"` in the live catalog).
  assert.equal(KNOWN_PLANS['google/gemini-helium'], 'goat')
  assert.equal(planLabel('google/gemini-helium'), 'GOAT')
  // 2026-12-22 (catalog-first sync, CLI stays 1.100.1): Claude Sonnet 5.6 is
  // GOAT, Claude Opus 5.6 is Provider, and SubQ Savant 1.5 starts at Go.
  assert.equal(KNOWN_PLANS['claude-sonnet-5-6'], 'goat')
  assert.equal(planLabel('claude-sonnet-5-6'), 'GOAT')
  assert.equal(KNOWN_PLANS['claude-opus-5-6'], 'provider')
  assert.equal(planLabel('claude-opus-5-6'), 'Provider')
  assert.equal(KNOWN_PLANS['subquadratic/subq-savant-1.5'], 'go')
  assert.equal(planLabel('subquadratic/subq-savant-1.5'), 'Go')
  // 2026-11-18 (1.89.3 sync): Hy4 is Go on catalog, artifact registry row and
  // pricing availability alike; the OpenAI 6.2 pair splits the tiers its
  // predecessors held — Sol at Pro, Astra at Provider.
  assert.equal(KNOWN_PLANS['tencent/hy4'], 'go')
  assert.equal(planLabel('tencent/hy4'), 'Go')
  assert.equal(KNOWN_PLANS['gpt-6.2-sol'], 'pro')
  assert.equal(planLabel('gpt-6.2-sol'), 'Pro')
  assert.equal(KNOWN_PLANS['gpt-6.2-astra'], 'provider')
  assert.equal(planLabel('gpt-6.2-astra'), 'Provider')
  // 2026-12-17 (command-code@1.99.0 + catalog sync): Provider and above.
  assert.equal(KNOWN_PLANS['gpt-6.3-astra'], 'provider')
  assert.equal(planLabel('gpt-6.3-astra'), 'Provider')
  // Labels match the official tier names.
  assert.equal(planLabel('MiniMaxAI/MiniMax-M3'), 'Go')
  assert.equal(planLabel('claude-sonnet-5'), 'Pro')
  assert.equal(planLabel('claude-opus-5'), 'Provider')
  assert.equal(planLabel('some-future-model'), undefined)
})

test('known deals snapshot has anchors and expiry-aware labels', () => {
  // DeepSeek V4 Pro's 75% off deal lapsed on 2026-08-16 16:00 UTC when DeepSeek moved
  // to peak/off-peak pricing, so it left the snapshot (see KNOWN_PEAK_PRICING).
  assert.equal(KNOWN_DEALS['deepseek/deepseek-v4-pro'], undefined)
  // 2026-11-10: the free Beam preview was retired — the row went `hidden` in
  // `?view=client`, left the default catalog view, and the pricing page (deal
  // list included), the models docs page and all four plan pages dropped it — so
  // its FREE entry is removed and `isFreeModel` stops ranking it, the same path
  // the Laguna / Ling / MiniMax / Ornith free twins took.
  assert.equal(KNOWN_DEALS['reflection/beam:free'], undefined)
  assert.equal(isFreeModel('reflection/beam:free'), false)
  // Neither the retired stealth/ox-alpha nor its z-ai/glm-5.3-flash successor has a deal.
  assert.equal(KNOWN_DEALS['stealth/ox-alpha'], undefined)
  assert.equal(KNOWN_DEALS['z-ai/glm-5.3-flash'], undefined)
  // The retired MiniMax free promos were removed from the snapshot entirely rather than
  // left to lapse on their old 2026-09-05 expiry.
  assert.equal(KNOWN_DEALS['minimax/minimax-m3-free'], undefined)
  assert.equal(KNOWN_DEALS['minimax/minimax-m2.7-free'], undefined)
  // Gemini 3.7 Flash's 50% off deal was retired; the model shows at full price.
  assert.equal(KNOWN_DEALS['google/gemini-3.7-flash'], undefined)
  // LongCat 2.0's free promo ended 2026-09-19, so the FREE entry was removed rather
  // than left to badge a model the catalog now serves paid.
  assert.equal(KNOWN_DEALS['meituan/LongCat-2.0:free'], undefined)
  assert.equal(KNOWN_DEALS['meituan/LongCat-2.0'], undefined)
  // 2026-11-06: the free Laguna S 2.1 row was retired in command-code@1.88.4
  // (`hidden` in `?view=client`, dropped from the models/pricing/plan pages and
  // the deal list), so its FREE entry is removed and `isFreeModel` stops
  // ranking it — the same path the Ling/MiniMax/Ornith free twins took.
  assert.equal(KNOWN_DEALS['poolside/laguna-s-2.1-free'], undefined)
  assert.equal(isFreeModel('poolside/laguna-s-2.1-free'), false)
  // Ling 3.0 Flash Sante's free deal went with the model on 2026-10-16 (see the
  // plan snapshot above); its paid graduation `ling-3.1-flash` carries no deal.
  assert.equal(KNOWN_DEALS['inclusionai/ling-3.0-flash-sante:free'], undefined)
  // Grok 4.7's 40% off launch deal ran to 2026-09-27T23:59:59.999Z and the
  // pricing page dropped it: the entry is REMOVED rather than left to lapse, so
  // it never badges a model the catalog now serves at its list price.
  assert.equal(KNOWN_DEALS['xai/grok-4.7'], undefined)
  // Ling 3.1 Flash's free "while it lasts" promo (command-code@1.70.0) ended
  // with command-code@1.82.2: the row is hidden, it left the pricing page, and
  // its paid graduation is priced normally — so the FREE entry is REMOVED rather
  // than left to badge a model that is no longer free.
  assert.equal(KNOWN_DEALS['inclusionai/ling-3.1-flash:free'], undefined)
  assert.equal(KNOWN_DEALS['inclusionai/ling-3.1-flash'], undefined)
  assert.equal(isFreeModel('inclusionai/ling-3.1-flash'), false)
  // 2026-11-04: the Ling 3.1 Flash 1019 free promo ended at `2026-11-03T16:00Z`,
  // the row went `hidden` and the pricing page dropped it, so the deal is
  // removed outright (the same path its MiniMax and Ornith siblings took) and
  // `isFreeModel` stops ranking the retired id as free.
  assert.equal(KNOWN_DEALS['inclusionai/ling-3.1-flash-1019:free'], undefined)
  assert.equal(isFreeModel('inclusionai/ling-3.1-flash-1019:free'), false)
  // The paid graduation is priced normally and carries no deal.
  assert.equal(KNOWN_DEALS['inclusionai/ling-3.1-flash-1019'], undefined)
  // 2026-11-25: the retired free Inkling 2 Small row has no badge left; its
  // ZDR verdict is unchanged, but it no longer leads the free-model sort.
  // 2026-12-04 (catalog-only sync): Flint 1.1 replaces retired v1.0, and
  // Beam 1.0 Contributor launches alongside it — both undated 100%-off FREE
  // ("while the free tier lasts", 1,000 requests/day), no end instant.
  assert.equal(KNOWN_DEALS['recursive/flint-v1.0:free'], undefined)
  assert.equal(isFreeModel('recursive/flint-v1.0:free'), false)
  assert.equal(KNOWN_DEALS['recursive/flint-v1.1:free']?.label, 'FREE')
  assert.equal(KNOWN_DEALS['recursive/flint-v1.1:free']?.free, true)
  assert.equal(KNOWN_DEALS['recursive/flint-v1.1:free']?.expiresAt, undefined)
  assert.equal(isFreeModel('recursive/flint-v1.1:free'), true)
  assert.equal(KNOWN_DEALS['reflection/beam-contributor:free']?.label, 'FREE')
  assert.equal(KNOWN_DEALS['reflection/beam-contributor:free']?.free, true)
  assert.equal(KNOWN_DEALS['reflection/beam-contributor:free']?.expiresAt, undefined)
  assert.equal(isFreeModel('reflection/beam-contributor:free'), true)
  assert.equal(KNOWN_DEALS['stealth/crouton-alpha'], undefined)
  assert.equal(isFreeModel('stealth/crouton-alpha'), false)
  // command-code@1.79.0; the free Glyph Cluster preview carries the same
  // permanent-style terms as its Ling predecessors — 100% off "Free while the
  // preview lasts" with no published end date, so no `expiresAt` to lapse.
  assert.equal(KNOWN_DEALS['stealth/glyph-cluster:free']?.label, 'FREE')
  assert.equal(KNOWN_DEALS['stealth/glyph-cluster:free']?.free, true)
  assert.equal(KNOWN_DEALS['stealth/glyph-cluster:free']?.expiresAt, undefined)
  assert.equal(isFreeModel('stealth/glyph-cluster:free'), true)
  // 2026-12-17 (catalog sync): Crux Alpha's FREE deal was dated to expire at
  // 2026-12-22T00:00:00Z. It was removed at that expiry; on 2026-12-24 it
  // returned with the deal extended to 2027-01-05T00:00:00Z and a 1,000
  // requests/day cap, so it ranks as free again.
  assert.equal(KNOWN_DEALS['stealth/crux-alpha:free']?.label, 'FREE')
  assert.equal(KNOWN_DEALS['stealth/crux-alpha:free']?.free, true)
  assert.equal(KNOWN_DEALS['stealth/crux-alpha:free']?.expiresAt, '2027-01-05T00:00:00Z')
  assert.equal(isFreeModel('stealth/crux-alpha:free'), true)
  // Muse Ember 1.1's :free twin (expired 2026-12-15) and Tinsel Alpha's FREE
  // deal had already been retired with their hidden rows.
  assert.equal(KNOWN_DEALS['meta/muse-ember-1.1'], undefined)
  assert.equal(KNOWN_DEALS['meta/muse-ember-1.1:free'], undefined)
  assert.equal(isFreeModel('meta/muse-ember-1.1:free'), false)
  assert.equal(KNOWN_DEALS['stealth/tinsel-alpha:free'], undefined)
  assert.equal(isFreeModel('stealth/tinsel-alpha:free'), false)
  assert.equal(KNOWN_DEALS['subquadratic/subq-savant-1.4'], undefined)
  assert.equal(isFreeModel('subquadratic/subq-savant-1.4'), false)
  assert.equal(KNOWN_DEALS['subquadratic/subq-savant-1.4:free'], undefined)
  assert.equal(isFreeModel('subquadratic/subq-savant-1.4:free'), false)
  // GPT-6.1 Sol (command-code@1.71.0) ships at full price with no promotion.
  assert.equal(KNOWN_DEALS['gpt-6.1-sol'], undefined)
  // The pricing page still embeds an already-expired (2026-06-22)
  // `qwen-3.7-max-2x-usage` record its own Deals section does not list, so it stays
  // out of the snapshot — the rate row already carries the discounted figures.
  assert.equal(KNOWN_DEALS['Qwen/Qwen3.7-Max'], undefined)
  // Both stealth previews carried the identical permanent-style terms ("Free
  // while the stealth preview lasts", 100% off, no expiresAt) until they were
  // retired — Pixel Canary on 2026-10-01, Space Bunny Alpha on 2026-10-06. The
  // deals left the snapshot with the models, so `isFreeModel()` must stop
  // reporting both free.
  assert.equal(KNOWN_DEALS['stealth/pixel-canary'], undefined)
  assert.equal(isFreeModel('stealth/pixel-canary'), false)
  assert.equal(KNOWN_DEALS['stealth/space-bunny-alpha'], undefined)
  assert.equal(isFreeModel('stealth/space-bunny-alpha'), false)
})

test('dealLabel() hides a deal after its expiry date', () => {
  // The retired MiniMax free promos were removed from the snapshot, so they report no label at any time.
  assert.equal(dealLabel('minimax/minimax-m3-free', Date.parse('2026-09-05T12:00:00Z')), undefined)
  assert.equal(dealLabel('minimax/minimax-m3-free', Date.parse('2026-09-06T00:00:00Z')), undefined)
  assert.equal(dealLabel('minimax/minimax-m2.7-free', Date.parse('2026-09-06T00:00:00Z')), undefined)
  // Permanent deals are unaffected by any time.
  assert.equal(dealLabel('MiniMaxAI/MiniMax-M3', Date.parse('2030-01-01T00:00:00Z')), '50% off')
  // DeepSeek V4 Pro's deal was removed after it lapsed; the model is peak/off-peak priced now.
  assert.equal(dealLabel('deepseek/deepseek-v4-pro', Date.parse('2026-08-15T00:00:00Z')), undefined)
  // Beam 1.0 (Free) was retired on 2026-11-10 with no expiry date in play, so
  // there is no label at any time (see KNOWN_DEALS).
  assert.equal(dealLabel('reflection/beam:free', Date.parse('2030-01-01T00:00:00Z')), undefined)
  // Laguna S 2.1's free promo was retired on 2026-11-06, so there is no label at
  // any time (see KNOWN_DEALS).
  assert.equal(dealLabel('poolside/laguna-s-2.1-free', Date.parse('2030-01-01T00:00:00Z')), undefined)
  // Grok 4.7's 40% off launch deal lapsed 2026-09-27T23:59:59.999Z and was then
  // removed from the page, so there is no label at any time.
  assert.equal(dealLabel('xai/grok-4.7', Date.parse('2026-09-21T00:00:00Z')), undefined)
  assert.equal(dealLabel('xai/grok-4.7', Date.parse('2026-09-27T12:00:00Z')), undefined)
  assert.equal(dealLabel('xai/grok-4.7', Date.parse('2026-09-28T00:00:00Z')), undefined)
  // Ling 3.1 Flash's promo is gone, so there is no label at any time.
  assert.equal(dealLabel('inclusionai/ling-3.1-flash:free', Date.parse('2030-01-01T00:00:00Z')), undefined)
  assert.equal(dealLabel('inclusionai/ling-3.1-flash', Date.parse('2030-01-01T00:00:00Z')), undefined)
  assert.equal(dealLabel('claude-sonnet-5'), undefined)
  // Gemini 3.7 Flash's deal was retired: no label at any time.
  assert.equal(dealLabel('google/gemini-3.7-flash', Date.parse('2026-12-31T12:00:00Z')), undefined)
  // Dated free promos hide on their exact UTC expiry boundary.
  // SubQ Savant's dated free promo was retired on 2026-12-18 (row hidden and
  // removed from KNOWN_DEALS), so it reports no label at any time.
  assert.equal(dealLabel('subquadratic/subq-savant-1.4:free', Date.parse('2026-12-17T07:59:59Z')), undefined)
  // Crux Alpha's FREE deal returned on 2026-12-24 with a 2027-01-05T00:00:00Z
  // expiry: it stays live past the old December boundary and hides exactly at
  // the new one.
  assert.equal(dealLabel('stealth/crux-alpha:free', Date.parse('2026-12-22T00:00:00Z')), 'FREE')
  assert.equal(dealLabel('stealth/crux-alpha:free', Date.parse('2027-01-04T23:59:59.999Z')), 'FREE')
  assert.equal(dealLabel('stealth/crux-alpha:free', Date.parse('2027-01-05T00:00:00Z')), undefined)
  assert.equal(dealLabel('meta/muse-ember-1.1:free', Date.parse('2026-12-14T23:59:59Z')), undefined)
})

test('formatContext() renders compact human sizes', () => {
  assert.equal(formatContext(1_000_000), '1M')
  assert.equal(formatContext(1_050_000), '1.1M')
  // 1048576 (Gemini) rounds to a clean 1M, not 1.0M.
  assert.equal(formatContext(1_048_576), '1M')
  assert.equal(formatContext(256_000), '256K')
  // 262144 (Tencent Hy3's real value) displays as 262K, matching the pricing page.
  assert.equal(formatContext(262_144), '262K')
  assert.equal(formatContext(200_000), '200K')
  assert.equal(formatContext(500), '500')
  assert.equal(formatContext(undefined), undefined)
  assert.equal(formatContext(0), undefined)
})

test('capabilityDescription() composes plan, deal, Image, context', () => {
  // Free model without Vision: no Image marker. (`reflection/beam:free` held
  // this case until its 2026-11-10 retirement; Glyph Cluster is the remaining
  // text-only free preview, and 256K is its catalog window.)
  assert.equal(capabilityDescription('stealth/glyph-cluster:free', 256_000), 'Go · FREE · 256K')
  // LongCat 2.0 has been paid since its promo ended — text-only, 1M, so no deal and no Image marker.
  assert.equal(capabilityDescription('meituan/LongCat-2.0', 1_048_576), 'Go · 1M')
  // Discounted Image model with context.
  assert.equal(capabilityDescription('MiniMaxAI/MiniMax-M3', 1_000_000), 'Go · 50% off · Image · 1M')
  // Text-only model: no Image marker. DeepSeek V4 Flash carries time-of-day
  // pricing; a fixed off-peak time (17:00 UTC) shows the `Half` marker.
  assert.equal(
    capabilityDescription('deepseek/deepseek-v4-flash', 1_000_000, Date.parse('2026-08-17T17:00:00Z')),
    'Go · Half · 1M',
  )
  // Peak rates apply Monday–Friday only: 02:30 UTC is `Peak` on a Monday
  // (2026-08-17) but `Half` on the Saturday before it (2026-08-15).
  assert.equal(
    capabilityDescription('deepseek/deepseek-v4-flash', 1_000_000, Date.parse('2026-08-17T02:30:00Z')),
    'Go · Peak · 1M',
  )
  // DeepSeek V4.1 Flash: a Go-tier Image model on the same hourly schedule.
  assert.equal(
    capabilityDescription('deepseek/deepseek-v4.1-flash', 1_000_000, Date.parse('2026-08-17T02:30:00Z')),
    'Go · Peak · Image · 1M',
  )
  assert.equal(
    capabilityDescription('deepseek/deepseek-v4.1-flash', 1_000_000, Date.parse('2026-08-17T17:00:00Z')),
    'Go · Half · Image · 1M',
  )
  assert.equal(
    capabilityDescription('deepseek/deepseek-v4-flash', 1_000_000, Date.parse('2026-08-15T02:30:00Z')),
    'Go · Half · 1M',
  )
  // V4 Flash Fast is flat-priced: no peak/off-peak marker at any hour.
  assert.equal(
    capabilityDescription('deepseek/deepseek-v4-flash-fast', 1_000_000, Date.parse('2026-08-17T02:30:00Z')),
    'Go · 1M',
  )
  // Expired deal vanishes from the composition.
  assert.equal(
    capabilityDescription('google/gemini-3.7-flash', 1_000_000, Date.parse('2027-01-01T00:00:00Z')),
    'GOAT · Image · 1M',
  )
  // No plan knowledge -> bare parts only.
  assert.equal(capabilityDescription('some-future-model', undefined), '')
})

test('peakPricingState/Label report the current UTC peak/off-peak window', () => {
  // All DeepSeek hourly-priced models are in the time-of-day pricing snapshot; the V4
  // Flash Vision variant and V4.1 Flash share V4 Flash's windows per the pricing page.
  assert.ok(KNOWN_PEAK_PRICING.has('deepseek/deepseek-v4-pro'))
  assert.ok(KNOWN_PEAK_PRICING.has('deepseek/deepseek-v4-flash'))
  assert.ok(KNOWN_PEAK_PRICING.has('deepseek/deepseek-v4-flash-vision-exp'))
  assert.ok(KNOWN_PEAK_PRICING.has('deepseek/deepseek-v4.1-flash'))
  // DeepSeek V4 Flash Fast is NOT hourly-priced: the pricing page's embedded model JSON
  // gives it a flat rate and no `timeOfDay` block, so it must carry no Peak/Half marker.
  assert.ok(!KNOWN_PEAK_PRICING.has('deepseek/deepseek-v4-flash-fast'))
  assert.equal(
    peakPricingState('deepseek/deepseek-v4-flash-fast', Date.parse('2026-08-17T02:30:00Z')),
    undefined,
  )
  assert.equal(
    peakPricingLabel('deepseek/deepseek-v4-flash-fast', Date.parse('2026-08-17T02:30:00Z')),
    undefined,
  )
  // Non-peak-priced models report no state. Qwen 3.8 Max only looks annotated: in the
  // flattened pricing page its hover annotation actually belongs to the V4 Flash
  // Vision row above it. Same for tencent/hy4-preview, priced per token.
  assert.ok(!KNOWN_PEAK_PRICING.has('Qwen/Qwen3.8-Max'))
  assert.ok(!KNOWN_PEAK_PRICING.has('tencent/hy4-preview'))
  // command-code@1.67.0's DeepSeek V4.1 Flash Fast carries its own `timeOfDay` block
  // (off-peak $0.16/$0.58, peak $0.32/$1.16), so it joins the membership set and gets
  // the same Peak/Half label as its siblings.
  assert.ok(KNOWN_PEAK_PRICING.has('deepseek/deepseek-v4.1-flash-fast'))
  assert.equal(
    peakPricingLabel('deepseek/deepseek-v4.1-flash-fast', Date.parse('2026-08-17T02:30:00Z')),
    'Peak',
  )
  assert.equal(
    peakPricingLabel('deepseek/deepseek-v4.1-flash-fast', Date.parse('2026-08-17T17:30:00Z')),
    'Half',
  )
  assert.equal(peakPricingState('claude-sonnet-5', Date.parse('2026-08-17T17:00:00Z')), undefined)
  assert.equal(peakPricingLabel('claude-sonnet-5', Date.parse('2026-08-17T17:00:00Z')), undefined)

  // Official windows: peak 01:00–04:00 and 06:00–10:00 UTC, off-peak
  // otherwise, Monday–Friday only. 2026-08-17 is a Monday.
  const peak = (h: number) => Date.parse(`2026-08-17T${String(h).padStart(2, '0')}:30:00Z`)
  assert.equal(peakPricingState('deepseek/deepseek-v4-flash', peak(2)), 'peak')
  assert.equal(peakPricingLabel('deepseek/deepseek-v4-flash', peak(2)), 'Peak')
  assert.equal(peakPricingState('deepseek/deepseek-v4-flash', peak(8)), 'peak')
  assert.equal(peakPricingLabel('deepseek/deepseek-v4-flash', peak(8)), 'Peak')
  assert.equal(peakPricingState('deepseek/deepseek-v4-flash', peak(17)), 'off-peak')
  assert.equal(peakPricingLabel('deepseek/deepseek-v4-flash', peak(17)), 'Half')
  assert.equal(peakPricingState('deepseek/deepseek-v4-flash', peak(0)), 'off-peak')
  assert.equal(peakPricingState('deepseek/deepseek-v4-flash', peak(4)), 'off-peak')
  assert.equal(peakPricingState('deepseek/deepseek-v4-flash', peak(10)), 'off-peak')
  // The boundary hours: 03:59 is still peak, 04:00 is off-peak.
  assert.equal(
    peakPricingState('deepseek/deepseek-v4-pro', Date.parse('2026-08-17T03:59:59Z')),
    'peak',
  )
  assert.equal(
    peakPricingState('deepseek/deepseek-v4-pro', Date.parse('2026-08-17T04:00:00Z')),
    'off-peak',
  )
  // Weekends are charged completely off-peak for all 24 hours: the same peak
  // hours on a Saturday (2026-08-15) and Sunday (2026-08-16) are `Half`.
  for (const weekendHour of [2, 8, 17]) {
    for (const weekendDay of ['2026-08-15', '2026-08-16']) {
      const at = Date.parse(`${weekendDay}T${String(weekendHour).padStart(2, '0')}:30:00Z`)
      assert.equal(peakPricingState('deepseek/deepseek-v4-flash', at), 'off-peak')
      assert.equal(peakPricingLabel('deepseek/deepseek-v4-flash', at), 'Half')
    }
  }
  // Peak is 7 hours on a weekday (01-03 + 06-09 = 3 + 4) and 0 on a weekend:
  // 35 hours across a full Monday–Sunday week.
  let weekdayPeakHours = 0
  for (let h = 0; h < 24; h++) {
    if (peakPricingState('deepseek/deepseek-v4-flash', peak(h)) === 'peak') weekdayPeakHours++
  }
  assert.equal(weekdayPeakHours, 7)
  let weekendPeakHours = 0
  for (const weekendDay of ['2026-08-15', '2026-08-16']) {
    for (let h = 0; h < 24; h++) {
      const at = Date.parse(`${weekendDay}T${String(h).padStart(2, '0')}:30:00Z`)
      if (peakPricingState('deepseek/deepseek-v4-flash', at) === 'peak') weekendPeakHours++
    }
  }
  assert.equal(weekendPeakHours, 0)
  let weekPeakHours = 0
  for (const day of ['2026-08-17', '2026-08-18', '2026-08-19', '2026-08-20', '2026-08-21', '2026-08-22', '2026-08-23']) {
    for (let h = 0; h < 24; h++) {
      const at = Date.parse(`${day}T${String(h).padStart(2, '0')}:30:00Z`)
      if (peakPricingState('deepseek/deepseek-v4-flash', at) === 'peak') weekPeakHours++
    }
  }
  assert.equal(weekPeakHours, 35)
})

test('isPeakPricingHour() answers the model-independent half of the same rule', () => {
  // The composer's session-cost readout prices against the price table's own `peak`
  // blocks, so it needs the hour test WITHOUT a model membership check — and it must
  // agree with `peakPricingState()` on every hour, or the label and the rate diverge.
  const peak = (h: number) => Date.parse(`2026-08-17T${String(h).padStart(2, '0')}:30:00Z`)
  for (let h = 0; h < 24; h++) {
    const expected = peakPricingState('deepseek/deepseek-v4-flash', peak(h)) === 'peak'
    assert.equal(isPeakPricingHour(peak(h)), expected, `hour ${h}`)
  }
  // Weekends are off-peak for all 24 hours, exactly as above.
  for (const day of ['2026-08-15', '2026-08-16']) {
    for (let h = 0; h < 24; h++) {
      const at = Date.parse(`${day}T${String(h).padStart(2, '0')}:30:00Z`)
      assert.equal(isPeakPricingHour(at), false, `${day} hour ${h}`)
    }
  }
  // End-exclusive on both edges, same boundaries the snapshot documents.
  assert.equal(isPeakPricingHour(Date.parse('2026-08-17T00:59:59Z')), false)
  assert.equal(isPeakPricingHour(Date.parse('2026-08-17T01:00:00Z')), true)
  assert.equal(isPeakPricingHour(Date.parse('2026-08-17T03:59:59Z')), true)
  assert.equal(isPeakPricingHour(Date.parse('2026-08-17T04:00:00Z')), false)
  assert.equal(isPeakPricingHour(Date.parse('2026-08-17T09:59:59Z')), true)
  assert.equal(isPeakPricingHour(Date.parse('2026-08-17T10:00:00Z')), false)
  // The windows ship to the browser with the price table, so they are part of
  // the wire contract rather than a private constant.
  assert.deepEqual(PEAK_HOUR_RANGES, [[1, 4], [6, 10]])
})

test('CLI version and API base constants are stable', () => {
  // The version rides every request as `x-command-code-version`. The per-release sync
  // record — what each upstream version added and what was re-verified unchanged — lives
  // in CHANGELOG.md (whose newest published entry may lag the pinned constant); this
  // assertion pins the constant only.
  assert.equal(COMMAND_CODE_CLI_VERSION, '1.100.3')
  assert.equal(DEFAULT_API_BASE, 'https://api.commandcode.ai')
})

test('resolveAuthFileApiKey is safe without an auth file', async () => {
  // `homedir` is not injectable, so exercise the no-throw contract directly: with or
  // without a `~/.commandcode/auth.json` on this machine it must not throw.
  let threw = false
  try {
    const value = resolveAuthFileApiKey()
    assert.ok(value === undefined || typeof value === 'string')
  } catch {
    threw = true
  }
  assert.equal(threw, false)
})
