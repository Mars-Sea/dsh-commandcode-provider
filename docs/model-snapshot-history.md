# 模型能力快照沿革

以下保留从源文件迁出的历次同步记录。当前数据在 [模型快照](../src/model-snapshot.ts)，请求版本在 [连接常量](../src/connection-defaults.ts)。更新上限用 `scripts/sync-output-limits.mjs`，更新价格用 `scripts/sync-model-prices.mjs`。本地提取检查由 `npm run test:maintenance` 执行。

Static capability snapshot for the Command Code provider: model →
reasoning-effort levels, vision/thinking flags, model → minimum plan tier,
subscription-plan labels, deals, release badges, and hourly (peak/off-peak) pricing.

Everything here is synced from official sources — the command-code CLI
bundle's model table (`dist/cli.mjs`, re-verified at command-code@1.89.1), the
live model catalog (`GET /provider/v1/models?view=client`, the authority for
capability fields since 1.82.4), and the official plan/pricing/model docs; see
the dsh-commandcode-upstream skill for the extraction procedures. The
2026-10-21 sync moved the CLI from 1.84.0 to 1.86.1 and picked up the Ornith
1.5 122B launch pair in the catalog, the ZDR exclusion-set prune and the
MiniMax M3.1 Flash promo extension; the follow-up check later that day moved
the pinned constant to 1.86.3 (request header only). The 2026-10-22 check
moved it to 1.87.1 (one output-limit row: `thinkingmachines/inkling-small`),
and the 2026-10-23 check to 1.87.3 with every snapshot unchanged apart from
the four retired catalog rows. The 2026-10-24 check moves it to 1.88.0 — a
silent artifact-only release — and picks up the one row that did move in the
catalog: Kimi K3.1 Pro (`moonshotai/Kimi-K3.1-Pro`, 1M context, text + image,
efforts `low/high/max`, Go tier, `$2/$10/$0.2`). The 1.88.0 artifact does not
name that row yet; the default catalog, `?view=client`, the models docs page
and the pricing page all do, so the capability fields come from the catalog
as usual. The 2026-10-27 check finds the CLI still at 1.88.0 and one more
catalog-only addition, GPT-6.1 Terra (`gpt-6.1-terra`): 1.05M context, text +
image, the same five-level effort set, Pro tier, `$1/$5` up to a 272K context
step and `$2/$7.5` beyond. The 2026-10-28 check moves the constant to 1.88.1,
whose registry now names both catalog-only rows (Kimi K3.1 Pro and GPT-6.1
Terra) with efforts and context identical to this snapshot, so no table
changes. The 2026-10-31 check moves it to 1.88.2 — the npm package's own
CHANGELOG names its sole change as a launch-crash fix after a fresh install
or update — and again leaves every table here identical; that round's only
data change is two per-model allowances in ./model-prices.ts. The 2026-11-05
check moves it to 1.88.3, whose npm CHANGELOG only bumps dependencies while
its artifact tables catch up with the catalog rows already synced here (Ling
1019 and Crouton Alpha) and its ZDR exception set finally equals the
catalog's verdict, 19 == 19; no table below changes. The 2026-11-06 check
moves it to 1.88.4, whose npm CHANGELOG names DeepSeek V4.1 Flash as the
default model, the retirement of the free Laguna S 2.1 row and a CLI
login-instruction refactor. Only the retirement reaches this file: the
`poolside/laguna-s-2.1-free` id leaves four maps (`KNOWN_PLANS`,
`KNOWN_THINKING_MODELS`, `KNOWN_DEALS` and the generated
`MODEL_OUTPUT_TOKEN_LIMITS`, which follows `KNOWN_PLANS`), while
`KNOWN_NON_ZDR_MODELS` keeps it: both sources still serve its `zdr:false`
verdict, and retirement alone is not coverage evidence. The catalog's model
rows are unchanged; only its `roles` map switches the default,
title-generation and tool-description roles from DeepSeek V4 Flash to V4.1
Flash. The 2026-11-07 check moves the pinned constant to 1.88.5 (one CLI
login fix, no protocol change) and picks up the catalog's single new row,
`deepseek/deepseek-v4.1-flash-ultrafast`: GOAT tier, 1M context, text + image,
efforts `off/low/high/max`, `zdr:true`, no deal and no peak schedule. It
enters `KNOWN_PLANS`, `KNOWN_EFFORTS`, `KNOWN_IMAGE_MODELS` and the vendored
price table; `KNOWN_NON_ZDR_MODELS` stays at 19 and every other map is
unchanged. The 2026-11-10 check finds the CLI still at 1.88.5 and the drift
entirely server-side: the catalog moves to 97 default-view rows and 112
`?view=client` rows with two new ids — Claude Fable 5.2
(`claude-fable-5-2`, Provider-tier flagship, 1M context, text + image, the
five-level effort set, `zdr:false`, five rates) and Muse Ember
(`meta/muse-ember`, Go tier, 1,048,576 context, text + image + file, the same
five levels, `zdr:true`) — while the free Beam preview
(`reflection/beam:free`) goes `hidden` and leaves the default view, the
pricing page, the models docs page and all four plan pages: it leaves
`KNOWN_PLANS`, `KNOWN_EFFORTS` and `KNOWN_DEALS`, but `KNOWN_NON_ZDR_MODELS`
keeps it (both sources still serve `zdr:false`). Fable 5.2 joins that ZDR
set: the artifact does not name it, `?view=client` serves `zdr:false`, and
the union rule is the membership this file mirrors. The 2026-11-13 check adds
Gemini 4 Carbon at Pro and the free Inkling 2 Small row at Go (both
catalog-first) and retires the free Crouton Alpha preview, taking the maps to
98 / 72 / 78 / 21 / 3. The 2026-11-16 check is the first CLI move since
1.88.5 — 1.88.5 -> 1.89.1 — and moves NO capability table: `catalogVersion`
is still `709028a9…` (98 default-view rows, 114 `?view=client` rows, the same
sixteen `hidden` ones), every plan tier, effort list, vision flag, ZDR
verdict, deal and peak window matches this snapshot, and `candidateDiffs` is
empty across all seven maps. What changes is the artifact's agreement: 1.89.0
finally names the four catalog-first rows synced above (`claude-fable-5-2`,
`google/gemini-4-carbon`, `meta/muse-ember`,
`thinkingmachines/inkling-2-small:free`) with identical levels, context and
ZDR verdicts, so the audit's four "absent from CLI registry" errors go to
zero and the artifact's `modelSupportsZdr` set now equals the catalog's
`zdr:false` rows exactly (21 == 21). It also marks the retired
`reflection/beam:free` and `stealth/crouton-alpha` `hidden`, matching the
catalog verdict this file already followed. The only generated-table change
is `MODEL_OUTPUT_TOKEN_LIMITS` (84 -> 89 rows; see the entry below). A later
check the same day sees the catalog move again (`catalogVersion` `846b2b17…`,
100 default / 116 `?view=client` rows): the two new Open Source Go-tier rows
`Qwen/Qwen4-Max` and `tencent/hy4-flash` enter on `?view=client` evidence
while the 1.89.1 artifact still names neither — the same catalog-first path
earlier rows took, so the audit stays `incomplete` for those two ids only.
The former selects `off/low/high/xhigh`, the latter `off/high` and
`zdr:false`, taking the ZDR union to 22; no CLI constant or runtime behavior
changes.
The 2026-11-17 check moves the constant to 1.89.2: the artifact now registers
both 11-16 rows (Qwen 4 Max, Hy4 Flash) field-for-field, so the audit's two
"absent from CLI registry" errors drop to zero, and adds the free Flint row
(`recursive/flint-v1.0:free`) on catalog + artifact + pricing evidence —
text-only Go-tier automatic reasoning (no efforts), `zdr:false`, 262,144
context, 100% off "while the free tier lasts" (1,000 requests/day, no end
date). It enters `KNOWN_PLANS`, `KNOWN_THINKING_MODELS`,
`KNOWN_NON_ZDR_MODELS` and `KNOWN_DEALS`; the explicit pricing alias
`flint-v1.0:free` is reviewed and stored outside the repo.
The 2026-11-18 check is a CLI bump with almost no artifact change — 1.89.2 ->
1.89.3 is the `vice` theme plus one registry row, with no new path, header or
endpoint string — while the catalog advances `747dde90…` -> `6ff9af82…`
(101 -> 104 default, 117 -> 120 `?view=client`). Three rows enter: the OpenAI
6.2 pair — Provider-tier `gpt-6.2-astra` (`$8/$40`, cache write `$10`) and
Pro-tier `gpt-6.2-sol` (`$2/$10`, cache write `$2.5`), both 1,050,000
context, text + image, the five-level effort set and `zdr:true`, each with a
272k single-fee step — and Tencent Hy4 (`tencent/hy4`, Go, 1,024,000 context,
text + image, `low/medium/high`, `zdr:true`, `$0.834/$2.501`). Hy4 is the one
the artifact also registers; the two GPT rows are catalog-first, which is why
the audit's only two errors are their missing registry rows. The same check
flips the Hy4 family's ZDR verdict: `tencent/hy4-flash` and
`tencent/hy4-preview` are now `zdr:true` in `?view=client` AND were dropped
from the artifact's negated set, so the union goes 23 -> 21 on two agreeing
sources. Keeping the
snapshot in its own module
confines those frequent sync diffs here: src/adapter.ts holds only the stable
wire/runtime logic. The read helpers live here too, for the same reason.
The 2026-11-25 check moves the pinned constant 1.89.3 -> 1.93.3. The catalog
advances to 105 served rows with two new picker-facing ids: Gemini 4 Neon
(`google/gemini-4-neon`, Pro, 1M context, text + image, efforts
low/medium/high/xhigh, $3/$15/$0.15) and Inkling 2 Mini
(`thinkingmachines/inkling-2-mini`, Go, 1,048,576 context, text + image,
efforts off/low/medium/high/max, $0.075/$0.30/$0.015). The free Inkling 2
Small row is hidden in `?view=client` and leaves the picker-facing maps;
its `zdr:false` verdict is still served, so it stays in the ZDR set.
`z-ai/glm-5.3-flashx` is `zdr:true` in the catalog and leaves the artifact's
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
The 2026-12-05 check moves the pinned constant 1.94.0 -> 1.95.0. That
release renames EVERY CLI route from `/alpha/*` to `/v1/*` ("The CLI now
calls the API at /v1") with the base URL unchanged — the adapter follows
(see ./api-routes.ts) and keeps a one-shot fallback to the legacy prefix.
Its other feature, Agent Plugins (skills and MCP servers loaded with `cmd
plugins` or `--plugin-dir`), never reaches this adapter. The catalog
advances to 112 `?view=client` rows with one new picker-facing id,
`stealth/tinsel-alpha:free` (Go, 1,048,576 context, text + image, NO
reasoning, `zdr:false`, free while the preview lasts). It is absent from
the 1.95.0 registry — the audit's single error — so the row enters from the
live catalog, like the other stealth previews. Every other map is
unchanged: `candidateDiffs` carries only the tinsel plan/image/ZDR entries
and subscriptions, efforts, peak pricing and deal membership stay put.

The 2026-12-07 check moves the pinned constant 1.95.0 -> 1.96.0. That is
the "Go plan updates" release: no route, header or chat-body change. Two
catalog facts move and both are snapshot data — `subquadratic/subq-savant-1.4`
becomes Go-free (`$0` input/output/cache-read), and `stealth/tinsel-alpha:free`
finally gains its registry row in the 1.96.0 artifact (it entered from the
live catalog a release earlier), so the audit's single tinsel error clears
and the bundle's own registry now agrees with this snapshot field for field.

The 2026-12-09 check moves the pinned constant 1.96.0 -> 1.96.1 ("turn
thinking off for MiMo V2.6 Pro, Pro UltraSpeed and Flash with /effort off"):
no route, header or chat-body change. Both the 1.96.1 artifact and
`?view=client` add `["off", "high"]` to the three MiMo V2.6 rows and add
`stealth/crux-alpha:free` (Go, 1,048,576 context, text + image,
`["off", "high"]`, `zdr:false`, free while the preview lasts, 400 req/day;
ZDR union 25 -> 26). The live catalog advances further to 116 default / 135
`?view=client` rows: `meta/muse-ember-1.1` (Go, 1,048,576, text + image +
file, five levels, `zdr:true`, `$0.07/$0.35/$0.002`) plus its dated
`meta/muse-ember-1.1:free` twin (free until `2026-12-15T00:00:00Z`, 1,000
req/day), and `subquadratic/subq-savant-1.4` returns to paid rates
(`$0.10/$0.50/$0.01`, no deal) while its free promo moves to the new
`subquadratic/subq-savant-1.4:free` twin (Go, 4M, text + image,
`low/high/max`, `zdr:true`, free until `2026-12-13T00:00:00Z`, 2,000
req/day).

The 2026-12-10 check re-reads `?view=client` (135 rows, 99 serving
`reasoningEfforts`) against the effort snapshot and finds it exact for every
selectable row: all 91 rows that are both served and non-hidden are in
`KNOWN_EFFORTS` with identical levels (order included), and the 8 served rows
missing from it are exactly the retired `hidden` ones listed at that map.
Nothing changes: no table, comment or count moves, and `MODEL_OUTPUT_TOKEN_LIMITS`
keeps its 97 rows. The one ZDR disagreement is a source difference rather
than a sync miss: `subquadratic/subq-savant-1.4` stays in
`KNOWN_NON_ZDR_MODELS` because the 1.96.1 artifact's `modelSupportsZdr` set
still names it while `?view=client` now serves `zdr:true` for the paid row
and its `:free` twin.

The 2026-12-17 check moves the pinned constant 1.96.1 -> 1.99.0 — six CLI
releases (1.96.2, 1.96.3, 1.97.0, 1.98.0, 1.98.1, 1.99.0) whose features are
CLI-side only: queued prompt sending, `/wrapped`, `/design`, self-update,
Windows ACP and retry fixes. Provider-route literals, the header names this
adapter sends, and the chat-body field counts are unchanged; the new
`x-cli-surface-version` header belongs to the CLI's own surfaces. The audit
fetched all 16 sources (HTTP 200) and, after the reviewed pricing aliases
`subquadratic/subq-savant-1.4` -> `subq-savant-1.4` and its `:free` twin,
reported zero errors and zero candidate differences. The live
`?view=client` catalog is 136 rows (23 hidden; 113 served), and the default
view is 113 rows.

`gpt-6.3-astra` enters with five efforts, text + image input, `zdr:true`, and
Provider-and-above availability: 1,050,000 context, $8/$40/$0.4/$10 through
272K then $16/$60/$0.8/$20, with `MODEL_OUTPUT_TOKEN_LIMITS` adding 128000
from its vendor row. Four rows go `hidden` and leave every picker-facing
table — `meta/muse-spark-1.2-contributor`, `meta/muse-spark-1.3-contributor`,
`meta/muse-ember-1.1:free` and `stealth/tinsel-alpha:free`. The
`KNOWN_NON_ZDR_MODELS` union loses `subquadratic/subq-savant-1.4` (26 -> 25)
now that the catalog serves `zdr:true` and the 1.99.0 artifact no longer
names it. Deals: Crux Alpha gains a `2026-12-22T00:00:00Z` expiry with a 500
request/day cap; `subquadratic/subq-savant-1.4:free` is extended to
`2026-12-17T08:00:00Z` with 1,000 requests/day; the Muse Ember and Tinsel
free entries leave with their rows. The generated output-limit table drops
the three hidden rows and adds the GPT-6.3 row (97 -> 94); it also drops
`thinkingmachines/inkling`, which models.dev now lists with seven conflicting
provider values and no vendor row. The price generator adds
`deepseek-v4.1-flash-1214`, refreshes several monthly allowances and lowers
the `deepseek-v4.1-flash-ultrafast` rates to $1.20/$4.80/$0.024.

The 2026-12-18 check finds the pinned CLI still at 1.99.0 and the live
catalog moved on: the default view is 114 rows, `?view=client` 138 rows
(24 hidden; 114 served), `catalogVersion` `d50e18f3…`. Two rows enter —
`mistral/mistral-5-flash` and `mistral/mistral-5-nano` (Go, 1,048,576
context, text + image, `low/high/max`, `zdr:true`; $0.21/$0.60/$0.025 and
$0.105/$0.30/$0.0125 per million input/output/cache-read; 262,144 output
ceiling from a single unanimous models.dev provider vote). Both are absent
from the 1.99.0 artifact registry, which is the audit's two errors. The dated
`subquadratic/subq-savant-1.4:free` promo lapsed at its `2026-12-17T08:00:00Z`
end: the row is `hidden` in `?view=client`, left the default view and the
pricing page, and left `KNOWN_EFFORTS`, `KNOWN_IMAGE_MODELS`, `KNOWN_PLANS`
and `KNOWN_DEALS`. Snapshots: efforts 89 -> 90, image 90 -> 91, plans
113 -> 114, deals 6 -> 5, output-limit rows 94 -> 96; thinking 16, non-ZDR
25, subscriptions and peak pricing stay put. The price generator adds the two
Mistral slugs with their allowances (Go 6 / GOAT 15 / Pro 25).

The 2026-12-21 check moves the pinned constant 1.99.0 -> 1.100.1 — three CLI
releases (1.99.1, 1.100.0, 1.100.1) whose features are CLI-side only: MOAT
credits at login or `/connect` and Esc cancelling the stopped turn (1.99.1),
VS Code keybindings without `/terminal-setup` (1.100.0), MOAT membership in
`/status` and `/terminal-setup` installing all unbound keys (1.100.1). Every
provider-route literal and chat-body field count is unchanged, and the only
new `x-*` literal is the CLI's `x-cmd-moat-credits`, which this adapter never
sends. The artifact now names `google/gemini-helium` and the two Mistral 5
rows, clearing the audit's two remaining errors (0 errors, 120 review items).
The live catalog is 115 default-view / 139 `?view=client` rows (24 hidden;
115 served), `catalogVersion` `96ad9efb…`.

`google/gemini-helium` enters: GOAT (`minimumPlan: "individual-goat"`),
1,000,000 context, text + image, `low/medium/high/xhigh`, `zdr:false`,
$1.5/$7.5/$0.075 per million input/output/cache-read, monthly allowances
Go 6 / GOAT 15 / Pro 25, and a 65,536 output ceiling from Google's own
models.dev row. Snapshots: efforts 90 -> 91, image 91 -> 92, plans
114 -> 115, non-ZDR 25 -> 26, output-limit rows 96 -> 95. The price generator
adds only `gemini-helium`. The output-limit table also drops the two new
Mistral 5 ceilings (not a Command Code catalog change): models.dev now reports
two conflicting output values for each with no vendor row, so both return to
runtime learning under the generator's existing rule. Deals, thinking,
subscriptions and peak pricing stay put.

The 2026-12-22 check finds the pinned CLI constant still at 1.100.1 and the
live catalog moved on: the default view is 117 rows, `?view=client` 142 rows
(25 hidden; 117 served), `catalogVersion` `35f3ebce…`. Three rows enter —
`claude-opus-5-6` (Provider, 1,000,000 context, text + image, five levels,
`zdr:false`, $4/$20/$0.2 input/output/cache-read with cache write $5 and
allowances Go 6 / GOAT 20 / Pro 20), `claude-sonnet-5-6` (GOAT, 1,000,000
context, text + image, five levels, `zdr:true`, $2/$10/$0.1 with cache write
$2.5 and allowances Go 6 / GOAT 10 / Pro 20) and `subquadratic/subq-savant-1.5`
(Go, 4,194,304 context, text + image, `low`/`high`/`max`, `zdr:true`,
$0.1/$0.5/$0.01 and allowances Go 6 / GOAT 30 / Pro 40). All three are absent
from the 1.100.1 artifact registry (the audit's three remaining errors), so
they enter catalog-first. The output-limit generator resolves both Claude rows
at 128000 from Anthropic's own models.dev row, while SubQ Savant 1.5 has two
conflicting provider values and no vendor row and stays on runtime learning:
95 -> 97 rows with the unlisted count staying at 20.

`stealth/crux-alpha:free` went `hidden` in `?view=client` when its FREE deal
reached `2026-12-22T00:00:00Z`; the default catalog view and the pricing page
dropped it. It leaves `KNOWN_PLANS`, `KNOWN_EFFORTS`, `KNOWN_IMAGE_MODELS` and
`KNOWN_DEALS`, while `KNOWN_NON_ZDR_MODELS` keeps the id (the `zdr:false`
verdict is unchanged; retirement alone is not coverage evidence).

`amazon/ergo-1.0` leaves `KNOWN_EFFORTS` and enters `KNOWN_THINKING_MODELS`:
the live `?view=client` catalog now serves `reasoningEfforts: null` for it
(the pricing page still declares reasoning). CLI 1.100.1's embedded registry
still carries the old five-level list, but the catalog is the authority for
capability fields since 1.82.4; the audit's effort fallback did not flag this
because it falls back to the artifact when the catalog value is null, so the
move was applied from the catalog directly. `claude-opus-5-6` also joins
`KNOWN_NON_ZDR_MODELS` on its catalog-only `zdr:false`, taking the set
26 -> 27.

On the pricing page "DeepSeek V4.1 Flash" is now printed as "DeepSeek V4.1
Flash 1214 (latest)" under its canonical slug `deepseek-v4.1-flash`: rates and
allowance are unchanged, and the selector already carries the maintained
`1214` badge. The generator drops the stale duplicate `deepseek-v4.1-flash-1214`
price row (its canonical sibling matches the catalog id), adds the three new
price rows, and records Ergo 1.0's newly published cache-write rate ($1.25).
Snapshots: efforts 91 -> 92, image 92 -> 94, plans 115 -> 117, thinking
16 -> 17, non-ZDR 26 -> 27, deals 5 -> 4; subscriptions and peak pricing stay
put.

The 2026-12-24 check moves the pinned constant 1.100.1 -> 1.100.3 — two CLI
releases. 1.100.2 sends `CommandCode-Session-Id` from a custom provider aimed at
the Provider API, withdraws `amazon/ergo-1.0` from the Messages API and its
manual `/effort` (the live `supported_endpoints` now lists Chat Completions and
Responses; catalog `reasoningEfforts` is null), and fixes CLI thinking,
`/rename` and taste-learning flows. 1.100.3 is Design Canvas UI work. The
adapter already sends the session header on both Provider API transports and
uses live `supported_endpoints`, so no request-shape change was needed. The
artifact now carries the three 2026-12-22 catalog additions; its only remaining
audit error is `tencent/hy4.1-flash: absent from CLI registry` (the same
missing registry row makes the audit's `KNOWN_EFFORTS` candidate diff propose a
removal; live `?view=client` serves `["off", "high"]`, so the entry stays).

The live catalog is 119 default-view / 143 `?view=client` rows (24 hidden; 119
served), `catalogVersion` `bb6ee416…`. Two rows enter. `tencent/hy4.1-flash`
is Go (`minimumPlan: "individual-go"`), 1,024,000 context, text + image,
`off`/`high`, `zdr:true`, $0.07/$0.281/$0.003 per million input/output/cache-read,
monthly allowance Go 6 / GOAT 15 / Pro 25; models.dev carries two conflicting
provider output values and no vendor row, so it stays on runtime learning.
`stealth/crux-alpha:free` returns when its FREE deal is extended to
`2027-01-05T00:00:00Z` (`endsWhen: "until 00:00 UTC on January 5"`, now 1,000
requests/day per account): Go, 1,048,576 context, text + image, `off`/`high`,
`zdr:false`. It re-enters `KNOWN_PLANS`, `KNOWN_EFFORTS`, `KNOWN_IMAGE_MODELS`
and `KNOWN_DEALS`, while its `KNOWN_NON_ZDR_MODELS` verdict never left.

The pricing generator adds `tencent/hy4.1-flash` and also the docs-only decision
model `subquadratic/subq-snap-1.3` ($0.02/$0/$0.02, allowance Go 6 / GOAT 10 / Pro
20), which is absent from both catalog views and stays out of `KNOWN_PLANS`.
Snapshots: efforts 92 -> 94, image 94 -> 96, plans 117 -> 119, deals 4 -> 5.
Thinking 17, non-ZDR 27 and the 97 output-limit rows stay put; `tencent/hy4.1-flash`
and the restored Crux Alpha have no published ceiling, so runtime-learning rows
move 20 -> 22. The only generated-table edit is the provider vote count for
`subquadratic/subq-savant-1.4` (3 -> 4, ceiling unchanged at 4194304).

The 2026-12-27 refresh check finds npm latest still at `command-code@1.100.3`
and the live catalog unchanged (119 default-view / 143 `?view=client` rows,
`catalogVersion` `bb6ee416…`), so no capability snapshot or price entry moves.
The output-limit generator moves the table 97 -> 96: Google's own models.dev row
now files 65,536 for both `google/gemini-4-argon` and `google/gemini-4-carbon`
(previously 32,768), matching `google/gemini-4-neon`; `subquadratic/subq-savant-1.4`
leaves because trustedrouter now files 4,000,000 beside the 4,194,304 votes
(two conflicting provider values and no vendor row match for the unprefixed
`subquadratic` id), so its ceiling returns to runtime learning and the
unlisted count moves 22 -> 23.

The 2026-12-30 check finds npm latest still at `command-code@1.100.3` (the
official changelog's newest listed entry is `1.100.0`, the same artifact/npm
lag seen before) and `cliDiff` empty. The live catalog is 119 default-view /
144 `?view=client` rows (25 hidden; 119 served), `catalogVersion`
`76e55a68…`. One row enters and one retires: `moonshotai/Kimi-K3.2-Flash`
(Kimi K3.2 Flash) replaces `moonshotai/Kimi-K2.6`, which goes `hidden` in
`?view=client` and leaves the default view, the pricing page, the models docs
page and the plan pages. Kimi K3.2 Flash is Go (`minimumPlan:
"individual-go"`), 1,048,576 context, text + image, the full five-level effort
set (`low`/`medium`/`high`/`xhigh`/`max`), `zdr:false`, $0.3/$1.2/$0.006/$0.3 per
million input/output/cache-read/cache-write, monthly allowance Go 6 / GOAT 15 /
Pro 25, and a 1,048,576 output ceiling from the Moonshot vendor row in
models.dev. Kimi K2.6 leaves `KNOWN_PLANS`, `KNOWN_IMAGE_MODELS`, the vendored
price table and the generated output-limit table; it had no effort, thinking,
deal or non-ZDR membership. The `?view=client`-only `tencent/hy4.1-flash`
keeps its `["off", "high"]` effort entry: the audit's `KNOWN_EFFORTS` candidate
diff proposes a removal only because that row is absent from the 1.100.3
artifact registry, while the live catalog serves it. The pricing refresh also
doubles Gemini 4 Argon and Gemini 4 Carbon to $4/$20/$0.2 (allowances unchanged
at Go 6 / GOAT 20 / Pro 20 and Go 6 / GOAT 20 / Pro 30). Snapshots: efforts
94 -> 95, image 96 -> 96 (one-for-one swap), plans 119 -> 119 (swap), non-ZDR
27 -> 28, thinking 17, deals 5, subscriptions 9 and peak pricing 5 unchanged;
price rows stay 118 and output-limit rows stay 96. Audit errors: the two
catalog-first rows absent from the 1.100.3 CLI registry
(`moonshotai/Kimi-K3.2-Flash`, `tencent/hy4.1-flash`).

Ported from pi-commandcode-provider (MIT); originally part of src/adapter.ts
and split out so upstream syncs stay reviewable.
