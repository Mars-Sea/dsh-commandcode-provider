// Rides every request as `x-command-code-version`. The 1.88.5 -> 1.89.1 bump is
// a header sync plus one additive endpoint the plugin never calls.
//
// 1.89.0 (minor): sub-agents move to the background with `Ctrl+B`, a finished
// background sub-agent wakes the main agent, sub-agent rows render in the
// background panel and status bar, the sub-agent turn limit becomes
// configurable (default 100 -> 200) and a default sub-agent model can be picked
// in `/config`; Markdown list rendering is fixed; the free Beam 1.0 row is
// retired — it stays in the registry under the new name `Beam 1.0 (Free)`, now
// `hidden`, the same path Crouton Alpha took. 1.89.1 (patch): startup
// announcements fetched from `GET {apiBase}/provider/v1/notices` so new models
// and free tiers no longer need a CLI release — a new literal in the artifact,
// but not a route this adapter speaks, and the live endpoint currently answers
// `{"data":[]}`.
//
// Static artifact comparison against 1.88.5 finds no protocol change on either
// train: the 25 `/alpha` + `/provider` + `/api` route literals, 13 custom
// headers, `buildModelGroups` /
// `getPlanInfo` / `getSupportedEfforts` / `modelSupportsZdr` /
// `knownModelSupportsZdr`, both ZDR anchors, the `/alpha/generate` call site and
// the `promptCache` (5) / `reasoning_effort` (7) / `max_tokens` (12) /
// `cache_control` (1) counts all match; `x-command-code-version` and
// `x-cmd-zdr` are unchanged, and the chat wire bodies gained no field. The
// registry-side change is four "catalog-first" rows finally landing in the
// artifact — `claude-fable-5-2`, `google/gemini-4-carbon`, `meta/muse-ember`,
// `thinkingmachines/inkling-2-small:free` — each identical to the entry this
// snapshot already carries, so the audit's four "absent from CLI registry"
// errors drop to zero. The embedded snapshot also starts marking
// `reflection/beam:free` and `stealth/crouton-alpha` `hidden: true`, the
// verdict the catalog already gave those two rows before this snapshot retired
// them. `catalogVersion` stays `709028a9…`, so no capability table moves.
//
// The 2026-11-17 move to 1.89.2 is a header sync: the artifact now names both
// 11-16 catalog-first rows (Qwen 4 Max, Hy4 Flash) field-for-field with the
// snapshot, so the audit's two "absent from CLI registry" errors are gone, and
// it adds the free Flint row (`recursive/flint-v1.0:free`, text-only Go-tier
// automatic reasoning, `zdr:false`, 262,144 context) that the live catalog and
// pricing page already served. No route, header or chat wire body changes.
//
// The 2026-11-18 move to 1.89.3 is the smallest yet, and it is user-interface
// only: the release adds the `vice` theme (a Miami-dusk palette picked from
// `/theme`) and one registry row, the paid `tencent/hy4`. Static comparison
// finds no new or removed route literal, custom header, `api.commandcode.ai`
// endpoint, `promptCache`/`reasoning_effort`/`max_tokens`/`cache_control` count
// or ZDR anchor; `x-command-code-version` and `x-cmd-zdr` are unchanged, so the
// header bump is bookkeeping. The same artifact drops `tencent/hy4-flash` and
// `tencent/hy4-preview` from its negated ZDR set, matching the catalog's flip to
// `zdr:true`; that pair is the only snapshot movement on the wire side and is
// recorded in `./capabilities.ts`.
//
// The 2026-12-03 move to 1.94.0 is bookkeeping again. The release itself is
// sessions-messaging between local CLI sessions, a no-account start for BYOK
// providers (`ctrl+o` at sign-in) and a fix for a project folder steering the
// CLI before it is trusted; 1.93.6 adds `/autocompact` and per-turn ACP usage.
// None of it reaches this adapter's route, headers or chat body: the
// `x-command-code-version` bump is the whole wire-side change. The three new
// catalog rows and the one retirement are snapshot data in `./capabilities.ts`.
//
// The 2026-12-05 move to 1.95.0 is the ROUTE MIGRATION release: every `/alpha/*`
// literal became `/v1/*` ("The CLI now calls the API at /v1"), with the base URL
// unchanged. Measured the same day: both prefixes answer on api.commandcode.ai,
// so the plugin now speaks `/v1` and falls back to `/alpha` once if a base URL
// 404s the CLI route — see ./api-routes.ts. The other 1.95.0 feature is
// Agent Plugins (skills and MCP servers loaded from `cmd plugins` or
// `--plugin-dir`), which never reaches this adapter, and the catalog moved by
// one stealth preview only (`stealth/tinsel-alpha:free`).
//
// The 2026-12-07 move to 1.96.0 is the "Go plan updates" release: no route,
// header or chat-body change. The catalog effects are snapshot data in
// `./capabilities.ts` and `./model-prices.ts` — `subquadratic/subq-savant-1.4`
// became Go-free (`$0/$0` cache `$0`), and `stealth/tinsel-alpha:free` gained
// its bundle-level registry row (1.05M context, image input, no effort tiers,
// `zdr: false`).
//
// The 2026-12-09 move to 1.96.1 adds `/effort off` for the three MiMo V2.6
// models (`["off", "high"]`) and registers `stealth/crux-alpha:free` (`1.05M`,
// text + image, `["off", "high"]`, `zdr: false`) with no route, header or
// chat-body change. Live catalog rows for `meta/muse-ember-1.1{,:free}` and
// the `subquadratic/subq-savant-1.4{,:free}` split land in `./capabilities.ts`.
//
// The 2026-12-17 move to 1.99.0 covers six CLI releases (1.96.2 through
// 1.99.0). They are CLI-only features (queued prompts, `/wrapped`, `/design`,
// self-update, Windows ACP and retry fixes): every provider-route literal,
// request-header name used by this adapter and chat-body field count is
// unchanged. The one new conditional `x-cli-surface-version` header belongs to
// the CLI's own surfaces and is not sent here. Live catalog rows carry the
// actual changes; see `./capabilities.ts` and `./model-prices.ts`.
//
// The 2026-12-21 move to 1.100.1 covers three CLI releases (1.99.1 through
// 1.100.1): MOAT credits at login or `/connect`, Esc telling the model the
// stopped turn is cancelled, VS Code keybindings working without
// `/terminal-setup`, MOAT membership shown in `/status`, and `/terminal-setup`
// installing all unbound keys. They are CLI-only: no provider-route literal,
// request-header name used by this adapter or chat-body field count changes.
// The live catalog gains `google/gemini-helium`; see `./model-snapshot.ts` and
// `./model-prices.ts`.
//
// The 2026-12-24 move to 1.100.3 covers two CLI releases (1.100.2 and 1.100.3).
// 1.100.2 makes a custom provider pointed at the Provider API send
// `CommandCode-Session-Id` per conversation (this adapter already does on both
// Provider API transports), removes `amazon/ergo-1.0` from the Messages API
// (the live `supported_endpoints` now drives auto routing to Chat Completions
// and the catalog drops its selectable efforts), and hardens CLI thinking,
// rename and taste-learning flows. 1.100.3 is Design Canvas UI work only.
// No provider-route literal or chat-body field changes here. The live catalog
// gains `tencent/hy4.1-flash` and restores the extended Crux Alpha FREE deal;
// see `./model-snapshot.ts` and `./model-prices.ts`.
export const COMMAND_CODE_CLI_VERSION = '1.100.3'
export const DEFAULT_API_BASE = 'https://api.commandcode.ai'

export const MODELS_TIMEOUT_MS = 10_000

/**
 * Head-of-request timeout: how long to wait for the first response byte.
 *
 * 300 s, and that number is the official CLI's, not a round choice. Decompiled
 * from `command-code@1.66.0`: its `createNodeTransport` fetch passes only the
 * caller's `signal` and sets no timeout at all, so the model request inherits
 * Node/undici's own default — measured at 301.0 s against a local server that
 * accepts the connection and never sends headers. The previous 60 s default was
 * five times stricter than the CLI it emulates, and being stricter only ever
 * costs legitimate requests: a slow upstream first token on the Provider API
 * route can outlast 60 s, and the official CLI simply waits it out. Measured
 * headers (2026-09-28, 26 250-token prompt, `max_tokens: 16` to separate the
 * header from the generation): `/alpha/generate` 2.12 / 2.56 / 2.75 s,
 * `/provider/v1/chat/completions` 5.52 / 2.98 / 3.70 s — a ~1.1 s median gap
 * with the Provider API route varying over a 2.5 s span against the CLI route's
 * 0.6 s. A gateway that is genuinely dead now takes longer to name itself,
 * which is what the consecutive-timeout streak exists to bound (three
 * attempts, then a diagnosis instead of another re-send).
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 300_000
/** Stream idle timeout: a generation that stalls this long is a dead connection. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000
