/**
 * Static capability snapshot for the Command Code provider: model →
 * reasoning-effort levels, vision/thinking flags, model → minimum plan tier,
 * subscription-plan labels, deals, release badges, and hourly (peak/off-peak) pricing.
 *
 * Everything here is synced from official sources — the command-code CLI
 * bundle's model table (`dist/cli.mjs`, re-verified at command-code@1.89.1), the
 * live model catalog (`GET /provider/v1/models?view=client`, the authority for
 * capability fields since 1.82.4), and the official plan/pricing/model docs; see
 * the dsh-commandcode-upstream skill for the extraction procedures. The
 * 2026-10-21 sync moved the CLI from 1.84.0 to 1.86.1 and picked up the Ornith
 * 1.5 122B launch pair in the catalog, the ZDR exclusion-set prune and the
 * MiniMax M3.1 Flash promo extension; the follow-up check later that day moved
 * the pinned constant to 1.86.3 (request header only). The 2026-10-22 check
 * moved it to 1.87.1 (one output-limit row: `thinkingmachines/inkling-small`),
 * and the 2026-10-23 check to 1.87.3 with every snapshot unchanged apart from
 * the four retired catalog rows. The 2026-10-24 check moves it to 1.88.0 — a
 * silent artifact-only release — and picks up the one row that did move in the
 * catalog: Kimi K3.1 Pro (`moonshotai/Kimi-K3.1-Pro`, 1M context, text + image,
 * efforts `low/high/max`, Go tier, `$2/$10/$0.2`). The 1.88.0 artifact does not
 * name that row yet; the default catalog, `?view=client`, the models docs page
 * and the pricing page all do, so the capability fields come from the catalog
 * as usual. The 2026-10-27 check finds the CLI still at 1.88.0 and one more
 * catalog-only addition, GPT-6.1 Terra (`gpt-6.1-terra`): 1.05M context, text +
 * image, the same five-level effort set, Pro tier, `$1/$5` up to a 272K context
 * step and `$2/$7.5` beyond. The 2026-10-28 check moves the constant to 1.88.1,
 * whose registry now names both catalog-only rows (Kimi K3.1 Pro and GPT-6.1
 * Terra) with efforts and context identical to this snapshot, so no table
 * changes. The 2026-10-31 check moves it to 1.88.2 — the npm package's own
 * CHANGELOG names its sole change as a launch-crash fix after a fresh install
 * or update — and again leaves every table here identical; that round's only
 * data change is two per-model allowances in ./model-prices.ts. The 2026-11-05
 * check moves it to 1.88.3, whose npm CHANGELOG only bumps dependencies while
 * its artifact tables catch up with the catalog rows already synced here (Ling
 * 1019 and Crouton Alpha) and its ZDR exception set finally equals the
 * catalog's verdict, 19 == 19; no table below changes. The 2026-11-06 check
 * moves it to 1.88.4, whose npm CHANGELOG names DeepSeek V4.1 Flash as the
 * default model, the retirement of the free Laguna S 2.1 row and a CLI
 * login-instruction refactor. Only the retirement reaches this file: the
 * `poolside/laguna-s-2.1-free` id leaves four maps (`KNOWN_PLANS`,
 * `KNOWN_THINKING_MODELS`, `KNOWN_DEALS` and the generated
 * `MODEL_OUTPUT_TOKEN_LIMITS`, which follows `KNOWN_PLANS`), while
 * `KNOWN_NON_ZDR_MODELS` keeps it: both sources still serve its `zdr:false`
 * verdict, and retirement alone is not coverage evidence. The catalog's model
 * rows are unchanged; only its `roles` map switches the default,
 * title-generation and tool-description roles from DeepSeek V4 Flash to V4.1
 * Flash. The 2026-11-07 check moves the pinned constant to 1.88.5 (one CLI
 * login fix, no protocol change) and picks up the catalog's single new row,
 * `deepseek/deepseek-v4.1-flash-ultrafast`: GOAT tier, 1M context, text + image,
 * efforts `off/low/high/max`, `zdr:true`, no deal and no peak schedule. It
 * enters `KNOWN_PLANS`, `KNOWN_EFFORTS`, `KNOWN_IMAGE_MODELS` and the vendored
 * price table; `KNOWN_NON_ZDR_MODELS` stays at 19 and every other map is
 * unchanged. The 2026-11-10 check finds the CLI still at 1.88.5 and the drift
 * entirely server-side: the catalog moves to 97 default-view rows and 112
 * `?view=client` rows with two new ids — Claude Fable 5.2
 * (`claude-fable-5-2`, Provider-tier flagship, 1M context, text + image, the
 * five-level effort set, `zdr:false`, five rates) and Muse Ember
 * (`meta/muse-ember`, Go tier, 1,048,576 context, text + image + file, the same
 * five levels, `zdr:true`) — while the free Beam preview
 * (`reflection/beam:free`) goes `hidden` and leaves the default view, the
 * pricing page, the models docs page and all four plan pages: it leaves
 * `KNOWN_PLANS`, `KNOWN_EFFORTS` and `KNOWN_DEALS`, but `KNOWN_NON_ZDR_MODELS`
 * keeps it (both sources still serve `zdr:false`). Fable 5.2 joins that ZDR
 * set: the artifact does not name it, `?view=client` serves `zdr:false`, and
 * the union rule is the membership this file mirrors. The 2026-11-13 check adds
 * Gemini 4 Carbon at Pro and the free Inkling 2 Small row at Go (both
 * catalog-first) and retires the free Crouton Alpha preview, taking the maps to
 * 98 / 72 / 78 / 21 / 3. The 2026-11-16 check is the first CLI move since
 * 1.88.5 — 1.88.5 -> 1.89.1 — and moves NO capability table: `catalogVersion`
 * is still `709028a9…` (98 default-view rows, 114 `?view=client` rows, the same
 * sixteen `hidden` ones), every plan tier, effort list, vision flag, ZDR
 * verdict, deal and peak window matches this snapshot, and `candidateDiffs` is
 * empty across all seven maps. What changes is the artifact's agreement: 1.89.0
 * finally names the four catalog-first rows synced above (`claude-fable-5-2`,
 * `google/gemini-4-carbon`, `meta/muse-ember`,
 * `thinkingmachines/inkling-2-small:free`) with identical levels, context and
 * ZDR verdicts, so the audit's four "absent from CLI registry" errors go to
 * zero and the artifact's `modelSupportsZdr` set now equals the catalog's
 * `zdr:false` rows exactly (21 == 21). It also marks the retired
 * `reflection/beam:free` and `stealth/crouton-alpha` `hidden`, matching the
 * catalog verdict this file already followed. The only generated-table change
 * is `MODEL_OUTPUT_TOKEN_LIMITS` (84 -> 89 rows; see the entry below). A later
 * check the same day sees the catalog move again (`catalogVersion` `846b2b17…`,
 * 100 default / 116 `?view=client` rows): the two new Open Source Go-tier rows
 * `Qwen/Qwen4-Max` and `tencent/hy4-flash` enter on `?view=client` evidence
 * while the 1.89.1 artifact still names neither — the same catalog-first path
 * earlier rows took, so the audit stays `incomplete` for those two ids only.
 * The former selects `off/low/high/xhigh`, the latter `off/high` and
 * `zdr:false`, taking the ZDR union to 22; no CLI constant or runtime behavior
 * changes.
 * The 2026-11-17 check moves the constant to 1.89.2: the artifact now registers
 * both 11-16 rows (Qwen 4 Max, Hy4 Flash) field-for-field, so the audit's two
 * "absent from CLI registry" errors drop to zero, and adds the free Flint row
 * (`recursive/flint-v1.0:free`) on catalog + artifact + pricing evidence —
 * text-only Go-tier automatic reasoning (no efforts), `zdr:false`, 262,144
 * context, 100% off "while the free tier lasts" (1,000 requests/day, no end
 * date). It enters `KNOWN_PLANS`, `KNOWN_THINKING_MODELS`,
 * `KNOWN_NON_ZDR_MODELS` and `KNOWN_DEALS`; the explicit pricing alias
 * `flint-v1.0:free` is reviewed and stored outside the repo.
 * The 2026-11-18 check is a CLI bump with almost no artifact change — 1.89.2 ->
 * 1.89.3 is the `vice` theme plus one registry row, with no new path, header or
 * endpoint string — while the catalog advances `747dde90…` -> `6ff9af82…`
 * (101 -> 104 default, 117 -> 120 `?view=client`). Three rows enter: the OpenAI
 * 6.2 pair — Provider-tier `gpt-6.2-astra` (`$8/$40`, cache write `$10`) and
 * Pro-tier `gpt-6.2-sol` (`$2/$10`, cache write `$2.5`), both 1,050,000
 * context, text + image, the five-level effort set and `zdr:true`, each with a
 * 272k single-fee step — and Tencent Hy4 (`tencent/hy4`, Go, 1,024,000 context,
 * text + image, `low/medium/high`, `zdr:true`, `$0.834/$2.501`). Hy4 is the one
 * the artifact also registers; the two GPT rows are catalog-first, which is why
 * the audit's only two errors are their missing registry rows. The same check
 * flips the Hy4 family's ZDR verdict: `tencent/hy4-flash` and
 * `tencent/hy4-preview` are now `zdr:true` in `?view=client` AND were dropped
 * from the artifact's negated set, so the union goes 23 -> 21 on two agreeing
 * sources. Keeping the
 * snapshot in its own module
 * confines those frequent sync diffs here: src/adapter.ts holds only the stable
 * wire/runtime logic. The read helpers live here too, for the same reason.
 * The 2026-11-25 check moves the pinned constant 1.89.3 -> 1.93.3. The catalog
 * advances to 105 served rows with two new picker-facing ids: Gemini 4 Neon
 * (`google/gemini-4-neon`, Pro, 1M context, text + image, efforts
 * low/medium/high/xhigh, $3/$15/$0.15) and Inkling 2 Mini
 * (`thinkingmachines/inkling-2-mini`, Go, 1,048,576 context, text + image,
 * efforts off/low/medium/high/max, $0.075/$0.30/$0.015). The free Inkling 2
 * Small row is hidden in `?view=client` and leaves the picker-facing maps;
 * its `zdr:false` verdict is still served, so it stays in the ZDR set.
 * `z-ai/glm-5.3-flashx` is `zdr:true` in the catalog and leaves the artifact's
  * negated set, so it leaves `KNOWN_NON_ZDR_MODELS`. The CLI bump itself is
  * UI/telemetry only: no provider route, provider header or chat wire change.
  * The 2026-11-30 check moves the pinned constant 1.93.3 -> 1.93.5. CLI 1.93.4
  * and 1.93.5 are permission, queued-prompt and terminal UX fixes
  * (Deny-and-steer, batch denial that keeps approved calls, copy over SSH/tmux,
  * narrow-terminal tables, a `cmd login` hint for unauthenticated users). A
  * static diff of the two CLI artifacts finds no change to efforts,
  * subscriptions, ZDR exceptions or registry models, and all seven
  * `candidateDiffs` maps against the local snapshots are empty: no membership
  * moves, only the pinned header and this evidence note change. Version stamps
  * in older inline comments name the artifact read at that earlier check.
  * The 2026-12-03 check moves the pinned constant 1.93.5 -> 1.94.0. CLI 1.94.0
  * is sessions-messaging, a no-account BYOK start (`ctrl+o` at sign-in) and a
  * project-folder trust fix — no provider route, provider header or chat wire
  * change; 1.93.6 adds `/autocompact` and richer `cmd acp` usage. The catalog
  * advances to 107 default / 125 `?view=client` rows with three new picker-facing
  * ids and one retirement at `hidden:true`: `amazon/ergo-1.0` (Go, 1,048,576
  * context, TEXT ONLY, five effort levels, `zdr:true`), `stepfun/Step-5` (GOAT,
  1M context, text + image, five levels, `zdr:false`), `zai-org/GLM-5.4` (GOAT,
  1M context, text + image, low/high/max, `zdr:true`) and the retirement of
  `stepfun/Step-5-Preview`, whose paid GOAT-tier graduation replaces it. The ZDR
  union goes 20 -> 21 on `stepfun/Step-5` alone; subscriptions, peak-pricing
  membership, deals and the peak windows are unchanged. The artifact still
  bundles no effort map (rows are the only artifact-side source) and
  `knownModelSupportsZdr` remains the one catalog-backed anchor.
  * The 2026-12-04 catalog-only sync keeps the pinned CLI constant at 1.94.0
  * (no new npm release). The catalog advances to 111 default / 130
  * `?view=client` rows: +5 picker-facing ids (`minimax/minimax-m4`,
  * `thinkingmachines/inkling-2-small`, `recursive/flint-v1.1:free`,
  * `reflection/beam-contributor:free`, `subquadratic/subq-savant-1.4`, all Go)
  * and one retirement (`recursive/flint-v1.0:free`, flipped `hidden:true` and
  * replaced by v1.1 while keeping its ZDR verdict). The ZDR union goes 21 -> 24
  * (+flint-v1.1:free, +beam-contributor:free, +subq-savant-1.4 from
  * `?view=client`); subscriptions and peak pricing are unchanged.
  *
 * The 2026-12-05 check moves the pinned constant 1.94.0 -> 1.95.0. That
 * release renames EVERY CLI route from `/alpha/*` to `/v1/*` ("The CLI now
 * calls the API at /v1") with the base URL unchanged — the adapter follows
 * (see ./api-routes.ts) and keeps a one-shot fallback to the legacy prefix.
 * Its other feature, Agent Plugins (skills and MCP servers loaded with `cmd
 * plugins` or `--plugin-dir`), never reaches this adapter. The catalog
 * advances to 112 `?view=client` rows with one new picker-facing id,
 * `stealth/tinsel-alpha:free` (Go, 1,048,576 context, text + image, NO
 * reasoning, `zdr:false`, free while the preview lasts). It is absent from
 * the 1.95.0 registry — the audit's single error — so the row enters from the
 * live catalog, like the other stealth previews. Every other map is
 * unchanged: `candidateDiffs` carries only the tinsel plan/image/ZDR entries
 * and subscriptions, efforts, peak pricing and deal membership stay put.
 *
 * The 2026-12-07 check moves the pinned constant 1.95.0 -> 1.96.0. That is
 * the "Go plan updates" release: no route, header or chat-body change. Two
 * catalog facts move and both are snapshot data — `subquadratic/subq-savant-1.4`
 * becomes Go-free (`$0` input/output/cache-read), and `stealth/tinsel-alpha:free`
 * finally gains its registry row in the 1.96.0 artifact (it entered from the
 * live catalog a release earlier), so the audit's single tinsel error clears
 * and the bundle's own registry now agrees with this snapshot field for field.
 *
 * The 2026-12-09 check moves the pinned constant 1.96.0 -> 1.96.1 ("turn
 * thinking off for MiMo V2.6 Pro, Pro UltraSpeed and Flash with /effort off"):
 * no route, header or chat-body change. Both the 1.96.1 artifact and
 * `?view=client` add `["off", "high"]` to the three MiMo V2.6 rows and add
 * `stealth/crux-alpha:free` (Go, 1,048,576 context, text + image,
 * `["off", "high"]`, `zdr:false`, free while the preview lasts, 400 req/day;
 * ZDR union 25 -> 26). The live catalog advances further to 116 default / 135
 * `?view=client` rows: `meta/muse-ember-1.1` (Go, 1,048,576, text + image +
 * file, five levels, `zdr:true`, `$0.07/$0.35/$0.002`) plus its dated
 * `meta/muse-ember-1.1:free` twin (free until `2026-12-15T00:00:00Z`, 1,000
 * req/day), and `subquadratic/subq-savant-1.4` returns to paid rates
 * (`$0.10/$0.50/$0.01`, no deal) while its free promo moves to the new
 * `subquadratic/subq-savant-1.4:free` twin (Go, 4M, text + image,
 * `low/high/max`, `zdr:true`, free until `2026-12-13T00:00:00Z`, 2,000
 * req/day).
 *
 * The 2026-12-10 check re-reads `?view=client` (135 rows, 99 serving
 * `reasoningEfforts`) against the effort snapshot and finds it exact for every
 * selectable row: all 91 rows that are both served and non-hidden are in
 * `KNOWN_EFFORTS` with identical levels (order included), and the 8 served rows
 * missing from it are exactly the retired `hidden` ones listed at that map.
 * Nothing changes: no table, comment or count moves, and `MODEL_OUTPUT_TOKEN_LIMITS`
 * keeps its 97 rows. The one ZDR disagreement is a source difference rather
 * than a sync miss: `subquadratic/subq-savant-1.4` stays in
 * `KNOWN_NON_ZDR_MODELS` because the 1.96.1 artifact's `modelSupportsZdr` set
 * still names it while `?view=client` now serves `zdr:true` for the paid row
 * and its `:free` twin.
 *
 * Ported from pi-commandcode-provider (MIT); originally part of src/adapter.ts
 * and split out so upstream syncs stay reviewable.
 */

import { peakHour } from './cost-facts.ts'
import { PLAN_LABELS, PLAN_ORDER } from './plan-tiers.ts'
export { PLAN_LABELS, PLAN_ORDER } from './plan-tiers.ts'

export const KNOWN_EFFORTS: Readonly<Record<string, readonly string[]>> = {
  // Re-verified against the authoritative command-code@1.89.1 model table. From
  // 1.82.4 the CLI no longer keeps this map bundled: `getSupportedEfforts()`
  // resolves it through the model catalog (`reasoningEfforts`), served live at
  // `GET /provider/v1/models?view=client` and falling back to an embedded
  // snapshot. The embedded snapshot is a bootstrap only — it was one refresh
  // stale within two days of release (99 of the live catalog's 100 models, and
  // missing the three newest; 1.82.5 folded exactly those three in), so a sync
  // must read the live catalog, not the artifact: exactly these models carry
  // selectable efforts. Models marked 'reasoning:!0' without efforts
  // (e.g. Tencent Hy3, GLM-5/5.1/5.2-Fast)
  // think automatically and are absent here - the CLI omits
  // 'reasoning_effort' for them, so the picker must not offer a selector. Do
  // NOT add entries from the OAuth provider tables (anthropic/openai) - only
  // the Provider-API table is authoritative for this plugin's route.
  //
  // Hidden rows stay out. The 2026-12-10 `?view=client` catalog marks 20 rows
  // `hidden`, and 8 of those still carry a `reasoningEfforts` list:
  // `MiniMaxAI/MiniMax-M3-Free`, `minimax/minimax-m3.1-flash:free`,
  // `minimax/minimax-m3-free`, `stepfun/Step-5-Preview`,
  // `thinkingmachines/inkling-2-small:free`, `stealth/crouton-alpha`,
  // `reflection/beam:free` and `inclusionai/ling-3.1-flash-1019:free` (three,
  // five, three, three, four, five, five and three levels). They stay out: a
  // hidden row is retired, so it is absent from the default catalog view the
  // adapter actually fetches (`/provider/v1/models`, 115 rows, zero of these
  // eight) and from the pricing page, the models docs page and the plan pages,
  // and the picker never lists it. An entry would only hand `resolveModel()`
  // an effort list for a model no user can select. That is the same retirement
  // rule that removed Beam 1.0, Crouton Alpha, Inkling 2 Small `:free`, Ling
  // 1019 `:free`, MiniMax M3.1 Flash `:free` and Step-5 Preview from this map
  // in earlier checks. The result is exact: 91 of the 99 served rows are in
  // this map, the other 8 are precisely the hidden ones, and the levels of
  // those 91 match `?view=client` exactly, order included.
  //
  // `off` is NOT a strength: it is the DeepSeek family's "do not think" level
  // (command-code@1.73.3), and the official CLI sends it verbatim as
  // `reasoning_effort:"off"` rather than omitting the field. Its presence here
  // is what makes the adapter treat `off` as a real choice for these models
  // instead of the host's "no effort requested" signal - see the lookup in
  // `stream()`. No other family lists it: the Messages transport's
  // `output_config.effort` has no such value, so `off` stays dropped there.
  'Qwen/Qwen3.8-Max': ['low', 'medium', 'xhigh'],
  'Qwen/Qwen3.8-Max-0902': ['low', 'medium', 'xhigh'],
  'Qwen/Qwen3.8-27B': ['low', 'medium', 'xhigh'],
  'Qwen/Qwen3.8-Flash': ['low', 'medium', 'xhigh'],
  // command-code@1.56.0; same effort set as its Qwen 3.8 siblings.
  'Qwen/Qwen3.8-Omni-Flash': ['low', 'medium', 'xhigh'],
  // command-code@1.82.4; the GOAT-tier sibling of `Qwen/Qwen3.8-Max` with the
  // same three selectable levels. It is also the only model the 1.82.2 -> 1.82.4
  // train added to the artifact's own effort table.
  'Qwen/Qwen3.8-Max-Prime': ['low', 'medium', 'xhigh'],
  // 2026-11-16 (catalog-only sync): `?view=client` serves a new four-level set
  // for the Qwen 4 Max launch, including `off` (the DeepSeek "do not think"
  // level). The 1.89.1 artifact names neither new id, so the catalog is the
  // artifact-side source — the same path earlier catalog-first rows took.
  'Qwen/Qwen4-Max': ['off', 'low', 'high', 'xhigh'],
  // 2026-11-10 (catalog-only sync; the 1.89.0 artifact finally names it): the
  // Fable family's newest and most capable member serves the same five
  // selectable levels as 5.1 and 5. It entered on `?view=client` alone; the
  // command-code@1.89.0 registry row now agrees on levels, context and
  // `zdr:false` (see KNOWN_NON_ZDR_MODELS).
  'claude-fable-5-2': ['low', 'medium', 'high', 'xhigh', 'max'],
  'claude-fable-5-1': ['low', 'medium', 'high', 'xhigh', 'max'],
  'claude-fable-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  'claude-opus-4-7': ['low', 'medium', 'high', 'xhigh', 'max'],
  'claude-opus-4-8': ['low', 'medium', 'high', 'xhigh', 'max'],
  'claude-opus-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  'claude-sonnet-4-6': ['low', 'medium', 'high', 'xhigh', 'max'],
  'claude-sonnet-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  // command-code@1.68.0; the five-level set shared with the rest of the Sonnet /
  // Opus family. It takes the "recommended" slot from `claude-sonnet-5`.
  'claude-sonnet-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  // command-code@1.39.1 dropped `medium`; the 1.39.2 table ships these three.
  // Still a three-level set at 1.74.3: unlike its V4 siblings, this one never
  // gained `off`, so thinking cannot be switched off on this variant.
  'deepseek/deepseek-v4-flash-fast': ['low', 'high', 'max'],
  // command-code@1.53.0.
  'deepseek/deepseek-v4.1-flash': ['off', 'low', 'high', 'max'],
  // command-code@1.67.0; the same four-level set as its `deepseek-v4.1-flash`
  // sibling, whose throughput-focused variant this is.
  'deepseek/deepseek-v4.1-flash-fast': ['off', 'low', 'high', 'max'],
  // 2026-11-07 (catalog-only sync): the "High throughput V4.1 Flash" sibling is
  // `minimumPlan: individual-goat` with the same four levels and text + image.
  'deepseek/deepseek-v4.1-flash-ultrafast': ['off', 'low', 'high', 'max'],
  // command-code@1.73.3 added `off` ("Allow disabling thinking for DeepSeek
  // models") to the DeepSeek V4 line and the 4.1 pair above - but NOT to
  // `deepseek-v4-flash-fast`, which the 1.74.3 table still ships at three.
  'deepseek/deepseek-v4-flash': ['off', 'high', 'max'],
  'deepseek/deepseek-v4-flash-vision-exp': ['off', 'high', 'max'],
  'deepseek/deepseek-v4-pro': ['off', 'high', 'max'],
  // command-code@1.82.0 ("Gemini Argon") and the only registry addition in the
  // 1.81.0 -> 1.82.1 train. Three selectable levels, the same set the Gemini
  // Flash family carries.
  'google/gemini-4-argon': ['low', 'medium', 'high'],
  // 2026-11-13 (catalog-only sync; the 1.89.0 artifact names it now):
  // `google/gemini-4-carbon`, the Pro-tier sibling of Argon — same three
  // selectable levels, 1M context, text + image. It entered on the
  // `?view=client` `reasoningEfforts`, which the artifact registry row repeats
  // verbatim.
  'google/gemini-4-carbon': ['low', 'medium', 'high'],
  // 2026-11-25 (catalog + 1.93.3 artifact sync): the Pro-tier Neon sibling of
  // Argon and Carbon serves four selectable levels — no `max`, unlike the
  // GPT-6.2 pair. The pricing slug `gemini-4-neon` is an explicit reviewed
  // alias, not an inferred identity.
  'google/gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'google/gemini-3.1-flash-lite': ['low', 'medium', 'high'],
  'google/gemini-3.5-flash': ['low', 'medium', 'high'],
  'google/gemini-3.5-flash-lite': ['low', 'medium', 'high'],
  'google/gemini-3.6-flash': ['low', 'medium', 'high'],
  'google/gemini-3.7-flash': ['low', 'medium', 'high'],
  'gpt-5.3-codex': ['low', 'medium', 'high', 'xhigh'],
  'gpt-5.4': ['low', 'medium', 'high', 'xhigh'],
  'gpt-5.4-mini': ['low', 'medium', 'high'],
  'gpt-5.5': ['low', 'medium', 'high', 'xhigh'],
  'gpt-5.6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-5.6-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-5.6-terra': ['low', 'medium', 'high', 'xhigh', 'max'],
  // command-code@1.39.3; it previously reasoned automatically with no levels.
  'moonshotai/Kimi-K3': ['low', 'high', 'max'],
  // 2026-10-24 (catalog-only sync): the 1.88.0 artifact does not name Kimi K3.1
  // Pro (1.88.2 does, with the same levels), and `?view=client` serves
  // `reasoningEfforts:["low","high","max"]` and the pricing page carries
  // `caps.reasoning: true`. Same three-level set as its K3 predecessor; do not
  // inherit future levels from it without re-checking.
  'moonshotai/Kimi-K3.1-Pro': ['low', 'high', 'max'],
  // command-code@1.43.0.
  'google/gemini-3.8-flash': ['low', 'medium', 'high'],
  // `reflection/beam:free` left this map on 2026-11-10 (retirement, not a lazy
  // edit): the row went `hidden` in `?view=client`, disappeared from the
  // default catalog view, and the pricing page, the models docs page and all
  // four plan pages dropped it — the same path the other free previews took.
  // It served the five-level set. The id stays in `KNOWN_NON_ZDR_MODELS`
  // because both sources still serve its `zdr:false` verdict.
  // 2026-12-04 (catalog-only sync): Reflection's Beam 1.0 Contributor is a
  // text-only free Go row with 1M context, 131K output ceiling, `zdr:false`
  // and the full five-level set in `?view=client`. Absent from CLI 1.94.0.
  'reflection/beam-contributor:free': ['low', 'medium', 'high', 'xhigh', 'max'],
  'sakana/fugu-ultra': ['high', 'xhigh'],
  // command-code@1.60.0 shipped the Step-5 Preview with the same three-level set
  // as its Step 3.x Flash siblings, which still reason automatically with no
  // levels and stay out of this map. The 2026-12-03 check retires the Preview
  // row from every picker-facing table: `?view=client` flips it to
  // `hidden:true`, it leaves the default catalog view, and the pricing page, the
  // models docs page and all four plan pages stop serving it — the same path the
  // other previews took. Its `zdr:false` verdict is still served, so
  // `KNOWN_NON_ZDR_MODELS` keeps it. The paid graduation takes over this slot in
  // command-code@1.94.0.
  'stepfun/Step-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  // 2026-11-18 (catalog + 1.89.3 artifact sync): the paid Hy4 flagship serves
  // the same three selectable levels as its Preview sibling, and is the family's
  // first member the artifact registers in the same release that launches it.
  'tencent/hy4': ['low', 'medium', 'high'],
  'tencent/hy4-preview': ['low', 'medium', 'high'],
  // 2026-11-16 (catalog-only sync): the cheap Hy4 sibling serves `off/high`
  // only — no `low`/`medium`/`xhigh` — and `zdr:false` (see
  // KNOWN_NON_ZDR_MODELS). The 1.89.1 artifact has no registry row for it yet.
  'tencent/hy4-flash': ['off', 'high'],
  'xai/grok-4.5': ['low', 'medium', 'high'],
  'xai/grok-4.6': ['low', 'medium', 'high', 'xhigh'],
  // command-code@1.59.0; same four-level set as Grok 4.6. 1.61.0 put it on a
  // 40% off launch deal (see KNOWN_DEALS).
  'xai/grok-4.7': ['low', 'medium', 'high', 'xhigh'],
  'z-ai/glm-5.3-flash': ['low', 'high', 'max'],
  // command-code@1.57.0; same effort set as its `z-ai/glm-5.3-flash` sibling.
  'z-ai/glm-5.3-flashx': ['low', 'high', 'max'],
  'zai-org/GLM-5.2': ['high', 'max'],
  'zai-org/GLM-5.3': ['low', 'high', 'max'],
  // 2026-12-03 (catalog + command-code@1.94.0 artifact sync): the GLM-5.4
  // flagship is catalog-first — `?view=client` serves the three levels and the
  // 1.94.0 registry row repeats them verbatim — and it is GOAT-tier with image
  // input (see `KNOWN_IMAGE_MODELS` / `KNOWN_PLANS`). It shares the three-level
  // set of the `z-ai/glm-5.3-flash*` siblings; no `medium`, no `xhigh`.
  'zai-org/GLM-5.4': ['low', 'high', 'max'],
  // Muse Spark family: selectable levels in command-code@1.45.0, `max` added to
  // 1.3 in 1.48.0 (1.3-contributor keeps the four-level set).
  'meta/muse-spark-1.1': ['low', 'medium', 'high', 'xhigh'],
  'meta/muse-spark-1.2': ['low', 'medium', 'high', 'xhigh'],
  'meta/muse-spark-1.2-contributor': ['low', 'medium', 'high', 'xhigh'],
  'meta/muse-spark-1.3': ['low', 'medium', 'high', 'xhigh', 'max'],
  'meta/muse-spark-1.3-contributor': ['low', 'medium', 'high', 'xhigh'],
  // command-code@1.80.0 ("Add Muse Wonder"): the Muse family's newest member and
  // the only registry addition in the 1.79.2 -> 1.81.0 train. It carries the
  // same four-level set as Muse Spark 1.1/1.2 (no `max`).
  'meta/muse-wonder-1.0': ['low', 'medium', 'high', 'xhigh'],
  // 2026-11-10 (catalog-only sync; the 1.89.0 artifact names it now): Muse Ember
  // is the Muse family's newest member and the second one to serve `max` (Muse
  // Spark 1.3 is the other). The registry row repeats the five levels verbatim.
  'meta/muse-ember': ['low', 'medium', 'high', 'xhigh', 'max'],
  // 2026-12-08 (catalog sync): Muse Ember 1.1 and its dated :free twin
  // ship the identical five-level set, the same shape (Go tier, file
  // modality, zdr:true) as the Muse Ember row above.
  'meta/muse-ember-1.1': ['low', 'medium', 'high', 'xhigh', 'max'],
  'meta/muse-ember-1.1:free': ['low', 'medium', 'high', 'xhigh', 'max'],
  // 2026-12-09 (command-code@1.96.1 sync): Crux Alpha is a stealth reasoning
  // preview carrying `["off", "high"]` in both the 1.96.1 registry and
  // `?view=client` (like `tencent/hy4-flash` and MiMo V2.6). Because it
  // publishes selectable efforts, it belongs here rather than in
  // `KNOWN_THINKING_MODELS`.
  'stealth/crux-alpha:free': ['off', 'high'],
  // 2026-10-15; the open-weight Muse Spark. Vision-capable, Go-tier and
  // served only by the live catalog - it postdates the 1.82.4 artifact's own
  // embedded snapshot, so it cannot be read out of `dist/cli.mjs`.
  'meta/muse-spark-open': ['low', 'medium', 'high'],
  // 2026-10-14; open vision-language reasoning model, Go tier.
  'nvidia/nemotron-3.5-super-vl': ['low', 'medium', 'high'],
  // 2026-12-03 (catalog + command-code@1.94.0 artifact sync): Amazon's Ergo 1.0
  // is the first `amazon/` row and the only text-only model in this launch set.
  // `?view=client` and the 1.94.0 registry row agree on the full five-level set,
  // on Go-tier availability and on `zdr:true`.
  'amazon/ergo-1.0': ['low', 'medium', 'high', 'xhigh', 'max'],
  // 2026-12-08 (command-code@1.96.1 sync): the MiMo V2.6 family gained
  // off and high. command-code@1.96.1 ships exactly this change ("turn
  // thinking off for MiMo V2.6 Pro, Pro UltraSpeed and Flash with /effort
  // off") and ?view=client repeats it verbatim for all three rows.
  'xiaomi/mimo-v2.6-flash': ['off', 'high'],
  'xiaomi/mimo-v2.6-pro': ['off', 'high'],
  'xiaomi/mimo-v2.6-pro-ultraspeed': ['off', 'high'],
  // command-code@1.49.0; the full five-level set.
  'gpt-6-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
  // command-code@1.64.0: Claude Opus 5.5 and the GPT-6 Sol / Luna pair, the only
  // registry additions in the 1.62.0 -> 1.64.0 train; all three reason with the
  // same five-level set as `gpt-6-astra`.
  'claude-opus-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
  // command-code@1.51.3; it previously reasoned automatically with no levels
  // and lived in KNOWN_THINKING_MODELS. The hidden
  // `minimax/minimax-m3-free` sibling gained the same set in the bundle.
  'MiniMaxAI/MiniMax-M3': ['low', 'medium', 'high'],
  // 2026-10-20 (catalog-only sync; the 1.86.1 artifact folded the pair in on
  // 2026-10-21): MiniMax M3.1 Flash carries the full five-level set, unlike its
  // three-level M3 sibling. It came from the live `?view=client` catalog — the
  // same catalog-side evidence `reflection/beam:free` arrived on. The `:free`
  // twin left this map on 2026-10-23: its dated promo lapsed
  // (`2026-10-22T10:45Z`), the row went `hidden` in `?view=client`, and it left
  // the default catalog view, the pricing page and the models docs page — the
  // same retirement path `inclusionai/ling-3.1-flash:free` took.
  'minimax/minimax-m3.1-flash': ['low', 'medium', 'high', 'xhigh', 'max'],
  // 2026-12-04 (catalog-only sync): MiniMax M4 is a Go-tier multimodal
  // flagship with 1M context, `zdr:true`, and the full five-level effort set
  // in `?view=client`. Absent from CLI 1.94.0.
  'minimax/minimax-m4': ['low', 'medium', 'high', 'xhigh', 'max'],
  // 2026-12-04 (catalog-only sync): SubQ Savant 1.4 is a Go-tier multimodal
  // 4M-context reasoning model with three selectable levels (`low`/`high`/`max`)
  // and `zdr:false` in `?view=client`. Absent from CLI 1.94.0.
  'subquadratic/subq-savant-1.4': ['low', 'high', 'max'],
  // 2026-12-09 (catalog sync): dated :free twin of SubQ Savant 1.4.
  'subquadratic/subq-savant-1.4:free': ['low', 'high', 'max'],
  // `stealth/space-bunny-alpha` (command-code@1.65.0, `max` added by 1.73.4)
  // was RETIRED by command-code@1.74.3: the artifact drops its own four-level
  // effort list and ships the row as `hidden` instead, the official Desktop
  // changelog for 2026-10-06 says "Remove Space Bunny Alpha from the model
  // picker", and the model is gone from `/provider/v1/models` as well as the
  // pricing page.
  // `stealth/pixel-canary` (the second stealth preview, `xhigh` instead of
  // `high`) was RETIRED by command-code@1.73.1: the CLI hides it behind
  // `isPixelCanaryEnded()` (past 2026-10-01T06:00:00Z) and it is gone from
  // `/provider/v1/models` and the pricing page.
  // command-code@1.77.0 closed both out here as well: neither carries an effort
  // list any more, both sit in the CLI's non-selectable set (its
  // `listSelectableModelIds()` filters them out), and both left the ZDR
  // exclusion set — so no table in this file names either one any more.
  // command-code@1.71.0. Max-and-above availability (see KNOWN_PLANS), Vision
  // per the official registry and inputModalities:["text","image"], and the
  // same five-level set as its `gpt-6-astra` / `gpt-6-sol` predecessors.
  'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
  // 2026-10-27 (catalog-only sync): `?view=client` serves
  // `reasoningEfforts:["low","medium","high","xhigh","max"]` and the pricing
  // page carries `caps.reasoning: true`; the 1.88.0 artifact does not name the
  // row (1.88.3 does, with the same levels). Same five-level set as its
  // `gpt-6.1-sol` predecessor; do not inherit future levels without
  // re-checking the catalog.
  'gpt-6.1-terra': ['low', 'medium', 'high', 'xhigh', 'max'],
  // 2026-11-18 (catalog-only sync): the OpenAI 6.2 pair carries the same
  // five-level set as its `gpt-6.1-*` predecessors. `?view=client` is the only
  // source: the 1.89.3 artifact's registry has no row for either id yet, so the
  // audit reports them as "absent from CLI registry" rather than comparing.
  'gpt-6.2-astra': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6.2-sol': ['low', 'medium', 'high', 'xhigh', 'max'],
  // command-code@1.82.2. The paid graduation of the `ling-3.1-flash:free`
  // promo this table used to carry: that row is retired in the same release
  // (the CLI ships it `hidden`, it lost its effort list, and it is gone from
  // both `/provider/v1/models` and the pricing page), so it is named nowhere in
  // this file any more. Three selectable levels, text-only input, Go tier —
  // like its `mistral-large-4` neighbour, and unlike the free stealth previews.
  'inclusionai/ling-3.1-flash': ['low', 'medium', 'high'],
  // 2026-11-04 (catalog-first sync, confirmed by the 1.88.3 artifact, whose
  // registry now names both the paid row and its retired `:free` twin): the
  // free 1019 promo lapsed at `2026-11-03T16:00Z`, the catalog flipped that row
  // `hidden`, and the paid `inclusionai/ling-3.1-flash-1019` took over the same
  // three selectable levels — the 1019 generation is the 1M-context sibling of
  // `ling-3.1-flash`. Text-only input (see `KNOWN_IMAGE_MODELS`) and Go tier
  // (see `KNOWN_PLANS`).
  'inclusionai/ling-3.1-flash-1019': ['low', 'medium', 'high'],
  // 2026-11-25 (catalog + 1.93.3 artifact sync): the compact Inkling 2 Mini
  // is the first paid selectable-effort Inkling row — five levels including
  // `off`, one more than the former free Inkling 2 Small sibling. The pricing
  // slug `inkling-2-mini` is an explicit reviewed alias. The two older paid
  // siblings stay in `KNOWN_THINKING_MODELS`: they serve no `reasoningEfforts`.
  'thinkingmachines/inkling-2-mini': ['off', 'low', 'medium', 'high', 'max'],
  // 2026-12-04 (catalog-only sync): paid graduation of Inkling 2 Small — Go
  // tier, 1M context, 128K output ceiling, text + image, `zdr:true`, and four
  // selectable levels (no `xhigh`, no `off`) in `?view=client`.
  'thinkingmachines/inkling-2-small': ['low', 'medium', 'high', 'max'],
  // `thinkingmachines/inkling-2-small:free` left this map on 2026-11-25 with
  // the rest of the picker-facing tables: the row is `hidden` in
  // `?view=client`, gone from the default catalog view, the pricing page, the
  // models docs page and all four plan pages. Its `zdr:false` verdict is still
  // served, so `KNOWN_NON_ZDR_MODELS` keeps it.
  // `stealth/crouton-alpha` (the 2026-11-04 stealth preview, five levels) left
  // this map on 2026-11-13 with the rest of the picker-facing tables: the row
  // went `hidden` in `?view=client`, left the default catalog view, and was
  // dropped by the pricing page, the models docs page and all four plan pages
  // — the same retirement path Beam 1.0 and Laguna S 2.1 took. The artifact
  // still names it (and the 1.89.0/1.89.1 snapshot marks it `hidden`), which is
  // why `KNOWN_NON_ZDR_MODELS` keeps it.
  // command-code@1.75.0 ("Add Mistral Large 4") — the only model the 1.74.3 ->
  // 1.77.0 train added. A three-level set; Vision per the official registry and
  // the CLI's inputModalities:["text","image"] (see `KNOWN_IMAGE_MODELS`), and
  // Go-tier availability (see `KNOWN_PLANS`).
  'mistral/mistral-large-4': ['low', 'medium', 'high'],
  // command-code@1.78.0 ("Add Claude Haiku 5.5 (Pro and above)") and 1.79.0
  // ("Add Glyph Cluster as a free model, 100 requests a day") are the only
  // registry additions in the 1.77.0 -> 1.79.1 train. Both carry selectable
  // efforts, so neither belongs in KNOWN_THINKING_MODELS; Claude Haiku 5.5 takes
  // the Claude family's five-level set, while the free Glyph Cluster preview
  // stops at four and offers no `max`.
  'claude-haiku-5-5': ['low', 'medium', 'high', 'xhigh', 'max'],
  'stealth/glyph-cluster:free': ['low', 'medium', 'high', 'xhigh'],
  // `stealth/cat-jam:free` — the free stealth preview added on 2026-10-15 with
  // the full five-level set — left every model table on 2026-10-20: the live
  // catalog (both views), the pricing page and the models docs page stopped
  // serving the row, so there is no selectable model left to describe. The
  // 1.84.0 artifact still named it in its ZDR exclusion set, which kept one
  // entry in `KNOWN_NON_ZDR_MODELS` until the 1.86.1 artifact dropped it as
  // well; that table no longer carries the id (decision record, chapter 7
  // item 13).
}

/**
 * Models whose Capabilities include Vision, per the official Command Code
 * model registry (`https://commandcode.ai/docs/reference/cli/models`, generated
 * from the same registry as `cmd --list-models` / the `/model` picker).
 *
 * The Provider API does not expose modality metadata, so this snapshot is the
 * source of truth for image-input gating. Command Code's own CLI falls back to
 * a client-side VISION side-call for text-only models; this adapter does not
 * reproduce that interactive feature, so images sent to a model outside this
 * list are refused loudly (`UNSUPPORTED_CONTENT`) instead of being dropped or
 * sent to a model that cannot read them.
 *
 * Keep in sync with the official registry when new models ship (see the
 * dsh-commandcode-upstream skill).
 */
export const KNOWN_IMAGE_MODELS: ReadonlySet<string> = new Set([
  'MiniMaxAI/MiniMax-M3',
  'Qwen/Qwen3.6-Plus',
  'Qwen/Qwen3.7-Flash',
  'Qwen/Qwen3.7-Plus',
  'Qwen/Qwen3.8-27B',
  'Qwen/Qwen3.8-Flash',
  'Qwen/Qwen3.8-Max',
  // command-code@1.41.0; Vision per the official registry and the CLI's
  // inputModalities:["text","image"].
  'Qwen/Qwen3.8-Max-0902',
  // command-code@1.56.0; Vision per the official registry and inputModalities.
  'Qwen/Qwen3.8-Omni-Flash',
  // command-code@1.82.4; inputModalities:["text","image"] in both the artifact's
  // embedded catalog and the live `?view=client` catalog.
  'Qwen/Qwen3.8-Max-Prime',
  // 2026-11-16 (catalog-only sync): inputModalities:["text","image"] on both
  // new Open Source rows in `?view=client`, with `caps.vision:true` on the
  // pricing page; neither id is in the 1.89.1 artifact yet.
  'Qwen/Qwen4-Max',
  'tencent/hy4-flash',
  // 2026-11-18 (catalog + 1.89.3 artifact sync): the paid Hy4 flagship takes
  // image input — `inputModalities:["text","image"]` in `?view=client` AND in
  // the artifact's registry row, `caps.vision: true` on the pricing page, and
  // the models docs page labels it "Text input, Vision, Reasoning".
  'tencent/hy4',
  // 2026-11-10 (catalog-only sync): inputModalities:["text","image"] in the live
  // `?view=client` catalog, and `caps.vision: true` on the pricing page.
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-haiku-4-5-20251001',
  // command-code@1.78.0; Vision per the official registry and the CLI's
  // inputModalities:["text","image"].
  'claude-haiku-5-5',
  'claude-opus-4-7',
  'claude-opus-4-8',
  // command-code@1.64.0; Vision per the official registry and inputModalities.
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-4-6',
  'claude-sonnet-5',
  // command-code@1.68.0; Vision per the official registry and the CLI's
  // inputModalities:["text","image"].
  'claude-sonnet-5-5',
  'deepseek/deepseek-v4-flash-vision-exp',
  // command-code@1.53.0; Vision per the official registry and inputModalities.
  'deepseek/deepseek-v4.1-flash',
  // command-code@1.67.0; Vision per the official registry and inputModalities.
  'deepseek/deepseek-v4.1-flash-fast',
  // 2026-11-07 (catalog-only sync): inputModalities:["text","image"] in
  // `?view=client` and on the models docs page.
  'deepseek/deepseek-v4.1-flash-ultrafast',
  // command-code@1.82.0; Vision per the official registry, the CLI's
  // inputModalities:["text","image"] and the docs page's "Text input, Vision,
  // Reasoning" capability label.
  'google/gemini-4-argon',
  // 2026-11-13 (catalog-only sync): inputModalities:["text","image"] in
  // `?view=client` and the models docs page's Vision capability label.
  'google/gemini-4-carbon',
  // 2026-11-25: inputModalities:["text","image"] in `?view=client`, the 1.93.3
  // registry row, `caps.vision: true` and the models docs page.
  'google/gemini-4-neon',
  'google/gemini-3.1-flash-lite',
  'google/gemini-3.5-flash',
  'google/gemini-3.5-flash-lite',
  'google/gemini-3.6-flash',
  'google/gemini-3.7-flash',
  // command-code@1.43.0; Vision per the official registry and inputModalities.
  'google/gemini-3.8-flash',
  'gpt-5.3-codex',
  'gpt-5.4',
  'gpt-5.4-mini',
  'gpt-5.5',
  'gpt-5.6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  // command-code@1.49.0; Vision per the official registry and inputModalities.
  'gpt-6-astra',
  // command-code@1.64.0 added the GPT-6 Sol / Luna pair; Vision per the
  // official registry and inputModalities.
  'gpt-6-luna',
  'gpt-6-sol',
  // command-code@1.71.0; Vision per the official registry and the CLI's
  // inputModalities:["text","image"] — unlike the text-only Ling free models.
  'gpt-6.1-sol',
  // 2026-10-27 (catalog-only sync): inputModalities:["text","image"] in the live
  // `?view=client` catalog; the pricing page (`caps.vision: true`) and the
  // models docs page both mark the row Vision.
  'gpt-6.1-terra',
  // 2026-11-18 (catalog-only sync): inputModalities:["text","image"] in
  // `?view=client`; the pricing page (`caps.vision: true`) and the models docs
  // page both mark both rows Vision. No 1.89.3 registry row for either id yet.
  'gpt-6.2-astra',
  'gpt-6.2-sol',
  // command-code@1.44.0 added Muse Spark 1.3 and its Contributor sibling; both
  // are Vision per the official registry and inputModalities.
  'meta/muse-spark-1.1',
  'meta/muse-spark-1.2',
  'meta/muse-spark-1.2-contributor',
  'meta/muse-spark-1.3',
  'meta/muse-spark-1.3-contributor',
  // command-code@1.80.0; Vision per the official registry and the CLI's
  // inputModalities:["text","image","file"] — one of two models in this catalog
  // that also declares the `file` modality (the other is `meta/muse-ember`).
  'meta/muse-wonder-1.0',
  // 2026-11-10 (catalog-only sync): inputModalities:["text","image","file"] in
  // the live `?view=client` catalog, and `caps.vision: true` on the pricing page.
  'meta/muse-ember',
  // 2026-12-08 (catalog sync): Ember 1.1 and its dated :free twin repeat
  // inputModalities:["text","image","file"] — the same shape as
  // meta/muse-ember, and the third and fourth rows in this catalog to
  // declare the file modality.
  'meta/muse-ember-1.1',
  'meta/muse-ember-1.1:free',
  // 2026-10-15; inputModalities:["text","image"] in the live catalog.
  'meta/muse-spark-open',
  // 2026-10-14; inputModalities:["text","image"], and the only Nemotron row
  // in this catalog that carries vision.
  'nvidia/nemotron-3.5-super-vl',
  // command-code@1.75.0; Vision per the official registry and the CLI's
  // inputModalities:["text","image"].
  'mistral/mistral-large-4',
  // 2026-10-20 (catalog-only sync): inputModalities:["text","image"] in the
  // live `?view=client` catalog, and the models docs page labels the row
  // Vision. The `:free` twin left this map with the other snapshots on
  // 2026-10-23 (promo lapsed, row hidden).
  'minimax/minimax-m3.1-flash',
  // 2026-12-04 (catalog-only sync): inputModalities:["text","image"] in
  // `?view=client` and `caps.vision: true` on the pricing page.
  'minimax/minimax-m4',
  'moonshotai/Kimi-K2.5',
  'moonshotai/Kimi-K2.6',
  'moonshotai/Kimi-K2.7-Code',
  'moonshotai/Kimi-K2.7-Code-Highspeed',
  'moonshotai/Kimi-K3',
  // 2026-10-24 (catalog-only sync): inputModalities:["text","image"] in the live
  // `?view=client` catalog, and both the pricing page (`caps.vision: true`) and
  // the models docs page mark the row Vision.
  'moonshotai/Kimi-K3.1-Pro',
  // 2026-10-21 (command-code@1.86.1 sync): inputModalities:["text","image"] in
  // the live `?view=client` catalog and `caps.vision: true` on both the pricing
  // page and the models docs page. The `:free` twin left this map on 2026-10-23
  // with the other snapshots (promo lapsed, row hidden).
  'ornith/ornith-1.5-122b',
  'sakana/fugu-ultra',
  // 2026-11-25: inputModalities:["text","image"] in `?view=client`, the 1.93.3
  // registry row, `caps.vision: true` and the models docs page.
  'thinkingmachines/inkling-2-mini',
  // 2026-12-04 (catalog-only sync): inputModalities:["text","image"] in
  // `?view=client` and `caps.vision: true` on the pricing page.
  'thinkingmachines/inkling-2-small',
  // `thinkingmachines/inkling-2-small:free` left this map on 2026-11-25 with
  // the other picker-facing tables after its retirement; see `KNOWN_EFFORTS`.
  // `stealth/crouton-alpha` (the first stealth preview with image input) left
  // this map on 2026-11-13 with the rest of the picker-facing tables — the row
  // is `hidden` in `?view=client` and gone from every public page.
  // command-code@1.65.0; Vision per the official registry and inputModalities.
  'stepfun/Step-3.7-Flash',
  // 2026-12-03 (catalog + command-code@1.94.0 artifact sync): the paid Step 5
  // graduation keeps the image input its Preview carried — `inputModalities` is
  // `["text","image"]` in `?view=client` and in the registry row. The Preview
  // row left this map in the same check when `?view=client` flipped it `hidden`;
  // see `KNOWN_EFFORTS`.
  'stepfun/Step-5',
  // 2026-12-04 (catalog-only sync): inputModalities:["text","image"] in
  // `?view=client` and `caps.vision: true` on the pricing page.
  'subquadratic/subq-savant-1.4',
  'subquadratic/subq-savant-1.4:free',
  'thinkingmachines/inkling',
  'thinkingmachines/inkling-small',
  'xai/grok-4.5',
  // command-code@1.47.0 marked Grok 4.6 vision-capable (text-only in 1.46.0).
  'xai/grok-4.6',
  // command-code@1.59.0; Vision per the official registry and inputModalities.
  'xai/grok-4.7',
  // `xiaomi/mimo-v2.5` left this map on 2026-10-23: MiMo V2.6 took over its
  // rates, the row went `hidden` in `?view=client`, and the default catalog
  // view, the pricing page and the models docs page stopped serving it.
  // command-code@1.62.0 added the MiMo V2.6 family (Flash, Pro, Pro
  // UltraSpeed); all three are Vision. 2026-12-09 (command-code@1.96.1 sync):
  // all three now serve `reasoningEfforts: ["off", "high"]` in both the 1.96.1
  // registry and `?view=client` (see `KNOWN_EFFORTS` above).
  'xiaomi/mimo-v2.6-flash',
  'xiaomi/mimo-v2.6-pro',
  'xiaomi/mimo-v2.6-pro-ultraspeed',
  'z-ai/glm-5.3-flash',
  // command-code@1.57.0; Vision per the official registry and inputModalities.
  'z-ai/glm-5.3-flashx',
  // 2026-12-03 (catalog + command-code@1.94.0 artifact sync): `caps.vision` is
  // true on the pricing page and the models docs page marks the row Vision,
  // matching `inputModalities:["text","image"]` in `?view=client` and in the
  // registry row. Its `amazon/ergo-1.0` launch sibling is text-only and stays
  // out of this set.
  'zai-org/GLM-5.4',
  // 2026-12-05 (command-code@1.95.0 sync): `inputModalities:["text","image"]`
  // in `?view=client` and the pricing page marks the row Vision (the same two
  // sources, matching, that every other Vision row here rests on).
  'stealth/tinsel-alpha:free',
  // 2026-12-08 (catalog sync): inputModalities:["text","image"] on the
  // live Crux Alpha row; the constructor description says outright
  // "stealth reasoning model with 1M context and image input".
  'stealth/crux-alpha:free',
])

/**
 * Models WITHOUT a zero-data-retention upstream. Through command-code@1.82.2
 * the CLI's own registry answered this: `modelSupportsZdr(id)` was exactly
 * `!nonZdrSet.has(canonicalize(id))`, and `knownModelSupportsZdr` carried the
 * membership in the sibling route table — the UNION of both was this set, and
 * the two anchors disagreed by one id (`meituan/LongCat-2.0:free`, which 1.74.1
 * dropped from the first anchor while the canonical helper kept it).
 * command-code@1.82.4 removes that disagreement by making the verdict a catalog
 * lookup — `resolveKnownCatalogModel({model,catalog})?.zdr ?? false` — so this
 * set is now the live catalog's `zdr:false` membership and nothing more. The
 * official docs (commandcode.ai/docs/resources/
 * zdr) put coverage in prose — "99% of our models have ZDR-capable upstreams … only
 * a small handful of models are affected" — so the CLI's exclusion list is
 * the only per-model evidence there is; a ZDR request naming one of these
 * fails with HTTP 422 `cmd_zdr_no_providers` instead of routing through a
 * provider that retains.
 *
 * Why a NEGATIVE set, and why "not listed" answers TRUE: 99% of the catalog is
 * covered, so the maintained difference is the exception list. This helper is
 * informational; the adapter sends the ZDR header for EVERY request when the
 * switch is on — the provider remains the routing authority and refuses an
 * unsupported model rather than silently dropping the privacy guarantee.
 *
 * `minimax/minimax-m3-free` is the one entry the public catalog's default view
 * (`/provider/v1/models`) does not serve through the picker (it is CLI/pricing-visible
 * and hidden from the picker); it stays listed because the CLI carries it and a Go-plan
 * request can still name it. At the 1.84.0 sync both this row and
 * `stealth/cat-jam:free` were also served by the `?view=client` catalog, which
 * is where the 1.82.4 verdict came from; the catalog stopped serving cat-jam on
 * 2026-10-20, and the artifact followed at 1.86.1 (see the prune note below).
 *
 * command-code@1.82.4 moved the authority for this verdict: `knownModelSupportsZdr`
 * no longer negates a bundled Set, it returns `resolveKnownCatalogModel({model,
 * catalog})?.zdr ?? false`, so an id the catalog does not carry (or carries with
 * `zdr:false`) is NOT covered. That inverts the default this helper was built on
 * ("not listed" answered TRUE); the snapshot keeps its negative-set shape because
 * 99% of the catalog is still covered, but membership is now read from the
 * `?view=client` catalog and confirmed against the canonical helper set.
 *
 * Keep in sync via the dsh-commandcode-upstream skill: the CLI's registry data
 * (its `zdr:{only:[…]}` provider routes and the per-provider `zdr`/`noTraining`
 * flags) is upstream-internal routing, not a per-model contract, so this table
 * is the snapshot of the exclusion set and nothing more. It is a rare change:
 * 20 members held across 1.62.0 → 1.64.0, 1.65.0 and 1.66.0 each added exactly
 * one (the two stealth-preview models), 1.67.0 added one
 * (`deepseek/deepseek-v4.1-flash-fast`), 1.68.0 changed nothing, and 1.74.1
 * removed one (`meituan/LongCat-2.0`). The 1.74.2/1.74.3 pair changed nothing
 * here either (22 members as of 2026-10-06); 1.77.0 dropped the two retired
 * stealth previews, back to 20 members as of 2026-10-07, and 1.79.0 added the
 * free `stealth/glyph-cluster:free` preview — 21 members as of 2026-10-08.
 *
 * 1.77.0 also settled the two retired stealth previews (see `KNOWN_EFFORTS`):
 * 1.74.3 still named both in the ZDR anchors, so they stayed listed here on
 * purpose — an id a stale session named still got a truthful answer. The 1.77.0
 * artifact names neither in its exclusion set and filters both out of
 * `listSelectableModelIds()`, so they are pruned along with the rest of the
 * tables and `supportsZeroDataRetention` now answers TRUE for them, matching
 * what the current CLI says.
 *
 * 1.82.4 then reversed 1.74.1's removal of `meituan/LongCat-2.0:free` and added
 * the `stealth/cat-jam:free` preview, taking this set to 24 members. The 1.84.0
 * sync (2026-10-16) moves it to 25 with no verdict flip: LongCat's exclusion
 * followed its rename to the paid id, and the free `reflection/beam:free`
 * preview joined on catalog evidence alone. The authoritative membership is the
 * UNION of the artifact's exclusion set and the catalog's `zdr:false` list —
 * neither source alone is complete, which is why this set is not simply "what
 * the CLI says".
 *
 * The 2026-10-20 catalog-only sync changed no membership: `stealth/cat-jam:free`
 * left both catalog views (its `zdr:false` verdict is no longer served), but the
 * 1.84.0 artifact's exclusion set still named it and this set is the union, so
 * membership stayed at 25. The MiniMax M3.1 Flash launch pair is ZDR-covered
 * (`zdr:true` on both ids) and joins no set.
 *
 * 2026-10-21 (command-code@1.86.1 sync) prunes the set 25 -> 18, and for the
 * first time the two sources agree exactly: the 1.86.1 artifact's
 * `modelSupportsZdr` set and the live catalog's `zdr:false` rows are the same 18
 * ids (`knownModelSupportsZdr` is gone from the artifact). +3: `claude-fable-5`,
 * `claude-fable-5-1` and `tencent/hy4-preview`. -10: the nine models the catalog
 * flipped to `zdr:true` (Muse Spark 1.1 / 1.2 / 1.3, Muse Wonder 1.0, Grok 4.5 /
 * 4.6, MiMo V2.6 Flash / Pro, GLM-5.2 Fast) plus `stealth/cat-jam:free`, which
 * no source serves any more. Cat-jam is removed by explicit decision (see the
 * decision record, chapter 7 item 13): keeping a retired id in the negative set
 * is defense for stale sessions, not evidence, and the 1.86.1 artifact itself
 * dropped it. A verdict flip here is positive evidence, never "listed before,
 * absent now".
 *
 * 2026-11-10 (catalog-only sync) moves the set 19 -> 20: `claude-fable-5-2`
 * joins on the `?view=client` `zdr:false` verdict while the 1.88.5 artifact
 * names neither the model nor the id — the same catalog-only path
 * `reflection/beam:free` took at 1.84.0. The retired free Beam row stays listed:
 * both sources still serve its `zdr:false` and retirement alone is not coverage
 * evidence, exactly like the free Laguna row.
 */
export const KNOWN_NON_ZDR_MODELS: ReadonlySet<string> = new Set([
  'MiniMaxAI/MiniMax-M3',
  'Qwen/Qwen3.8-Max-0902',
  // 2026-10-21 (command-code@1.86.1 sync). New to the exclusion set: the 1.84.0
  // artifact did not name either Fable id, while the 1.86.1 artifact and the
  // live catalog both serve `zdr:false` for them.
  'claude-fable-5',
  'claude-fable-5-1',
  // 2026-11-10 (catalog-only sync). `?view=client` served `zdr:false` for the
  // Fable 5.2 flagship while the 1.88.5 artifact named it nowhere; the union
  // rule admitted the catalog verdict alone — the same path the free Beam
  // preview took at 1.84.0 — and command-code@1.89.0 now serves the same
  // `zdr:false` in its registry row.
  'claude-fable-5-2',
  // command-code@1.67.0. The 1.67.0 artifact lists it in BOTH anchor sets, so
  // the CLI's own ZDR predicate excludes it. Unlike the retired stealth
  // previews, the pricing page carries no ZDR note for this row — the artifact
  // is the evidence, and the sibling `deepseek-v4.1-flash` stays ZDR-covered.
  'deepseek/deepseek-v4.1-flash-fast',
  // 2026-10-16 (1.84.0 sync). LongCat's verdict followed the id, not the other
  // way round: the catalog now serves `zdr:false` for the paid
  // `meituan/LongCat-2.0` and `zdr:true` for the `:free` row that 1.82.4 had
  // listed. Both sources agree — the artifact's exclusion set names the paid id
  // too — so this is a plain rename with a positive counter-example for the old
  // alias, never a removal on missing evidence.
  'meituan/LongCat-2.0',
  // 2026-10-21 (command-code@1.86.1 sync). The two Contributor siblings are the
  // only Muse rows still excluded: the catalog flipped 1.1 / 1.2 / 1.3 and
  // Muse Wonder 1.0 to `zdr:true`, and the artifact dropped them too.
  'meta/muse-spark-1.2-contributor',
  'meta/muse-spark-1.3-contributor',
  // `minimax/minimax-m3-free` and `poolside/laguna-s-2.1-free` are catalog or
  // artifact rows whose verdict still stands: both sources serve `zdr:false`
  // (the `?view=client` row exists for Laguna even though it is `hidden`, and
  // the 1.88.4 exclusion set names it), so neither leaves this union. Laguna's
  // picker-facing entries were retired on 2026-11-06 (see `KNOWN_PLANS`); that
  // retirement alone is not coverage evidence, so the negative verdict stays
  // for stale sessions and cached catalogs.
  'minimax/minimax-m3-free',
  'poolside/laguna-s-2.1-free',
  // 2026-10-16 (1.84.0 sync). Catalog-only evidence: `?view=client` serves
  // `zdr:false` for Reflection's free Beam preview while the 1.84.0 artifact's
  // exclusion set never names it (that gap was the audit's single error). This
  // snapshot is the UNION of both sources, so the catalog verdict alone admits
  // it — the same path `stealth/cat-jam:free` took at 1.82.4. At the 1.86.1
  // sync the two sources agree on it.
  'reflection/beam:free',
  // 2026-12-04 (catalog-only sync): `?view=client` serves `zdr:false` for the
  // free Beam 1.0 Contributor row; absent from the 1.94.0 artifact.
  'reflection/beam-contributor:free',
  'sakana/fugu-ultra',
  // command-code@1.79.0. The free Glyph Cluster preview is the ONE entry here
  // whose exclusion the official pricing page states in prose rather than
  // leaving to the artifact: its tip reads "Free while the preview lasts. Up to
  // 100 requests a day. Not routed under ZDR." The CLI's own exclusion set
  // carries the same membership.
  'stealth/glyph-cluster:free',
  // 2026-11-04 (catalog-only sync, resolved by the 1.88.3 artifact).
  // `?view=client` served `zdr:false` for the Crouton Alpha stealth preview
  // while the 1.88.2 artifact named it nowhere (the row was newer than the
  // artifact); the 1.88.3 exclusion set lists it now, and the pricing page
  // states it in prose too — "Not routed under ZDR" — so the artifact and the
  // catalog agree again (19 == 19, the first exact match since 1.86.1).
  // 2026-11-13: the row RETIRED (hidden in `?view=client`, gone from every
  // public page) but STAYS here — both sources still serve `zdr:false`, and
  // retirement alone is not coverage evidence (decision record chapter 7
  // items 15/16).
  'stealth/crouton-alpha',
  'stepfun/Step-3.7-Flash',
  // 2026-12-03 (catalog + command-code@1.94.0 artifact sync): both Step rows serve
  // `zdr:false` — the paid graduation AND the Preview that went `hidden` in the
  // same check. The Preview keeps its entry for the reason every retired row
  // here does: retirement alone is not coverage evidence, and a stale session
  // still asking for it must get a truthful refusal rather than a silent route
  // through a retaining upstream.
  'stepfun/Step-5',
  'stepfun/Step-5-Preview',
  // 2026-12-04 (catalog-only sync): `?view=client` serves `zdr:false` for SubQ
  // Savant 1.4; absent from the 1.94.0 artifact. On 2026-12-09 `?view=client`
  // flipped both the paid row and its new `:free` twin to `zdr:true`, but the
  // 1.96.1 artifact's `modelSupportsZdr` set still names the paid id, so the
  // union rule keeps it here until both sources agree on coverage.
  'subquadratic/subq-savant-1.4',
  // The Hy4 family LEFT this set on 2026-11-18, both ids in one release:
  // `?view=client` now serves `zdr:true` for `tencent/hy4-preview` (an exception
  // here since 1.86.1) and for `tencent/hy4-flash` (admitted catalog-first on
  // 2026-11-16), AND the 1.89.3 artifact dropped both from its negated set in
  // the same release. That is a coverage change backed by two agreeing sources,
  // not a membership that merely vanished from one artifact — the distinction
  // decision record chapter 7 asks for. The newly launched paid `tencent/hy4` is
  // `zdr:true` too and joins neither.
  // 2026-11-13 (catalog-only sync; the 1.89.0 artifact names it now): the free
  // Inkling 2 Small launch row. `?view=client` served `zdr:false` while the
  // 1.88.5 artifact named it nowhere, so the union admitted the catalog verdict
  // alone — and the pricing page states it in prose too ("Not routed under
  // ZDR"). Same shape as `claude-fable-5-2`, and both are now artifact-confirmed.
  'thinkingmachines/inkling-2-small:free',
  // 2026-11-17 (catalog + 1.89.2 artifact sync): the free Flint row. Both the
  // CLI's negated set and `?view=client` serve `zdr:false`, and the pricing page
  // states it outright ("Not routed under ZDR"); the union is unambiguous.
  'recursive/flint-v1.0:free',
  // 2026-12-04 (catalog-only sync): `?view=client` serves `zdr:false` for
  // Flint 1.1 (which replaces v1.0 in the picker; v1.0 keeps its entry above
  // because retirement alone is not coverage evidence).
  'recursive/flint-v1.1:free',
  'xiaomi/mimo-v2.6-pro-ultraspeed',
  // 2026-12-05 (command-code@1.95.0 sync): `?view=client` serves `zdr:false`
  // for the stealth preview and the pricing page's own tip says "Not routed
  // under ZDR". The 1.95.0 artifact has no registry row for a stealth preview,
  // so this entry is catalog-first (the `tencent/hy4-flash` precedent) and the
  // audit reports it as the one expected `KNOWN_NON_ZDR_MODELS` diff.
  'stealth/tinsel-alpha:free',
  // 2026-12-09 (command-code@1.96.1 sync): both the 1.96.1 `modelSupportsZdr`
  // set and `?view=client` serve `zdr:false` for Crux Alpha, and the pricing
  // page tip states "Not routed under ZDR" (25 -> 26). Muse Ember 1.1, its
  // `:free` twin, and `subquadratic/subq-savant-1.4:free` all serve `zdr:true`
  // and stay out.
  'stealth/crux-alpha:free',
  // 2026-11-25: `z-ai/glm-5.3-flashx` LEFT on two agreeing sources — the
  // catalog serves `zdr:true` and the 1.93.3 artifact dropped it from the
  // negated set. Its pricing row, plan tier, effort list and vendored price row
  // remain; only the ZDR verdict moved.
])

/**
 * Whether the CLI snapshot lists a ZDR-capable upstream for `modelId`. This is
 * informational, never a reason to omit the header when ZDR is enabled: the
 * provider may add coverage or lack capacity after this snapshot was taken.
 */
export function supportsZeroDataRetention(modelId: string): boolean {
  return !KNOWN_NON_ZDR_MODELS.has(modelId)
}

/**
 * Models the official CLI's model table marks `reasoning:!0` but defines no
 * selectable `reasoning_effort` levels — they think automatically, with
 * Command Code driving the depth. `KNOWN_EFFORTS` (which mirrors the CLI's
 * effort map exactly) stays the sole source for selectable effort levels, and
 * this snapshot is not surfaced in the picker's compact description — it exists
 * for programmatic consumers.
 *
 * Source: the bundled model table (dist/cli.mjs), cross-checked with
 * https://commandcode.ai/docs/reference/cli/models. Keep in sync via the
 * dsh-commandcode-upstream skill; a model that GAINS selectable efforts leaves
 * this set for `KNOWN_EFFORTS` (Tencent Hy4 Preview, Kimi K3, the Muse Spark
 * family and MiniMax M3 all took that path).
 */
export const KNOWN_THINKING_MODELS: ReadonlySet<string> = new Set([
  'Qwen/Qwen3.6-Max-Preview',
  'Qwen/Qwen3.6-Plus',
  'Qwen/Qwen3.7-Flash',
  'Qwen/Qwen3.7-Max',
  'Qwen/Qwen3.7-Plus',
  'moonshotai/Kimi-K2.7-Code',
  'moonshotai/Kimi-K2.7-Code-Highspeed',
  // command-code@1.65.2 corrected Step 3.5 Flash's registry context from
  // 1,000,000 to 262,144 tokens; the public catalog already served 262,144.
  // Reasoning and the absence of selectable efforts are unchanged.
  'stepfun/Step-3.5-Flash',
  'stepfun/Step-3.7-Flash',
  'tencent/hy3-paid',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'thinkingmachines/inkling',
  'thinkingmachines/inkling-small',
  // `poolside/laguna-s-2.1-free` left this map on 2026-11-06 with the free
  // Laguna S 2.1 retirement (command-code@1.88.4): the row is `hidden` in
  // `?view=client` and gone from the models/pricing/plan pages, and the
  // picker-facing maps (`KNOWN_PLANS`, `KNOWN_DEALS`) dropped it too.
  // LongCat 2.0 (command-code@1.42.0, Meituan's trillion-parameter coding
  // model, 1M context) is text-only with automatic reasoning. The free promo
  // ended 2026-09-19 and the backend catalog renamed it from
  // `meituan/LongCat-2.0:free` to the paid `meituan/LongCat-2.0`. The rename is
  // billing-only, so the new id keeps this entry: the pricing page still
  // carries `caps.reasoning: true` with no efforts, and command-code@1.58.0 —
  // the CLI release that retired the free tier — carries the new id with
  // `reasoning:!0` and no `reasoningEfforts`, one release after the backend
  // rename the 1.57.0 sync recorded here.
  'meituan/LongCat-2.0',
  // 2026-10-21 (command-code@1.86.1 sync): Ornith 1.5 122B carries
  // `reasoning: true` with no `reasoningEfforts` in the artifact registry and in
  // the live catalog, so it thinks automatically and gets no selector. The
  // `:free` twin — the same capability under a dated promo id — left this map on
  // 2026-10-23 when that promo lapsed and the row went hidden.
  'ornith/ornith-1.5-122b',
  // 2026-12-04 (catalog-only sync): `recursive/flint-v1.1:free` replaces the
  // now-hidden `recursive/flint-v1.0:free` — `reasoning: true` on the pricing
  // page with `reasoningEfforts: null` in `?view=client`, so it thinks
  // automatically and gets no selector.
  'recursive/flint-v1.1:free',
])

/**
 * Catalog models the Provider API serves ONLY through `/provider/v1/messages`
 * (Anthropic Messages shape). Every other model in the catalog answers on
 * `/provider/v1/chat/completions`.
 *
 * Measured 2026-09-16 (command-code@1.54.0, 69 models posted to
 * `/provider/v1/chat/completions`): exactly the then-entire Claude family
 * refused with HTTP 400 `Model "<id>" must be called via
 * /provider/v1/messages (Anthropic Messages shape)`, and every one of them is
 * routed normally by the CLI generate route.
 *
 * Re-measured 2026-09-29 against the 84-model catalog: the same ten
 * `claude-*` ids are the only ones carrying `supported_endpoints:
 * ["/messages"]`, and posting a non-Claude model to the endpoint answers 400
 * `Model "<id>" is not supported on this endpoint. Use
 * /provider/v1/chat/completions for OpenAI and OSS models.` The adapter routes
 * on that field when the catalog supplies it, so this set is the FALLBACK for
 * a cached or hand-built catalog, not the primary source — see
 * `requiresMessagesEndpoint()`.
 *
 * Note what this list is NOT: it is not a plan gate. `claude-sonnet-5` is
 * Pro-tier and `claude-opus-4-8` Provider-tier, so the accounts entitled to
 * these models are exactly the non-Go ones, which `resolveProtocol()` sends to
 * the Provider API by default — picking any Claude model there failed every
 * request before this snapshot existed.
 *
 * `requiresMessagesEndpoint()` additionally treats any `claude-*` id as
 * Messages-only, so a Claude model added upstream is still routed correctly
 * by an un-updated plugin instead of hard-failing with the 400 above. The
 * worst case of that rule going stale the other way (upstream teaching
 * `/provider/v1/chat/completions` to serve Claude) is one model riding a
 * transport it already works on.
 *
 * Keep in sync when models ship (see the dsh-commandcode-upstream skill).
 */
export const MESSAGES_ONLY_MODELS: ReadonlySet<string> = new Set([
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-opus-4-8',
  'claude-opus-4-7',
  'claude-haiku-4-5-20251001',
])

/** True when the Provider API will only serve `modelId` via `/provider/v1/messages`. */
export function requiresMessagesEndpoint(modelId: string): boolean {
  return MESSAGES_ONLY_MODELS.has(modelId) || modelId.startsWith('claude-')
}

/**
 * Models whose own upstream refuses every `temperature` except 1, so neither
 * chat transport may send the 0.3 default this adapter otherwise applies.
 *
 * Measured 2026-11-06 against `moonshotai/Kimi-K3.1-Pro` on the Provider API
 * (`POST /provider/v1/chat/completions`, the transport a GOAT-tier account is
 * routed to by default): `temperature: 0.3` is refused with HTTP 400
 *
 * ```
 * {"error":{"message":"{\"message\":\"temperature must be 1 for kimi-k3.1-pro
 *  trace_id: …\",\"type\":\"invalid_request_error\"}","type":"invalid_request_error"}}
 * ```
 *
 * while `temperature: 1` and an absent field both answer 200. Because the
 * refusal names no field the adapter's error mapping knows, every turn surfaced
 * as the generic "服务端拒绝了本次请求" diagnostic, which reads as a dead model
 * even though the catalogue serves it. `moonshotai/Kimi-K3` — the neighbouring
 * id — accepts 0.3, so this is a per-model pin rather than a Moonshot-wide one.
 *
 * The CLI generate route tolerates the field (a 0.3 request answers 200 there), but
 * the constraint belongs to the MODEL, not the transport: keeping both chat
 * builders on the same rule means switching protocol cannot silently change
 * sampling — or reintroduce the 400.
 *
 * The value is OMITTED rather than rewritten to 1, following the Messages
 * transport's precedent (`buildMessagesBody`): the endpoint, not this adapter,
 * owns the number, so a caller that asked for 0.5 has it dropped instead of
 * silently replaced by a value it never requested, and a vendor that moves the
 * pin is followed automatically by the absence.
 *
 * Keep in sync when models ship (see the dsh-commandcode-upstream skill).
 */
export const PINNED_TEMPERATURE_MODELS: ReadonlySet<string> = new Set([
  'moonshotai/Kimi-K3.1-Pro',
])

/** True when the model's own endpoint pins `temperature` to 1 (send none). */
export function pinsTemperature(modelId: string): boolean {
  return PINNED_TEMPERATURE_MODELS.has(modelId)
}

/**
 * Per-model output ceilings, which `/provider/v1/models` does NOT publish (it
 * carries `context_length` and `supported_endpoints` only) while every endpoint
 * refuses a larger `max_tokens` per model. Sending the context window as the
 * output budget is what produced issue #71: `claude-sonnet-5-5` has a
 * 1 000 000-token window and a 128 000-token ceiling, the adapter derived
 * 131072, and the endpoint refused every request of a fresh process.
 *
 * **Generated — do not hand-edit.** `scripts/sync-output-limits.mjs` rewrites
 * this literal from models.dev; run it after a catalog sync, and use its
 * `--check` in CI. Command Code resells these models through their VENDOR's own
 * API, so the vendor's published ceiling is the value recorded: 91 of the 104
 * ids in `KNOWN_PLANS` as of 2026-11-18. Each row carries a comment naming the
 * entry it came from. The table follows that map, so a row retired from it —
 * `poolside/laguna-s-2.1-free` (32768) on 2026-11-06 — leaves this literal
 * too; a stale session asking for it falls back to the learned ceiling (one
 * refused request), per the paragraph below. The 2026-11-16 regeneration is a
 * pure catch-up: `ornith/ornith-1.5-122b` (32768) and
 * `Qwen/Qwen3.8-Max-Prime` (131072) now have a single unanimous provider vote,
 * `stealth/glyph-cluster:free` (256000) gained one, and the provenance counts on
 * `meituan/LongCat-2.0` and `mistral/mistral-large-4` move 1 -> 2 and 8 -> 9
 * with their values unchanged. The later same-day catalog advance adds
 * `Qwen/Qwen4-Max` and `tencent/hy4-flash` to `KNOWN_PLANS`, but neither id is
 * in models.dev yet, so both join the runtime-learning path below rather than
 * getting a guessed ceiling and the table stays at 87 rows. The 2026-11-17
 * generator run folds in the two rows models.dev now publishes: `Qwen/Qwen4-Max`
 * (262144) and the free `recursive/flint-v1.0:free` (235929, a single unanimous
 * provider vote), taking the table to 89 rows; `tencent/hy4-flash` still has only
 * conflicting provider values, so it stays on the runtime-learning path. The
 * 2026-11-18 run moves it 89 -> 91: the OpenAI 6.2 pair resolves from OpenAI's
 * own row at 128000, the same ceiling as its `gpt-6.1-*` predecessors, and the
 * new paid `tencent/hy4` carries only conflicting provider values like its Hy4
 * siblings, so it joins the runtime-learning path below.
 *
 * No row needs a hand-recorded pin as of 2026-10-16: the one that did
 * (`inclusionai/ling-3.0-flash-sante:free`, pinned at 32768 because it had lost
 * both its vendor row and its unanimous third-party vote) left the live catalog
 * with the 1.82.4 catalog migration, so the script's `MANUAL_CEILINGS` map is
 * now empty and every remaining row resolves from a vendor row or a unanimous
 * third-party vote. (`gpt-6.1-sol` (128000) never needed a pin — OpenAI's own row
 * carries it and every other provider carrying the id agrees.) All are still
 * correctable — a stricter gateway costs one refused request, and
 * `streamRequest()` remembers what the endpoint said.
 *
 * The 13 unlisted models are ones no vendor publishes and the aggregators
 * disagree about. They are NOT a gap: a refusal states the ceiling in full, and
 * `streamRequest()` reads it off, retries once and remembers it for the model
 * (issue #71). A vendor figure the gateway turns out to be stricter than costs
 * one round trip; a conservative guess costs half of every answer, forever —
 * which is why the unlisted path defers to the endpoint rather than to a
 * fallback here.
 *
 * An unlisted Messages-route model still falls back to
 * {@link DEFAULT_MESSAGES_MAX_TOKENS} before any request is made, so a ceiling
 * is never absent when the body is built.
 */
export const MODEL_OUTPUT_TOKEN_LIMITS: ReadonlyMap<string, number> = new Map([
  // 11 provider(s), unanimous
  ['amazon/ergo-1.0', 131072],
  // anthropic
  ['claude-fable-5', 128000],
  // anthropic
  ['claude-fable-5-1', 128000],
  // anthropic
  ['claude-fable-5-2', 128000],
  // anthropic
  ['claude-haiku-4-5-20251001', 64000],
  // anthropic
  ['claude-haiku-5-5', 128000],
  // anthropic
  ['claude-opus-4-7', 128000],
  // anthropic
  ['claude-opus-4-8', 128000],
  // anthropic
  ['claude-opus-5', 128000],
  // anthropic
  ['claude-opus-5-5', 128000],
  // anthropic
  ['claude-sonnet-4-6', 128000],
  // anthropic
  ['claude-sonnet-5', 128000],
  // anthropic
  ['claude-sonnet-5-5', 128000],
  // deepseek
  ['deepseek/deepseek-v4-flash', 393216],
  // 1 provider(s), unanimous
  ['deepseek/deepseek-v4-flash-fast', 384000],
  // deepseek
  ['deepseek/deepseek-v4-flash-vision-exp', 393216],
  // deepseek
  ['deepseek/deepseek-v4-pro', 393216],
  // google
  ['google/gemini-3.1-flash-lite', 65536],
  // google
  ['google/gemini-3.5-flash', 65536],
  // google
  ['google/gemini-3.5-flash-lite', 65536],
  // google
  ['google/gemini-3.6-flash', 65536],
  // google
  ['google/gemini-3.7-flash', 65536],
  // google
  ['google/gemini-3.8-flash', 65536],
  // google
  ['google/gemini-4-argon', 32768],
  // google
  ['google/gemini-4-carbon', 32768],
  // google
  ['google/gemini-4-neon', 65536],
  // openai
  ['gpt-5.3-codex', 128000],
  // openai
  ['gpt-5.4', 128000],
  // openai
  ['gpt-5.4-mini', 128000],
  // openai
  ['gpt-5.5', 128000],
  // openai
  ['gpt-5.6-luna', 128000],
  // openai
  ['gpt-5.6-sol', 128000],
  // openai
  ['gpt-5.6-terra', 128000],
  // openai
  ['gpt-6-astra', 128000],
  // openai
  ['gpt-6-luna', 128000],
  // openai
  ['gpt-6-sol', 128000],
  // openai
  ['gpt-6.1-sol', 128000],
  // openai
  ['gpt-6.1-terra', 128000],
  // openai
  ['gpt-6.2-astra', 128000],
  // openai
  ['gpt-6.2-sol', 128000],
  // hand-recorded, see MANUAL_CEILINGS
  ['inclusionai/ling-3.1-flash-1019', 262144],
  // 2 provider(s), unanimous
  ['meituan/LongCat-2.0', 131072],
  // meta
  ['meta/muse-ember-1.1', 524288],
  // meta
  ['meta/muse-ember-1.1:free', 524288],
  // meta
  ['meta/muse-spark-1.1', 131072],
  // meta
  ['meta/muse-spark-1.2', 131072],
  // meta
  ['meta/muse-spark-1.2-contributor', 131072],
  // meta
  ['meta/muse-spark-1.3', 131072],
  // meta
  ['meta/muse-spark-1.3-contributor', 131072],
  // meta
  ['meta/muse-wonder-1.0', 131072],
  // minimax
  ['minimax/minimax-m3.1-flash', 524288],
  // minimax
  ['minimax/minimax-m4', 262144],
  // minimax
  ['MiniMaxAI/MiniMax-M2.5', 131072],
  // minimax
  ['MiniMaxAI/MiniMax-M2.7', 131072],
  // minimax
  ['MiniMaxAI/MiniMax-M3', 524288],
  // moonshotai
  ['moonshotai/Kimi-K2.6', 262144],
  // moonshotai
  ['moonshotai/Kimi-K2.7-Code', 262144],
  // moonshotai
  ['moonshotai/Kimi-K2.7-Code-Highspeed', 262144],
  // moonshotai
  ['moonshotai/Kimi-K3', 1048576],
  // moonshotai
  ['moonshotai/Kimi-K3.1-Pro', 1048576],
  // nvidia
  ['nvidia/nemotron-3-ultra-550b-a55b', 65536],
  // 1 provider(s), unanimous
  ['ornith/ornith-1.5-122b', 32768],
  // alibaba
  ['Qwen/Qwen3.6-Plus', 65536],
  // alibaba
  ['Qwen/Qwen3.7-Flash', 131072],
  // alibaba
  ['Qwen/Qwen3.7-Max', 131072],
  // alibaba
  ['Qwen/Qwen3.7-Plus', 131072],
  // alibaba
  ['Qwen/Qwen3.8-Flash', 131072],
  // alibaba
  ['Qwen/Qwen3.8-Max', 131072],
  // 2 provider(s), unanimous
  ['Qwen/Qwen3.8-Max-0902', 131072],
  // 1 provider(s), unanimous
  ['Qwen/Qwen3.8-Max-Prime', 131072],
  // alibaba
  ['Qwen/Qwen3.8-Omni-Flash', 131072],
  // alibaba
  ['Qwen/Qwen4-Max', 262144],
  // 2 provider(s), unanimous
  ['recursive/flint-v1.1:free', 235929],
  // sakana
  ['sakana/fugu-ultra', 1000000],
  // 1 provider(s), unanimous
  ['stealth/glyph-cluster:free', 256000],
  // stepfun
  ['stepfun/Step-3.5-Flash', 256000],
  // stepfun
  ['stepfun/Step-3.7-Flash', 256000],
  // stepfun
  ['stepfun/Step-5', 65536],
  // 3 provider(s), unanimous
  ['subquadratic/subq-savant-1.4', 4194304],
  // 1 provider(s), unanimous
  ['tencent/hy3-paid', 128000],
  // thinkingmachines
  ['thinkingmachines/inkling', 65536],
  // thinkingmachines
  ['thinkingmachines/inkling-2-mini', 65536],
  // thinkingmachines
  ['thinkingmachines/inkling-2-small', 262144],
  // thinkingmachines
  ['thinkingmachines/inkling-small', 65536],
  // xai
  ['xai/grok-4.5', 500000],
  // xai
  ['xai/grok-4.6', 500000],
  // xai
  ['xai/grok-4.7', 500000],
  // xiaomi
  ['xiaomi/mimo-v2.6-flash', 131072],
  // xiaomi
  ['xiaomi/mimo-v2.6-pro', 131072],
  // xiaomi
  ['xiaomi/mimo-v2.6-pro-ultraspeed', 131072],
  // zai
  ['z-ai/glm-5.3-flash', 131072],
  // zai
  ['z-ai/glm-5.3-flashx', 131072],
  // zai
  ['zai-org/GLM-5', 131072],
  // zai
  ['zai-org/GLM-5.1', 131072],
  // zai
  ['zai-org/GLM-5.2', 131072],
  // zai
  ['zai-org/GLM-5.3', 131072],
  // zai
  ['zai-org/GLM-5.4', 131072],
])

/**
 * Output ceiling for a Messages-route model that {@link MODEL_OUTPUT_TOKEN_LIMITS}
 * does not carry — today only models no vendor publishes yet. Deliberately
 * conservative: a 400 on `max_tokens` is a wasted round trip on every request,
 * whereas a lower ceiling only shortens an answer, and the endpoint states the
 * real one the first time it refuses, at which point the runtime overrides this
 * anyway (issue #71).
 *
 * 64 000 is not arbitrary: it is `claude-haiku-4-5-20251001`'s actual ceiling,
 * the lowest in the Claude family. A Claude model added to the catalog before
 * its row exists here therefore answers at a size the family really supports,
 * and is corrected upward on its first rejection rather than clamped here
 * forever.
 */
export const DEFAULT_MESSAGES_MAX_TOKENS = 64_000

/**
 * The minimum subscription plan a model is included in, per the official plan
 * pages (`/docs/plans/go`, `/docs/plans/goat`, `/docs/plans/pro`,
 * `/docs/plans/max` and `/docs/resources/pricing-limits`). Each plan's model
 * list is a superset of the one below it: Go ⊂ GOAT ⊂ Pro ⊂ Provider/Max.
 * Models absent from every plan list (Claude Opus/Fable, Fugu Ultra) are
 * Provider-tier. Re-verified at command-code@1.89.1 (2026-11-16) against the
 * live `?view=client` catalog: 114 ids, still a strict superset chain. Mistral
 * Large 4 (1.75.0) was the only addition at the 1.77.0 check; the 1.78.0/1.79.0 pair
 * added Claude Haiku 5.5 at Pro and the free Glyph Cluster preview at Go.
 * 1.79.2 lowers Haiku 5.5's minimum plan to GOAT; 1.80.0 adds Muse Wonder at
 * Max; 1.82.0 adds Gemini 4 Argon at Pro and nothing else moves. The 1.82.4
 * train adds Qwen 3.8 Max Prime at GOAT plus Muse Spark Open, Nemotron 3.5
 * Super VL and the free Cat Jam preview at Go, and drops Ling 3.0 Flash Sante,
 * which left the live catalog. Every other
 * tier is unchanged. The 1.86.1 sync (2026-10-21) adds only the Ornith 1.5 122B
 * launch pair at Go; the 1.87.1 check (2026-10-22) adds no model and moves no
 * tier, the 2026-10-24 check adds only Kimi K3.1 Pro at Go, and the 2026-10-27
 * check adds only GPT-6.1 Terra at Pro. The 2026-11-04 catalog-only sync adds
 * Ling 3.1 Flash 1019 and the free Crouton Alpha preview at Go; the 2026-11-05
 * check finds `?view=client` flipping `poolside/laguna-s-2.1-free` to `hidden`
 * and withdrawing it from the models/pricing/plan pages, and the 2026-11-06
 * check retires that row outright — command-code@1.88.4 names "retire the free
 * Laguna S 2.1 model" and the catalog serves it `hidden` only. It therefore
 * leaves this map (with its thinking and deal entries). The 2026-11-07 check
 * then adds the GOAT-tier `deepseek/deepseek-v4.1-flash-ultrafast`, so the map
 * tracks the default view's 96 ids, 58 of them Go. The only removals since
 * 1.49.0 are the two retired stealth previews (Pixel Canary at 1.73.1, Space
 * Bunny Alpha at 1.74.3), Ling 3.0 Flash Sante (2026-10-16), the retired Cat
 * Jam preview (2026-10-20), the free Laguna S 2.1 row (2026-11-06) and the
 * `stepfun/Step-5-Preview` row (2026-12-03, superseded by its paid GOAT-tier
 * graduation). The 2026-12-03 check (command-code@1.94.0) adds three rows and
 * retires one: `amazon/ergo-1.0` at Go (text only), `stepfun/Step-5` and
 * `zai-org/GLM-5.4` at GOAT (both Vision) — so the map tracks the default
 * view's 107 ids, 62 of them paid Go plus 2 free.
 * Per-entry tags below name the releases that added or moved each row.
 *
 * The Provider API exposes no plan metadata, so this snapshot is the source of
 * truth for the picker's plan annotation — it answers "which plan do I need to
 * actually use this model?" at a glance. Plan labels use the official tier
 * names (`Go`, `GOAT`, `Pro`, `Provider`), with `Max` implying Provider.
 *
 * Keep in sync with the official plan pages when they change (see the
 * dsh-commandcode-upstream skill).
 */
export const KNOWN_PLANS: Readonly<Record<string, string>> = {
  // --- Go (65 paid + 3 free) ---
  'MiniMaxAI/MiniMax-M2.5': 'go',
  'MiniMaxAI/MiniMax-M2.7': 'go',
  'MiniMaxAI/MiniMax-M3': 'go',
  'Qwen/Qwen3.6-Max-Preview': 'go',
  'Qwen/Qwen3.6-Plus': 'go',
  'Qwen/Qwen3.7-Flash': 'go',
  'Qwen/Qwen3.7-Max': 'go',
  'Qwen/Qwen3.7-Plus': 'go',
  'Qwen/Qwen3.8-27B': 'go',
  'Qwen/Qwen3.8-Flash': 'go',
  'Qwen/Qwen3.8-Max': 'go',
  // 2026-11-16 (catalog-only sync): individual-go through teams-pro are all
  // true on the pricing page; the official model page says "Go and above".
  'Qwen/Qwen4-Max': 'go',
  // command-code@1.41.0; listed on the Go plan page.
  'Qwen/Qwen3.8-Max-0902': 'go',
  // command-code@1.82.4; individual-go is false and individual-goat true — the
  // one new model in this train that lands on GOAT rather than Go.
  'Qwen/Qwen3.8-Max-Prime': 'goat',
  // command-code@1.56.0; the pricing page's embedded availability grants every
  // tier (individual-go through teams-pro) — the "all":true shape shared by the
  // Qwen 3.8 family and the stealth-preview models below.
  'Qwen/Qwen3.8-Omni-Flash': 'go',
  // command-code@1.39.0; Go-tier like the rest of the DeepSeek V4 family.
  'deepseek/deepseek-v4-flash-fast': 'go',
  // command-code@1.53.0; every plan including Go.
  'deepseek/deepseek-v4.1-flash': 'go',
  // command-code@1.67.0; individual-go true, so Go-tier like the rest of the
  // DeepSeek V4 family.
  'deepseek/deepseek-v4.1-flash-fast': 'go',
  'deepseek/deepseek-v4-flash': 'go',
  'deepseek/deepseek-v4-flash-vision-exp': 'go',
  'deepseek/deepseek-v4-pro': 'go',
  'gpt-5.6-luna': 'go',  // command-code@1.64.0; the opensource-category GPT-6, on every plan including
  // Go, unlike its premium-category siblings Sol (Pro) and Astra (Provider/Max).
  'gpt-6-luna': 'go',
  // command-code@1.42.0 added the free LongCat 2.0 on every plan; that promo
  // ended 2026-09-19 and the catalog renamed the id to the paid
  // `meituan/LongCat-2.0` ($0.30/$1.20/$0.006), which keeps this slot. The CLI
  // followed in command-code@1.58.0, marking the retired `:free` sibling
  // `hidden`, so its registry now agrees with the catalog this map is keyed by.
  'meituan/LongCat-2.0': 'go',
  // command-code@1.82.2; the paid successor of the retired
  // `ling-3.1-flash:free` promo. The pricing page's embedded availability
  // grants every tier (individual-go through teams-pro) — the "all":true shape
  // shared with its `ling-3.0-flash-sante:free` predecessor.
  'inclusionai/ling-3.1-flash': 'go',
  // 2026-11-04; the free 1019 promo lapsed and the paid row graduated in
  // place — Go on every source (`minimumPlan: "individual-go"` in
  // `?view=client`, and the pricing page's embedded availability grants every
  // tier, the same "all":true shape as its `ling-3.1-flash` sibling).
  'inclusionai/ling-3.1-flash-1019': 'go',
  // 2026-11-25 (catalog + 1.93.3 artifact sync): Inkling 2 Mini is Go on every
  // source — `minimumPlan: "individual-go"` in `?view=client`, the artifact's
  // registry row and `"all": true` in the pricing page's embedded availability.
  'thinkingmachines/inkling-2-mini': 'go',
  // 2026-12-04 (catalog-only sync): paid graduation of Inkling 2 Small — Go on
  // `?view=client` (`minimumPlan: "individual-go"`) and the pricing page
  // (`minPlanName: "Go"`). Absent from CLI 1.94.0.
  'thinkingmachines/inkling-2-small': 'go',
  // `thinkingmachines/inkling-2-small:free` left this map on 2026-11-25 with
  // the rest of the picker-facing tables: hidden in `?view=client` and gone
  // from the pricing/models/plan pages. Its ZDR verdict is unchanged.
  // `stealth/crouton-alpha` (Go on every source) left this map on 2026-11-13
  // with the rest of the picker-facing tables: the row is `hidden` in
  // `?view=client` and gone from the go / goat / pro / max plan pages.
  // command-code@1.44.0; on every plan including Go, like its 1.2 Contributor
  // sibling.
  'meta/muse-spark-1.2-contributor': 'go',
  'meta/muse-spark-1.3-contributor': 'go',
  // 2026-10-15; individual-go true (Go and every higher tier), the same
  // "all":true availability shape as its Muse siblings.
  'meta/muse-spark-open': 'go',
  // 2026-11-10 (catalog-only sync): Muse Ember is Go on every source —
  // `minimumPlan: "individual-go"` in `?view=client` and every tier true in the
  // pricing page's embedded availability, so the go / goat / pro / max plan
  // pages all list it. It entered on catalog-only evidence; the 1.89.0 artifact
  // registry row now carries `minimumPlan: "individual-go"` as well.
  'meta/muse-ember': 'go',
  // 2026-12-08 (catalog sync): Ember 1.1 and its :free twin both carry
  // minimumPlan:individual-go in the live catalog.
  'meta/muse-ember-1.1': 'go',
  'meta/muse-ember-1.1:free': 'go',
  // command-code@1.75.0; the pricing page's embedded availability grants every
  // tier (individual-go through teams-pro) — the "all":true shape shared by the
  // Qwen 3.8 family above.
  'mistral/mistral-large-4': 'go',
  // 2026-10-20 (catalog-only sync): MiniMax M3.1 Flash is Go-tier —
  // `minimumPlan: "individual-go"` in the live `?view=client` catalog and every
  // tier true in the pricing page's embedded availability. The `:free` twin left
  // this map on 2026-10-23 (promo lapsed, row hidden).
  'minimax/minimax-m3.1-flash': 'go',
  // 2026-12-04 (catalog-only sync): `minimumPlan: "individual-go"` in
  // `?view=client` and Go on the pricing page. Absent from CLI 1.94.0.
  'minimax/minimax-m4': 'go',

  'moonshotai/Kimi-K2.5': 'go',
  'moonshotai/Kimi-K2.6': 'go',
  'moonshotai/Kimi-K2.7-Code': 'go',
  'moonshotai/Kimi-K2.7-Code-Highspeed': 'go',
  'moonshotai/Kimi-K3': 'go',
  // 2026-10-24 (catalog-only sync): `minimumPlan: "individual-go"` in the live
  // `?view=client` catalog and every tier true in the pricing page's embedded
  // availability (`"all": true`); the go/goat/pro plan pages all list the row.
  'moonshotai/Kimi-K3.1-Pro': 'go',
  'nvidia/nemotron-3-ultra-550b-a55b': 'go',
  // 2026-10-14; individual-go true, the "all":true shape shared by the rest of
  // the open-weight Nemotron family.
  'nvidia/nemotron-3.5-super-vl': 'go',
  // 2026-10-21 (command-code@1.86.1 sync): Ornith 1.5 122B is a Go-tier
  // open-weight MoE — `minimumPlan: "individual-go"` in the live catalog and
  // every tier true in the pricing page's embedded availability. The `:free`
  // twin left this map on 2026-10-23 (promo lapsed, row hidden).
  'ornith/ornith-1.5-122b': 'go',
  // `poolside/laguna-s-2.1-free` left this map on 2026-11-06 with the free
  // Laguna S 2.1 retirement (command-code@1.88.4); `?view=client` still serves
  // the row but only as `hidden`, and this map tracks the default view.
  // KNOWN_DEALS drops the matching FREE badge and the generated output-limit
  // table follows this map, so its 32768 row goes too. KNOWN_NON_ZDR_MODELS
  // keeps the id: both sources still serve its `zdr:false` verdict.
  // This map tracks the DEFAULT catalog view: the `hidden:true` rows of
  // `?view=client` do not belong here, unlike `KNOWN_NON_ZDR_MODELS`, whose
  // membership is the catalog/artifact union (see the decision record,
  // chapter 7). `reflection/beam:free` was the one new id the default view
  // served at the 1.84.0 sync (93 ids); on 2026-11-10 the row went `hidden`,
  // left the default view and was dropped by the pricing page, the models docs
  // page and all four plan pages, so it left this map by the same retirement
  // path the other free previews took. At this check the default view carries
  // 97 ids and `?view=client` 112 (fifteen hidden): +Claude Fable 5.2,
  // +Muse Ember, -Beam 1.0 (Free).
  // 2026-12-04 (catalog-only sync): Reflection's free Beam 1.0 Contributor row
  // is Go on `?view=client` (`minimumPlan: "individual-go"`) and the pricing
  // page (`minPlanName: "Go"`). Absent from CLI 1.94.0.
  'reflection/beam-contributor:free': 'go',
  'stepfun/Step-3.5-Flash': 'go',
  'stepfun/Step-3.7-Flash': 'go',
  // command-code@1.60.0 shipped the Step-5 Preview with every tier, and all four
  // plan pages listed it. The 2026-12-03 check retires it from this map: the
  // catalog flips the row `hidden`, it leaves the default view, and the pricing
  // page, the models docs page and every plan page stop serving it. This map
  // tracks the DEFAULT view, so the row goes; `KNOWN_NON_ZDR_MODELS` keeps the id
  // because both sources still serve its `zdr:false` verdict. Its paid
  // graduation `stepfun/Step-5` starts one tier higher (GOAT), unlike the Go-tier
  // Preview it replaces — checked against `minimumPlan` in `?view=client`, the
  // pricing page's embedded `availability` and the GOAT plan page, all three of
  // which agree.
  'stepfun/Step-5': 'goat',
  // `stealth/cat-jam:free` left this map on 2026-10-20 with the rest of the
  // model tables: both catalog views, the pricing page and the models docs page
  // stopped serving it. The 1.86.1 artifact dropped it from its ZDR exclusion
  // set as well, so `KNOWN_NON_ZDR_MODELS` no longer carries it either (see the
  // decision record, chapter 7 item 13).
  // command-code@1.79.0 ("Add Glyph Cluster as a free model, 100 requests a
  // day"); the pricing page's embedded availability grants every tier
  // (individual-go through teams-pro) — the "all":true shape shared by the Ling
  // free models above. Its zero-credit deal (see KNOWN_DEALS) also makes it lead
  // the picker.
  'stealth/glyph-cluster:free': 'go',
  'tencent/hy3-paid': 'go',
  // 2026-11-18 (catalog + 1.89.3 artifact sync): Go on `?view=client`, in the
  // artifact's registry row (`minimumPlan: "individual-go"`) and on the pricing
  // page's embedded availability (every tier true). Unlike the Preview row it
  // takes image input; see `KNOWN_IMAGE_MODELS`.
  'tencent/hy4': 'go',
  'tencent/hy4-preview': 'go',
  // 2026-11-16 (catalog-only sync): same all-tiers availability shape as the
  // other Open Source Go rows; "Go and above" on the official model page.
  'tencent/hy4-flash': 'go',
  // 2026-12-04 (catalog-only sync): `recursive/flint-v1.1:free` replaces the
  // now-hidden `recursive/flint-v1.0:free` — Go on `?view=client` and the
  // pricing page. `flint-v1.0:free` keeps its ZDR verdict only.
  'recursive/flint-v1.1:free': 'go',
  // 2026-12-04 (catalog-only sync): SubQ Savant 1.4 is Go on `?view=client`
  // (`minimumPlan: "individual-go"`) and the pricing page (`minPlanName: "Go"`).
  'subquadratic/subq-savant-1.4': 'go',
  'subquadratic/subq-savant-1.4:free': 'go',
  'thinkingmachines/inkling': 'go',
  'thinkingmachines/inkling-small': 'go',
  'xai/grok-4.5': 'go',
  // `xiaomi/mimo-v2.5` and `xiaomi/mimo-v2.5-pro` left this map on 2026-10-23:
  // MiMo V2.6 took over their rates, both rows went `hidden` in `?view=client`,
  // and this map tracks the default view.
  // command-code@1.62.0 added the MiMo V2.6 family; these two are on every tier
  // (the Go plan page lists both), while the Pro UltraSpeed sibling is GOAT —
  // individual-go is what separates them.
  'xiaomi/mimo-v2.6-flash': 'go',
  'xiaomi/mimo-v2.6-pro': 'go',
  'z-ai/glm-5.3-flash': 'go',
  // command-code@1.57.0; the "all":true shape shared with its
  // `z-ai/glm-5.3-flash` sibling.
  'z-ai/glm-5.3-flashx': 'go',
  'zai-org/GLM-5': 'go',
  'zai-org/GLM-5.1': 'go',
  'zai-org/GLM-5.2': 'go',
  'zai-org/GLM-5.2-Fast': 'go',
  'zai-org/GLM-5.3': 'go',
  // 2026-12-03 (catalog + command-code@1.94.0 artifact sync): `minimumPlan:
  // "individual-go"` in `?view=client` and in the registry row, and the pricing
  // page's embedded availability grants every tier — the "all":true shape. Text
  // only (see `KNOWN_IMAGE_MODELS`), unlike its two launch siblings below.
  'amazon/ergo-1.0': 'go',
  // --- GOAT (12 more) ---
  // 2026-11-07 (catalog-only sync): `minimumPlan: "individual-goat"` in
  // `?view=client`, and the pricing page's embedded availability has
  // `individual-go: false`; the go/goat/pro/max plan pages all list the row.
  'deepseek/deepseek-v4.1-flash-ultrafast': 'goat',
  // command-code@1.79.2 lowers the 1.78.0 Pro gate to GOAT: individual-go
  // remains false, individual-goat and all higher tiers are true.
  'claude-haiku-5-5': 'goat',
  // command-code@1.68.0; individual-go false, individual-goat true — "Available
  // on GOAT and above", one tier ABOVE its `claude-sonnet-5` predecessor, which
  // sits in the Pro block below.
  'claude-sonnet-5-5': 'goat',
  'google/gemini-3.7-flash': 'goat',
  // command-code@1.43.0; "Available on GOAT and above", like the rest of the
  // Gemini Flash family.
  'google/gemini-3.8-flash': 'goat',
  'gpt-5.6-sol': 'goat',
  'meta/muse-spark-1.2': 'goat',
  // command-code@1.44.0; "Available on GOAT and above", like the 1.2/1.1 models.
  'meta/muse-spark-1.3': 'goat',
  'xai/grok-4.6': 'goat',
  // command-code@1.59.0; "Available on GOAT and above" (individual-go false).
  'xai/grok-4.7': 'goat',
  // command-code@1.62.0; GOAT and above, the same split as its Grok 4.7
  // sibling. Its two cheaper V2.6 siblings are Go, above.
  'xiaomi/mimo-v2.6-pro-ultraspeed': 'goat',
  // 2026-12-03 (catalog + command-code@1.94.0 artifact sync): `minimumPlan:
  // "individual-goat"` in `?view=client` and in the registry row;
  // individual-go is false in the pricing page's embedded availability while
  // every tier above GOAT is true. Image input and a three-level effort set —
  // see `KNOWN_IMAGE_MODELS` / `KNOWN_EFFORTS`.
  'zai-org/GLM-5.4': 'goat',
  // --- Pro (19 more) ---
  'claude-haiku-4-5-20251001': 'pro',
  'claude-sonnet-4-6': 'pro',
  'claude-sonnet-5': 'pro',
  // command-code@1.82.0; individual-go / go-v1 / goat all false, Pro and every
  // higher tier true — one tier above the Gemini Flash family above it.
  'google/gemini-4-argon': 'pro',
  // 2026-11-13 (catalog-only sync): `minimumPlan: "individual-pro"` in
  // `?view=client`; the pricing page's embedded availability sets individual-go
  // / go-v1 / goat false and Pro and above true — the same split as Argon.
  'google/gemini-4-carbon': 'pro',
  // 2026-11-25: `minimumPlan: "individual-pro"` in `?view=client` and the
  // artifact registry; go / go-v1 / goat false, Pro and above true. The pricing
  // page still publishes an allowance for Go, which is a credit cap, not access.
  'google/gemini-4-neon': 'pro',
  'google/gemini-3.1-flash-lite': 'pro',
  'google/gemini-3.5-flash': 'pro',
  'google/gemini-3.5-flash-lite': 'pro',
  'google/gemini-3.6-flash': 'pro',
  'gpt-5.3-codex': 'pro',
  'gpt-5.4': 'pro',
  'gpt-5.4-mini': 'pro',
  'gpt-5.5': 'pro',
  'gpt-5.6-terra': 'pro',
  // command-code@1.64.0; Pro and above (individual-go/goat false).
  'gpt-6-sol': 'pro',
  // 2026-10-27 (catalog-only sync): `minimumPlan: "individual-pro"` in the live
  // `?view=client` catalog; the pricing page's embedded availability sets
  // individual-go / go-v1 / goat false and Pro and above true.
  'gpt-6.1-terra': 'pro',
  // 2026-11-18 (catalog-only sync): `minimumPlan: "individual-pro"` in
  // `?view=client`; the pricing page's embedded availability sets go / go-v1 /
  // goat false and Pro and above true. Absent from the 1.89.3 registry.
  'gpt-6.2-sol': 'pro',
  'meta/muse-spark-1.1': 'pro',
  // --- Provider (10) ---
  // 2026-11-10 (catalog-only sync): the Fable 5.2 flagship is Provider/Max like
  // its siblings — `minimumPlan: "individual-provider"`, while the pricing
  // page's embedded availability sets go / go-v1 / goat / pro / pro-v1 false and
  // max / ultra / provider / teams-pro true. It entered on catalog-only
  // evidence; the 1.89.0 artifact registry row now carries
  // `minimumPlan: "individual-provider"` as well.
  'claude-fable-5-2': 'provider',
  // command-code@1.40.0; Provider/Max exactly like its `claude-fable-5`
  // predecessor — individual-provider/max/ultra and teams-pro only.
  'claude-fable-5-1': 'provider',
  'claude-fable-5': 'provider',
  'claude-opus-4-7': 'provider',
  'claude-opus-4-8': 'provider',
  // command-code@1.64.0; Provider API only (go/goat/pro/pro-v1 all false), and
  // the catalog serves it with supported_endpoints ['/messages'] — the Claude
  // route, which the adapter's `claude-*` prefix rule already sends down the
  // CLI transport.
  'claude-opus-5-5': 'provider',
  'claude-opus-5': 'provider',
  // command-code@1.49.0; on Max.
  'gpt-6-astra': 'provider',
  // 2026-11-18 (catalog-only sync): the 6.2 refresh of the Provider flagship at
  // the same `minimumPlan: "individual-provider"` — and CHEAPER than its
  // predecessor ($8/$40 vs `gpt-6-astra`'s $10/$50, cache write $10 vs $12.5).
  // No 1.89.3 registry row yet; the 272k step doubles the row's rates.
  'gpt-6.2-astra': 'provider',
  'sakana/fugu-ultra': 'provider',
  // --- Max (2) ---
  // command-code@1.71.0; the FIRST Max-only model in this catalog and the only
  // one whose minimum plan is `max`: the embedded availability sets every lower
  // tier false (individual-go / go-v1 / goat / pro / pro-v1 / provider all
  // false) and only individual-max, individual-ultra and teams-pro true.
  // `PLAN_ORDER` already carries `max` above `provider`, so the picker sorts it
  // last without a change there (plan-tiers.ts).
  'gpt-6.1-sol': 'max',
  // command-code@1.80.0; the same Max-and-above availability as `gpt-6.1-sol`
  // (every lower tier false, only individual-max / individual-ultra /
  // teams-pro true) and the note "Available on Max and above."
  'meta/muse-wonder-1.0': 'max',
  // --- Go (stealth previews) ---
  // 2026-12-05 (command-code@1.95.0 sync, corroborated 2026-12-07 by 1.96.0):
  // Tinsel Alpha is `minimumPlan: "individual-go"` in `?view=client` and
  // `minPlanName: "Go"` on the pricing page, which lists it on every plan.
  // It was absent from the 1.95.0 registry, so it entered on the live catalog
  // the path Flint 1.1 and its siblings took; the 1.96.0 artifact now carries
  // its row (same plan, modalities and ZDR verdict) and clears that audit
  // error. Text + image, 1,048,576 context, NO reasoning (the
  // live route emits text deltas only; `reasoningEfforts` is null and the
  // pricing page's `caps.reasoning` flag is the one source that disagrees, so
  // the row stays out of `KNOWN_THINKING_MODELS`), `zdr:false`, free while the
  // preview lasts, `maxOutputTokens: null` so no ceiling row is pinned.
  'stealth/tinsel-alpha:free': 'go',
  // 2026-12-08 (catalog sync): the Crux Alpha stealth preview is Go
  // (minimumPlan:individual-go) and free (pricing 0/0/0, display.badge
  // "free"), capped at 400 requests a day per account.
  'stealth/crux-alpha:free': 'go',
}

/**
 * Whether a model is free (requests cost no credits), per the pricing page's
 * deals (`KNOWN_DEALS` `free: true`). Free models lead the picker regardless
 * of tier — they are usable by every account, so they are the best default
 * candidates.
 */
export function isFreeModel(modelId: string): boolean {
  return KNOWN_DEALS[modelId]?.free === true
}

/**
 * Comparator for the model picker: free models first (zero credit cost, usable
 * by every account), then by plan tier (lowest first), then by model name,
 * then by id as a tiebreak. Models with no known plan sort last.
 */
export function compareByPlan(
  a: { id: string; name: string },
  b: { id: string; name: string },
): number {
  const freeDelta = Number(isFreeModel(b.id)) - Number(isFreeModel(a.id))
  if (freeDelta !== 0) return freeDelta
  const pa = PLAN_ORDER[KNOWN_PLANS[a.id] ?? ''] ?? Number.MAX_SAFE_INTEGER
  const pb = PLAN_ORDER[KNOWN_PLANS[b.id] ?? ''] ?? Number.MAX_SAFE_INTEGER
  if (pa !== pb) return pa - pb
  const nameDiff = a.name.localeCompare(b.name)
  if (nameDiff !== 0) return nameDiff
  return a.id.localeCompare(b.id)
}

/**
 * Subscription plan table, synced from the official CLI bundle's plan maps
 * (located by the `"individual-go"` key in `dist/cli.mjs`, re-verified unchanged
 * through command-code@1.73.0): subscription `planId` prefix → display name and
 * the plan's monthly credit total. This is the account's own subscription
 * (from `/alpha/billing/subscriptions`) — distinct from {@link KNOWN_PLANS},
 * which maps catalog models to their minimum tier.
 *
 * `tierWeight` is plugin-added (not from the CLI maps): the plan's rank on
 * the {@link PLAN_ORDER} scale, used by the picker's plan filter
 * ({@link modelVisibleInPlan}) to hide models above the account's tier.
 */
export const KNOWN_SUBSCRIPTION_PLANS: Readonly<Record<string, { name: string; monthlyCredits: number; tierWeight: number }>> = {
  'individual-go': { name: 'Go', monthlyCredits: 10, tierWeight: 0 },
  // command-code@1.69.0 ("Go plan moves to per-model credits") added this second
  // Go row to the CLI's plan maps. Same display name and monthly total, so
  // `tierWeight` stays 0 alongside `individual-go` — exactly how the pre-existing
  // `individual-pro-v1` sits at Pro's weight 2. Resolution is longest-prefix
  // match (see below), so the explicit `-v1` suffix still wins over the base.
  'individual-go-v1': { name: 'Go', monthlyCredits: 10, tierWeight: 0 },
  'individual-goat': { name: 'GOAT', monthlyCredits: 70, tierWeight: 1 },
  'individual-pro': { name: 'Pro', monthlyCredits: 30, tierWeight: 2 },
  'individual-pro-v1': { name: 'Pro', monthlyCredits: 80, tierWeight: 2 },
  'individual-provider': { name: 'Provider', monthlyCredits: 15, tierWeight: 3 },
  'individual-max': { name: 'Max', monthlyCredits: 150, tierWeight: 4 },
  'individual-ultra': { name: 'Ultra', monthlyCredits: 300, tierWeight: 4 },
  'teams-pro': { name: 'Teams Pro', monthlyCredits: 40, tierWeight: 2 },
}

/** Plan-id prefixes, longest first — the CLI's prefix-match order. */
const SUBSCRIPTION_PLAN_PREFIXES = Object.keys(KNOWN_SUBSCRIPTION_PLANS).sort((a, b) => b.length - a.length)

/**
 * Resolve a subscription `planId` (e.g. `individual-pro-v1`) to its display
 * name and monthly credit total, mirroring the CLI's `getPlanInfo`:
 * normalize (lowercase, `_` → `-`), then longest-prefix match so
 * `individual-pro-v1` wins over `individual-pro`. Unknown ids return
 * `undefined`.
 */
export function subscriptionPlanInfo(planId: string): { name: string; monthlyCredits: number; tierWeight: number } | undefined {
  const normalized = planId.toLowerCase().replace(/_/g, '-')
  const prefix = SUBSCRIPTION_PLAN_PREFIXES.find((candidate) => normalized.startsWith(candidate))
  return prefix === undefined ? undefined : KNOWN_SUBSCRIPTION_PLANS[prefix]
}

/**
 * The billing facts the picker's plan filter needs, fetched by mirroring the
 * CLI's `createBilling` flow (whoami → orgId, then `/alpha/billing/subscriptions`
 * for the plan id and `/alpha/billing/credits` for the on-demand balances).
 */
export interface CommandCodeBillingAccess {
  /** Account plan tier weight on the {@link PLAN_ORDER} scale; undefined when the plan is unknown. */
  tierWeight: number | undefined
  /**
   * Purchased + free on-demand credit balance. The official access model
   * (`evaluateModelAccess` in the CLI) allows every model when the account
   * holds any on-demand credits — the plan gate only applies at zero balance.
   */
  onDemandCredits: number
}

/**
 * Whether the picker lists `modelId` for an account with the given billing
 * access. Fails open at every uncertainty: no billing data, an unknown plan,
 * a non-finite weight (corrupt billing fact), or a model outside
 * {@link KNOWN_PLANS} all keep the model visible — the server remains the
 * final gate (`403 MODEL_NOT_IN_PLAN`).
 */
export function modelVisibleInPlan(modelId: string, access: CommandCodeBillingAccess | undefined): boolean {
  if (access === undefined) return true
  if (access.onDemandCredits > 0) return true
  if (access.tierWeight === undefined || !Number.isFinite(access.tierWeight)) return true
  const tier = KNOWN_PLANS[modelId]
  if (tier === undefined) return true
  const weight = PLAN_ORDER[tier]
  if (weight === undefined) return true
  return weight <= access.tierWeight
}

/**
 * Whether the picker lists `modelId` for a whole POOL of accounts: true when
 * at least one of them includes it. The picker's plan filter is asked this
 * rather than {@link modelVisibleInPlan} for a single account because the pool
 * — not any one account — is what serves a request: keying the list on
 * whichever account rotation happened to reach made models appear and vanish
 * as accounts rotated, and hid models the user's other accounts could run.
 *
 * An account whose facts are unknown counts as "may include it" (the same
 * fail-open rule `modelVisibleInPlan` applies one level down), and an empty
 * pool is "show everything": hiding a model somebody can run is the one
 * failure this filter must never cause.
 */
export function modelVisibleForAnyAccount(
  modelId: string,
  accounts: readonly (CommandCodeBillingAccess | undefined)[] | undefined,
): boolean {
  if (accounts === undefined || accounts.length === 0) return true
  return accounts.some((access) => modelVisibleInPlan(modelId, access))
}

/**
 * Active pricing deals per the official pricing page
 * (`/docs/resources/pricing-limits#deals`). Each entry records the model's
 * promotional label and — critically — when it expires, so the picker never
 * shows a stale discount after the plugin's snapshot has gone out of date.
 *
 * - `expiresAt` is an ISO timestamp. When it is in the past (checked at
 *   render time against `Date.now()`), the deal label is hidden until the
 *   snapshot is refreshed from the official page. `undefined` means
 *   "no expiry" (permanent).
 * - `free` marks models whose requests cost no credits, shown as a `FREE`
 *   badge; it degrades to a plain discount once the deal lapses.
 *
 * A deal whose promo ENDS is removed here rather than left to lapse on
 * `expiresAt`: the pricing page drops the entry, so a lapsed row would badge a
 * model the catalog now serves at full price (Grok 4.7 reverts to $2.00 in /
 * $6.00 out after its 2026-09-27 window).
 *
 * Keep in sync with the official pricing page when deals change (see the
 * dsh-commandcode-upstream skill).
 */
export interface KnownDeal {
  /** Promotional label, e.g. "50% off" or "2× usage". */
  label: string
  /** Deal end date (ISO). `undefined` = permanent / no expiry. */
  expiresAt?: string
  /** Model is free (requests cost no credits). */
  free?: boolean
}

export const KNOWN_DEALS: Readonly<Record<string, KnownDeal>> = {
  'MiniMaxAI/MiniMax-M3': { label: '50% off' },
  // `thinkingmachines/inkling-2-small:free` left this map on 2026-11-25: the
  // row is `hidden` in `?view=client`, left the default catalog view and the
  // pricing page (its deal list included), the models docs page and all four
  // plan pages, so there is no deal left to badge. `isFreeModel()` therefore
  // stops ranking it; the id stays in `KNOWN_NON_ZDR_MODELS` because both
  // sources still serve its `zdr:false` verdict.
  // 2026-12-04 (catalog-only sync): `recursive/flint-v1.1:free` replaces the
  // retired `recursive/flint-v1.0:free`, and `reflection/beam-contributor:free`
  // launches alongside it — both 100% off "while the free tier lasts", capped
  // at 1,000 requests a day, with no published end instant and literal $0 on
  // the pricing page (no vendored price row needed).
  'recursive/flint-v1.1:free': { label: 'FREE', free: true },
  'reflection/beam-contributor:free': { label: 'FREE', free: true },
  // `stealth/crouton-alpha` (the 2026-11-04 free stealth preview, 1000 requests
  // a day) left this map on 2026-11-13: the row went `hidden` in
  // `?view=client`, left the default catalog view, and the pricing page (its
  // deal list included), the models docs page and all four plan pages dropped
  // it — the same retirement path Beam 1.0 and Laguna S 2.1 took.
  // `inclusionai/ling-3.1-flash-1019:free` (the dated 2026-11-02 promo, 100% off
  // through `2026-11-03T16:00Z`) left this map on 2026-11-04: the promo lapsed,
  // the row went `hidden` in `?view=client`, and both the default catalog view
  // and the pricing page dropped it — the same retirement path
  // `minimax/minimax-m3.1-flash:free` took. The paid
  // `inclusionai/ling-3.1-flash-1019` graduation is priced normally and carries
  // no deal; the page instead publishes its boosted GOAT/Pro allowance, which
  // the vendored price table carries as `planAllowance`.
  // `minimax/minimax-m3.1-flash:free` (the 2026-10-20 dated launch promo, 100%
  // off through `2026-10-22T10:45Z`) left this map on 2026-10-23: the promo
  // lapsed, the row went `hidden` in `?view=client`, and it is gone from the
  // default catalog view, the pricing page and the models docs page — the same
  // retirement path `inclusionai/ling-3.1-flash:free` took. A dated promo only
  // needs its badge while the row is still served.
  // `xiaomi/mimo-v2.5` (98% off) and `xiaomi/mimo-v2.5-pro` (99% off) left this
  // map on the same check: MiMo V2.6 took over their rates as regular ones, both
  // rows went `hidden`, and the pricing page dropped the whole Xiaomi
  // collaboration block, so there is no deal left to display.
  // 2026-11-06 (command-code@1.88.4): the free Laguna S 2.1 row is RETIRED —
  // the npm CHANGELOG names "retire the free Laguna S 2.1 model", the row is
  // `hidden` in `?view=client`, and the models/pricing/plan pages plus the
  // pricing page's deal list no longer carry it — so the FREE entry is removed
  // rather than left to badge a model the catalog no longer serves (the same
  // path the MiniMax/Ornith/Ling free twins took). `isFreeModel()` therefore
  // stops ranking it, and `KNOWN_PLANS` dropped its plan entry in the same
  // check. `KNOWN_NON_ZDR_MODELS` keeps the id because both sources still serve
  // its `zdr:false` verdict; the generated output-limit table follows
  // `KNOWN_PLANS` and loses its row with it.
  // 2026-11-10 (catalog-only sync): the free Beam preview is RETIRED — the row
  // is `hidden` in `?view=client`, left the default catalog view, and the
  // pricing page (its deal list included), the models docs page and all four
  // plan pages dropped it — so the FREE entry is removed rather than left to
  // badge a model the catalog no longer serves (the same path the Laguna /
  // MiniMax / Ornith / Ling free twins took). `isFreeModel()` therefore stops
  // ranking it and `KNOWN_PLANS` lost its plan entry in the same check.
  // `KNOWN_NON_ZDR_MODELS` keeps the id because both sources still serve its
  // `zdr:false` verdict; retirement alone is not coverage evidence. The page
  // published it at a literal zero, so it never had a vendored price row.
  // `stealth/cat-jam:free` (`FREE`, the 2026-10-15 stealth preview) left this
  // map on 2026-10-20: the live catalog (both views), the pricing page and the
  // models docs page stopped serving the row, so there is no deal to display.
  // It stays in `KNOWN_NON_ZDR_MODELS` on artifact evidence alone — see the
  // decision record, chapter 7 item 13.
  // `inclusionai/ling-3.1-flash:free` (command-code@1.70.0, 100% off "Free
  // while it lasts", the `ling-3.0-flash-sante:free` successor) left this map
  // on 2026-10-15: command-code@1.82.2 ships the row as `hidden`, drops its
  // selectable efforts, and the model is gone from both
  // `/provider/v1/models` and the pricing page — the same retirement path
  // `meituan/LongCat-2.0:free` and `stealth/space-bunny-alpha` took. Its paid
  // graduation `inclusionai/ling-3.1-flash` is priced normally and carries no
  // deal.
  // `inclusionai/ling-3.0-flash-sante:free` followed it out on 2026-10-16 with
  // the 1.82.4 catalog migration: it had already left the live catalog and the
  // pricing page, and it is absent from the 1.82.4 artifact's embedded snapshot
  // as well, so no official source names it any more.
  // command-code@1.79.0 ("Add Glyph Cluster as a free model, 100 requests a
  // day"): 100% off "Free while the preview lasts", the same 100-requests-a-day
  // cap as its Ling predecessors and likewise no published end date, so no
  // `expiresAt`. The pricing page publishes it at a literal zero, which
  // `modelPriceTable()` serves from this deal, so it gets no row in the vendored
  // price table either. Unlike those free models it is NOT ZDR-routed — the
  // page's own tip says so outright (see `KNOWN_NON_ZDR_MODELS`).
  'stealth/glyph-cluster:free': { label: 'FREE', free: true },
  // `ornith/ornith-1.5-122b:free` (the 2026-10-21 dated launch promo, 100% off
  // "until 11:00 PM PT on October 21" = `2026-10-22T06:00Z`) left this map on
  // 2026-10-23 for the same reason as its MiniMax sibling: the promo lapsed, the
  // row went `hidden` in `?view=client`, and the default catalog view, the
  // pricing page and the models docs page stopped serving it. The paid id stays
  // listed at $0.16/$0.64/$0.02 and carries no deal.
  // `stealth/space-bunny-alpha` (command-code@1.65.0, 100% off "Free while the
  // stealth preview lasts", auto-applied, no published end date) left this map
  // on 2026-10-06: command-code@1.74.3 hides the model, the catalog and the
  // pricing page dropped it, and the official Desktop changelog says "Remove
  // Space Bunny Alpha from the model picker". Its twin Pixel Canary left the
  // same way when command-code@1.73.1 retired it.
  // 2026-12-05 (command-code@1.95.0 sync): the pricing page carries the deal
  // `tinsel-alpha-free` with `discountPercent: 100`, `free: true` and
  // `endsWhen: "while the stealth preview lasts"`, and its tip adds "Free
  // while the preview lasts. No daily request limit." — the same shape
  // `stealth/glyph-cluster:free` carries above.
  'stealth/tinsel-alpha:free': { label: 'FREE', free: true },
  // 2026-12-09 (command-code@1.96.1 sync): the pricing page carries the deal
  // `crux-alpha-free` with `discountPercent: 100`, `free: true` and
  // `endsWhen: "while the stealth preview lasts"` (400 requests/day, no
  // published end date).
  'stealth/crux-alpha:free': { label: 'FREE', free: true },
  // 2026-12-09 (catalog sync): Muse Ember 1.1 launches with a dated `:free`
  // twin (`muse-ember-1-1-free`, 100% off, `expires: "2026-12-15T00:00:00Z"`,
  // up to 1,000 requests/day). The paid `meta/muse-ember-1.1` row carries no
  // deal (`$0.07/$0.35/$0.002`).
  'meta/muse-ember-1.1:free': { label: 'FREE', expiresAt: '2026-12-15T00:00:00Z', free: true },
  // 2026-12-09 (catalog sync): `subquadratic/subq-savant-1.4` reverted from its
  // 1.96.0 100%-off deal back to regular paid rates (`$0.10/$0.50/$0.01`, no
  // deal), and the free promo moved onto this new dated `:free` twin
  // (`subq-savant-1-4-free`, 100% off, `expires: "2026-12-13T00:00:00Z"`, up to
  // 2,000 requests/day).
  'subquadratic/subq-savant-1.4:free': { label: 'FREE', expiresAt: '2026-12-13T00:00:00Z', free: true },
}

/**
 * Models with time-of-day (peak/off-peak) pricing, per the official pricing
 * page (`/docs/resources/pricing-limits`). Since 2026-08-16 16:00 UTC, DeepSeek
 * charges by the hour: peak hours are 01:00–04:00 and 06:00–10:00 UTC (7h per
 * weekday, full price) **Monday to Friday only**; the other 17 hours of a
 * weekday and every hour of Saturday/Sunday (UTC) are off-peak at half price.
 * Exactly five models carry the page's `timeOfDay` block (the five rows below).
 * The picker shows the *current* state as a compact label (`Peak`/`Half`)
 * matching the English noun style of the other markers (`Image`, `FREE`), so a
 * developer can tell at a glance whether calling the model right now is cheap
 * or expensive.
 *
 * Extraction caution: the rendered HTML rows are a trap. Each annotation div
 * sits inside its OWN row's container, immediately before the NEXT row starts,
 * so flattening the page to text makes every annotation look like it belongs
 * to the model printed after it — that is how `deepseek/deepseek-v4-flash-fast`
 * was wrongly added here (its row is flat-priced at $0.28/$0.56/$0.07 and has
 * no `timeOfDay` block). Trust the embedded JSON's `timeOfDay` membership and
 * the 2× price relation, never the flat-text neighbor. A rate that is
 * internally consistent can still be the wrong row (the V4 Flash Vision (exp)
 * variant is priced from the page's own `timeOfDay` block, not from 2× its own
 * off-peak figures), which is why the vendored price table
 * (`./model-prices.ts`) is synced from the page and not hand-kept.
 *
 * Keep in sync with the official pricing page when the model set, the peak
 * windows, or the weekday rule change (see the dsh-commandcode-upstream skill).
 */
export const KNOWN_PEAK_PRICING: ReadonlySet<string> = new Set([
  'deepseek/deepseek-v4-pro',
  'deepseek/deepseek-v4-flash',
  'deepseek/deepseek-v4-flash-vision-exp',
  // command-code@1.53.0; the same `timeOfDay` block as the other three
  // (off-peak $0.15/$0.60, peak $0.30/$1.20, 01–04 & 06–10 UTC Mon–Fri).
  'deepseek/deepseek-v4.1-flash',
  // command-code@1.67.0; the same 01–04 & 06–10 UTC Mon–Fri windows and the same
  // 2026-08-16T16:00Z effective date, at its own rates (off-peak
  // $0.16/$0.58/$0.016, peak $0.32/$1.16/$0.032) — note these are NOT 2× the
  // sibling's, so this row must come from its own `timeOfDay` block.
  'deepseek/deepseek-v4.1-flash-fast',
])

/**
 * Peak hours (UTC, hour-of-day range end-exclusive): 01–03 and 06–09.
 * Weekday-only — see `peakPricingState()`; weekends are fully off-peak.
 *
 * Exported because the vendored price table (`./model-prices.ts`) ships these
 * windows to the browser with the table itself: the composer prices a session
 * against the very schedule this snapshot knows rather than restating it, so
 * there is one place to update when the windows move.
 */
export const PEAK_HOUR_RANGES: ReadonlyArray<readonly [number, number]> = [
  [1, 4],
  [6, 10],
]

/**
 * Whether `now` (defaults to `Date.now()`) falls inside a peak-pricing window,
 * ignoring which model is asking. Peak rates apply Monday–Friday (UTC) only,
 * so a weekend timestamp is off-peak even inside {@link PEAK_HOUR_RANGES}.
 *
 * Model-independent on purpose: `peakPricingState()` adds the membership test
 * on top for the picker's label, while the price table selects peak rates from
 * a row's own `peak` block — so a model whose catalog id spelling differs from
 * the one in {@link KNOWN_PEAK_PRICING} still gets the right half of the day.
 */
export function isPeakPricingHour(now: number = Date.now()): boolean {
  return peakHour(now, PEAK_HOUR_RANGES)
}

/**
 * As {@link isPeakPricingHour}, plus the {@link KNOWN_PEAK_PRICING} membership
 * test; `undefined` for models outside the snapshot.
 */
export function peakPricingState(
  modelId: string,
  now: number = Date.now(),
): 'peak' | 'off-peak' | undefined {
  if (!KNOWN_PEAK_PRICING.has(modelId)) return undefined
  return isPeakPricingHour(now) ? 'peak' : 'off-peak'
}

/**
 * Compact label for the current peak/off-peak state: `Peak` (full price) or
 * `Half` (off-peak, half price). These English nouns match the picker's other
 * markers (`Go`, `Image`, `FREE`), and since they appear only on time-of-day
 * priced models they double as a "priced by the hour" signal. Returns undefined
 * for models without time-of-day pricing.
 */
export function peakPricingLabel(
  modelId: string,
  now: number = Date.now(),
): string | undefined {
  const state = peakPricingState(modelId, now)
  if (state === undefined) return undefined
  return state === 'peak' ? 'Peak' : 'Half'
}

/**
 * Official display label for a model's minimum plan, or undefined for models
 * outside the snapshot (e.g. future catalog additions).
 */
export function planLabel(modelId: string): string | undefined {
  const plan = KNOWN_PLANS[modelId]
  return plan === undefined ? undefined : PLAN_LABELS[plan]
}

/**
 * The active deal label for a model, or undefined when the model has no deal
 * or the deal has expired. Expiry is judged against `now` (defaults to
 * `Date.now()`), so a snapshot that has gone stale stops showing its discount
 * the moment the official end date passes — the user never believes a lapsed
 * deal is still live. Permanent deals (no `expiresAt`) never lapse.
 */
export function dealLabel(modelId: string, now: number = Date.now()): string | undefined {
  const deal = KNOWN_DEALS[modelId]
  if (deal === undefined) return undefined
  if (deal.expiresAt !== undefined && now >= Date.parse(deal.expiresAt)) return undefined
  return deal.label
}

/**
 * A model selector badge text: a literal, or translations DSH resolves against
 * the active UI language. DSH requires `en`; the other key is the lowercase
 * locale id (`zh` here, the only shipped language besides English).
 */
export type ProviderModelBadgeText = string | { readonly en: string; readonly zh: string }

/** DSH's badge emphasis. `success` tints the Tag green (benefit or enabled). */
export type ProviderModelBadgeTone = 'neutral' | 'info' | 'success' | 'warning'

/**
 * One selector badge, structurally DSH's `LlmModelBadge` (`@deepseek-ai/dsh-llm`
 * 0.2.1-rc.4+; the installed dev types predate the field, so this module owns
 * the shape instead of importing it).
 */
export interface ProviderModelBadge {
  /** Short label shown beside the model name. */
  readonly text: ProviderModelBadgeText
  /** Emphasis; promo badges use `success` and release markers use `info`. */
  readonly tone: ProviderModelBadgeTone
}

/**
 * Release markers for models whose revision the live catalog does not expose:
 * the routing view still names the row `DeepSeek V4.1 Flash (latest)`.
 *
 * The selector accepts one badge per model and active deals already own that
 * slot. `modelBadge()` therefore lets a live deal win and falls back to this
 * table only when the model has no active promotion. Update the label here
 * when Command Code ships the next revision (it needs a plugin release, since
 * no upstream field carries the build number).
 */
export const KNOWN_RELEASE_BADGES: Readonly<Record<string, ProviderModelBadge>> = {
  // 2026-12-15: Command Code's latest V4.1 Flash is build 1214.
  'deepseek/deepseek-v4.1-flash': { text: '1214', tone: 'info' },
}

/**
 * Chinese/English badge copy for the deal labels the pricing page publishes.
 *
 * Keyed by the DEAL LABEL, because that is what the sync snapshot carries. An
 * unmapped label falls back to its English literal (`dealBadgeText`), so a new
 * upstream label still renders — add a row here when one appears so Chinese
 * users get a translated badge too.
 */
const DEAL_BADGE_TEXT: Readonly<Record<string, ProviderModelBadgeText>> = {
  FREE: { en: 'FREE', zh: '免费' },
  '50% off': { en: '50% off', zh: '5折' },
}

/**
 * Short badge copy for one deal label, resolved through {@link DEAL_BADGE_TEXT}.
 * Exported for the tests that pin the unmapped-label fallback.
 */
export function dealBadgeText(label: string): ProviderModelBadgeText {
  return DEAL_BADGE_TEXT[label] ?? label
}

/**
 * The selector badge for one model: its ACTIVE deal as a short Tag, or —
 * when no deal is live — a maintained release marker such as the `1214`
 * badge on `deepseek/deepseek-v4.1-flash`.
 *
 * DSH's model selector renders `LlmModelInfo.badge` as a Tag — BEFORE the name
 * in the composer trigger, AFTER it in the menu rows — through the host locale,
 * so localized deal text follows the UI language. Expiry uses the same clock as
 * {@link dealLabel}: the same instant that hides the description marker also
 * drops the deal badge and lets the release marker show through. Plan tier,
 * peak state, Image support and context length stay in the model `description`
 * (they are sentences, not labels); this is the badge slot only.
 *
 * The tone is `success` for every promo: a free row and a discounted row are
 * both benefits, and the text already distinguishes them. Release markers use
 * `info`, keeping them distinct from promotions.
 */
export function modelBadge(modelId: string, now: number = Date.now()): ProviderModelBadge | undefined {
  const label = dealLabel(modelId, now)
  if (label !== undefined) return { text: dealBadgeText(label), tone: 'success' }
  return KNOWN_RELEASE_BADGES[modelId]
}

/**
 * Compact human-readable context window, e.g. `1_000_000 -> "1M"`,
 * `256_000 -> "256K"`, `262_144 -> "262K"` (floor to the nearest K).
 * Returns undefined for unknown/absent sizes; values under 1K render raw.
 */
export function formatContext(contextWindow: number | undefined): string | undefined {
  if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return undefined
  }
  if (contextWindow >= 1_000_000) {
    const m = contextWindow / 1_000_000
    // Round to one decimal only when it adds information: 1_048_576 -> "1M",
    // 1_050_000 -> "1.1M".
    const rounded = Math.round(m * 10) / 10
    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}M`
  }
  if (contextWindow < 1_000) return String(Math.floor(contextWindow))
  return `${Math.floor(contextWindow / 1_000)}K`
}

/**
 * Compact one-line summary for the model picker: plan tier, then any active
 * deal (discount or FREE), then the current peak/off-peak state (`Peak`/`Half`)
 * for time-of-day-priced models, then `Image` for Vision-capable models, then
 * the context window. Text-only models simply omit the Image marker — "Text
 * only" adds nothing the picker needs to show.
 */
export function capabilityDescription(
  modelId: string,
  contextWindow?: number,
  now: number = Date.now(),
): string {
  const parts: string[] = []
  const plan = planLabel(modelId)
  if (plan !== undefined) parts.push(plan)
  const deal = dealLabel(modelId, now)
  if (deal !== undefined) parts.push(deal)
  const peak = peakPricingLabel(modelId, now)
  if (peak !== undefined) parts.push(peak)
  if (KNOWN_IMAGE_MODELS.has(modelId)) parts.push('Image')
  const ctx = formatContext(contextWindow)
  if (ctx !== undefined) parts.push(ctx)
  return parts.join(' · ')
}
