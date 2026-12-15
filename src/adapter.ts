/**
 * DeepSeek Harness LLM adapter for the Command Code Provider API.
 *
 * Ported from pi-commandcode-provider@0.5.1 (MIT). This is an unofficial,
 * community-maintained integration; you need your own Command Code account
 * and API key or subscription, and Command Code's terms apply.
 *
 * Owns the three chat transports (`/v1/generate`, `/provider/v1/chat/completions`,
 * `/provider/v1/messages`),
 * message conversion and the pre-stream account rotation loop. 目录、发布与
 * 上限事实由 ./gateway-facts.ts 持有，本适配器只消费单次调用的独立快照。 已连接响应的读取与收束由 ./stream-response.ts 负责。
 * The wire protocol is reverse-engineered from official Command Code releases
 * and pinned by `tests/adapter.test.ts`.
 *
 * The adapter is deliberately free of cordis/schemastery: it receives a
 * per-request options thunk and an API-key resolver from the plugin entry
 * (src/index.ts), so a settings change reaches the very next request.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { IDENTITY_ENCODING_HEADER } from './response-encoding.ts'
import { MAX_TIMEOUT_SECONDS } from './timeout-limits.ts'
import { modelIsVisible } from './model-visibility.ts'
import { disambiguatedModelNames, effectiveModelName } from './model-names.ts'
import { effectiveContextWindow } from './context-window.ts'
import { zdrModeFor } from './zdr.ts'
import { applyMaxOutputTokens, omitOutputTokens, MAX_OUTPUT_TOKEN_LIMIT } from './output-budget.ts'
import { readableErrorText } from './readable-error.ts'
import { httpOrigin, transportFailureReason } from './transport-failure.ts'
import { bilingual, MAX_TRUSTED_RESET_MS, parseProviderError, generateHttpError, parseRetryAfterMs, classifyAccountRejection, isUpgradeRequiredError, isMessagesPermissionRejection, isMessagesImageRejection, type AccountRotationReason, type PriorTransportRejection } from './provider-errors.ts'
export type { AccountRotationReason } from './provider-errors.ts'
import { ownedResponseStream, settleStreamResponse, responseIdentifiers, failureWithRequestId, type CommandCodeProtocol, type ResponseMetadata } from './stream-response.ts'
import { inlineGoogleSchemaRefs, isGoogleModel, stripSurrogatePatterns } from './tool-schema.ts'

import type { AttachmentStore, ImageAttachmentRef, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'

import {
  attributionHeaders,
  LlmAdapter,
  LlmError,
  ReasoningEffortId,
  errorChain,
  IMAGE_OFFLOAD_REQUIRED_CODE,
  offloadedImageText,
  projectOffloadedImages,
  requiredImageOffload,
  resolveRetryPolicy,
  textOnlyImageText,
  type ImageBlock,
  type LlmErrorOptions,
  type LlmImageRequestBudget,
  type LlmImageRequestPrice,
  type LlmImageRequestPricing,
  type ResolvedRetryPolicy,
  type ContentBlock,
  type GenerateOptions as HarnessGenerateOptions,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type RequestMessage,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { RETRY_MAX_DELAY_MS } from './accounts.ts'
import { assertUsableApiKey } from './api-key.ts'
import { requestImageTarget } from './image-request.ts'
import { commandCodeImageTokens } from './image-tokens.ts'
import { allowanceTierForWeight } from './model-prices.ts'
import { boundTraceText, openStreamTrace } from './stream-trace.ts'
import { openRequestTiming, type RequestTiming, type RequestTimingSink } from './request-timing.ts'
import { THROTTLED_CODE } from './transient-retry.ts'
import { isRecord, numberValue, stringValue, recordOrEmpty } from './wire-guards.ts'
import { apiRoute, fallBackToLegacyApiRoutes } from './api-routes.ts'
import { isUtcIsoDatetime, localDayStartIso } from './wire-shared.ts'

import {
  KNOWN_EFFORTS,
  KNOWN_IMAGE_MODELS,
  KNOWN_THINKING_MODELS,
  capabilityDescription,
  compareByPlan,
  modelBadge,
  modelVisibleForAnyAccount,
  pinsTemperature,
  requiresMessagesEndpoint,
  subscriptionPlanInfo,
  type CommandCodeBillingAccess,
} from './capabilities.ts'

import { GatewayFacts, catalogModelMaxTokens, mergeCapabilityView, modelOutputTokenLimit, learnedOutputLimit, outputCeilingRefusal, type CommandCodeModel } from './gateway-facts.ts'
export { DEFAULT_MAX_OUTPUT_TOKENS, MODEL_CATALOG_TTL_MS } from './gateway-facts.ts'

// Producers own the newer engine's purpose registry. A forwarding adapter must
// also accept calls from producers whose type augmentation is not imported here.
// Omit keeps this shape usable with older, non-generic GenerateOptions too.
type GenerateOptions = Omit<HarnessGenerateOptions, 'purpose'> & { purpose?: string }

// ---------------------------------------------------------------------------
// Request / connection defaults (protocol constants). The model/plan/deal
// capability snapshot lives in ./capabilities.ts — the sync-only surface.
// ---------------------------------------------------------------------------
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
export const COMMAND_CODE_CLI_VERSION = '1.96.1'
export const DEFAULT_API_BASE = 'https://api.commandcode.ai'

/**
 * The output budget this bundle asks for, and the ceiling it will never exceed.
 * The figure and its probe evidence live in `./output-budget.ts` — the module
 * the browser settings page also bounds its input by — and are re-exported here
 * under the historical name so existing importers are unaffected.
 */
export const DEFAULT_GENERATE_MAX_TOKENS = MAX_OUTPUT_TOKEN_LIMIT

/** Catalog fetch budget. Internal: both call sites are in this module. */
const MODELS_TIMEOUT_MS = 10_000
/** How long the picker's plan-filter billing facts stay cached before refetching. */
export const BILLING_ACCESS_TTL_MS = 5 * 60_000
/**
 * How long the raw account facts captured by one usage-report run stay usable
 * for the picker's advisory plan filter.
 *
 * This is much shorter than {@link BILLING_ACCESS_TTL_MS} because it only ever
 * removes a DUPLICATE read: the picker and the settings card ask the same three
 * endpoints about the same key, and whichever ran last already paid for them.
 * Anything older than this window is simply fetched again — the filter is
 * fail-open advisory data, so a miss costs one round trip and nothing else.
 */
const ACCOUNT_FACTS_TTL_MS = 30_000
/**
 * How long `accountJsonGet` waits before the ONE retry it may spend on the
 * account report. Short on purpose: the retry exists to ride out a transport
 * blip, not to turn a slow endpoint into a second budget — a failure that took
 * longer than this keeps its single attempt (and a TIMEOUT is never retried;
 * see `accountJsonGet`).
 */
const ACCOUNT_ENDPOINT_RETRY_DELAY_MS = 500
/**
 * How long a learned CLI-only protocol preference stays cached per account.
 * After this TTL a request may probe Provider API again, so an upgraded Go
 * account can recover without a restart.
 */
const PROTOCOL_CACHE_TTL_MS = 15 * 60_000
/** Short TTL for bypassing `/messages` on image-bearing requests after an upstream 400 image refusal (issue #158); expiry automatically re-probes `/messages` so Prompt Cache recovers once upstream fixes the lane. */
export const MESSAGES_IMAGE_FALLBACK_TTL_MS = 10 * 60_000

/** The entry-plan tier weight (`individual-go` in KNOWN_SUBSCRIPTION_PLANS). */
const GO_TIER_WEIGHT = 0

/** Hard cap on account rotations within one request (one attempt per distinct key). */
const MAX_ACCOUNT_ROTATIONS = 16

/**
 * Subscription statuses the CLI treats as live (`Mr` in command-code's
 * cli.mjs): the plan gate applies only under one of these.
 */
const ACTIVE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['active', 'trialing', 'past_due'])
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
/** Version 3 binds cached catalog facts to their gateway; older files lack a safe source. */

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** A size-and-hash summary safe to put in an opt-in diagnostic trace. */
interface ValueFingerprint {
  bytes: number
  sha256: string
}

/**
 * A lone UTF-16 surrogate half: a high surrogate not followed by a low one, or
 * a low surrogate not preceded by a high one. Such a half is not a character —
 * it only arises from a truncated slice, a lossy decode, or a lone `\uD83D`
 * escape — and it survives `JSON.stringify` as an escape (`"\ud83d"`) rather
 * than failing locally, so the request leaves the process carrying a string no
 * UTF-8 consumer can round-trip. Providers running strict decoders reject it.
 *
 * This is the same expression `@earendil-works/pi-ai` applies to every outgoing
 * string on this endpoint. Valid astral characters (emoji and anything else
 * outside the BMP) are PAIRED surrogates and pass through untouched.
 */
const LONE_SURROGATE_PATTERN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/**
 * A cheap pre-test for "this string contains any surrogate code unit at all",
 * paired or not. The exact pattern above needs lookaround, which V8 cannot
 * optimize into a fast scan; this one is a plain range test. Real prompts are
 * overwhelmingly ASCII-plus-CJK with no surrogates, so the common case pays one
 * linear scan instead of the lookaround pass. Measured on a 412 KB request
 * body: 1.40 ms with the exact pattern alone against 0.77 ms with this gate,
 * where a bare `JSON.stringify` is 0.59 ms.
 */
const ANY_SURROGATE_PATTERN = /[\uD800-\uDFFF]/

/**
 * Drop lone surrogate halves from one outgoing string.
 *
 * Applied at the single point a request body is serialized, so every field of
 * every transport is covered — system text, message content, tool schemas and
 * tool results alike — instead of enumerating the fields that can carry text
 * and missing one. The value is returned unchanged whenever it holds no
 * surrogate at all, which is the ordinary case.
 *
 * The `test()` call deliberately uses the flagless {@link ANY_SURROGATE_PATTERN}:
 * a global regex is stateful, so testing with one would advance `lastIndex` and
 * make consecutive calls on the same string alternate between true and false.
 * `replace()` resets `lastIndex` itself, so the global pattern is safe there.
 */
function sanitizeSurrogates<T>(value: T): T {
  if (typeof value !== 'string') return value
  return ANY_SURROGATE_PATTERN.test(value)
    ? (value.replace(LONE_SURROGATE_PATTERN, '') as T)
    : value
}

/** Hash one request value without retaining or logging its contents. */
function fingerprintValue(value: unknown): ValueFingerprint {
  let serialized: string
  try {
    serialized = JSON.stringify(value) ?? String(value)
  } catch {
    serialized = String(value)
  }
  return {
    bytes: Buffer.byteLength(serialized),
    sha256: sha256Hex(serialized),
  }
}

/** Digest of already-serialized text: no second stringify, no retained copy. */
function sha256Hex(serialized: string): string {
  return createHash('sha256').update(serialized).digest('hex')
}

/**
 * Structural request facts for issue #64's cache diagnosis.
 *
 * This deliberately records hashes and counts, never the prompt, tool
 * descriptions, image bytes, headers, or credentials. `body` catches changes
 * in any wire field; the named sections make a changed system/tools/messages
 * prefix visible without making the trace a copy of the conversation.
 */
function requestFingerprint(protocol: CommandCodeProtocol, body: Record<string, unknown>): Record<string, unknown> {
  const params = protocol === 'cli' ? recordOrEmpty(body.params) : body
  const messages = Array.isArray(params.messages) ? params.messages : []
  const tools = Array.isArray(params.tools) ? params.tools : []
  return {
    protocol,
    model: typeof params.model === 'string' ? params.model : undefined,
    threadId: typeof body.threadId === 'string' ? body.threadId : undefined,
    body: fingerprintValue(body),
    config: fingerprintValue(body.config),
    system: fingerprintValue(protocol === 'cli' ? params.system : messages.filter((m) => isRecord(m) && m.role === 'system')),
    tools: {
      count: tools.length,
      ...fingerprintValue(tools),
    },
    messages: {
      count: messages.length,
      roles: messages.map((message) => isRecord(message) && typeof message.role === 'string' ? message.role : 'unknown'),
      ...fingerprintValue(messages),
      // Whole-history hashes change on every append. Per-message hashes let
      // adjacent requests identify the first changed byte-bearing message.
      items: messages.map((message) => fingerprintValue(message)),
    },
  }
}

/** Parse a billing-period timestamp (ISO string or millis) into millis; 0 when absent/invalid. */
function periodTimestampValue(value: unknown): number {
  const asNumber = numberValue(value)
  if (asNumber !== undefined) return asNumber
  const asString = stringValue(value)
  if (asString === undefined) return 0
  const parsed = Date.parse(asString)
  return Number.isNaN(parsed) ? 0 : parsed
}

/**
 * Whether a failed fetch already exhausted the caller's budget. `AbortSignal
 * .timeout()` rejects with a `TimeoutError`, and re-sending after that would
 * double a wait the user is already sitting through — the one failure the
 * account report's single retry deliberately does NOT cover.
 */
function isRequestTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError'
}

/** The pause before `accountJsonGet`'s one retry; see `ACCOUNT_ENDPOINT_RETRY_DELAY_MS`. */
function accountRetryDelay(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ACCOUNT_ENDPOINT_RETRY_DELAY_MS))
}

/**
 * The advice floor for a Provider-API timeout: doubling a 60 s budget is still
 * short for a slow upstream first token, so the suggestion never goes below 5
 * minutes. 提示上限与页面可编辑范围相同，重试退避上限不约束单次请求。
 */
const MIN_SUGGESTED_TIMEOUT_MS = 300_000

/**
 * Why one attempt saw no response headers, and what the user can do about it.
 *
 * The TRANSPORT is the reliable signal; the request size is not — and the
 * mechanism is read straight out of the official CLI rather than inferred from
 * a timing. `createNodeTransport` passes only the caller's `signal` and sets no
 * timeout, so the two routes differ in WHO answers the headers:
 * `/v1/generate` has the gateway answer them before the model starts, while
 * `/provider/v1/chat/completions` cannot answer until its upstream emits a
 * first token, so whatever that upstream is doing is charged to the header
 * wait. Measured 2026-09-28 (26 250-token prompt, `max_tokens: 16`):
 * `/alpha/generate` 2.12 / 2.56 / 2.75 s, `/provider/v1/chat/completions`
 * 5.52 / 2.98 / 3.70 s — a ~1.1 s median gap, with the Provider API route
 * swinging across 2.5 s where the CLI route moved 0.6 s. A larger prompt moves
 * neither, which is why an earlier draft that branched on a 1 MiB body
 * threshold was wrong: size is not the variable here. Only the route decides.
 *
 * @param protocol - the transport the attempt used.
 * @param timeoutMs - the header budget that just expired.
 */
export function headersTimeoutAdvice(
  protocol: CommandCodeProtocol,
  timeoutMs: number,
): { cause: 'gateway' | 'upstream-first-token'; suggestionMs?: number } {
  if (protocol === 'openai') {
    const suggestionMs = Math.min(MAX_TIMEOUT_SECONDS * 1000, Math.max(timeoutMs * 2, MIN_SUGGESTED_TIMEOUT_MS))
    return {
      cause: 'upstream-first-token',
      // That route charges the upstream's time-to-first-token to this wait, so
      // a larger budget is the one thing that can help when it expires.
      ...(suggestionMs > timeoutMs ? { suggestionMs } : {}),
    }
  }
  return { cause: 'gateway' }
}

/**
 * How many consecutive header timeouts on ONE unchanged payload stop being a
 * blip. The retry policy whitelists `TIMEOUT` with `maxRetries: 1000` and a
 * 500 ms → 15 min backoff, which is right for a provider that says when to
 * come back but wrong for a gateway that simply never answers: the reporter
 * saw the identical multi-megabyte body re-sent for hours (issue #67) instead
 * of a diagnosis. Three is where a 60 s budget has already spent three
 * minutes waiting, so the cost of being wrong is bounded and the user gets an
 * answer either way.
 */
const MAX_CONSECUTIVE_HEADER_TIMEOUTS = 3

/** Streak key for a session-less call, so those keep the old single-slot semantics instead of never escalating. */
const GLOBAL_HEADER_TIMEOUT_KEY = '\u0000global'

/** UTF-8 byte length, computed only on the timeout path so a large body is encoded once, not per attempt. */
function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * The thrown headers timeout, worded for the cause it actually has.
 *
 * Every earlier version of this message said "通常是网络或代理问题" for both
 * transports, which is actively wrong for a large `/provider/v1/chat/completions`
 * prompt: there the model simply needs longer than any budget, and a user sent
 * to check their proxy never finds anything. The code stays `TIMEOUT` (still
 * retryable) in both branches — only the diagnosis and the advice change.
 */
function headersTimeoutError(input: {
  protocol: CommandCodeProtocol
  endpoint: string
  body: string
  timeoutMs: number
  cause: unknown
}): LlmError {
  const { protocol, endpoint, timeoutMs, cause } = input
  const bytes = utf8ByteLength(input.body)
  const megabytes = `${(bytes / 1_048_576).toFixed(1)} MB`
  const advice = headersTimeoutAdvice(protocol, timeoutMs)
  if (advice.cause === 'upstream-first-token') {
    const suggestion = advice.suggestionMs ?? timeoutMs
    return bilingual(
      'TIMEOUT',
      `Command Code API request to ${endpoint} did not respond within ${timeoutMs}ms: this route withholds response headers until the upstream model emits its first token, and it did not start within the budget. Raise "Request timeout" in the plugin's advanced settings to ${suggestion}ms, or compact the session or start a new one. The request body was ${megabytes}, but size is not the cause here — a slow upstream is. ${errorChain(cause)}`,
      `Command Code API 请求在 ${timeoutMs} 毫秒内未收到响应：该路由要等上游模型吐出第一个 token 才返回响应头，而上游在预算内没有开始作答。可在插件「高级」设置里把「请求超时」调到 ${suggestion} 毫秒，或压缩上下文 / 新开会话。本次请求体约 ${megabytes}，但体积不是原因——慢的是上游。（${errorChain(cause)}）`,
      { cause },
    )
  }
  return bilingual(
    'TIMEOUT',
    `Command Code API request to ${endpoint} did not respond within ${timeoutMs}ms: the gateway returned no response headers at all — it answers headers itself before the model replies. This is usually provider queueing, a Go-plan capacity limit, or a network/proxy path problem; a longer timeout will not help, but retrying usually recovers. The request body was ${megabytes}, and size is not the cause on this route. ${errorChain(cause)}`,
    `Command Code API 请求在 ${timeoutMs} 毫秒内未收到响应：网关完全没有返回响应头——它会在模型开始回答前先返回响应头。这通常是服务商排队、Go 套餐容量限制，或网络/代理链路问题；调大超时不会有帮助，重试通常可恢复。本次请求体约 ${megabytes}，而在该路由上体积不是原因。（${errorChain(cause)}）`,
    { cause },
  )
}

// ---------------------------------------------------------------------------
// Tool-schema normalization (issue #35). The gateway validates every function
// schema's ROOT as an object schema and rejects the whole request otherwise.
// Tool schemas do not always come from the harness's own typed builder: a
// third-party plugin or an MCP bridge can register a hand-written schema, and
// a generator can emit a root `$ref`. Neither is this plugin's to correct, but
// the request is the plugin's to send, so every schema leaving here is
// normalized to the object root the provider requires.
// ---------------------------------------------------------------------------

/** How deep a root `$ref` / combinator chain is followed while normalizing. */
const SCHEMA_NORMALIZE_MAX_DEPTH = 4

/**
 * Depth-0 normalization results, keyed by the caller's own `parameters` object.
 *
 * {@link toolParametersSchema} only ever reads the root, so a schema that has
 * already been normalized returns the identical answer however many times it is
 * asked. The tool list is rebuilt for EVERY attempt — a rotation or a protocol
 * fallback rebuilds it again — and the objects come from the harness, so they
 * stay identical for the life of a turn: identity is an exact key.
 */
const TOOL_SCHEMA_CACHE = new WeakMap<object, Record<string, unknown>>()
const GOOGLE_TOOL_SCHEMA_CACHE = new WeakMap<object, Record<string, unknown>>()

/**
 * Whether a type-less node is object-shaped enough to be one with the type
 * declared: `properties`/`required`/`additionalProperties` only make sense on
 * an object, and a schema carrying them was meant to be one.
 */
function isObjectShaped(node: Record<string, unknown>): boolean {
  return (
    isRecord(node.properties) ||
    isRecord(node.patternProperties) ||
    Array.isArray(node.required) ||
    node.additionalProperties !== undefined
  )
}

/** The `required` names of one schema node, ignoring malformed entries. */
function requiredNames(node: Record<string, unknown>): string[] {
  return Array.isArray(node.required) ? node.required.filter((name): name is string => typeof name === 'string') : []
}

/** Resolve a local `#/...` pointer inside the schema that carried it. */
function resolveLocalRef(root: Record<string, unknown>, ref: string): Record<string, unknown> | undefined {
  if (!ref.startsWith('#/')) return undefined
  let node: unknown = root
  for (const rawSegment of ref.slice(2).split('/')) {
    const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!isRecord(node)) return undefined
    node = node[segment]
  }
  return isRecord(node) ? node : undefined
}

/**
 * Flatten a type-less combinator node into one object schema, so the model
 * still sees the branch fields instead of an argument-free tool. `allOf`
 * branches must all hold, so their `required` entries are all kept; `anyOf` /
 * `oneOf` branches are alternatives, so only a name required by every branch
 * survives. Returns undefined when no branch describes an object.
 */
function mergeCombinatorBranches(
  node: Record<string, unknown>,
  depth: number,
): Record<string, unknown> | undefined {
  // A plugin can hand over a self-referential schema object; the bound keeps
  // the walk finite (JSON-parsed schemas are acyclic, JS ones need not be).
  if (depth >= SCHEMA_NORMALIZE_MAX_DEPTH) return undefined
  const properties: Record<string, unknown> = {}
  const required = new Set<string>()
  const alternatives: string[][] = []
  let sawBranch = false

  for (const key of ['allOf', 'anyOf', 'oneOf'] as const) {
    const branches = node[key]
    if (!Array.isArray(branches)) continue
    const objectBranches: Record<string, unknown>[] = []
    for (const branch of branches) {
      if (!isRecord(branch)) continue
      objectBranches.push(normalizeToolParameters(branch, depth + 1))
    }
    if (objectBranches.length === 0) continue
    sawBranch = true
    // An `anyOf`/`oneOf` group contributes the intersection of its branches;
    // an `allOf` group contributes the union.
    const names = objectBranches.map(requiredNames)
    if (key === 'allOf') for (const name of names.flat()) required.add(name)
    else if (names.length > 0) {
      alternatives.push(names[0]!.filter((name) => names.every((list) => list.includes(name))))
    }
    for (const branch of objectBranches) {
      const branchProperties = isRecord(branch.properties) ? branch.properties : {}
      for (const [name, schema] of Object.entries(branchProperties)) {
        if (!(name in properties)) properties[name] = schema
      }
    }
  }
  if (!sawBranch) return undefined
  // A name must satisfy every group, so each group's intersection joins the
  // union: an allOf-required field and an anyOf-common field are both required.
  for (const group of alternatives) for (const name of group) required.add(name)

  const merged: Record<string, unknown> = { type: 'object', properties }
  if (required.size > 0) merged.required = [...required]
  // The merged schema is a superset of the alternatives it replaced, so it
  // stays open unless the node itself closed it.
  if (node.additionalProperties !== undefined) merged.additionalProperties = node.additionalProperties
  for (const key of ['description', 'title'] as const) {
    if (node[key] !== undefined) merged[key] = node[key]
  }
  return merged
}

/**
 * Normalize one tool's parameters schema to an object-rooted JSON Schema.
 * A schema that already declares an object root is passed through untouched;
 * a type-less object-shaped one gains the type; a root `$ref` or combinator is
 * resolved/merged; anything else (an array/scalar root, or no schema at all)
 * degrades to a permissive free-form object, because a request the provider
 * refuses helps no one and the tool's own description is still in the prompt.
 *
 * Only the ROOT is touched. The object-root fast path deliberately returns the
 * caller's own object: an already-normalized schema is the common case, the
 * function has always answered with that same identity, and callers rely on it
 * to get the same frozen schema they handed in. Everything this function
 * CONSTRUCTS is a fresh object, so no caller can mutate another's schema.
 *
 * The ROOT is memoized per `parameters` object, because every transport rebuilds
 * its tool list on every attempt — on a rotating or downshifting request the
 * same handful of tool schemas is walked four, five, six times for an answer
 * that cannot have changed. The tool objects come from the harness and are
 * stable for the life of a turn, so a WeakMap keyed on identity is exact: a
 * genuinely different schema is a different object and misses. Nested
 * `$ref`/combinator branches are reached through {@link normalizeToolParameters}
 * and are not memoized; only the root is asked for on a hot path.
 */
function toolParametersSchema(parameters: unknown, model?: string): Record<string, unknown> {
  const google = isGoogleModel(model)
  const sanitize = (root: Record<string, unknown>): Record<string, unknown> =>
    stripSurrogatePatterns(google ? inlineGoogleSchemaRefs(root) : root)
  if (!isRecord(parameters)) return sanitize(normalizeToolParameters(parameters, 0))
  const cache = google ? GOOGLE_TOOL_SCHEMA_CACHE : TOOL_SCHEMA_CACHE
  const cached = cache.get(parameters)
  if (cached !== undefined) return cached
  const normalized = sanitize(normalizeToolParameters(parameters, 0))
  cache.set(parameters, normalized)
  return normalized
}

/** Depth-0 normalization of {@link toolParametersSchema}; see its memo there. */
function normalizeToolParameters(parameters: unknown, depth: number): Record<string, unknown> {
  if (!isRecord(parameters)) return { type: 'object', properties: {}, additionalProperties: true }
  if (parameters.type === 'object') return parameters
  // `["object", "null"]` is accepted by JSON Schema but not by the provider's
  // validator, which compares the root `type` against the string "object".
  if (Array.isArray(parameters.type) && parameters.type.includes('object')) {
    return { ...parameters, type: 'object' }
  }

  if (parameters.type === undefined || parameters.type === null) {
    if (typeof parameters.$ref === 'string' && depth < SCHEMA_NORMALIZE_MAX_DEPTH) {
      const target = resolveLocalRef(parameters, parameters.$ref)
      if (target !== undefined) {
        const { $ref: _ref, ...rest } = parameters
        return normalizeToolParameters({ ...target, ...rest }, depth + 1)
      }
    }
    if (isObjectShaped(parameters)) return { ...parameters, type: 'object' }
    const merged = mergeCombinatorBranches(parameters, depth)
    if (merged !== undefined) return merged
    // A root `$ref` this plugin cannot resolve still gets the declared type:
    // that is what the provider validates for, and an object is what every
    // schema generator emits one for.
    if (typeof parameters.$ref === 'string') return { ...parameters, type: 'object' }
  }

  return { type: 'object', properties: {}, additionalProperties: true }
}

export function projectSlugFromPath(pathName: string): string {
  const slug = pathName
    .toLowerCase()
    .replace(/^[a-z]:/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    // Trim leading/trailing separators. This must stay linear: the classic
    // `/^-+|-+$/` form is ambiguous — on `a<200k dashes>b` the unanchored
    // `-+$` retries every start position, giving O(n^2) matching (CodeQL
    // js/polynomial-redos). The negative lookbehind `(?<!-)` restricts `-+$`
    // to the first dash of the trailing run, so only one start position is
    // tried. Verified empirically: ~14.5s -> ~0ms on a 200k-dash input.
    .replace(/^-+|(?<!-)-+$/g, '')
  return slug || 'project'
}

// ---------------------------------------------------------------------------
// Credential fallback from the official Command Code CLI auth file, the last
// fallback in the plugin entry's resolution order. Only the official CLI's own
// file is read — pi/OMP auth files are intentionally NOT scanned, so their
// credentials and formats cannot surprise this adapter.
// ---------------------------------------------------------------------------

/** Extract the key from the CLI's nested credential records (`command-code`). */
function apiKeyFromCredentialRecord(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  const type = stringValue(value.type)
  if (type === 'api') return stringValue(value.key)
  if (type === 'oauth') return stringValue(value.access)
  return stringValue(value.key) ?? stringValue(value.access)
}

/** Read a usable Command Code credential from the official CLI auth file. */
export function resolveAuthFileApiKey(): string | undefined {
  const authPath = join(homedir(), '.commandcode', 'auth.json')
  try {
    if (!existsSync(authPath)) return undefined
    const parsed: unknown = JSON.parse(readFileSync(authPath, 'utf-8'))
    if (!isRecord(parsed)) return undefined
    const direct = stringValue(parsed.apiKey) ?? stringValue(parsed.commandcode)
    if (direct) return direct
    const nested =
      apiKeyFromCredentialRecord(parsed.commandcode) ??
      apiKeyFromCredentialRecord(parsed['command-code'])
    return nested
  } catch {
    // Ignore malformed or unreadable auth file.
  }
  return undefined
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Message conversion: harness RequestMessage[] -> Command Code wire messages.
// Both transports replay historical reasoning — as a `reasoning` block on
// `/v1/generate` (the official CLI's `toWireMessages` shape) and as
// `reasoning_content` on `/provider/v1/chat/completions` — because DeepSeek's
// thinking-mode contract requires the previous chain of thought to be passed
// back whenever tool calls are in play (issue #34). Only tool calls with a
// paired tool result are replayed on both transports.
//
// A thinking model ALSO needs a reasoning part on every earlier assistant
// message, not only on the turns that call tools: a turn recorded before a
// mid-session model switch — or by a non-reasoning model — carries none, and
// the gateway then refuses the whole request (issue #144). The two transports
// that can satisfy that (the CLI's content parts and Chat Completions'
// `reasoning_content`) fill the gap with a placeholder; see
// {@link MISSING_REASONING_PLACEHOLDER}.
// ---------------------------------------------------------------------------

/** The tool result one `role: 'tool'` message answers. */
interface ToolResultView {
  readonly toolCallId: string
  readonly isError?: boolean
  readonly content: readonly ContentBlock[]
}

/**
 * The tool result one message answers, or undefined when it answers none.
 *
 * The harness models a tool result as its own `role: 'tool'` message carrying
 * `toolCallId`/`isError` beside raw content blocks (`MessageRoleMap.tool` is
 * the only role a tool result can arrive on). Pairing and emission MUST agree
 * on this same view, or a dropped result either drops its call too (making the
 * model forget completed work) or leaves an unanswered call on the wire.
 */
function toolResultOf(message: RequestMessage): ToolResultView | undefined {
  if (message.role !== 'tool') return undefined
  const { toolCallId, content } = message
  if (typeof toolCallId !== 'string' || toolCallId === '') return undefined
  return { toolCallId, isError: message.isError ?? false, content }
}

/**
 * Collect the tool calls that have a paired tool result, plus each call's
 * name. The name map feeds the `toolName` of replayed tool results: some
 * backends (e.g. Google Gemini `functionResponse`) reject a result whose
 * function name is empty, so the real name must round-trip (the official
 * CLI does the same via its `tool_use_id -> toolName` map).
 */
function pairedToolCalls(messages: readonly RequestMessage[]): {
  ids: Set<string>
  names: Map<string, string>
} {
  const callIds = new Set<string>()
  const names = new Map<string, string>()
  const resultIds = new Set<string>()
  for (const message of messages) {
    const result = toolResultOf(message)
    if (result) resultIds.add(result.toolCallId)
    for (const block of message.content) {
      if (message.role === 'assistant' && block.type === 'tool-call') {
        callIds.add(block.id)
        names.set(block.id, block.name)
      }
    }
  }
  return { ids: new Set([...callIds].filter((id) => resultIds.has(id))), names }
}

/**
 * The Command Code gateway rejects tool call ids longer than 64 characters
 * (`input[N].call_id` must be `<= 64`, issue #23). Cross-provider histories
 * can carry longer ids — e.g. switching to Command Code mid-session after
 * another provider issued the call — so overlong paired ids are remapped to
 * short per-request aliases. Correlation only needs to hold within one
 * request (each call travels with its result in the same body), so a
 * sequential alias is enough: no durable state, and the harness log keeps the
 * original ids.
 */
const MAX_WIRE_TOOL_CALL_ID_LENGTH = 64

/**
 * Map each paired tool-call id to its wire id: ids within the gateway limit
 * pass through verbatim, overlong ids get a collision-free `cc-<n>` alias.
 * Callers must resolve BOTH the tool-call and its paired tool-result through
 * the returned map so the pair stays correlated.
 */
function wireToolCallIds(paired: ReadonlySet<string>): Map<string, string> {
  const wire = new Map<string, string>()
  const taken = new Set<string>()
  for (const id of paired) {
    if (id.length <= MAX_WIRE_TOOL_CALL_ID_LENGTH) {
      wire.set(id, id)
      taken.add(id)
    }
  }
  let seq = 1
  for (const id of paired) {
    if (wire.has(id)) continue
    let alias = `cc-${seq++}`
    while (taken.has(alias)) alias = `cc-${seq++}`
    wire.set(id, alias)
    taken.add(alias)
  }
  return wire
}

function blockText(block: ContentBlock): string {
  return block.type === 'text' || block.type === 'reasoning' ? block.text : ''
}

/**
 * One paired tool result as the wire needs it: its text and the images the
 * tool returned. Neither wire transport can carry an image inside a tool
 * result (`/provider/v1/chat/completions` forbids non-text `role: 'tool'`
 * content, and the CLI transport's own `tool-result` output is text-only), so
 * those images travel in a user message emitted right after the tool message —
 * the same shape `@deepseek-ai/dsh-llm-deepseek` uses (issue #30).
 */
interface ToolResultMedia {
  /** Visible result text; `''` when the result carried images but no text. */
  text: string
  /** Nested image references, in block order, deduplicated by attachment id. */
  images: ImageAttachmentRef[]
}

/**
 * Collect text and nested images of one tool result. The harness `read_image`
 * tool returns both, so dropping the image half is what made a tool-read image
 * invisible to a Vision model (issue #30); deduplication keeps a result that
 * repeats one attachment from paying for the same pixels twice.
 */
function toolResultMedia(block: ToolResultView): ToolResultMedia {
  const chunks: string[] = []
  const images: ImageAttachmentRef[] = []
  const seen = new Set<string>()
  for (const nested of block.content) {
    if (nested.type === 'text' || nested.type === 'reasoning') {
      if (nested.text) chunks.push(nested.text)
      continue
    }
    if (nested.type === 'image' && !seen.has(nested.attachment.attachmentId)) {
      seen.add(nested.attachment.attachmentId)
      images.push(nested.attachment)
    }
  }
  return { text: chunks.join('\n'), images }
}

/**
 * Result text for the wire's `role: 'tool'` message. A tool that returned only
 * an image (and possibly a nested image-only tool result) has no text at all,
 * and neither transport accepts an empty tool content string, so it gets a
 * descriptor pointing at the user message that follows with the pixels.
 */
function toolResultTextForWire(media: ToolResultMedia): string {
  return media.text || (media.images.length > 0 ? '(image returned; see the attached image)' : '')
}

/** Leading line of the user message that carries a tool result's images. */
const TOOL_RESULT_IMAGE_TEXT = 'Attached image(s) from tool result'

/**
 * The model-visible note introducing the images carried out of one tool
 * result. Neither transport merges them back into the tool result, so this
 * line is what tells the model the image it is about to see belongs to the
 * tool it just ran rather than to the user; it also leads the part list,
 * because an image-first content array is what some gateways reject.
 *
 * The note names the tool call the image came out of: a turn's carriers are
 * emitted as a group after the whole tool group (issue #33), so position
 * cannot carry the association — and every `read_image` result renders the
 * same envelope text, so two parallel calls would produce two identical
 * notes. The id is the WIRE id, the one the model saw on the `tool-call` and
 * on the tool message just above, so an overlong cross-provider id is named
 * by the alias that replaced it. Count and pixel dimensions are appended
 * when the tool's own text does not already state them.
 */
function toolResultImageNote(media: ToolResultMedia, toolCallId: string): string {
  const lead = `${TOOL_RESULT_IMAGE_TEXT} (${toolCallId}):`
  const first = media.images[0]
  if (first === undefined) return lead
  const dimensions = `${first.width}x${first.height} px`
  if (first.width <= 0 || first.height <= 0 || media.text.includes(dimensions)) {
    return lead
  }
  const count = media.images.length > 1 ? `${media.images.length} images, ` : ''
  return `${lead} ${count}${dimensions}`
}

function hasImageContent(message: RequestMessage): boolean {
  return message.content.some((block) => block.type === 'image')
}

/** True when the projected message list will actually emit at least one image block on the wire (user images or paired tool-result images). */
function messagesCarryImages(messages: readonly RequestMessage[]): boolean {
  const { ids: paired } = pairedToolCalls(messages)
  for (const message of messages) {
    const result = toolResultOf(message)
    if (message.role === 'user' && !result) {
      if (message.content.some((block) => block.type === 'image')) return true
    } else if (result && paired.has(result.toolCallId)) {
      if (toolResultMedia(result).images.length > 0) return true
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// Request image budget (issue #37)
//
// Both transports inline EVERY historical image as base64, so a long session
// — a vision self-check loop reading back dozens of screenshots — keeps
// growing the body until it crosses the gateway's request cap (measured at
// ~50.17 MB, undocumented). From that point on every request on this route
// fails with HTTP 413 for the rest of the session, because history is never
// reclaimed, even though the same conversation works on another provider.
//
// The offload set is a DURABLE surface fact, not a local edit: the adapter
// renders the surface's `offloaded` marks with `projectOffloadedImages`, and a
// history that still exceeds the budget does NOT evict — it fails with
// `IMAGE_OFFLOAD_REQUIRED` + `offloadImages`, which the default
// `dsh-compaction-image-offload` plugin turns into one `image/offload` session
// event and a retry. Every later request on the session then carries the same
// placeholder text, across restore and fork. The budget is accounted in the
// encoded form, because it is the base64 the wire actually carries that has to
// fit.
// ---------------------------------------------------------------------------

/**
 * Primary image budget for one request body. 32 MiB of base64 images leaves a
 * wide margin under the measured ~50 MB cap for text, tool schemas, and JSON
 * overhead, and the 16 MiB byte quantum means one eviction frees a real block
 * of the budget instead of one image per request.
 */
const REQUEST_IMAGE_MAX_BASE64_BYTES = 32 * 1024 * 1024
/** Primary image-count budget; a long screenshot loop stays well under it. */
const REQUEST_IMAGE_MAX_COUNT = 60
/** Byte step one eviction removes; keeps the removed prefix stable per request. */
const REQUEST_IMAGE_BYTE_QUANTUM = 16 * 1024 * 1024
/** Count step one eviction removes, so the prefix does not creep per request. */
const REQUEST_IMAGE_COUNT_QUANTUM = 30

/**
 * The retry rung, used only after the gateway actually answered 413. The cap
 * covers text and tool bytes too, so it cannot be budgeted exactly from here;
 * this rung is aggressive on purpose — the alternative to a smaller request is
 * a session that cannot continue at all.
 */
const REQUEST_IMAGE_RETRY_MAX_BASE64_BYTES = 8 * 1024 * 1024
const REQUEST_IMAGE_RETRY_MAX_COUNT = 12
const REQUEST_IMAGE_RETRY_BYTE_QUANTUM = 8 * 1024 * 1024
const REQUEST_IMAGE_RETRY_COUNT_QUANTUM = 12

/** One rung of the image budget ladder: what a request may keep, and in what steps. */
interface RequestImageBudget {
  maxBytes: number
  maxImages: number
  byteQuantum: number
  countQuantum: number
}

/** The budget ladder: the primary rung first, the 413 eviction rung second. */
const REQUEST_IMAGE_BUDGETS: readonly RequestImageBudget[] = [
  {
    maxBytes: REQUEST_IMAGE_MAX_BASE64_BYTES,
    maxImages: REQUEST_IMAGE_MAX_COUNT,
    byteQuantum: REQUEST_IMAGE_BYTE_QUANTUM,
    countQuantum: REQUEST_IMAGE_COUNT_QUANTUM,
  },
  {
    maxBytes: REQUEST_IMAGE_RETRY_MAX_BASE64_BYTES,
    maxImages: REQUEST_IMAGE_RETRY_MAX_COUNT,
    byteQuantum: REQUEST_IMAGE_RETRY_BYTE_QUANTUM,
    countQuantum: REQUEST_IMAGE_RETRY_COUNT_QUANTUM,
  },
]

/** One occurrence's exact request-version byte length, as the core counter wants it. */
type ImageVersionBytes = (block: { attachment: ImageAttachmentRef }) => number

/**
 * The engine's durable-offload contract, as one object.
 *
 * Both members are required together: a half-populated policy would either lose
 * the surface's marks (re-sending evicted images as pixels) or lose the count
 * (silently sending an over-budget body), and neither is worth a partial
 * opt-in. The defaults are the engine's own helpers; the object exists so tests
 * can substitute a counting stub.
 */
export interface SurfaceImagePolicy {
  /** Render the surface's durable offload marks as placeholder text. */
  projectOffloadedImages: typeof projectOffloadedImages
  /** How many more leading retained occurrences must be offloaded. */
  requiredImageOffload: typeof requiredImageOffload
}

/** The engine's own helpers: what a process that injects nothing speaks. */
const ENGINE_IMAGE_POLICY: SurfaceImagePolicy = { projectOffloadedImages, requiredImageOffload }

/**
 * The failure a route raises instead of evicting on its own. The count is the
 * ONE thing the harness needs: `dsh-compaction-image-offload` records it as an
 * `image/offload` event, marks that many oldest retained occurrences, and
 * retries the step.
 *
 * Deliberately outside `providerRetryPolicy()`'s whitelist: a byte-identical
 * resend cannot succeed, so the retry belongs to the surface mutation, not to
 * dsh-llm-retry. On a profile that does not mount that plugin the failure is
 * terminal — every shipped profile reaches it through dsh-base.
 */
function imageOffloadRequired(missing: number, reason: 'budget' | 'cache' = 'budget'): LlmError {
  const options: LlmErrorOptions & { offloadImages: number } = { offloadImages: missing }
  return new LlmError(
    reason === 'cache'
      ? `commandcode cache-aware image history: ${missing} already-seen oldest image occurrence(s) must be offloaded before replay.`
      : `commandcode request images exceed the route budget; ${missing} more oldest occurrence(s) must be offloaded.`,
    IMAGE_OFFLOAD_REQUIRED_CODE,
    options,
  )
}

/** The budget members the core counter reads, plus the wire representation. */
type CoreImageBudget = Pick<
  LlmImageRequestBudget,
  'representation' | 'maxBytes' | 'maxImages' | 'byteQuantum' | 'countQuantum'
>

/** The budget in the shape the core counter takes (representation + the rung). */
function coreBudget(budget: RequestImageBudget): CoreImageBudget {
  return { representation: 'base64', ...budget }
}

/**
 * Exact request-version bytes of one retained occurrence. The declared
 * normalized size IS what this adapter inlines (the body is built from
 * `attachments.readImage`, base64-encoded), so the accounting matches the wire
 * byte for byte, and the core helper expands it for `base64` on its own.
 */
const imageVersionBytes: ImageVersionBytes = (block) => block.attachment.bytes

/**
 * The accounting half of the image gate: project the surface's durable offload
 * marks and count what the byte budget still needs — WITHOUT throwing.
 *
 * The throw has to wait until the credential is known. A request that cannot
 * authenticate must not trigger a durable (irreversible) image offload before
 * the caller learns the key is missing; keeping the count pure lets
 * `streamAttempt()` run it before ANY I/O and report ONE error later, once the
 * real transport is known.
 */
function projectSurfaceBudget(
  options: GenerateOptions,
  policy: SurfaceImagePolicy,
  budget: RequestImageBudget,
): { options: GenerateOptions; budgetMissing: number } {
  const marked = policy.projectOffloadedImages(options.messages, (ref) => offloadedImageText(ref))
  const messages = marked === options.messages ? options.messages : [...marked]
  return {
    options: messages === options.messages ? options : { ...options, messages },
    budgetMissing: policy.requiredImageOffload(messages, coreBudget(budget), imageVersionBytes),
  }
}

/**
 * Request options under one budget rung: the surface's durable marks become
 * placeholder text, and an over-budget history FAILS with the count to offload
 * instead of being evicted here. Throws rather than returning, so no caller can
 * accidentally send a body this route already knows is too large.
 *
 * This is the one-shot form (budget + cache in a single error) used by the 413
 * downshift and the protocol fallback. `streamAttempt()`'s first pass uses
 * {@link projectSurfaceBudget} instead, because there the throw must wait for
 * the credential.
 *
 * The next rung is applied to the CURRENT projection, never to the raw history —
 * otherwise the 413 retry could reintroduce images the first rung had already
 * evicted.
 */
function withSurfaceOffload(
  options: GenerateOptions,
  policy: SurfaceImagePolicy,
  budget: RequestImageBudget,
  cacheOffloadModel?: string,
): GenerateOptions {
  const projected = projectSurfaceBudget(options, policy, budget)
  const cacheMissing = cacheOffloadModel === undefined ? 0 : seenImageOffloadCount(projected.options.messages, cacheOffloadModel)
  const missing = Math.max(projected.budgetMissing, cacheMissing)
  if (missing > 0) throw imageOffloadRequired(missing, cacheMissing > projected.budgetMissing ? 'cache' : 'budget')
  return projected.options
}

/**
 * Count retained images already followed by an answer from this same model.
 * The current tool result's image has not yet been seen by the model and must
 * stay on the wire. The engine can only offload durable user/tool input nodes;
 * assistant output and request-only input have no selectable surface event.
 */
function seenImageOffloadCount(messages: readonly RequestMessage[], model: string): number {
  let lastAnswer = -1
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    if (message.role === 'assistant'
      && message.source.kind === 'model'
      && message.source.provider === 'commandcode'
      && message.source.model === model) lastAnswer = index
  }
  if (lastAnswer < 0) return 0
  let count = 0
  for (let index = 0; index < lastAnswer; index++) {
    const message = messages[index]!
    if ((message.role !== 'user' && message.role !== 'tool') || message.id === undefined) continue
    for (const block of message.content) {
      if (block.type === 'image') count++
    }
  }
  return count
}

/**
 * One image's bytes for the wire: the attachment service's REQUEST VERSION.
 *
 * `readImage()` answers the stored original, which is what admission accepted —
 * not what a provider request should carry. `readImageRequest()` re-encodes to
 * the route target in `./image-request.ts` and caches the result under it, so
 * the same attachment costs one encode per target instead of one per occurrence,
 * and the base64 the wire expands is bounded (both the pixel budget and, more to
 * the point here, the encoded bytes).
 */
async function readRequestImage(
  attachments: AttachmentStore,
  ref: ImageAttachmentRef,
): Promise<RequestImageAttachment> {
  return attachments.readImageRequest(ref, requestImageTarget(ref))
}

type ReadRequestImage = ((ref: ImageAttachmentRef) => Promise<RequestImageAttachment>) & {
  prepare?: (refs: readonly ImageAttachmentRef[]) => Promise<void>
}

/** 同一次生成及其协议切换共享图片读取，最多同时准备四张，避免内存峰值失控。 */
function requestImages(attachments: AttachmentStore, signal: AbortSignal | undefined, timing: RequestTiming): ReadRequestImage {
  const cache = new Map<string, Promise<RequestImageAttachment>>()
  const read: ReadRequestImage = (ref) => {
    signal?.throwIfAborted()
    const key = JSON.stringify([ref.attachmentId, requestImageTarget(ref)])
    let pending = cache.get(key)
    if (!pending) {
      pending = readRequestImage(attachments, ref)
      cache.set(key, pending)
    }
    return pending
  }
  read.prepare = async (refs) => {
    if (refs.length === 0) return
    const finishImages = timing.phase('images')
    let cursor = 0
    try {
      const workers = Array.from({ length: Math.min(4, refs.length) }, async () => {
        while (cursor < refs.length) {
          signal?.throwIfAborted()
          await read(refs[cursor++]!)
        }
      })
      // 等所有已开始的读取结束再抛错，避免失败请求留下未处理拒绝或后台工作。
      const results = await Promise.allSettled(workers)
      const failure = results.find((result) => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
    } finally { finishImages() }
  }
  return read
}

/**
 * Price one request occurrence.
 *
 * Two cases cost no vision tokens at all, and both are priced as their
 * model-visible TEXT so the caller's estimator can charge that instead (which
 * is what stops the meter counting an evicted image as context): a model that
 * accepts text only (the harness projects those images to placeholder text
 * before the request), and an occurrence the session surface has already
 * offloaded (the same placeholder text rides in every later request). A retained
 * occurrence on this route contributes no text at all — the pixels are inlined —
 * so its price is the family's visual-token count and nothing else.
 */
function priceRequestImage(
  block: ImageBlock,
  model: string,
  imageCapable: boolean,
): LlmImageRequestPrice {
  const ref = block.attachment
  if (!imageCapable) return { visualTokens: 0, text: textOnlyImageText(ref) }
  if (block.offloaded === true) return { visualTokens: 0, text: offloadedImageText(ref) }
  const target = requestImageTarget(ref)
  return { visualTokens: commandCodeImageTokens(model, target.width, target.height), text: '' }
}

/**
 * Base64 payloads keyed by the cached request version itself.
 *
 * `readImageRequest()` returns one codec object per (attachment, encoder
 * target) and `requestImages()` reuses that same object for every occurrence in
 * one generation, but a history that carries an image also replays it in every
 * later message. Encoding per occurrence therefore re-base64s the same
 * multi-megabyte buffer once per replay — the single most expensive
 * per-occurrence step of an image request. Keying on the object makes an
 * occurrence a map hit, and the WeakMap ties the copy's lifetime to the
 * harness's own version cache rather than to this plugin.
 */
const encodedRequestImages = new WeakMap<RequestImageAttachment, { base64: string; dataUrl: string }>()
function encodedRequestImage(version: RequestImageAttachment): { base64: string; dataUrl: string } {
  let encoded = encodedRequestImages.get(version)
  if (encoded === undefined) {
    const base64 = Buffer.from(version.data).toString('base64')
    encoded = { base64, dataUrl: `data:${version.mediaType};base64,${base64}` }
    encodedRequestImages.set(version, encoded)
  }
  return encoded
}

/**
 * Convert one image reference to the final `/v1/generate` wire format.
 * The official CLI accepts a base64 source internally, then toWireMessages()
 * sends a data URL plus mimeType. Use the request version's media type because
 * readImageRequest() can transcode the stored image to JPEG or WebP.
 */
async function imageToCommandCode(
  ref: ImageAttachmentRef,
  readImage: ReadRequestImage,
): Promise<{ type: 'image'; image: string; mimeType: string }> {
  const version = await readImage(ref)
  return {
    type: 'image',
    image: encodedRequestImage(version).dataUrl,
    mimeType: version.mediaType,
  }
}

interface MessageCodec {
  encodeImage: (ref: ImageAttachmentRef, readImage: ReadRequestImage) => Promise<unknown>
  encodeUser: (parts: unknown[]) => unknown
  /**
   * `reasoningRequired` is true when the TARGET model insists on a reasoning
   * part for every earlier assistant message (see {@link isReasoningModel}).
   * The CLI and Chat Completions codecs then synthesize one for a payload turn
   * that recorded none; the Messages codec ignores it, because the endpoint
   * silently drops a `thinking` block that has no recorded signature, so
   * synthesizing one there would be lost work (measured 2026-12-08: HTTP 200,
   * block discarded at the gateway).
   */
  encodeAssistant: (
    message: Extract<RequestMessage, { role: 'assistant' }>,
    paired: ReadonlySet<string>,
    wireIds: ReadonlyMap<string, string>,
    reasoningRequired: boolean,
  ) => unknown | undefined
  encodeTool: (
    result: ToolResultView,
    media: ToolResultMedia,
    wireId: string,
    toolName: string,
    readImage: ReadRequestImage | undefined,
  ) => unknown | Promise<unknown>
  /**
   * True when the transport can carry images inside a tool result, so
   * `convertMessages` must not split them into a following user message.
   * Only the Messages surface can: its `tool_result.content` accepts image
   * blocks, while the CLI's `tool-result.output` is text-only and Chat
   * Completions forbids non-text `role: 'tool'` content (issue #30).
   */
  carriesToolResultMedia: boolean
}

/**
 * The replay metadata recorded for the reasoning block at `position`, or
 * undefined when the block cannot be replayed as a thinking block.
 *
 * The signature is the part that must survive the round trip: the endpoint
 * silently discards a replayed `thinking` block without one. The envelope is
 * adapter-private, so every field is validated before it is trusted — a
 * mismatched protocol, a block count that does not line up with the message
 * content, or an entry that is not a signed reasoning block all mean "no
 * metadata", and the caller omits the reasoning instead of attaching a
 * signature to the wrong block. This mirrors the validation
 * `@deepseek-ai/dsh-llm-deepseek` applies to its own envelope.
 *
 * `redacted` marks an Anthropic `redacted_thinking` passthrough: its
 * `signature` is the gateway's opaque encrypted payload, and the wire branch
 * that sends it back is `redacted_thinking`, not `thinking`.
 */
function messagesReasoningAt(
  message: Extract<RequestMessage, { role: 'assistant' }>,
  position: number,
): { signature: string; redacted: boolean } | undefined {
  const replay = message.source?.replayState
  if (!isRecord(replay)) return undefined
  const response = isRecord(replay.response) ? replay.response : undefined
  if (response?.protocol !== 'messages') return undefined
  if (!Array.isArray(replay.blocks)) return undefined
  // DSH drops the whole envelope when the lengths disagree, so a mismatch here
  // means the metadata belongs to a different block layout.
  if (replay.blocks.length !== message.content.length) return undefined
  const entry = replay.blocks[position]
  if (!isRecord(entry) || entry.type !== 'reasoning') return undefined
  const signature = stringValue(entry.signature)
  if (signature === undefined || signature === '') return undefined
  return { signature, redacted: entry.redacted === true }
}

/**
 * Whether the routed model reads a reasoning part back from history.
 *
 * Selectable efforts (`KNOWN_EFFORTS`) and automatic thinking
 * (`KNOWN_THINKING_MODELS`) both mean the gateway rebuilds the model's request
 * from the replayed parts. An id in neither map answers false: the placeholder
 * below is a compatibility shim, and sending it to a model whose contract we do
 * not know would be guessing.
 */
function isReasoningModel(modelId: string | undefined, liveLevels?: readonly string[] | null): boolean {
  if (modelId === undefined || modelId === '') return false
  // A gateway-served answer replaces the effort snapshot wholesale: levels
  // mean it reasons on request, and an explicit `null`/empty list means it
  // publishes no selectable effort — consulting `KNOWN_EFFORTS` again would
  // resurrect snapshot levels the gateway no longer serves, disagreeing with
  // `resolveModel()` and `effortOnWire()`. Automatic thinking is a separate
  // fact, so `KNOWN_THINKING_MODELS` still applies either way.
  if (liveLevels !== undefined) {
    return (liveLevels !== null && liveLevels.length > 0) || KNOWN_THINKING_MODELS.has(modelId)
  }
  if (KNOWN_THINKING_MODELS.has(modelId)) return true
  const efforts = KNOWN_EFFORTS[modelId]
  return Array.isArray(efforts) && efforts.length > 0
}

/**
 * The reasoning text replayed for an earlier assistant turn that carries a
 * payload (text or a tool call) but recorded no reasoning — issue #144.
 *
 * A thinking model refuses the WHOLE request when any earlier assistant
 * message arrives without one (`Missing required parameter:
 * 'messages[N].reasoning_content'`). A turn produced before a mid-session
 * model switch — or by a non-reasoning model — can never be re-derived, so
 * without this the conversation was fatal and only a new session recovered.
 *
 * This is a COMPATIBILITY SHIM, not upstream parity: the official CLI's
 * `toWireMessages` (command-code@1.95.0) also emits a reasoning part only for
 * a `thinking` block and synthesizes nothing, so an upstream session hits the
 * same 400 (rashidrazak/opencode-cmd-provider#334). It is gated on
 * {@link isReasoningModel} so a non-reasoning model never receives a field its
 * contract does not mention, and it is never used on the Messages transport,
 * where an unsigned `thinking` block is silently dropped by the endpoint
 * rather than replayed.
 */
const MISSING_REASONING_PLACEHOLDER = '(no reasoning recorded for this earlier turn)'

/**
 * The common pairing and image-carrier ordering for both transports. Each
 * codec owns its wire shape: CLI content blocks and Chat Completions
 * reasoning/tool calls differ beyond the image envelope.
 *
 * `reasoningRequired` is the per-request half of the #144 shim: true when the
 * TARGET model needs a reasoning part on every earlier assistant message the
 * gateway reads back, in which case the codecs that can satisfy it synthesize
 * one. See {@link MISSING_REASONING_PLACEHOLDER}.
 */
async function convertMessages(
  messages: readonly RequestMessage[],
  readImage: ReadRequestImage | undefined,
  codec: MessageCodec,
  reasoningRequired: boolean,
): Promise<unknown[]> {
  const out: unknown[] = []
  const { ids: paired, names: toolNames } = pairedToolCalls(messages)
  if (readImage?.prepare) {
    const refs: ImageAttachmentRef[] = []
    // 只预读投影后实际发送的图片；孤立工具结果和已卸载图片不触碰附件服务。
    for (const message of messages) {
      const result = toolResultOf(message)
      if (message.role === 'user' && !result) {
        for (const block of message.content) if (block.type === 'image') refs.push(block.attachment)
      } else if (result && paired.has(result.toolCallId)) refs.push(...toolResultMedia(result).images)
    }
    await readImage.prepare(refs)
  }
  const wireIds = wireToolCallIds(paired)
  // Consecutive tool results must precede user image carriers, including when
  // an assistant turn has several parallel calls.
  const pendingImages: unknown[] = []
  const flushPendingImages = () => {
    for (const message of pendingImages) out.push(message)
    pendingImages.length = 0
  }
  const encodeImage = (ref: ImageAttachmentRef): Promise<unknown> => {
    if (!readImage) {
      throw new LlmError('Image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
    }
    return codec.encodeImage(ref, readImage)
  }

  for (const message of messages) {
    if (message.role === 'system') continue // folded into params.system by the caller

    const result = toolResultOf(message)
    if (message.role === 'user' && !result) {
      flushPendingImages()
      const parts: unknown[] = []
      for (const block of message.content) {
        if (block.type === 'text') parts.push({ type: 'text', text: block.text })
        if (block.type === 'image') parts.push(await encodeImage(block.attachment))
      }
      if (parts.length > 0) out.push(codec.encodeUser(parts))
      continue
    }

    if (message.role === 'assistant') {
      flushPendingImages()
      const assistant = codec.encodeAssistant(message, paired, wireIds, reasoningRequired)
      if (assistant !== undefined) out.push(assistant)
      continue
    }

    if (!result || !paired.has(result.toolCallId)) continue
    const media = toolResultMedia(result)
    const wireId = wireIds.get(result.toolCallId) ?? result.toolCallId
    out.push(await codec.encodeTool(result, media, wireId, toolNames.get(result.toolCallId) || 'unknown', readImage))
    if (!codec.carriesToolResultMedia && media.images.length > 0) {
      const carried: unknown[] = [{ type: 'text', text: toolResultImageNote(media, wireId) }]
      for (const attachment of media.images) carried.push(await encodeImage(attachment))
      pendingImages.push(codec.encodeUser(carried))
    }
  }
  flushPendingImages()
  return out
}

const ccMessageCodec: MessageCodec = {
  carriesToolResultMedia: false,
  encodeImage: imageToCommandCode,
  encodeUser: (parts) => ({ role: 'user', content: parts }),
  encodeAssistant: (message, paired, wireIds, reasoningRequired) => {
    const parts: unknown[] = []
    let hasPayload = false
    let hasReasoning = false
    for (const block of message.content) {
      if (block.type === 'text') {
        parts.push({ type: 'text', text: block.text })
        hasPayload = true
      } else if (block.type === 'reasoning') {
        // An empty reasoning part can only buy a refusal, so it counts as
        // "no reasoning recorded" and the #144 shim below covers it.
        if (block.text !== '') {
          parts.push({ type: 'reasoning', text: block.text })
          hasReasoning = true
        }
      } else if (block.type === 'tool-call' && paired.has(block.id)) {
        parts.push({
          type: 'tool-call',
          toolCallId: wireIds.get(block.id) ?? block.id,
          toolName: block.name,
          input: recordOrEmpty(block.arguments),
        })
        hasPayload = true
      }
    }
    if (reasoningRequired && hasPayload && !hasReasoning) {
      parts.unshift({ type: 'reasoning', text: MISSING_REASONING_PLACEHOLDER })
    }
    return parts.length > 0 ? { role: 'assistant', content: parts } : undefined
  },
  encodeTool: (result, media, wireId, toolName) => ({
    role: 'tool',
    content: [{
      type: 'tool-result',
      toolCallId: wireId,
      toolName,
      output: result.isError
        ? { type: 'error-text', value: toolResultTextForWire(media) }
        : { type: 'text', value: toolResultTextForWire(media) },
    }],
  }),
}

async function messagesToCC(
  messages: readonly RequestMessage[],
  readImage?: ReadRequestImage,
  reasoningRequired = false,
): Promise<unknown[]> {
  return convertMessages(messages, readImage, ccMessageCodec, reasoningRequired)
}

/**
 * Convert one image reference to the OpenAI Chat Completions wire format:
 * `{ type: 'image_url', image_url: { url: 'data:...;base64,...' } }`.
 */
async function imageToOpenAI(
  ref: ImageAttachmentRef,
  readImage: ReadRequestImage,
): Promise<{ type: 'image_url'; image_url: { url: string } }> {
  const version = await readImage(ref)
  return {
    type: 'image_url',
    image_url: {
      url: encodedRequestImage(version).dataUrl,
    },
  }
}

/**
 * Convert harness messages to the OpenAI Chat Completions request shape.
 *
 * Unlike the Command Code CLI transport, this transport is the documented
 * Provider API surface. DeepSeek's thinking-mode contract requires historical
 * `reasoning_content` to be passed back whenever tools are in play, so this
 * converter intentionally DOES replay reasoning blocks as `reasoning_content`
 * on assistant messages. Only tool calls with a paired tool result are
 * replayed (same policy as the CLI path).
 *
 * A turn that recorded none is filled with {@link MISSING_REASONING_PLACEHOLDER}
 * when the target model needs the field (issue #144); without that, one turn
 * from a non-reasoning model made every later turn of the session fail.
 */
const openAiMessageCodec: MessageCodec = {
  carriesToolResultMedia: false,
  encodeImage: imageToOpenAI,
  encodeUser: (parts) => {
    const hasImage = parts.some((part) => (part as { type?: string }).type === 'image_url')
    return !hasImage && parts.length === 1
      ? { role: 'user', content: (parts[0] as { text: string }).text }
      : { role: 'user', content: parts }
  },
  encodeAssistant: (message, paired, wireIds, reasoningRequired) => {
    const text = message.content
      .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('')
    const reasoning = message.content
      .filter((block): block is Extract<ContentBlock, { type: 'reasoning' }> => block.type === 'reasoning')
      .map((block) => block.text)
      .join('')
    const toolCalls = message.content
      .filter((block): block is Extract<ContentBlock, { type: 'tool-call' }> => block.type === 'tool-call' && paired.has(block.id))
      .map((block) => ({
        id: wireIds.get(block.id) ?? block.id,
        type: 'function' as const,
        function: { name: block.name, arguments: block.arguments },
      }))
    if (text === '' && reasoning === '' && toolCalls.length === 0) return undefined
    // `content: null` is only legal BESIDE `tool_calls`. A turn that produced
    // reasoning and nothing else — a thinking-only stop, or an empty answer —
    // has no tool calls to justify the null, and the endpoint refuses the whole
    // request with `Invalid assistant message: content or tool_calls must be
    // set` (issue #122). The refusal arrives as a bare 400 with no field name,
    // so it surfaced as the generic "服务端拒绝了本次请求" diagnostic even though
    // the model, plan and settings were all fine.
    //
    // Measured 2026-11-11 on `/provider/v1/chat/completions` with
    // `deepseek/deepseek-v4.1-flash`, one minimal request per shape:
    // `content: null` + `reasoning_content` → 400; `content: ''` + the same
    // `reasoning_content` → 200; the `content` key absent → 400. So the empty
    // STRING is the accepted spelling and is what a textless, tool-less turn
    // must send. `tool_calls` keeps the null (also measured 200), because that
    // is the shape the OpenAI schema documents for a call turn.
    //
    // Only this transport is affected: `/v1/generate` carries reasoning as a
    // content PART with no null/empty distinction (measured 200 for the same
    // history), which is why the same session works on the CLI path.
    const assistant: Record<string, unknown> = {
      role: 'assistant',
      content: text !== '' ? text : (toolCalls.length > 0 ? null : ''),
    }
    // #144: a thinking model wants the field on EVERY earlier assistant
    // message, and this one has a payload but recorded none. The early return
    // above leaves only shapes that carry text and/or tool calls.
    if (reasoning !== '') assistant.reasoning_content = reasoning
    else if (reasoningRequired) assistant.reasoning_content = MISSING_REASONING_PLACEHOLDER
    if (toolCalls.length > 0) assistant.tool_calls = toolCalls
    return assistant
  },
  encodeTool: (_result, media, wireId) => ({
    role: 'tool',
    tool_call_id: wireId,
    content: toolResultTextForWire(media),
  }),
}

async function messagesToOpenAI(
  messages: readonly RequestMessage[],
  readImage?: ReadRequestImage,
  reasoningRequired = false,
): Promise<unknown[]> {
  return convertMessages(messages, readImage, openAiMessageCodec, reasoningRequired)
}

// ---------------------------------------------------------------------------
// Anthropic Messages transport (`/provider/v1/messages`)
// ---------------------------------------------------------------------------

/**
 * Convert one image reference to the Messages wire shape. Unlike the other two
 * transports this one keeps the native media type rather than a data URL, and
 * it may be used INSIDE a tool result — `tool_result.content` accepts image
 * blocks, which is why this codec sets `carriesToolResultMedia`.
 */
async function imageToMessages(
  ref: ImageAttachmentRef,
  readImage: ReadRequestImage,
): Promise<{ type: 'image'; source: { type: 'base64'; media_type: string; data: string } }> {
  const version = await readImage(ref)
  return {
    type: 'image',
    source: { type: 'base64', media_type: version.mediaType, data: encodedRequestImage(version).base64 },
  }
}

/** A tool call's `arguments` is a raw JSON string in the harness, an object here. */
function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Convert harness messages to the Anthropic Messages request shape.
 *
 * Differences from the other two transports, all measured against the live
 * endpoint on 2026-09-29 and re-measured on 2026-12-08:
 *
 * - Content is always a block array; there is no string shorthand, so a
 *   single-text user turn is still `{ role: 'user', content: [{type:'text'…}] }`.
 * - Tool results live in a `user` turn as `tool_result` blocks (not a
 *   `role: 'tool'` message) and may carry images natively, so no image is
 *   split into a separate user message here.
 * - A replayed `thinking` block without its `signature` is SILENTLY DROPPED
 *   by the endpoint, not rejected. The 2026-09-29 measurement recorded
 *   `thinking.signature: Field required` here, but a re-run on 2026-12-08
 *   returned HTTP 200 for both spellings: sending `{type:'thinking',
 *   thinking, no signature}` and omitting the block entirely. A marker placed
 *   only inside an unsigned block never reaches the model — it could not
 *   repeat a codeword it had "seen" there, while the identical marker in a
 *   `text` block was repeated back — so the block is discarded at the
 *   gateway. Those lost signatures are the whole cost of this transport:
 *   nothing in history is replayed, and the model loses that context with no
 *   error to observe (issue #145). The provider therefore never sends an
 *   unsigned `thinking` block, and never converts one to `text` either: a
 *   signed block is replayed as `thinking`, and everything without a usable
 *   signature is left out of the request — the omission rule documented on
 *   `encodeAssistant` below. An empty thinking text with a blank signature is
 *   likewise accepted (200, same run).
 * - The conversation must end with a user turn; the endpoint refuses an
 *   assistant prefill (`This model does not support assistant message
 *   prefill`), which `convertMessages` already guarantees for a tool loop.
 */
const messagesMessageCodec: MessageCodec = {
  carriesToolResultMedia: true,
  encodeImage: imageToMessages,
  encodeUser: (parts) => ({ role: 'user', content: parts }),
  encodeAssistant: (message, paired, wireIds) => {
    const parts: unknown[] = []
    // Iterate with the content index rather than a separate counter: an
    // unpaired tool call does not advance a counter, so a later reasoning
    // block would read the wrong replay entry and lose its signature.
    for (const [position, block] of message.content.entries()) {
      if (block.type === 'text') {
        parts.push({ type: 'text', text: block.text })
        continue
      }
      if (block.type === 'reasoning') {
        // Only a block that goes back byte-identical to what the gateway sent
        // is replayed: a signed one as `thinking`, a redacted one with its
        // payload as `redacted_thinking`. Everything else is left out of the
        // request rather than sent as `text`:
        // - Unsigned reasoning: the endpoint silently discards an unsigned
        //   `thinking` block (issue #145), so replaying one would lose the
        //   reasoning with no error to observe, and sending it as assistant
        //   prose would present the model's scratchpad as something it said.
        //   The signature fixes above are what keep this path rare.
        // - A `redacted_thinking` entry with no payload: the opaque payload is
        //   the content, so there is nothing to preserve, and its stored text
        //   is the `[Reasoning redacted]` display marker, which must never
        //   become assistant prose.
        const reasoning = messagesReasoningAt(message, position)
        if (reasoning?.redacted === true) {
          // Anthropic's opaque encrypted payload is not thinking text: it goes
          // back as `redacted_thinking`, carrying the payload verbatim.
          parts.push({ type: 'redacted_thinking', data: reasoning.signature })
        } else if (reasoning !== undefined) {
          // A signed block's text must stay byte-identical to what the gateway
          // signed, so it is never normalized here.
          parts.push({ type: 'thinking', thinking: block.text, signature: reasoning.signature })
        }
        continue
      }
      if (block.type === 'tool-call' && paired.has(block.id)) {
        parts.push({
          type: 'tool_use',
          id: wireIds.get(block.id) ?? block.id,
          name: block.name,
          input: parseToolArguments(block.arguments),
        })
      }
    }
    return parts.length > 0 ? { role: 'assistant', content: parts } : undefined
  },
  encodeTool: async (result, media, wireId, _toolName, readImage) => {
    const content: unknown[] = []
    // Only this transport can carry the bytes here, so the resolver must exist
    // whenever the session holds a tool-result image; `convertMessages` has
    // already refused a request that carries one without it.
    if (readImage) {
      for (const attachment of media.images) content.push(await imageToMessages(attachment, readImage))
    }
    content.push({ type: 'text', text: toolResultTextForWire(media) })
    const toolResult: Record<string, unknown> = { type: 'tool_result', tool_use_id: wireId, content }
    if (result.isError) toolResult.is_error = true
    return { role: 'user', content: [toolResult] }
  },
}

async function messagesToMessages(
  messages: readonly RequestMessage[],
  readImage?: ReadRequestImage,
): Promise<unknown[]> {
  // The Messages transport must never carry a synthesized `thinking` block. It
  // has no recorded signature, and the endpoint silently drops an unsigned one
  // (HTTP 200, block discarded — re-measured 2026-12-08; #144 assumed a 400).
  return convertMessages(messages, readImage, messagesMessageCodec, false)
}

/** Connection facts resolved fresh per request by the plugin entry. */
export interface CommandCodeConnectionOptions {
  /** API base; the CLI generate route and Provider API live under it (`/v1/generate`, `/provider/v1/chat/completions`, `/provider/v1/models`). */
  apiBase: string
  /** Working directory reported to the API (project slug, config block). */
  workingDir: string
  /** Model catalog cache path. */
  modelsCachePath: string
  /**
   * Milliseconds to wait for generate response headers / first byte (default
   * 300s, the official CLI's own budget — see
   * {@link DEFAULT_REQUEST_TIMEOUT_MS}).
   * Must not bound the subsequent body stream — long generations are gated by
   * {@link streamIdleTimeoutMs} and the caller AbortSignal instead.
   */
  requestTimeoutMs: number
  /** Milliseconds a stream may stall before it is treated as a dead connection (default 300s). */
  streamIdleTimeoutMs: number
  /**
   * Opt-in CLI cache mitigation: after this same model has answered with an
   * image in its history, ask dsh's durable image-offload surface to replace
   * that image before the next replay. This protects the growing text prefix
   * when Command Code's multimodal cache retreats to the first image, but the
   * model cannot inspect the old pixels again without a fresh tool/user image.
   */
  offloadSeenImagesForCache?: boolean
  /**
   * Effort level session-title auxiliary calls ask for (default `off`; issue
   * #88). `low` exists because the Messages wire has no `off`, and `inherit`
   * hands the decision back to the caller. The level is still subject to
   * {@link effortOnWire}, so a policy the route cannot express degrades to
   * "omit the field" rather than to an invalid body.
   */
  titleEffort?: SessionTitleEffort
  /**
   * Whether the picker hides models above the account's subscription tier
   * (default true). The filter fails open: unknown plan, billing-endpoint
   * failure, a positive on-demand credit balance, or an unmapped model all
   * keep the full catalog visible. Set false to always list every model.
   */
  filterModelsByPlan?: boolean
  /**
   * Visible-model allowlist: catalog model ids shown in pickers. Empty or
   * unset means "show everything"; applies after the subscription-tier filter.
   * The settings page persists it; the catalog endpoint serves the full
   * catalog regardless so the page can always offer every model.
   */
  visibleModels?: string[] | undefined
  /**
   * Per-model visibility overrides, keyed by catalog id. Written by the
   * terminal settings page, whose checkbox list gives every model its own
   * boolean field: a field writes one value at one path, so membership in
   * {@link visibleModels} cannot be expressed from there, while a flag can.
   * An id present here decides that model on its own (true = listed, false =
   * hidden); an id absent here follows {@link visibleModels} exactly as it did
   * before, so composition configs and the web page are unaffected.
   */
  modelVisibility?: Readonly<Record<string, boolean>> | undefined
  /**
   * 自定义模型名称（issue #121）：按目录模型 id 覆盖 `LlmModelInfo.name`。
   * 只影响模型选择器里的显示文本，不改 id、请求体里的 `model`、计价或峰谷；
   * 未设置时沿用 `${catalogName} (CC)`。排序仍按目录原名，与此表无关。
   */
  modelNames?: Readonly<Record<string, string>> | undefined
  /**
   * 自定义上下文长度（全局值，issue #86）：对没有 {@link contextWindowOverrides}
   * 条目的目录模型，宣告给宿主的上下文窗口改用此值而非目录的
   * `context_length`；选择器标注、`defaultMaxTokens` 预算同样跟随。
   * 留空表示完全跟随目录。
   */
  contextWindow?: number | undefined
  /**
   * 按模型的自定义上下文长度，键为目录模型 id；优先于 {@link contextWindow}。
   * 非法条目在 `resolveAdapterOptions` 已被清洗，这里只读已判定的值。
   */
  contextWindowOverrides?: Readonly<Record<string, number>> | undefined
  /**
   * 输出预算上限（issue #74）。未设置＝沿用既有推导（模型公布/学习上限、
   * 网关总上限）。正整数＝用户上限，与推导值取较小者，永远不会超过网关总上限。
   * `0`＝不发送 `max_tokens`，把单轮输出规模交回平台——仅 CLI 与 OpenAI 传输
   * 支持；Messages 端点必填该字段，因此那条链路仍按推导值发送（见
   * `omitOutputTokens()`）。
   */
  maxOutputTokens?: number | undefined
  /**
   * Optional protocol hint. `'auto'` (default) uses billing/cache plus
   * Provider API fallback; `'cli'` forces `/v1/generate`; `'openai'`
   * prefers `/provider/v1/chat/completions` but still falls back to the CLI
   * transport on `upgrade_required` (Go-plan keys have no Provider API
   * access — failing outright would strand them). This is a
   * connection-level test/operator seam and is intentionally not part of
   * the plugin's user settings schema.
   */
  protocol?: 'auto' | CommandCodeProtocol
  /**
   * Whether requests enforce zero data retention by sending the
   * `x-cmd-zdr: 1` header (the same opt-in the official CLI exposes as
   * `CMD_ZDR=1`). Default false. Every chat request carries the header when
   * enabled. The provider refuses a model without a ZDR-capable upstream with
   * 422 `cmd_zdr_no_providers`; never retry that request without the header.
   */
  zdr?: boolean
  /**
   * 按目录模型 id 的 ZDR 例外（issue #155）：`false` 让该模型在全局
   * {@link zdr} 开启时不发 `x-cmd-zdr: 1`。`true` 或缺省沿用全局选择，且
   * `zdr: false` 时整张表无效——ZDR 的开启只由全局开关决定。未设置＝每个
   * 模型都与之前一样跟随 {@link zdr}。
   */
  zdrOverrides?: Readonly<Record<string, boolean>> | undefined
}

/**
 * Resolve the durable attachment service, or undefined when the host does not
 * provide one. Called lazily only when a request actually carries images, so a
 * text-only request never depends on the attachment seam.
 */
export type ResolveAttachments = () => AttachmentStore | undefined

/**
 * What the rotation hook knows about the request it is rotating within.
 *
 * Not exported: the only consumer is the `rotateApiKey` shape below, so the
 * name never reaches the published `.d.ts` and the package's `exports` map
 * leaves no deep-import path to it.
 */
interface AccountRotationContext {
  /** Every API key this request has already used, just-rejected key included. */
  tried: readonly string[]
  /** The provider's own reset time for a `rate-limit` rejection, in millis. */
  resetAtMs?: number
}

/** Everything the adapter needs beyond the request itself. */
export interface CommandCodeAdapterDeps<C extends CommandCodeConnectionOptions = CommandCodeConnectionOptions> {
  /** 可选的数值耗时接收器；不接收提示词、凭据或错误正文。 */
  onRequestTiming?: RequestTimingSink
  /** Resolve the current connection facts (fresh per request, settings-aware). */
  options: () => C
  /**
   * Resolve a usable API key for the given connection facts and the request's
   * model id, or throw `MISSING_CREDENTIAL`. The model is optional: hosts
   * without model-aware routing ignore it.
   */
  resolveApiKey: (connection: C, model?: string) => Promise<string>
  /**
   * Multi-account rotation hook: the request sent with `rejectedKey` was
   * refused before any response body streamed, for an account-scoped reason
   * (see {@link AccountRotationReason}). The host marks that key when the
   * reason warrants it and returns the next account's key to retry with, or
   * `undefined` to surface the failure. Only pre-stream rejections rotate — a
   * mid-stream failure never replays a partially consumed generation against
   * another account.
   *
   * `rotation.tried` lists every key this request has already used (the
   * just-rejected one included). The host must not offer one of them again:
   * with several accounts a rejection that does not mark the key (a plan or
   * balance rejection is model-specific, not account-fatal) would otherwise
   * re-offer the same account on every attempt and the pool could never reach
   * the accounts behind it. `rotation.resetAtMs` carries the provider's own
   * reset time when the rejection body published one, so the host can hold the
   * key out until then instead of waiting for a billing probe to learn the
   * same fact.
   */
  rotateApiKey?: (
    rejectedKey: string,
    rejection: AccountRotationReason,
    connection: C,
    model?: string,
    rotation?: AccountRotationContext,
  ) => Promise<string | undefined>
  /**
   * Every API key the host can serve from, in rotation order and deduplicated
   * — the multi-account pool's own list. The picker's plan filter asks all of
   * them, because the pool (not any single account) is what serves a request;
   * a host without a pool omits this seam and the filter falls back to the key
   * that would serve the current request.
   */
  resolveAccountKeys?: (connection: C) => Promise<readonly string[]>
  /** HTTP transport override (tests); defaults to the global `fetch`. */
  fetchImpl?: typeof fetch
  /** Resolve the optional durable attachment service for image input (tests); defaults to none. */
  resolveAttachments?: ResolveAttachments
  /**
   * Request-image policy override (tests); defaults to the engine's own
   * `projectOffloadedImages`/`requiredImageOffload`. Injecting a stub is how a
   * test observes the budget rungs a 413 walks.
   */
  imageOffload?: SurfaceImagePolicy
}

/** Account identity from `/alpha/whoami`; reached only through `CommandCodeUsageReport`. */
interface CommandCodeAccount {
  id: string
  name: string
  userName: string
}

/** Usage summary from `/alpha/usage/summary`; reached only through `CommandCodeUsageReport`. */
interface CommandCodeUsage {
  totalCount: number
  totalCost: number
  successRate: number
  completedCount: number
  failedCount: number
  totalTokensIn: number
  totalTokensOut: number
  totalCredits: number
  periodBasis: string
  /** 官方汇总返回的统计起点；缺失时不把查询参数当作已确认的统计范围。 */
  periodStart?: number
}

/** Credit/limit state from `/alpha/billing/credits`. */
export interface CommandCodeCredits {
  monthlyCredits: number
  purchasedCredits: number
  freeCredits: number
  /**
   * Whether the endpoint actually published a monthly balance. The scalar
   * above defaults to 0 for shape stability, which is a LIE about an omitted
   * field — and a false "0 left, fully consumed" on the dashboard. Consumers
   * that render the figure must check this first: an explicit `false` means
   * "not reported", not "nothing left".
   *
   * Optional on purpose. `undefined` means the flag itself was never recorded —
   * an older Host half, or a frame from before this field existed — and is read
   * as "assume reported", which is the behavior that shipped. Only an explicit
   * `false` from a Host that knows the balance was omitted suppresses the
   * figure, so a cross-version pair does not lose a real balance.
   */
  monthlyReported?: boolean
  purchasedReported?: boolean
  freeReported?: boolean
  /**
   * Five-hour rolling window limits, absent when the endpoint reported no such
   * window. Absence is NOT "a window with no cap": a reported window with
   * `cap === 0` is uncapped spend, while an absent one was never reported at
   * all, and only the un-reported case must keep a figure off the dashboard.
   */
  fiveHour?: { used: number; cap: number; exceeded: boolean; resetAt: number }
  /** Weekly window limits; absent under the same rule as {@link fiveHour}. */
  weekly?: { used: number; cap: number; exceeded: boolean; resetAt: number }
}

/** Subscription plan state from `/alpha/billing/subscriptions`; reached only through `CommandCodeUsageReport`. */
interface CommandCodePlan {
  /** Raw subscription plan id (e.g. `individual-pro`); empty when unreported. */
  planId: string
  /** Display name (e.g. `Pro`); falls back to the raw id for unknown plans. */
  name: string
  /** Raw subscription status (`active`, `trialing`, `past_due`, …); empty when unreported. */
  status: string
  /** The plan's monthly credit total per {@link KNOWN_SUBSCRIPTION_PLANS}; null for unknown plans. */
  monthlyCredits: number | null
  /** Billing period end in millis; 0 when the endpoint did not report one. */
  currentPeriodEnd: number
  /** 官方订阅账期起点，毫秒；旧宿主或未报告该字段时缺省。 */
  currentPeriodStart?: number
}

/**
 * Why every account endpoint failed at once (the report then carries no data
 * at all, so the degraded per-endpoint view would hide the root cause behind
 * a generic "partial data" note). Undefined for partial failures.
 */
export type UsageBlockReason = 'invalid-key' | 'service-unavailable' | 'invalid-response' | 'network'

/** Account endpoints fetched by one `getUsage()` run (see the classification there). */
const USAGE_ENDPOINT_COUNT = 5

/** Everything the usage endpoints report, fetched together. */
export interface CommandCodeUsageReport {
  account?: CommandCodeAccount
  usage?: CommandCodeUsage
  /** Official today-so-far summary (`[local 00:00, now)`); omitted when unconfirmed. */
  todayUsage?: CommandCodeUsage
  credits?: CommandCodeCredits
  plan?: CommandCodePlan
  /** Endpoint failures degrade the report instead of failing it. */
  failures: string[]
  /**
   * The single reason every endpoint failed, when they all did: `invalid-key`
   * (every call rejected with 401 — the stored key is wrong or expired),
   * `service-unavailable` (every call answered 5xx), `invalid-response`
   * (every call answered but its body was not usable JSON), or `network`
   * (no HTTP response at all). Undefined when any endpoint succeeded.
   */
  blocked?: UsageBlockReason
}

/**
 * Parse one usage/summary payload into the report's usage section.
 * Returns undefined when the endpoint answered nothing usable.
 */
function parseUsageTotals(usage: Record<string, unknown> | undefined): CommandCodeUsage | undefined {
  // Note: `getUsage` always answers `usage` (200 with `{}` parses to zeros)
  // — undefined here means the endpoint failed or answered non-JSON, which
  // the caller already booked into `failures`.
  if (usage === undefined) return undefined
  const result: CommandCodeUsage = {
    totalCount: numberValue(usage.totalCount) ?? 0,
    totalCost: numberValue(usage.totalCost) ?? 0,
    successRate: numberValue(usage.successRate) ?? 0,
    completedCount: numberValue(usage.completedCount) ?? 0,
    failedCount: numberValue(usage.failedCount) ?? 0,
    totalTokensIn: numberValue(usage.totalTokensIn) ?? 0,
    totalTokensOut: numberValue(usage.totalTokensOut) ?? 0,
    totalCredits: numberValue(usage.totalCredits) ?? 0,
    // 未上报统计口径不能默认写成账期，客户端必须明确显示周期未确认。
    periodBasis: stringValue(usage.periodBasis) ?? 'unreported',
  }
  const start = periodTimestampValue(usage.periodStart)
  if (start > 0 && Number.isFinite(new Date(start).getTime())) result.periodStart = start
  return result
}

/**
 * Parse one window block into a window limit, or undefined when the endpoint
 * reported no such window.
 *
 * Returning undefined (rather than a zeroed window) is load-bearing: the panel
 * must not draw a quota row for a window the account never reported, and a
 * zeroed window is indistinguishable from a genuinely uncapped one.
 */
function parseWindowLimit(value: unknown): CommandCodeCredits['fiveHour'] {
  const block = isRecord(value) ? value : undefined
  if (block === undefined) return undefined
  return {
    used: numberValue(block.used) ?? 0,
    cap: numberValue(block.cap) ?? 0,
    exceeded: block.exceeded === true,
    resetAt: numberValue(block.resetAt) ?? 0,
  }
}

/**
 * 把已解析的用量窗口归结为账号池能用的结论：任一窗口超限即 `exceeded`，
 * `resetAt` 取超限窗口里最晚的重置时刻（真正卡住账号的那个）。
 *
 * 职责：`probeWindowLimits()`（池的探测）与用量报告（设置页卡片、`/commandcode`）
 * 读的是同一个 `/alpha/billing/credits`，两条路径必须得出同一结论，否则卡片显示
 * 「每周 100%」而池仍把它当可用（issue #105）。
 *
 * 一个窗口都没报告时返回 undefined：无从判断，调用方保持原标记不动。
 */
export function windowVerdict(
  windows: readonly (CommandCodeCredits['fiveHour'])[],
  now: number = Date.now(),
): { exceeded: boolean; resetAt: number } | undefined {
  let reported = false
  let exceeded = false
  let resetAt = 0
  for (const window of windows) {
    if (window === undefined) continue
    reported = true
    if (!window.exceeded) continue
    exceeded = true
    // Same untrusted-magnitude rule as the rejection body's reset: a value
    // beyond the horizon is not a reset this route can act on, and pinning
    // a cooldown to it would keep the account out of rotation for the life
    // of the process (nothing probes a `cooldown`). Dropping it leaves the
    // mark `unknown`, which the next probe pass re-checks.
    if (window.resetAt > 0 && window.resetAt - now <= MAX_TRUSTED_RESET_MS) {
      resetAt = Math.max(resetAt, window.resetAt)
    }
  }
  // No window in the payload at all: nothing can be concluded, so the
  // caller keeps the mark (fail-safe, exactly like a failed probe).
  if (!reported) return undefined
  return { exceeded, resetAt: exceeded ? resetAt : 0 }
}

/**
 * Parse one billing/credits payload into the report's credits section.
 * Returns undefined when the endpoint answered nothing usable.
 */
function parseCreditLimits(credits: Record<string, unknown> | undefined): CommandCodeCredits | undefined {
  if (credits === undefined) return undefined
  const creditsData = isRecord(credits.credits) ? credits.credits : undefined
  const windowLimits = isRecord(credits.windowLimits) ? credits.windowLimits : undefined
  const fiveHour = windowLimits !== undefined && isRecord(windowLimits.fiveHour) ? windowLimits.fiveHour : undefined
  const weekly = windowLimits !== undefined && isRecord(windowLimits.weekly) ? windowLimits.weekly : undefined
  if (creditsData === undefined && fiveHour === undefined && weekly === undefined) return undefined
  const parsed: CommandCodeCredits = {
    monthlyCredits: numberValue(creditsData?.monthlyCredits) ?? 0,
    purchasedCredits: numberValue(creditsData?.purchasedCredits) ?? 0,
    freeCredits: numberValue(creditsData?.freeCredits) ?? 0,
    // Recorded separately from the scalar: the panel must not report an
    // omitted balance as a consumed one.
    monthlyReported: numberValue(creditsData?.monthlyCredits) !== undefined,
    purchasedReported: numberValue(creditsData?.purchasedCredits) !== undefined,
    freeReported: numberValue(creditsData?.freeCredits) !== undefined,
  }
  // Optional members are only present when reported, never present-but-undefined
  // (`exactOptionalPropertyTypes`), so an absent window cannot be mistaken for a
  // parsed one with zeroed numbers.
  const fiveHourLimit = parseWindowLimit(fiveHour)
  const weeklyLimit = parseWindowLimit(weekly)
  if (fiveHourLimit !== undefined) parsed.fiveHour = fiveHourLimit
  if (weeklyLimit !== undefined) parsed.weekly = weeklyLimit
  return parsed
}

/**
 * Read the account identity and organization scope from whoami. Every billing
 * and usage request must use this same organization, so getUsage reads it first.
 */
function parseAccountIdentity(whoami: Record<string, unknown> | undefined): {
  account: CommandCodeAccount | undefined
  orgId: string | undefined
} {
  const whoamiData = whoami !== undefined && isRecord(whoami.user) ? whoami.user : undefined
  const orgData = whoami !== undefined && isRecord(whoami.org) ? whoami.org : undefined
  return {
    account: whoamiData === undefined ? undefined : {
      id: stringValue(whoamiData.id) ?? '',
      name: stringValue(whoamiData.name) ?? '',
      userName: stringValue(whoamiData.userName) ?? '',
    },
    orgId: orgData === undefined ? undefined : stringValue(orgData.id),
  }
}

/**
 * Classify a TOTAL failure: when every endpoint failed with one class of
 * error, name the root cause instead of letting the degraded per-endpoint
 * view hide it behind a generic "partial data" note.
 */
type UsageEndpointFailure =
  | { kind: 'http'; status: number }
  | { kind: 'invalid-response'; status: number }
  | { kind: 'transport' }

/** 仅在宿主内部区分阶段；报告继续通过既有 failures 文本传递，避免更改严格远端协议。 */
type JsonResponseFailure =
  | { stage: 'read'; identifiers: readonly string[]; timedOut: boolean }
  | { stage: 'parse' }
  | { stage: 'shape'; shape: string }

const JSON_READ_ERROR_NAMES = new Set(['Error', 'TypeError', 'SyntaxError', 'AbortError', 'TimeoutError'])
const JSON_READ_ERROR_CODES = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_INVALID_STATE',
  'UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_ABORTED', 'Z_DATA_ERROR', 'Z_BUF_ERROR',
])
const JSON_CONTENT_TYPES = new Set([
  'application/json', 'application/problem+json', 'text/html', 'text/plain', 'application/octet-stream',
])
const JSON_CONTENT_ENCODINGS = new Set(['identity', 'gzip', 'x-gzip', 'deflate', 'br', 'zstd'])

/** 原异常消息可能包含正文、账号或地址，只保留白名单标识，并有界读取 cause 链。 */
function jsonReadErrorIdentifiers(error: unknown): string[] {
  const identifiers = new Set<string>()
  const seen = new Set<unknown>()
  let current = error
  for (let depth = 0; depth < 4 && isRecord(current) && !seen.has(current); depth++) {
    seen.add(current)
    if (typeof current.name === 'string' && JSON_READ_ERROR_NAMES.has(current.name)) identifiers.add(current.name)
    if (typeof current.code === 'string' && JSON_READ_ERROR_CODES.has(current.code)) identifiers.add(current.code)
    current = current.cause
  }
  return [...identifiers]
}

/** 响应头只作为线索：不据此拒绝可解析正文，也不把未经筛选的头值放入账号报告。 */
function jsonResponseMetadata(response: Response): string[] {
  const metadata: string[] = []
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (contentType) metadata.push(`内容类型：${JSON_CONTENT_TYPES.has(contentType) ? contentType : '其他'}`)
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase()
  if (encoding) metadata.push(`内容编码：${JSON_CONTENT_ENCODINGS.has(encoding) ? encoding : '其他'}`)
  return metadata
}

function jsonResponseFailureDetail(response: Response, failure: JsonResponseFailure): string {
  let detail: string
  if (failure.stage === 'read') {
    const reason = failure.timedOut ? '读取响应正文超时' : '响应正文读取中断'
    detail = `${reason}${failure.identifiers.length === 0 ? '' : `（${failure.identifiers.join(' / ')}）`}`
  } else if (failure.stage === 'parse') {
    detail = '响应正文不是有效的 JSON（结构化数据解析失败；SyntaxError）'
  } else {
    detail = `响应 JSON 顶层应为对象，实际为${failure.shape}`
  }
  const metadata = jsonResponseMetadata(response)
  return `${detail}${metadata.length === 0 ? '' : `；${metadata.join('；')}`}`
}

function classifyTotalFailure(
  failures: readonly string[],
  failed: readonly UsageEndpointFailure[],
): UsageBlockReason | undefined {
  // Five endpoints are fetched (whoami, billing/credits, billing/subscriptions,
  // billing-period usage/summary, and today's usage/summary; queries vary, so
  // the classification counts endpoints, not paths).
  if (failures.length !== USAGE_ENDPOINT_COUNT) return undefined
  if (failed.every((item) => item.kind === 'http' && item.status === 401)) {
    return 'invalid-key'
  }
  if (failed.every((item) => item.kind === 'http' && item.status >= 500)) {
    return 'service-unavailable'
  }
  if (failed.every((item) => item.kind === 'invalid-response')) return 'invalid-response'
  if (failed.every((item) => item.kind === 'transport')) return 'network'
  return undefined
}

/**
 * The shared facts one generate call needs, computed once up front so the
 * body builders, the connect loop, and the stream pump below all read the
 * same snapshot instead of closing over `stream()` locals.
 */
interface GenerateCallFacts {
  /** Resolved API key for the first attempt (rotation may replace it). */
  apiKey: string
  /** maxTokens cap for the request model (in-memory catalog, else default). */
  maxTokens: number
  /**
   * Whether this attempt must send NO `max_tokens` field (`maxOutputTokens: 0`,
   * issue #74). Carried separately from {@link maxTokens} so the derived budget
   * stays a real number for the trace, the refusal recovery and the diagnostic
   * that names the limit — the flag decides only whether the field reaches the
   * wire. Always false on the Messages transport, which requires the field; see
   * `omitOutputTokens()`.
   */
  omitMaxTokens: boolean
  /**
   * The effort level this call intends to send, or undefined for "unset".
   *
   * This is the INTENT, not the wire value: which levels a body may carry also
   * depends on the transport, so each body builder resolves it through
   * `effortOnWire()` with its own wire. Keep the distinction when adding a
   * transport — an intent that is legal on one wire can be refused by another.
   */
  effortIntent: string | undefined
  /**
   * The gateway's own effort levels for this call's model, when the capability
   * view was read: an array (possibly empty), or `null` when it serves none.
   * Undefined leaves the snapshot in charge. Carried separately from
   * {@link effortIntent} so a body builder can pair the two with its wire.
   */
  reasoningEfforts: readonly string[] | null | undefined
  /**
   * True when the model publishes selectable effort levels, i.e. when thinking
   * is a choice this route can express. A model that neither offers levels nor
   * appears in `KNOWN_THINKING_MODELS` does not reason at all — the official
   * CLI's table marks it neither `reasoning_effort` nor `reasoning:!0` — so
   * the Messages transport must not open its thinking switch for it.
   */
  selectableEffort: boolean
  /** Folded system text (top-level system + system-role messages). */
  systemText: string
  /** Per-call request-image resolver; set only when the request carries images. */
  readImage: ReadRequestImage | undefined
}

/** UUID shape accepted by the official CLI's `toWireThreadId` helper. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// UUIDv5's URL namespace. Keep this stable so a restored DSH session retains
// the same provider thread ID across Host restarts.
const THREAD_ID_NAMESPACE = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex')

/**
 * Map the harness session identity to the CLI transport's UUID thread ID.
 *
 * The official CLI creates one thread ID per agent run and reuses it for the
 * tool-loop requests that follow. DSH stamps its loop-owned session ID onto
 * GenerateOptions, but ordinary IDs are `session-<UUID>`, not bare UUIDs.
 * UUIDv5 gives every non-UUID session ID a stable, wire-compatible mapping.
 * An already valid UUID remains unchanged; a one-shot call without a session
 * ID still gets a fresh thread ID.
 * This alone does not establish cache affinity (issue #64's A/B found none).
 */
function cliThreadId(sessionId: string | undefined): string {
  if (!sessionId) return randomUUID()
  if (UUID_PATTERN.test(sessionId)) return sessionId
  const digest = createHash('sha1')
    .update(THREAD_ID_NAMESPACE)
    .update('dsh-commandcode-provider/session/')
    .update(sessionId)
    .digest()
  digest[6] = (digest[6]! & 0x0f) | 0x50
  digest[8] = (digest[8]! & 0x3f) | 0x80
  const hex = digest.toString('hex', 0, 16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * The CLI wire's explicit system-section form.
 *
 * The official CLI's current transport sends system text as an array and marks
 * stable sections with Anthropic-compatible ephemeral cache control. DSH's
 * adapter has one already-folded system string rather than the CLI's internal
 * section list, so preserve that text as one cacheable section. This does not
 * recover the CLI's separate static/dynamic boundaries or guarantee a hit.
 */
function cliSystem(systemText: string): string | Record<string, unknown>[] {
  if (!systemText) return ''
  return [{
    type: 'text',
    text: systemText,
    cache_control: { type: 'ephemeral' },
  }]
}

/**
 * The Anthropic ephemeral cache marker, shared by every breakpoint this route
 * sets. One object is reused across positions because it is only ever
 * serialized, never mutated.
 *
 * No `ttl` is sent: the default 5-minute entry covers a continuously advancing
 * session, and `ttl: "1h"` is a separate billable tier whose read/write prices
 * are identical — it would only lengthen survival, not reduce cost.
 */
const EPHEMERAL_CACHE_CONTROL = { type: 'ephemeral' }

/**
 * Content-block types that may carry the rolling breakpoint. Matches what the
 * official Command Code provider for pi marks through
 * `@earendil-works/pi-ai`'s `anthropic-messages` transport (its own list also
 * holds pi-internal `tool_addition` / `tool_removal`, which this route never
 * emits). Assistant-side blocks are deliberately excluded: a breakpoint on a
 * `thinking` or `tool_use` block caches a prefix the next turn invalidates.
 */
const CACHEABLE_BLOCK_TYPES: ReadonlySet<string> = new Set(['text', 'image', 'tool_result'])

/**
 * Mark the last user turn as the rolling cache breakpoint.
 *
 * Anthropic caching is explicit — a prefix is stored only when a
 * `cache_control` marker names it — so an unmarked route re-prefills the whole
 * replayed history at the full input price on every turn. Measured cost of that
 * omission on a 10-turn session: $0.5648, all of it at the undiscounted
 * $2/M input rate, against $0.1869 with the three breakpoints this route sets.
 *
 * The final user message is the rolling boundary: DSH resends the whole
 * history each turn, so a marker here grows with the conversation, whereas a
 * fixed `system`-only marker would leave every later turn's history
 * uncached. {@link messagesMessageCodec} renders both user input and tool
 * results as `role: 'user'`, so this covers a tool loop's trailing turn too.
 */
function markLastUserCacheControl(messages: unknown[]): void {
  const last = messages[messages.length - 1]
  if (!isRecord(last) || last.role !== 'user' || !Array.isArray(last.content)) return
  const lastBlock = last.content[last.content.length - 1]
  if (isRecord(lastBlock) && typeof lastBlock.type === 'string'
    && CACHEABLE_BLOCK_TYPES.has(lastBlock.type)) {
    lastBlock.cache_control = EPHEMERAL_CACHE_CONTROL
  }
}

/**
 * The `temperature` field for one chat body — or nothing when the model pins
 * the value itself.
 *
 * Both chat transports spread the result, so the rule lives in one place:
 * {@link pinsTemperature} names the models whose upstream accepts only 1 (see
 * `PINNED_TEMPERATURE_MODELS` in `./capabilities.ts` for the measured refusal),
 * and for those the field is omitted rather than rewritten, matching the
 * Messages transport's handling of the same constraint.
 */
function temperatureField(options: GenerateOptions): Record<string, number> {
  if (pinsTemperature(options.model)) return {}
  return { temperature: options.temperature ?? 0.3 }
}

/**
 * Which wire a body is being built for. `chat` is
 * `/provider/v1/chat/completions`, `cli` is `/v1/generate`, `messages` is
 * `/provider/v1/messages`.
 */
type EffortTransport = 'chat' | 'cli' | 'messages'

/**
 * Levels `/provider/v1/messages` accepts in `output_config.effort`. Measured
 * 2026-09-29 on DeepSeek's Messages API: `low | medium | high | xhigh | max`,
 * with no `none` and no `off` (see `buildMessagesBody`'s doc comment).
 */
const MESSAGES_WIRE_EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

/**
 * The effort level one body may actually carry.
 *
 * Two facts decide it, and neither substitutes for the other: the model
 * snapshot (`KNOWN_EFFORTS`) says whether the level exists for this model at
 * all, and the transport says whether its own field accepts that spelling.
 * `off` is a real DeepSeek V4 level on the two `reasoning_effort` transports
 * and is absent from `output_config.effort`, so one model can be served by a
 * catalog that routes it to Messages while its snapshot still publishes
 * `off` — the request that leaves with `off` on that wire is refused with
 * HTTP 400 `invalid_request_error` (measured 2026-11-25 on
 * `deepseek/deepseek-v4.1-flash`).
 *
 * @param intent - the level the call site asked for, or undefined for "unset".
 * @param model - catalog model id, keyed into the snapshot.
 * @param transport - wire the body is being built for.
 * @returns the level to send, or undefined to omit the field entirely.
 */
function effortOnWire(
  intent: string | undefined,
  model: string,
  transport: EffortTransport,
  liveLevels?: readonly string[] | null,
): string | undefined {
  if (intent === undefined) return undefined
  // The gateway's own list wins when the capability view was read; the snapshot
  // answers otherwise (a failed capability read, or an older disk cache). `null`
  // is the gateway saying "no selectable levels", which the snapshot must not
  // override.
  const levels: readonly string[] = liveLevels === undefined ? KNOWN_EFFORTS[model] ?? [] : liveLevels ?? []
  if (!levels.includes(intent)) return undefined
  if (transport !== 'messages') return intent
  return MESSAGES_WIRE_EFFORTS.includes(intent) ? intent : undefined
}

/**
 * Effort level the session-title auxiliary call asks for.
 *
 * `off` (default) keeps #88's contract: 64 output tokens cannot survive a
 * thinking stage, so a model that publishes `off` is asked to skip it.
 * `low` asks for the cheapest level that every transport accepts (the Messages
 * wire has no `off`), at the cost of some thinking tokens. `inherit` leaves the
 * decision to the caller.
 */
export type SessionTitleEffort = 'off' | 'low' | 'inherit'

/**
 * Resolve the title call's intent from the configured policy.
 *
 * `off` deliberately falls back to the caller's choice when the model does not
 * publish the level: that is the pre-existing behavior, and replacing it with a
 * silent drop would change what non-DeepSeek models send. `low` does not fall
 * back — an explicit request for a level the model does not publish must not
 * turn into some other level.
 *
 * @param policy - configured title policy; undefined reads as `off`.
 * @param supported - the model's published levels, or undefined when unknown.
 * @param requested - the caller's own effort, used by `inherit` and as the
 *   `off` fallback.
 * @returns the intent for the title call.
 */
function titleEffortIntent(
  policy: SessionTitleEffort | undefined,
  supported: readonly string[] | undefined,
  requested: string | undefined,
): string | undefined {
  switch (policy ?? 'off') {
    case 'inherit': return requested
    case 'low': return supported?.includes('low') ? 'low' : undefined
    case 'off': return supported?.includes('off') ? 'off' : requested
    /* v8 ignore next -- closed union exhaustiveness guard */
    default: return requested
  }
}

/** Build the CLI transport (`/v1/generate`) request body for one call. */
async function buildCliBody(
  options: GenerateOptions,
  connection: CommandCodeConnectionOptions,
  facts: Pick<GenerateCallFacts, 'maxTokens' | 'omitMaxTokens' | 'effortIntent' | 'reasoningEfforts' | 'systemText' | 'readImage'>,
): Promise<Record<string, unknown>> {
  const effort = effortOnWire(facts.effortIntent, options.model, 'cli', facts.reasoningEfforts)
  return {
    config: {
      workingDir: connection.workingDir,
      date: new Date().toISOString().split('T')[0],
      environment: `${process.platform}-${process.arch}, Node.js ${process.version}`,
      structure: [],
      isGitRepo: false,
      currentBranch: '',
      mainBranch: '',
      gitStatus: '',
      recentCommits: [],
    },
    memory: null,
    taste: null,
    skills: null,
    // The official CLI's `toWirePermissionMode()` normalizes an absent/default
    // permission mode to "standard" before it reaches the wire (confirmed by a
    // live-service probe: both "standard" and "default" are accepted enum
    // members, and the CLI's own internal default is "default", not
    // "standard" — the normalization step is what turns it into this). Sent
    // for request-shape parity with the real client; not a cache fix (see
    // docs/issue-64-cache-review.md's "root-cause boundary" section, which
    // already tested this exact value on this transport and excluded it as
    // the cause).
    permissionMode: 'standard',
    params: {
      model: options.model,
      messages: await messagesToCC(options.messages, facts.readImage, isReasoningModel(options.model, facts.reasoningEfforts)),
      tools: (options.tools ?? []).map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        input_schema: toolParametersSchema(tool.parameters, options.model),
      })),
      system: cliSystem(facts.systemText),
      // Omitted entirely when the user asked for it (issue #74): an absent
      // field leaves the per-turn output size to the platform, which is the
      // only way to stop the passive ceiling from cutting an answer short.
      ...(facts.omitMaxTokens ? {} : { max_tokens: facts.maxTokens }),
      ...temperatureField(options),
      stream: true,
      ...(effort === undefined ? {} : { reasoning_effort: effort }),
    },
    threadId: cliThreadId(options.sessionId),
  }
}

/** Build the documented Provider Chat Completions request body for one call. */
async function buildOpenAIBody(
  options: GenerateOptions,
  facts: Pick<GenerateCallFacts, 'maxTokens' | 'omitMaxTokens' | 'effortIntent' | 'reasoningEfforts' | 'systemText' | 'readImage'>,
): Promise<Record<string, unknown>> {
  const effort = effortOnWire(facts.effortIntent, options.model, 'chat', facts.reasoningEfforts)
  const openAiMessages = [
    ...(facts.systemText ? [{ role: 'system', content: facts.systemText }] : []),
    ...(await messagesToOpenAI(options.messages, facts.readImage, isReasoningModel(options.model, facts.reasoningEfforts))),
  ]
  const openAiTools = (options.tools ?? []).map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: toolParametersSchema(tool.parameters, options.model),
    },
  }))
  return {
    model: options.model,
    messages: openAiMessages,
    ...(openAiTools.length > 0 ? { tools: openAiTools } : {}),
    ...(facts.omitMaxTokens ? {} : { max_tokens: facts.maxTokens }),
    ...temperatureField(options),
    stream: true,
    ...(effort === undefined ? {} : { reasoning_effort: effort }),
  }
}

/**
 * Build the Anthropic Messages request body for one call.
 *
 * Measured deviations from DeepSeek's own Messages API (the shape
 * `dsh-llm-deepseek` implements), all confirmed on 2026-09-29:
 *
 * - `thinking` accepts ONLY `{ type: 'adaptive' }` here. `enabled` and
 *   `disabled` are refused with `"thinking.type.enabled" is not supported for
 *   this model. Use "thinking.type.adaptive" and "output_config.effort" to
 *   control thinking behavior.`, and a `between_tools` value fails validation
 *   outright. The model reasons on its own; this switch only admits it.
 * - Reasoning strength travels in `output_config.effort`, whose accepted
 *   values are `low | medium | high | xhigh | max` — there is no `none`, and
 *   `xhigh` is absent from DeepSeek's own type.
 * - `stop_sequences` is a real field here, but this adapter still rejects
 *   `GenerateOptions.stop` in `stream()` because Command Code documents no
 *   equivalent for the other two transports.
 * - **`temperature` is never sent.** Adaptive thinking constrains it to 1:
 *   `` `temperature` may only be set to 1 when thinking is enabled or in
 *   adaptive mode `` (measured 2026-09-29 — every request carrying the other
 *   transports' 0.3 default was refused with HTTP 400). Omitting the field
 *   is the only way to honour both the thinking switch and a caller that
 *   asked for a temperature, so Claude loses sampling control on this route
 *   because the endpoint, not this adapter, removed it.
 * - `system` travels as a one-block ARRAY carrying `cache_control`, not as the
 *   bare string the other two transports send. Anthropic's caching is opt-in
 *   per block, and this route is the only Claude path, so the marker is what
 *   makes a session's replayed history bill at the cache-read rate instead of
 *   the full input rate. See {@link EPHEMERAL_CACHE_CONTROL}.
 */
async function buildMessagesBody(
  options: GenerateOptions,
  facts: Pick<GenerateCallFacts, 'maxTokens' | 'effortIntent' | 'reasoningEfforts' | 'selectableEffort' | 'systemText' | 'readImage'>,
): Promise<Record<string, unknown>> {
  // `off` is a real level on the two `reasoning_effort` transports and is
  // absent from this endpoint's `output_config.effort`, so the same intent is
  // legal in a chat body and refused here; see {@link effortOnWire.}
  const effort = effortOnWire(facts.effortIntent, options.model, 'messages', facts.reasoningEfforts)
  const body: Record<string, unknown> = {
    model: options.model,
    // Always sent, even under `maxOutputTokens: 0` (issue #74): this endpoint
    // requires the field and refuses a body without it
    // (`Invalid input: expected number, received undefined at max_tokens`), so
    // omitting it would not lengthen an answer — it would make the whole Claude
    // family unusable. `omitOutputTokens()` keeps the flag false for this
    // transport; the derived budget stands.
    max_tokens: facts.maxTokens,
    stream: true,
    messages: await messagesToMessages(options.messages, facts.readImage),
  }
  // The thinking switch and the effort that drives it are one decision: the
  // endpoint's own wording is "Use `thinking.type.adaptive` AND
  // `output_config.effort` to control thinking behavior". Opening the switch
  // for a model that publishes neither (`claude-haiku-4-5-20251001` — no effort
  // levels, absent from `KNOWN_THINKING_MODELS`, so the official CLI does not
  // mark it `reasoning:!0` either) would ask a non-reasoning model to reason.
  // The field is accepted either way, so this is a correctness call rather than
  // a failure avoidance one.
  if (facts.selectableEffort) body.thinking = { type: 'adaptive' }
  if (facts.systemText) {
    body.system = [{
      type: 'text',
      text: facts.systemText,
      cache_control: EPHEMERAL_CACHE_CONTROL,
    }]
  }
  if (effort !== undefined) body.output_config = { effort }
  const tools: Record<string, unknown>[] = (options.tools ?? []).map((tool) => ({
    name: tool.name,
    description: tool.description,
    // The gateway rejects a tool whose root schema is not `type: 'object'`
    // (`tools.0.custom.input_schema.type: Field required`), so the same
    // normalization the other transports use applies here.
    input_schema: toolParametersSchema(tool.parameters, options.model),
  }))
  if (tools.length > 0) {
    // The last declaration is the one that closes the cached tools prefix;
    // marking an earlier tool would let the suffix re-prefill every turn.
    tools[tools.length - 1]!.cache_control = EPHEMERAL_CACHE_CONTROL
    body.tools = tools
  }
  markLastUserCacheControl(body.messages as unknown[])
  return body
}

/**
 * Write the output budget into an already-built body, each transport in its own
 * shape (the CLI route nests it under `params`). Used to keep a REBUILT body's
 * figure in step with the budget without duplicating the nesting knowledge, and
 * only called when the field is not being omitted (issue #74).
 */
function assignMaxTokens(body: Record<string, unknown>, target: CommandCodeProtocol, maxTokens: number): void {
  if (target === 'cli') recordOrEmpty(body.params).max_tokens = maxTokens
  else body.max_tokens = maxTokens
}


/**
 * One connect attempt's inputs: everything `connectGenerate` needs beyond
 * the per-attempt key and protocol. Passed explicitly (not closed over) so
 * the rotation loop's mutation of `protocol`/`body` stays visible at the
 * call site.
 */
/** The generate endpoint one protocol posts to. */
function protocolEndpoint(protocol: CommandCodeProtocol, apiBase: string): string {
  // Only the CLI route moved to `/v1`; the Provider API has always lived at
  // `/provider/v1/...` and is untouched by the 1.95.0 rename.
  if (protocol === 'cli') return `${apiBase}${apiRoute('/generate')}`
  return protocol === 'messages'
    ? `${apiBase}/provider/v1/messages`
    : `${apiBase}/provider/v1/chat/completions`
}

interface GenerateConnectDeps {
  options: GenerateOptions
  connection: CommandCodeConnectionOptions
  fetchImpl: typeof fetch
  timing: RequestTiming
  /** Observe headers even on rejected attempts before rotation/fallback. */
  onResponse: (response: Response) => void
}

/** 错误正文只供诊断与分类使用，不能让坏网关占满内存或无限拖住重试。 */
async function readGenerateErrorBody(response: Response, abort: AbortController, timeoutMs: number): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  const limit = 64 * 1024
  let removeAbort: () => void = () => undefined
  const stopped = new Promise<undefined>((resolve) => {
    if (abort.signal.aborted) resolve(undefined)
    else abort.signal.addEventListener('abort', onAbort, { once: true })
    function onAbort() { resolve(undefined) }
    removeAbort = () => abort.signal.removeEventListener('abort', onAbort)
  })
  // 独立约束错误正文；正常长时间生成仍只受流空闲期限控制。
  const timer = setTimeout(() => abort.abort(), Math.min(timeoutMs, 30_000))
  try {
    while (bytes < limit) {
      const read = await Promise.race([reader.read(), stopped])
      if (read === undefined || read.done) break
      const remaining = limit - bytes
      text += decoder.decode(read.value.subarray(0, remaining), { stream: true })
      bytes += read.value.byteLength
    }
    return text + decoder.decode()
  } catch {
    // 已收到的片段仍可能带有账户拒绝或限流证据，读取失败不丢掉它。
    return text + decoder.decode()
  } finally {
    clearTimeout(timer)
    removeAbort()
    // cancel 的底层实现也可能挂起，不能把资源清理变成另一处无限等待。
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/**
 * One pre-stream connect attempt: POST the body and wait for response
 * headers only (`requestTimeoutMs` must never bound the body stream). Returns
 * the live response plus its cleanup, or the rejection facts for the rotation
 * loop to classify. Every failure path cleans up before returning or throwing;
 * on success the caller-abort listener outlives the connect phase (it aborts a
 * stalled body read), so the streaming tail calls cleanup.
 */
async function connectGenerate(
  deps: GenerateConnectDeps,
  key: string,
  protocol: CommandCodeProtocol,
  serializedBody: string,
): Promise<{ response: Response; cleanup: () => void } | { status: number; errText: string; retryAfterMs?: number }> {
  const { options, connection, fetchImpl } = deps
  const connectAbort = new AbortController()
  let connectTimedOut = false
  const endpoint = protocolEndpoint(protocol, connection.apiBase)
  const connectTimer = setTimeout(() => {
    connectTimedOut = true
    connectAbort.abort(
      new DOMException(
        `Command Code API request to ${endpoint} did not respond within ${connection.requestTimeoutMs}ms`,
        'TimeoutError',
      ),
    )
  }, connection.requestTimeoutMs)
  const onCallerAbort = () => {
    connectAbort.abort(options.signal?.reason)
  }
  if (options.signal) {
    if (options.signal.aborted) {
      onCallerAbort()
    } else {
      options.signal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }
  const cleanup = () => {
    clearTimeout(connectTimer)
    if (options.signal) {
      options.signal.removeEventListener('abort', onCallerAbort)
    }
  }

  let response: Response
  // Enforce ZDR on every chat request when selected, except a model the user
  // explicitly exempted via `zdrOverrides` (issue #155). The provider is the
  // routing authority: an unsupported model (or unavailable ZDR capacity)
  // fails with 422 rather than sending the prompt through a retaining upstream.
  // Never omit the header based on a client-side capability snapshot.
  const zdr = zdrModeFor(connection, options.model) === 'on'
  const sharedHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...IDENTITY_ENCODING_HEADER,
    Authorization: `Bearer ${key}`,
    ...(zdr ? { 'x-cmd-zdr': '1' } : {}),
    ...attributionHeaders(),
  }
  if (protocol === 'cli') {
    // command-code@1.96.0's gateway admits the CLI route only for a client
    // that presents itself as the official CLI: `User-Agent: cli` plus the
    // CLI version and environment headers (issue #157). attributionHeaders()
    // is the lower-case `user-agent`, so it must be REMOVED — shadowing it
    // with a `User-Agent` entry makes fetch join both values and the gateway
    // still refuses the request.
    delete sharedHeaders['user-agent']
  }
  const headers = protocol === 'cli'
    ? {
        ...sharedHeaders,
        'User-Agent': 'cli',
        'x-command-code-version': COMMAND_CODE_CLI_VERSION,
        'x-cli-environment': 'production',
        'x-project-slug': projectSlugFromPath(connection.workingDir),
        'x-taste-learning': 'false',
        'x-co-flag': 'false',
      }
    : {
        ...sharedHeaders,
        Accept: 'text/event-stream',
        // Deliberately no x-command-code-version / x-cli-environment on either
        // documented Provider API surface: those identify the CLI transport,
        // not a public API client. ZDR is the one business header both share.
      }
  // 请求体由调用层缓存，同协议换账号只替换请求头，不重复序列化历史。
  const finishHeaders = deps.timing.attempt(protocol, Buffer.byteLength(serializedBody))
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: serializedBody,
      signal: connectAbort.signal,
    })
    finishHeaders(response.status)
    clearTimeout(connectTimer)
  } catch (error: unknown) {
    finishHeaders()
    cleanup()
    if (options.signal?.aborted) {
      throw error
    }
    if (connectTimedOut || (error instanceof DOMException && error.name === 'TimeoutError')) {
      throw headersTimeoutError({
        protocol, endpoint, body: serializedBody,
        timeoutMs: connection.requestTimeoutMs, cause: error,
      })
    }
    // fetch wraps every transport failure (DNS, refused connection, TLS,
    // proxy, reset) in a bare `TypeError: fetch failed` whose actionable
    // detail lives on `cause`. Include the full chain so the failure reason
    // shown in the web UI (which renders only the message, not `cause`)
    // names the real root cause instead of a generic wrapper.
    throw bilingual(
      'TRANSPORT',
      `Command Code API request to ${endpoint} failed: ${errorChain(error)}`,
      'Command Code API 请求连接失败——通常是网络或代理问题，请检查网络或代理设置后重试',
      { cause: error },
    )
  }

  deps.onResponse(response)
  if (!response.ok) {
    let errText: string
    try {
      errText = await readGenerateErrorBody(response, connectAbort, connection.requestTimeoutMs)
      if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('已取消请求', 'AbortError')
    } finally {
      cleanup()
    }
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
    // exactOptionalPropertyTypes: the key must be absent, not undefined.
    return retryAfterMs === undefined
      ? { status: response.status, errText }
      : { status: response.status, errText, retryAfterMs }
  }
  return { response, cleanup }
}

interface RequestFacts<C> {
  connection: C
  catalog: Promise<CommandCodeModel[]>
  fallbackLimit: number
}

export class CommandCodeAdapter<C extends CommandCodeConnectionOptions = CommandCodeConnectionOptions> extends LlmAdapter {
  /**
   * Read both catalog views and merge them into one routing list.
   *
   * `/provider/v1/models` is the routing view: it is the model list this
   * adapter's plan filter, context and output budgets are keyed by, but since
   * command-code@1.82.4 it carries NO capability fields. `reasoningEfforts`,
   * `inputModalities`, `minimumPlan` and `zdr` live only in
   * `?view=client` — the view the official CLI itself consumes (its own
   * `getSupportedEfforts()` resolves through it), so it is the authoritative
   * source for what the picker may offer.
   *
   * Only the fields this adapter reads are copied across, and only for ids the
   * routing view already lists: the client view also carries retired `hidden`
   * rows, which must not enter the picker. A failed capability read is not a
   * failed catalog: the routing rows still serve, and every capability falls
   * back to its snapshot (`KNOWN_EFFORTS` etc.) exactly as before.
   */
  private readonly gatewayFacts = new GatewayFacts(async (source) => {
    const headers = { accept: 'application/json', ...IDENTITY_ENCODING_HEADER, ...attributionHeaders() }
    // Both views are asked for together: awaiting the capability probe after
    // the routing read would add a full round trip (and up to a second timeout
    // budget) to every cold start and TTL refresh. `allSettled` keeps the
    // failure semantics separate — a failed routing read still throws so the
    // caller falls back to the warm/disk catalog, while a failed capability
    // probe only leaves the snapshots in charge.
    const [routing, probe] = await Promise.allSettled([
      this.fetchJson(`${source.apiBase}/provider/v1/models`, headers, MODELS_TIMEOUT_MS),
      this.fetchJson(`${source.apiBase}/provider/v1/models?view=client`, headers, MODELS_TIMEOUT_MS),
    ])
    if (routing.status === 'rejected') throw routing.reason
    const { status, record } = routing.value
    if (status < 200 || status >= 300) throw new Error(`models endpoint returned ${status}`)
    if (record === undefined) return record
    const capabilities = probe.status === 'fulfilled' && probe.value.status >= 200 && probe.value.status < 300
      ? probe.value.record
      : undefined
    return capabilities === undefined ? record : mergeCapabilityView(record, capabilities)
  })
  private readonly fetchImpl: typeof fetch
  private readonly resolveAttachments: ResolveAttachments | undefined
  /**
   * The durable-offload contract, resolved once (tests may inject a stub). The
   * contract cannot change while the process runs.
   */
  private readonly surfaceOffload: SurfaceImagePolicy
  // Billing facts are per gateway and account: a custom gateway can give the
  // same key a different tier. The key remains process-local and is never logged. Entries are
  // small and bounded by the account count in practice; a changed key simply
  // starts a fresh entry while the orphaned one goes cold (no eviction —
  // transience is intentional, persistence would serve stale tiers).
  private readonly billingAccess = new Map<string, { value: CommandCodeBillingAccess | undefined; at: number }>()
  private readonly billingAccessInflight = new Map<string, Promise<CommandCodeBillingAccess | undefined>>()
  /**
   * Successful account-endpoint responses, keyed by gateway + key + exact URL.
   *
   * The settings card and the picker's advisory plan filter ask the SAME three
   * endpoints about the SAME account (`/alpha/whoami`, then credits and
   * subscriptions in parallel). Here that is four round trips per surface for
   * two answers — and the card refreshes on a timer, so the picker keeps paying
   * for rows it already has. Sharing the raw responses removes the duplicate
   * without either surface having to know about the other: whoever asks second
   * within {@link ACCOUNT_FACTS_TTL_MS} reads the same record instead of the
   * wire.
   *
   * Only SUCCESSFUL records are kept. A failure must be retried rather than
   * replayed, or an endpoint that recovered a second ago would keep reporting
   * yesterday's outage — and the usage report's per-endpoint `failures` and
   * {@link classifyTotalFailure} verdict would describe a request this process
   * never made.
   */
  private readonly accountJson = new Map<string, { record: Record<string, unknown>; at: number }>()
  // Protocol preference is per gateway and account: the Go plan is the only plan without
  // Provider API access, and that fact is independent of model. A negative
  // result (provider API rejected this key with upgrade_required) is cached so
  // every request does not pay the double TTFT of probing then falling back.
  // Same bounded-by-account-count note as above: no eviction by design.
  private readonly protocolCache = new Map<string, { protocol: 'cli' | 'openai'; at: number }>()
  // Per-(gateway, model) short-TTL memory of dual-endpoint models whose
  // `/messages` lane refused image input while `/chat/completions` succeeded
  // (issue #158). Separate from `protocolCache` so plain-text turns keep
  // `/messages` Prompt Cache hits and expiry re-probes automatically.
  private readonly messagesImageFallbackCache = new Map<string, number>()

  /** Namespace account-derived facts by gateway without exposing the key. */
  private accountCacheKey(apiBase: string, apiKey: string): string {
    return JSON.stringify([apiBase, apiKey])
  }
  /**
   * Consecutive header timeouts for the last request shape, counted ACROSS
   * `stream()` calls: dsh-llm-retry re-invokes this same instance, so this is
   * the only place a streak can live. Keyed by `sessionId` (not by `agent`:
   * `GenerateOptions` carries no agent reference, only `sessionId`) so
   * concurrent sessions on this one shared adapter instance cannot clear or
   * inflate each other's count. A call with no `sessionId` (a one-shot,
   * session-less caller) falls back to {@link GLOBAL_HEADER_TIMEOUT_KEY},
   * matching the old single-slot behavior for exactly that case. Bounded by
   * {@link MAX_HEADER_TIMEOUT_STREAK_ENTRIES} with FIFO eviction (`Map`
   * preserves insertion order) since the key space is per-session rather than
   * per-account/model, so it is not naturally small like `protocolCache`.
   */
  private readonly headerTimeoutStreaks = new Map<string, { fingerprint: string; count: number }>()
  private static readonly MAX_HEADER_TIMEOUT_STREAK_ENTRIES = 200

  constructor(private readonly deps: CommandCodeAdapterDeps<C>) {
    super()
    // Late-bind the default instead of capturing the constructor-time function:
    // a host plugin may patch `globalThis.fetch` AFTER this adapter is built
    // (billion-context installs its prompt-compression interceptor during DSH
    // startup), and a captured reference silently bypassed it — long sessions
    // then overflowed the model window on the uncompressed history (issue #119).
    // Explicit injection is unchanged; it remains the test/custom seam.
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.resolveAttachments = deps.resolveAttachments
    this.surfaceOffload = deps.imageOffload ?? ENGINE_IMAGE_POLICY
  }

  /**
   * Grade one failed attempt: a headers timeout that repeats on an unchanged
   * payload eventually leaves the retryable whitelist.
   *
   * `providerRetryPolicy()` cannot express this itself — dsh-llm's
   * `NormalRetryPolicyConfig` carries one `maxRetries` for every listed code.
   * Escalating here stops repeated identical header timeouts with a specific
   * diagnosis; the agent listener separately caps ordinary transient errors.
   *
   * @returns the error to surface: unchanged for any other failure, the
   * original timeout below the threshold, and a terminal one at it.
   */
  private gradeHeaderTimeout(
    error: unknown,
    protocol: CommandCodeProtocol,
    body: Record<string, unknown>,
    timeoutMs: number,
    sessionId: string | undefined,
    sent?: string,
  ): unknown {
    const timedOut = error instanceof LlmError && error.code === 'TIMEOUT'
    if (!timedOut) return error
    const key = sessionId ?? GLOBAL_HEADER_TIMEOUT_KEY
    // The streak asks one question — "is this the SAME payload that just timed
    // out?" — and the string that went on the wire answers it exactly, byte for
    // byte. Re-stringifying `body` here would re-walk the entire request (MBs,
    // on a history carrying images) just to render a second opinion on a body
    // the caller already serialized, and it would answer about slightly
    // DIFFERENT bytes whenever the surrogate sanitizer had removed something.
    // `sent` is absent only when no serialized copy exists — a body that never
    // reached the wire, or a failure before serialization — and there the
    // object hash is the honest fallback.
    const fingerprint = `${protocol}:${sent === undefined
      ? fingerprintValue(body).sha256
      : sha256Hex(sent)}`
    const previous = this.headerTimeoutStreaks.get(key)
    const count = previous?.fingerprint === fingerprint ? previous.count + 1 : 1
    if (previous === undefined) {
      // FIFO eviction: the key space is per-session (unlike protocolCache's
      // per-account/model bound), so an unbounded Map would leak one entry
      // per abandoned session that timed out below the threshold and never
      // got a success or an escalation to clear it.
      if (this.headerTimeoutStreaks.size >= CommandCodeAdapter.MAX_HEADER_TIMEOUT_STREAK_ENTRIES) {
        const oldest = this.headerTimeoutStreaks.keys().next().value
        if (oldest !== undefined) this.headerTimeoutStreaks.delete(oldest)
      }
    } else {
      // Re-inserting moves the key to the end, so FIFO eviction above evicts
      // truly idle sessions first rather than one mid-streak.
      this.headerTimeoutStreaks.delete(key)
    }
    this.headerTimeoutStreaks.set(key, { fingerprint, count })
    if (count < MAX_CONSECUTIVE_HEADER_TIMEOUTS) return error
    // Reset so a later attempt starts a fresh streak instead of failing at once.
    this.headerTimeoutStreaks.delete(key)
    return bilingual(
      'PROVIDER_HTTP_ERROR',
      `Command Code API stopped retrying: the gateway returned no response headers on ${count} consecutive attempts at the same request, each after the full ${timeoutMs}ms budget, so this is not a network blip — it is provider queueing, a Go-plan capacity limit, or a network/proxy path problem. Resending the identical payload again is unlikely to help; wait for the provider to recover, or switch model or account.`,
      `Command Code API 已停止重试：同一请求连续 ${count} 次在 ${timeoutMs} 毫秒内都没有收到任何响应头，这不是网络抖动，而是服务商排队、Go 套餐容量限制或网络/代理链路问题。继续原样重发同一个请求通常无济于事——可以等服务商恢复，或换模型/换账号。`,
    )
  }

  /**
   * Display metadata for the picker's provider group header. The base class
   * returns the raw route id (`commandcode`, all lowercase) as the name, which
   * is what the model selector shows as this group's sticky title; return the
   * proper display name instead, matching the Models settings page card (the
   * configurable-provider `displayName`). The id must stay equal to the route.
   */
  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'Command Code' }
  }

  /**
   * The official executor owns backoff and provider reset waits. Its high
   * route-wide cap lets a confirmed `RATE_LIMIT` window recover in-session;
   * our request-error listeners limit `SERVER`/`TIMEOUT`/`EMPTY_RESPONSE`/
   * `REASONING_LIMIT`/`THROTTLED` to three retries and `TRANSPORT` to its separate budget.
   * Waits double from 500 ms and cap at 15 minutes (±10% jitter). Permanent failures
   * (an invalid key's `INVALID_CREDENTIAL`, `UNSUPPORTED_CONTENT`, plan
   * rejections) are absent from the whitelist and surface immediately instead
   * of looping. Waits the pool/adapter attach as `providerRetryAfterMs` are
   * honored verbatim at or below the 15-minute cap and never attached above it
   * (in normal mode a longer attached wait makes the executor abandon the
   * retry outright — see RETRY_MAX_DELAY_MS).
   *
   * Captured once at route registration (dsh-llm snapshots this value), so a
   * future config knob for it would apply on profile restart, not per request.
   */
  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return resolveRetryPolicy(
      {
        mode: 'normal',
        maxRetries: 1000,
        retryableCodes: ['EMPTY_RESPONSE', 'REASONING_LIMIT', 'RATE_LIMIT', THROTTLED_CODE, 'SERVER', 'TIMEOUT', 'TRANSPORT'],
        backoff: { initialDelayMs: 500, maxDelayMs: RETRY_MAX_DELAY_MS, jitterRatio: 0.1 },
      },
      'llm-commandcode: retryPolicy',
    )
  }

  /**
   * Visual-token pricing for one exact model route (see `./image-tokens.ts`).
   *
   * Without this the token meter prices EVERY image with its structural
   * heuristic — a handful of tokens for a full screenshot — so an image-heavy
   * session reports far less context than it is actually carrying. The price is
   * computed at the dimensions this route would send (the same request target
   * `readImageRequest` encodes to), so the estimate tracks the wire rather than
   * the stored original. One price per occurrence, in order, is a hard
   * requirement — the meter throws when the counts differ.
   */
  override imageRequestPricing(_provider: string, model: string): LlmImageRequestPricing | undefined {
    const imageCapable = KNOWN_IMAGE_MODELS.has(model)
    return {
      priceImages: (images: readonly ImageBlock[]) =>
        images.map((image) => priceRequestImage(image, model, imageCapable)),
    }
  }

  /**
   * The dimensions and byte target this route actually puts on the wire.
   *
   * The base default answers with the NORMALIZED original (`image.width`,
   * `image.height`, `image.bytes`), which is right only for an adapter that
   * does not resize. This route always re-encodes through
   * `readImageRequest(ref, requestImageTarget(ref))` — long edge 1568, encoded
   * bytes capped at 1 MiB — so the default would over-report both dimensions
   * and bytes for every image, most visibly for Retina screenshots.
   *
   * `imageRequestPricing` above already prices at this same target; exposing it
   * here keeps the harness's own readers (the CUA screenshot path calls
   * `ctx.llm.imageRequestTarget`) consistent with what the gateway receives.
   * @param _provider - registered provider route; one route per adapter here.
   * @param _model - exact model id; the target is model-independent on this route.
   * @param image - normalized attachment whose request projection is resolved.
   * @returns the same target `readImageRequest` encodes to, before base64 expansion.
   */
  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef) {
    return requestImageTarget(image)
  }

  /**
   * List the models the picker (or a settings-page editor) may offer.
   *
   * @param opts.unfiltered - serve the whole catalog regardless of plan/visibility
   *   filters (the settings page's model editors).
   * @param opts.catalogNames - return the upstream catalog name verbatim, with
   *   neither the ` (CC)` marker nor a `modelNames` override. The settings-page
   *   catalog endpoint and the model-analytics reader need the ORIGINAL name for
   *   their dropdowns/reports, so the custom display name stays confined to the
   *   model picker (issue #121); a name shared by multiple ids gets its
   *   disambiguating id suffix (issue #149). Optional so the host's
   *   `_provider`-only call keeps its shape.
   */
  override async listModels(
    provider: string,
    opts?: { unfiltered?: boolean; catalogNames?: boolean },
  ): Promise<readonly LlmModelInfo[]> {
    const connection = { ...this.deps.options() }
    // The picker and the settings page's filter editor are read-only surfaces,
    // and the list they draw is only ever a copy of what upstream published.
    // Once this process HAS the rows, making the open wait on a network refresh
    // is pure latency: the rows were good enough a moment ago and the refresh
    // will be there for the next open. So a WARM source draws from memory and
    // refreshes in the background; a source this process has never loaded still
    // awaits the fetch, because there is nothing honest to draw and the filter
    // editor needs the real list.
    //
    // The distinction is deliberately in-memory only (`loaded()`, not
    // `snapshot()`): the on-disk copy carries no age check, so serving it as a
    // first paint would show a catalog of unknown vintage.
    const cached = this.gatewayFacts.loaded(connection)
    const catalog = cached ?? await this.gatewayFacts.refresh(connection)
    if (cached !== undefined) {
      // `refresh()` returns from cache inside the TTL without any I/O, so the
      // common path costs nothing, and an expired entry lands for the next
      // open. Never awaited: the caller already has its rows, and `refresh()`
      // degrades instead of throwing, so nothing can escape unhandled.
      void this.gatewayFacts.refresh(connection).catch(() => undefined)
    }
    // Upstream publishes a few pairs of ids under ONE display name (a `:free`
    // twin of a paid row, issue #149). Disambiguate on the whole catalog,
    // before any filter, so hiding a twin never renames the other.
    const names = disambiguatedModelNames(catalog)
    const toInfo = (model: (typeof catalog)[number]) => {
      const vision = KNOWN_IMAGE_MODELS.has(model.id)
      const badge = modelBadge(model.id)
      return {
        provider,
        id: model.id,
        // 显示名只覆盖模型选择器：id、请求体与所有按 id 的快照都不动
        //（issue #121）。设置页目录与模型分析要目录原名（catalogNames），
        // 排序已在 map 之前按目录原名完成。
        name: opts?.catalogNames === true
          ? names.get(model.id) ?? model.name
          : effectiveModelName(names.get(model.id) ?? model.name, model.id, connection),
        // The picker renders `description` under the model name: plan tier,
        // active deal, Image marker for Vision models, and context window —
        // the CUSTOM one when a context-length override applies (issue #86).
        description: capabilityDescription(model.id, effectiveContextWindow(model.contextWindow, model.id, connection)),
        inputModalities: vision ? (['text', 'image'] as const) : (['text'] as const),
        // The composer model selector renders `LlmModelInfo.badge` as a Tag
        // beside the name (before it in the trigger, after it in menu rows);
        // engines from 0.2.1-rc.4 read it, older ones simply ignore the field.
        // Only promo markers go here — plan/peak/Image/context stay in the
        // description, which those same older engines also render.
        ...(badge === undefined ? {} : { badge }),
      }
    }
    // Unfiltered: the settings page's catalog endpoint serves the full catalog
    // so the filter editor can always offer every model. Sort on the CATALOG
    // rows (before the display name is applied) so custom names cannot reorder
    // the picker (issue #121).
    if (opts?.unfiltered === true) return [...catalog].sort(compareByPlan).map(toInfo)
    // Plan filter: hide models no account in the pool can run. Fails open —
    // a billing-fetch problem, an unknown plan, or a positive on-demand
    // balance all keep the catalog visible, and the server remains the final
    // gate (403 MODEL_NOT_IN_PLAN). The catalog itself is never filtered:
    // resolveModel still serves every model.
    //
    // EVERY account's entitlement is consulted, not just the one that happens
    // to serve right now (issue #51's follow-up: 《卡片会切换》). Keying the
    // filter on the serving account made the picker's contents depend on which
    // account rotation had reached, and it hid models the user's OTHER accounts
    // could run. The union is the honest question for a pool, and it only works
    // together with the entitlement rotation in the connect loop.
    const accesses = connection.filterModelsByPlan === false
      ? undefined
      : await this.loadPoolBillingAccess(connection)
    // Visible-model allowlist, then the terminal settings page's per-model
    // boolean overrides (its schema seam can only give each model its own
    // flag, which cannot express "this id is in the list"). Both are defined
    // on {@link CommandCodeConnectionOptions}.
    const visible = connection.visibleModels
    const allow = Array.isArray(visible) ? visible.filter((id) => typeof id === 'string' && id !== '') : []
    const overrides = connection.modelVisibility
    // The picker renders rows in the order returned: sort by plan tier
    // (Go first, … Provider last) so the models a Go-plan user can actually
    // use lead the list, then alphabetically within each tier. Sorting happens
    // on the CATALOG rows, before `toInfo` applies a custom display name, so
    // renaming a model never changes its position (issue #121).
    return catalog
      .filter((model) => modelVisibleForAnyAccount(model.id, accesses))
      .filter((model) => modelIsVisible(model.id, allow, overrides))
      .sort(compareByPlan)
      .map(toInfo)
  }

  /**
   * The per-model allowance bracket this account POOL falls into, or undefined
   * when there is nothing honest to show.
   *
   * The pricing page publishes per-model monthly allowances for Go, GOAT and
   * Pro. A pool whose highest plan is Provider,
   * Max or Ultra gets undefined rather than a neighbouring tier's figure. Taking
   * the HIGHEST tier matches the question the picker already answers for a pool
   * (see `modelVisibleForAnyAccount`): what the user can reach, not what the one
   * account serving this request happens to be. The fail-open shape is the same
   * too — an unreachable billing endpoint yields undefined, which hides the
   * allowance instead of inventing one.
   */
  async allowanceTier(): Promise<'go' | 'goat' | 'pro' | undefined> {
    const accesses = await this.loadPoolBillingAccess()
    if (accesses === undefined) return undefined
    let highest: number | undefined
    for (const access of accesses) {
      const weight = access?.tierWeight
      if (weight === undefined) continue
      if (highest === undefined || weight > highest) highest = weight
    }
    // `allowanceTierForWeight` owns the weight → bracket mapping (and the
    // decision that Provider, Max and Ultra have no bracket at all), so this
    // method only has to answer "what is the highest plan in the pool?".
    return allowanceTierForWeight(highest)
  }

  override async resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const connection = { ...this.deps.options() }
    const warmCatalog = this.gatewayFacts.knownCatalog(connection)
    const warmEntry = warmCatalog.find((m) => m.id === model)
    const catalog = warmEntry !== undefined
      ? warmCatalog
      : await this.gatewayFacts.refresh(connection, signal)
    const entry = warmEntry ?? catalog.find((m) => m.id === model)
    const catalogName = entry === undefined
      ? undefined
      : (disambiguatedModelNames(catalog).get(entry.id) ?? entry.name)

    // The gateway's own list (from the capability view) wins over the snapshot:
    // it is what the official CLI resolves `getSupportedEfforts()` through, so
    // a model the snapshot has not caught up with still gets its picker. `null`
    // means the gateway serves no selectable levels, and the snapshot must not
    // re-add some. Undefined (capability read failed, or an older disk cache)
    // falls back to the snapshot exactly as before.
    const liveEfforts = entry?.reasoningEfforts
    const efforts = liveEfforts === undefined ? KNOWN_EFFORTS[model] : liveEfforts ?? []
    const vision = KNOWN_IMAGE_MODELS.has(model)
    // 自定义上下文长度（issue #86）：目录条目存在时，宣告给宿主的窗口按
    // 「按模型覆盖 → 全局值 → 目录公布值」解析；未知模型没有条目，保持
    // 既有的「无上下文宣告」形状。
    const contextWindow = entry === undefined
      ? undefined
      : effectiveContextWindow(entry.contextWindow, model, connection)
    return {
      provider,
      id: model,
      name: effectiveModelName(catalogName, model, connection),
      description: capabilityDescription(model, contextWindow),
      inputModalities: vision ? (['text', 'image'] as const) : (['text'] as const),
      // Both Command Code transports send the complete active tool declaration
      // list on every request. They do not need a provider-native deferred
      // tool marker, but they can still consume the rc.2 harness projection:
      // `tool-addition` messages are ignored by the wire converters and the
      // projected `options.tools` already contains the newly active schema.
      // Advertising addition-only lets dsh keep one conversation/request
      // series when a plugin enables a tool mid-session; removals are handled
      // by omission from that active list, not by a removal event.
      toolUpdate: 'addition-only' as const,
      ...(entry !== undefined && contextWindow !== undefined
        ? {
            context: { contextWindow },
            // 用有效窗口重新计算，调大时解除旧目录窗口限制；模型输出上限与网关总上限仍有效。
            // 用户输出预算（issue #74）同样压低这里宣告的默认值，让宿主在未显式
            // 指定时也按用户上限请求；`0` 是省略哨兵，不改变宣告值。
            defaultMaxTokens: applyMaxOutputTokens(
              Math.min(catalogModelMaxTokens(connection.apiBase, entry, contextWindow), DEFAULT_GENERATE_MAX_TOKENS),
              connection.maxOutputTokens,
            ),
          }
        : {}),
      // Omit `reasoning` entirely for models without known effort support:
      // the harness then treats the model as having no selectable efforts. An
      // empty list (the gateway serving none) is omitted too, never advertised:
      // the host refuses `efforts: []` as invalid metadata.
      ...(efforts !== undefined && efforts.length > 0
        ? {
            reasoning: {
              efforts: efforts.map((effort) => ({
                id: ReasoningEffortId(effort),
                name: effort,
              })),
            },
          }
        : {}),
    }
  }

  /**
   * Resolve and validate the key one account-endpoint call will use.
   *
   * Every account endpoint runs the chat path's own plugin-local API-key check,
   * or a key carrying a character no HTTP header can hold throws inside `fetch`
   * BEFORE any I/O — once per endpoint — and the report reads as "the network is
   * down". The credential reference is read structurally: it belongs to the
   * host's resolved options, not to this adapter's connection type, and it only
   * names the key in the rejection message.
   *
   * Separate from {@link accountHeadersFor} so a caller that also needs to key a
   * cache by the same identity does not have to resolve the key twice.
   */
  private async usableAccountKey(apiKey?: string): Promise<string> {
    const connection = this.deps.options()
    const raw = apiKey ?? (await this.deps.resolveApiKey(connection))
    const named = (connection as { apiKeyEnv?: unknown }).apiKeyEnv
    const ref = typeof named === 'string' && named !== '' ? named : 'the stored credential'
    return assertUsableApiKey(raw, 'llm-commandcode', ref)
  }

  /** The headers every authenticated account endpoint shares. */
  private async accountHeaders(apiKey?: string): Promise<Record<string, string>> {
    return this.accountHeadersFor(await this.usableAccountKey(apiKey))
  }

  /** Headers for an already-validated key; see {@link usableAccountKey}. */
  private accountHeadersFor(key: string): Record<string, string> {
    return {
      Authorization: `Bearer ${key}`,
      ...IDENTITY_ENCODING_HEADER,
      'x-command-code-version': COMMAND_CODE_CLI_VERSION,
      'x-cli-environment': 'production',
      ...attributionHeaders(),
    }
  }

  /**
   * Fetch one JSON GET and return its HTTP status with a parsed record. The
   * catalog, billing probe, and usage report each apply their own failure
   * policy. Non-2xx and unusable bodies come back without a record; only
   * a failure before receiving the response propagates to the caller.
   * 正文读取、JSON 解析与顶层结构分别诊断，不能把已收到响应后的断流当成格式错误。
   *
   * `timeoutMs` is the caller's budget, unless it provides its own signal.
   * The usage report passes the connection's request budget rather than the
   * catalog/picker's shorter default.
   */
  private async fetchJson(
    url: string,
    headers: Record<string, string>,
    timeoutMs: number = MODELS_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<{ status: number; record?: Record<string, unknown>; responseFailure?: string }> {
    const requestSignal = signal ?? AbortSignal.timeout(timeoutMs)
    const response = await this.fetchImpl(url, {
      headers,
      // A hung account endpoint must not stall the picker / usage card forever.
      signal: requestSignal,
    })
    if (!response.ok) return { status: response.status }
    let text: string
    try {
      text = await response.text()
    } catch (error: unknown) {
      const identifiers = jsonReadErrorIdentifiers(error)
      if (requestSignal.aborted) {
        for (const identifier of jsonReadErrorIdentifiers(requestSignal.reason)) {
          if (!identifiers.includes(identifier)) identifiers.push(identifier)
        }
      }
      const timedOut = identifiers.includes('TimeoutError') || identifiers.includes('ETIMEDOUT')
        || identifiers.includes('UND_ERR_BODY_TIMEOUT')
      return {
        status: response.status,
        responseFailure: jsonResponseFailureDetail(response, { stage: 'read', identifiers, timedOut }),
      }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return {
        status: response.status,
        // JSON.parse 的原异常会回显正文片段；只保留解析阶段与固定异常名。
        responseFailure: jsonResponseFailureDetail(response, { stage: 'parse' }),
      }
    }
    if (isRecord(parsed)) return { status: response.status, record: parsed }
    const shape = parsed === null ? '空值' : Array.isArray(parsed) ? '数组'
      : typeof parsed === 'string' ? '字符串' : typeof parsed === 'number' ? '数字' : '布尔值'
    return {
      status: response.status,
      responseFailure: jsonResponseFailureDetail(response, { stage: 'shape', shape }),
    }
  }

  /**
   * Every account's billing facts behind the picker's plan filter, in the
   * pool's rotation order and cached per key for {@link BILLING_ACCESS_TTL_MS}
   * (so the extra accounts cost their three requests once per TTL, not once
   * per picker load). `undefined` means the filter cannot be evaluated at all
   * — no key resolved — which {@link modelVisibleForAnyAccount} reads as
   * "show everything".
   */
  private async loadPoolBillingAccess(connection: C = { ...this.deps.options() }): Promise<readonly (CommandCodeBillingAccess | undefined)[] | undefined> {
    const keys = await this.poolAccountKeys(connection)
    if (keys.length === 0) return undefined
    const apiBase = connection.apiBase
    return Promise.all(keys.map((key) => this.loadBillingAccessForKey(apiBase, key)))
  }

  /**
   * The API keys the picker's plan filter must consult: every account the host
   * can serve from, in rotation order, when the host exposes one. A host
   * without a pool (or without the seam) reports just the key that would serve
   * this request — exactly the pre-pool behaviour.
   */
  private async poolAccountKeys(connection: C): Promise<readonly string[]> {
    try {
      const keys = await this.deps.resolveAccountKeys?.(connection)
      const usable = (keys ?? []).filter((key) => typeof key === 'string' && key !== '')
      if (usable.length > 0) return usable
    } catch {
      // Fall through to the single-key answer below.
    }
    try {
      return [await this.deps.resolveApiKey(connection)]
    } catch {
      return []
    }
  }

  /**
   * One account's billing facts, cached for {@link BILLING_ACCESS_TTL_MS} and
   * shared across concurrent callers. `undefined` means "unknown — show
   * everything" (fail-open).
   */
  private async loadBillingAccessForKey(apiBase: string, apiKey: string): Promise<CommandCodeBillingAccess | undefined> {
    const cacheKey = this.accountCacheKey(apiBase, apiKey)
    const cached = this.billingAccess.get(cacheKey)
    if (cached !== undefined && Date.now() - cached.at < BILLING_ACCESS_TTL_MS) return cached.value
    const existing = this.billingAccessInflight.get(cacheKey)
    if (existing !== undefined) return existing
    const inflight = this.fetchBillingAccess(apiBase, apiKey)
      .then((value) => {
        this.billingAccess.set(cacheKey, { value, at: Date.now() })
        return value
      })
      .finally(() => {
        this.billingAccessInflight.delete(cacheKey)
      })
    this.billingAccessInflight.set(cacheKey, inflight)
    return inflight
  }

  /**
   * One account-endpoint GET, served from {@link accountJson} when `share` and
   * the same URL answered successfully within {@link ACCOUNT_FACTS_TTL_MS}.
   *
   * `timeoutMs` is the CALLER's budget; a cache hit spends none of it. Failures
   * are never cached, so this can only ever save a request that would have
   * re-read an answer this process already had.
   *
   * `share: false` marks a VOLATILE endpoint — one whose answer is the number
   * the user is actually looking at, and which must therefore never be replayed
   * from an earlier request. The usage card's summary is exactly that: its
   * headline counts and cost are the reason the card exists, and stamping a
   * cached copy with the current time would misreport when they were read.
   * Identity and billing facts are the opposite: a plan tier or an org id that
   * is 30 s old is still the truth, and those are what the picker duplicates.
   *
   * `retryOnce` adds ONE more GET after a fast failure — a transport drop or a
   * 5xx. The account report has no retry/rotation chain of its own (unlike the
   * chat path), so a single blip used to become a permanent-looking
   * "部分端点数据不可用" note on the settings card. A TIMEOUT is deliberately not
   * retried: the first attempt already spent the caller's whole budget (up to
   * `requestTimeoutMs`), and re-sending would only double a hang the user is
   * already staring at. 4xx is not retried either — an expired key or a bad
   * `since` answers the same way the second time. The picker's fail-open reads
   * keep the old single-attempt behaviour: they are advisory and a retry there
   * would only slow the model list down.
   */
  private async accountJsonGet(
    apiBase: string,
    apiKey: string,
    path: string,
    timeoutMs: number,
    share = true,
    retryOnce = false,
  ): Promise<{ status: number; record?: Record<string, unknown>; responseFailure?: string }> {
    const cacheKey = JSON.stringify([apiBase, apiKey, path])
    if (share) {
      const hit = this.accountJson.get(cacheKey)
      if (hit !== undefined && Date.now() - hit.at < ACCOUNT_FACTS_TTL_MS) {
        return { status: 200, record: hit.record }
      }
    }
    const url = `${apiBase}${path}`
    const headers = this.accountHeadersFor(apiKey)
    const fetchOnce = (): Promise<{ status: number; record?: Record<string, unknown>; responseFailure?: string }> =>
      this.fetchJson(url, headers, timeoutMs)
    let answer: { status: number; record?: Record<string, unknown>; responseFailure?: string }
    try {
      answer = await fetchOnce()
    } catch (error: unknown) {
      if (!retryOnce || isRequestTimeout(error)) throw error
      await accountRetryDelay()
      answer = await fetchOnce()
    }
    if (retryOnce && answer.record === undefined && answer.status >= 500) {
      await accountRetryDelay()
      answer = await fetchOnce()
    }
    if (share && answer.record !== undefined) {
      this.accountJson.set(cacheKey, { record: answer.record, at: Date.now() })
    }
    return answer
  }

  /**
   * 401 二次核实：在把账户永久标为 `invalid-credential` 之前直连查一次 `/alpha/whoami`（不走共享缓存）。
   * 仅当 whoami 明确返回 2xx 时判定密钥仍然有效，避免偶发网关 401 误伤正常账号。
   */
  private async isAccountKeyAlive(
    apiBase: string,
    apiKey: string,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    if (signal?.aborted) return false
    try {
      const answer = await this.accountJsonGet(apiBase, apiKey, apiRoute('/whoami'), Math.min(timeoutMs, 5_000), false)
      return answer.status >= 200 && answer.status < 300 && answer.record !== undefined
    } catch {
      return false
    }
  }

  /**
   * The billing facts behind the picker's plan filter, mirroring the CLI's
   * `createBilling` flow: whoami yields the org id, then the subscriptions
   * and credits endpoints answer in parallel. The plan id is honored only
   * when the subscription reports an active-ish status (the CLI's rule); when
   * the subscriptions endpoint fails entirely, `credits.planId` is the
   * fallback (the CLI stamps plan identity from it too). Any failure resolves
   * to `undefined` (fail-open) rather than breaking the picker.
   */
  private async fetchBillingAccess(apiBase: string, apiKey: string): Promise<CommandCodeBillingAccess | undefined> {
    try {
      // Validate once, then address the shared per-account records by the key
      // that will actually travel: a usage-report run seconds ago may already
      // have read all three endpoints about this same account.
      const key = await this.usableAccountKey(apiKey)
      // Billing probe fails open silently: any non-record is "unknown".
      const getJson = async (path: string): Promise<Record<string, unknown> | undefined> =>
        (await this.accountJsonGet(apiBase, key, path, MODELS_TIMEOUT_MS)).record
      const whoami = await getJson(apiRoute('/whoami'))
      const orgData = whoami && isRecord(whoami.org) ? whoami.org : undefined
      const orgId = orgData === undefined ? undefined : stringValue(orgData.id)
      const [subscription, credits] = await Promise.all([
        getJson(orgId === undefined
          ? apiRoute('/billing/subscriptions')
          : `${apiRoute('/billing/subscriptions')}?orgId=${encodeURIComponent(orgId)}`),
        getJson(apiRoute('/billing/credits')),
      ])
      const subData = subscription && isRecord(subscription.data) ? subscription.data : undefined
      const creditsData = credits && isRecord(credits.credits) ? credits.credits : undefined
      if (subData === undefined && creditsData === undefined) return undefined
      let planId: string | undefined
      if (subData !== undefined) {
        const status = stringValue(subData.status)
        if (status !== undefined && ACTIVE_SUBSCRIPTION_STATUSES.has(status)) planId = stringValue(subData.planId)
      } else {
        planId = stringValue(creditsData?.planId)
      }
      return {
        tierWeight: planId === undefined ? undefined : subscriptionPlanInfo(planId)?.tierWeight,
        onDemandCredits: (numberValue(creditsData?.purchasedCredits) ?? 0) + (numberValue(creditsData?.freeCredits) ?? 0),
      }
    } catch {
      return undefined
    }
  }

  /** Fresh cached billing tier weight for a key, or undefined when not known. */
  private cachedBillingTierWeight(apiBase: string, apiKey: string): number | undefined {
    const hit = this.billingAccess.get(this.accountCacheKey(apiBase, apiKey))
    if (hit === undefined || Date.now() - hit.at >= BILLING_ACCESS_TTL_MS) return undefined
    return hit.value?.tierWeight
  }

  /** Cached protocol decision for a key, or undefined when expired/unknown. */
  private cachedProtocol(apiBase: string, apiKey: string): 'cli' | 'openai' | undefined {
    const hit = this.protocolCache.get(this.accountCacheKey(apiBase, apiKey))
    if (hit === undefined || Date.now() - hit.at >= PROTOCOL_CACHE_TTL_MS) return undefined
    return hit.protocol
  }

  private rememberProtocol(apiBase: string, apiKey: string, protocol: 'cli' | 'openai'): void {
    this.protocolCache.set(this.accountCacheKey(apiBase, apiKey), { protocol, at: Date.now() })
  }

  private modelCacheKey(apiBase: string, model: string): string {
    return JSON.stringify([apiBase, model])
  }

  /** True when a recent image-bearing request on this dual-endpoint model had to fall back from `/messages` to `/chat/completions`. */
  private shouldBypassMessagesForImages(apiBase: string, model: string): boolean {
    const at = this.messagesImageFallbackCache.get(this.modelCacheKey(apiBase, model))
    if (at === undefined) return false
    if (Date.now() - at >= MESSAGES_IMAGE_FALLBACK_TTL_MS) {
      this.messagesImageFallbackCache.delete(this.modelCacheKey(apiBase, model))
      return false
    }
    return true
  }

  private rememberMessagesImageFallback(apiBase: string, model: string): void {
    this.messagesImageFallbackCache.set(this.modelCacheKey(apiBase, model), Date.now())
  }

  /**
   * True when the catalog serves `model` ONLY through `/provider/v1/messages`.
   *
   * The catalog's `supported_endpoints` is authoritative (it is what upstream
   * publishes per model); `requiresMessagesEndpoint()` — the `claude-*` prefix
   * rule — is the fallback for a catalog entry that carries no route list,
   * which is the shape every pre-1.55 cache file has.
   *
   * Models whose catalog entry lists `/messages` WITHOUT `/chat/completions`
   * are Messages-only (the Claude family): Chat Completions refuses them with
   * HTTP 400, so they take `/provider/v1/messages` even when `protocol: 'openai'`
   * is requested.
   *
   * Models that advertise BOTH `/messages` and `/chat/completions` (e.g.
   * `deepseek/deepseek-v4.1-flash`) still prefer `/provider/v1/messages` under
   * `auto` routing because `/provider/v1/chat/completions` does not populate or
   * report prompt cache hits for them (0% hit rate vs ~98.5% on `/messages`,
   * ~14x cost — issue #142). Rare DSML tool-call leaks on the Messages layer
   * (#139) are instead caught and rejected for retry at the stream boundary in
   * `src/stream-response.ts`, while an explicit `protocol: 'openai'` preference
   * is still honoured for dual-endpoint models.
   */
  private isMessagesOnly(model: string, entry?: CommandCodeModel): boolean {
    if (entry !== undefined && entry.supportedEndpoints.length > 0) {
      const endpoints = entry.supportedEndpoints
      return endpoints.includes('/messages') && !endpoints.includes('/chat/completions')
    }
    return requiresMessagesEndpoint(model)
  }

  private routesToMessages(model: string, entry?: CommandCodeModel): boolean {
    if (entry !== undefined && entry.supportedEndpoints.length > 0) {
      return entry.supportedEndpoints.includes('/messages')
    }
    return requiresMessagesEndpoint(model)
  }

  /**
   * Choose the initial protocol for one request.
   *
   * Models the Provider API serves only through `/provider/v1/messages` (the
   * Claude family) take the Messages transport on any tier and even under a
   * forced `'openai'` preference: that option is documented as "prefer the
   * Provider API, still fall back", and the 400 these models answer with on
   * Chat Completions (`Model "<id>" must be called via /provider/v1/messages`)
   * is a hard refusal, not a preference to honour.
   *
   * That decision is deliberately NOT written to `protocolCache`, which is
   * keyed by gateway and API key: it depends on the model, not just the account, so
   * remembering it would pin the whole ACCOUNT to one transport and drag
   * every other model along (issue #46).
   *
   * Otherwise a fresh protocol cache entry wins, then a cached (not
   * network-fetched) billing tier of Go — the one plan without Provider API
   * access. Unknown accounts default to Chat Completions and fall back to the
   * CLI transport only after an `upgrade_required` rejection.
   */
  private resolveProtocol(connection: C, apiKey: string, model: string, entry?: CommandCodeModel, hasImages = false): CommandCodeProtocol {
    const { apiBase, protocol: forced } = connection
    if (forced === 'cli') return forced
    if (this.isMessagesOnly(model, entry)) return 'messages'
    if (forced === 'openai' || forced === 'messages') return forced
    if (this.routesToMessages(model, entry) && !(hasImages && this.shouldBypassMessagesForImages(apiBase, model))) {
      return 'messages'
    }
    const cached = this.cachedProtocol(apiBase, apiKey)
    if (cached !== undefined) return cached
    if (this.cachedBillingTierWeight(apiBase, apiKey) === GO_TIER_WEIGHT) {
      this.rememberProtocol(apiBase, apiKey, 'cli')
      return 'cli'
    }
    return 'openai'
  }


  /**
   * Fetch account, usage, credit, and subscription state from the Command
   * Code account endpoints (`/alpha/whoami`, `/alpha/usage/summary`,
   * `/alpha/billing/credits`, `/alpha/billing/subscriptions`).
   * Each endpoint degrades independently: a failed one lands in `failures`
   * while the rest still report, so a transient outage never blanks the whole
   * view. Requires a usable API key (throws `MISSING_CREDENTIAL` otherwise).
   * Pass `apiKey` to report on a specific account of a multi-account pool;
   * the default resolves the currently active account.
   *
   * Two failure modes are NOT "the network is down", and the report must say
   * so rather than let {@link classifyTotalFailure} blame the connection: a
   * key that no HTTP header can carry (a stray newline from a paste, a
   * full-width character) makes `fetch` throw a `TypeError` before any I/O,
   * for every endpoint at once, so this path runs the same local check too and
   * answers `blocked: 'invalid-key'`; and the four endpoints get the SAME
   * per-request budget as a chat call (`connection.requestTimeoutMs`, default
   * 60 s), not the catalog's 10 s probe budget, because on a slow link a 10 s
   * cap made every account query time out while chat kept working.
   */
  async getUsage(
    apiKey?: string,
    capturedConnection?: C,
    usageOptions?: { todaySince?: string | undefined },
  ): Promise<CommandCodeUsageReport> {
    const connection = capturedConnection ?? { ...this.deps.options() }
    const base = connection.apiBase
    let key: string
    try {
      key = await this.usableAccountKey(apiKey)
    } catch (error: unknown) {
      // An unusable key is a CREDENTIAL verdict, not a transport one. A
      // missing key still propagates (the caller renders the unconfigured
      // state); only the harness's own "characters no header can carry"
      // rejection — and a blank resolved key — becomes `invalid-key`.
      if (error instanceof LlmError && error.code === 'INVALID_CREDENTIAL') {
        return { failures: [error.message], blocked: 'invalid-key' }
      }
      throw error
    }
    const failures: string[] = []
    // Keep received-but-unreadable bodies separate from requests that never
    // received a response. The former used to be counted as "network".
    const failed: UsageEndpointFailure[] = []

    const getJson = async (path: string, share = true): Promise<Record<string, unknown> | undefined> => {
      try {
        // Identity and billing facts are shared with the picker's plan filter:
        // whichever surface asked for this exact URL most recently already paid
        // for it, and a 30 s old org id or plan tier is still the truth. The
        // CARD's own budget is still the one a real fetch runs under.
        // `retryOnce`: the card is the one surface with no retry chain behind
        // it, so a fast transport/5xx failure gets one more GET before the
        // report books it (see `accountJsonGet`).
        const { status, record, responseFailure } = await this.accountJsonGet(
          base,
          key,
          path,
          connection.requestTimeoutMs,
          share,
          true,
        )
        if (record === undefined) {
          failures.push(`${path}: HTTP ${status}${responseFailure ? `；${responseFailure}` : ''}`)
          failed.push(responseFailure ? { kind: 'invalid-response', status } : { kind: 'http', status })
          return undefined
        }
        return record
      } catch (error: unknown) {
        // 网络层失败带上目标与原因：反代换了端口、代理没起、API 真挂了，在
        // 这三项信息出现之前都只是同一句 `fetch failed`（issue #111）。
        const reason = transportFailureReason(error)
        const origin = httpOrigin(base)
        failures.push(`${path}: ${readableErrorText(error)}${reason === undefined ? '' : `；${reason}`}${origin === undefined ? '' : `；目标 ${origin}`}`)
        failed.push({ kind: 'transport' })
        return undefined
      }
    }

    const report: CommandCodeUsageReport = { failures }

    // 与官方命令行一致：先固定组织，再并行读取余额和订阅；汇总必须等账期起点。
    // 不使用本地自然月作为替代，订阅失败时仍让汇总独立降级。
    const whoami = await getJson(apiRoute('/whoami'))
    const { account, orgId } = parseAccountIdentity(whoami)
    if (account !== undefined) report.account = account
    const scopedPath = (path: string, since?: string): string => {
      const params = new URLSearchParams()
      if (orgId !== undefined) params.set('orgId', orgId)
      if (since !== undefined) params.set('since', since)
      const query = params.toString()
      return query ? `${path}?${query}` : path
    }
    const [credits, subscription] = await Promise.all([
      getJson(scopedPath(apiRoute('/billing/credits'))),
      getJson(scopedPath(apiRoute('/billing/subscriptions'))),
    ])
    const subData = subscription !== undefined && isRecord(subscription.data) ? subscription.data : undefined
    const rawStart = subData?.currentPeriodStart
    const periodStart = periodTimestampValue(rawStart)
    const validStart = periodStart > 0 && Number.isFinite(new Date(periodStart).getTime())
    // 保留上游时间的字符串/毫秒表示，仅编码查询值，不重算日期或时区。
    const since = validStart ? String(rawStart) : undefined
    // 官方 /v1/usage/summary?since= 只接受 Z 结尾的 UTC ISO 8601 字符串，
    // 优先使用调用方（浏览器本地时区）传入的今日零点，缺失或非法时退回宿主本地零点。
    const todaySince = isUtcIsoDatetime(usageOptions?.todaySince) ? usageOptions.todaySince : localDayStartIso()
    const todayStartMs = Date.parse(todaySince)
    // Not shared: these are the numbers on the card, and the timestamp beside
    // them must describe when they were actually read.
    const [usage, todayRaw] = await Promise.all([
      getJson(scopedPath(apiRoute('/usage/summary'), since), false),
      getJson(scopedPath(apiRoute('/usage/summary'), todaySince), false),
    ])

    // usage/summary -> totals.
    const totals = parseUsageTotals(usage)
    if (totals !== undefined) report.usage = totals
    // 只有服务端回显的 periodStart 与请求的今日零点一致时，才确认这是今日统计，
    // 避免忽略 since 参数的旧端或代理把整月汇总误报为今日消费。
    const todayTotals = parseUsageTotals(todayRaw)
    if (todayTotals !== undefined && todayTotals.periodStart === todayStartMs) {
      report.todayUsage = todayTotals
    }

    // billing/credits -> credit + window limits.
    const limits = parseCreditLimits(credits)
    if (limits !== undefined) report.credits = limits

    // billing/subscriptions -> plan identity + billing period. The credits
    // response may also carry a planId; it is the fallback when the
    // subscriptions endpoint fails.
    const creditsData = credits !== undefined && isRecord(credits.credits) ? credits.credits : undefined
    const planId = stringValue(subData?.planId) ?? stringValue(creditsData?.planId)
    if (subData !== undefined || planId !== undefined) {
      const info = planId === undefined ? undefined : subscriptionPlanInfo(planId)
      report.plan = {
        planId: planId ?? '',
        name: info?.name ?? planId ?? '',
        status: stringValue(subData?.status) ?? '',
        monthlyCredits: info?.monthlyCredits ?? null,
        currentPeriodEnd: periodTimestampValue(subData?.currentPeriodEnd),
      }
      if (validStart) report.plan.currentPeriodStart = periodStart
    }

    const blocked = classifyTotalFailure(failures, failed)
    if (blocked !== undefined) report.blocked = blocked

    return report
  }

  /**
   * Probe one account's real usage windows from `/alpha/billing/credits`. The
   * multi-account pool calls this when every account is marked exhausted: an
   * account whose windows no longer report `exceeded` is revived, and the
   * `resetAt` values feed the "earliest reset" error message.
   *
   * BOTH windows the endpoint publishes are read, not just `fiveHour`. An
   * account can have an open five-hour window and an exhausted WEEKLY quota at
   * the same time (the two are metered separately), and reading only the
   * shorter one revived such an account as "usable" — the pool then handed it
   * out, the provider rejected the request again, and the next all-marked pass
   * revived it once more (issue #51's follow-up: "切到一个不可用账号").
   * `exceeded` is therefore true when ANY published window is exceeded, and
   * `resetAt` is the LATEST reset among the exceeded ones — the binding
   * constraint, because a clear five-hour window buys nothing while the weekly
   * quota is spent.
   *
   * Returns `undefined` when the probe itself failed (transport, non-200, or a
   * payload with no window limits at all) — a failed probe never changes pool
   * state. The credit balances are deliberately NOT part of this answer: they
   * carry no reset time, and the server remains the final gate on them.
   */
  async probeWindowLimits(apiKey: string, connection: C = { ...this.deps.options() }): Promise<{ exceeded: boolean; resetAt: number } | undefined> {
    try {
      const { record: parsed } = await this.fetchJson(
        `${connection.apiBase}${apiRoute('/billing/credits')}`,
        await this.accountHeaders(apiKey),
      )
      if (parsed === undefined) return undefined
      const windowLimits = isRecord(parsed.windowLimits) ? parsed.windowLimits : undefined
      if (windowLimits === undefined) return undefined
      return windowVerdict([windowLimits.fiveHour, windowLimits.weekly].map(raw => isRecord(raw) ? parseWindowLimit(raw) : undefined))
    } catch {
      return undefined
    }
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    // 迭代器可能延后消费；调用返回时就固定连接，不能等第一次 next() 再读设置。
    const connection: C = Object.freeze({ ...this.deps.options() })
    const facts: RequestFacts<C> = {
      connection,
      // 同时捕获目录状态；旧迭代器消费不能重新绑定并撤销新来源的刷新。
      catalog: this.gatewayFacts.snapshot(connection),
      fallbackLimit: modelOutputTokenLimit(connection.apiBase, options.model),
    }
    return ownedResponseStream(options.signal, signal => this.streamWithTiming(options, signal, facts))
  }

  private async *streamWithTiming(options: GenerateOptions, signal: AbortSignal, facts: RequestFacts<C>): AsyncIterable<StreamChunk> {
    const timing = openRequestTiming(options.model, this.deps.onRequestTiming)
    let outcome: 'finished' | 'error' | 'aborted' | 'cancelled' = 'cancelled'
    let errorCode: string | undefined
    try {
      for await (const chunk of this.streamRequest({ ...options, signal }, timing, facts)) {
        if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta' || chunk.type === 'tool-call-delta') {
          timing.first('firstContentMs')
        }
        if (chunk.type === 'finish') outcome = 'finished'
        yield chunk
      }
    } catch (error) {
      outcome = options.signal?.aborted ? 'aborted' : signal.aborted ? 'cancelled' : 'error'
      if (outcome !== 'cancelled') errorCode = error instanceof LlmError ? error.code : 'unknown'
      throw error
    } finally {
      await timing.close(outcome, errorCode)
    }
  }

  /**
   * One turn, with at most one output-ceiling downshift.
   *
   * The ceiling a model accepts is not published anywhere the request can be
   * built from (see `modelOutputTokenLimit`), and the endpoint states it only
   * by refusing. That refusal is worth one retry rather than a failed turn: the
   * harness's own recovery for it — compact the context — cannot help, because
   * nothing about the context is wrong, and resending the identical request
   * would be refused identically (issue #71). Reading the stated ceiling off
   * the rejection turns one wasted turn into one, for good: it is recorded
   * process-wide, so the next request for this model is built correctly
   * without spending the round trip again.
   *
   * Only BEFORE the first chunk reaches the host. Once a delta has been
   * delivered the answer is already partly on screen, and a second request
   * would duplicate it — so from that point the error stands and says what is
   * actually wrong. One downshift per turn, and a second refusal surfaces.
   */
  private async *streamRequest(options: GenerateOptions, timing: RequestTiming, facts: RequestFacts<C>): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    const { connection } = facts
    const catalog = await facts.catalog
    options.signal?.throwIfAborted()
    const modelEntry = catalog.find(row => row.id === options.model)
    // 与 resolveModel 的默认预算共用推导，显式 maxTokens 和直接调用也不能沿用旧窗口。
    const modelMax = modelEntry === undefined ? facts.fallbackLimit : catalogModelMaxTokens(
      connection.apiBase, modelEntry, effectiveContextWindow(modelEntry.contextWindow, options.model, connection),
    )
    // 用户输出预算（issue #74）只收紧推导值，永远不能突破模型上限、学习上限或
    // 网关总上限；`0` 是省略哨兵，不是预算，`applyMaxOutputTokens()` 原样返回推导值。
    const initialMax = applyMaxOutputTokens(
      Math.min(options.maxTokens ?? Infinity, modelMax, DEFAULT_GENERATE_MAX_TOKENS),
      connection.maxOutputTokens,
    )
    const budget = { max: initialMax, sent: initialMax }
    for (let attempt = 0; ; attempt++) {
      let delivered = false
      try {
        for await (const chunk of this.streamAttempt(options, timing, connection, modelEntry, budget)) {
          delivered = true
          yield chunk
        }
        return
      } catch (error) {
        const ceiling = delivered ? undefined : outputCeilingRefusal(connection.apiBase, options.model, budget.sent, error)
        if (attempt > 0 || ceiling === undefined) throw error
        budget.max = Math.min(budget.max, ceiling)
      }
    }
  }

  private async *streamAttempt(
    options: GenerateOptions,
    timing: RequestTiming,
    connection: C,
    modelEntry: CommandCodeModel | undefined,
    budget: { max: number; sent: number },
  ): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    if (options.stop?.length) {
      // The Command Code wire format has no documented stop field; refuse
      // loudly instead of silently dropping a request field.
      throw new LlmError('Command Code adapter does not support stop sequences', 'UNSUPPORTED_OPTION')
    }
    const hasImages = options.messages.some(hasImageContent)
    // Per-call request-image resolver, set only when this request carries images.
    // Local, not an instance field: concurrent streams must never read each
    // other's resolver.
    let readImage: ReadRequestImage | undefined
    if (hasImages) {
      // Model-capability gate: only models the official registry lists with
      // Vision accept images natively. Command Code's own CLI falls back to a
      // client-side VISION side-call for text-only models; this adapter does
      // not reproduce that interactive feature, so it refuses loudly instead
      // of sending bytes to a model that cannot read them.
      if (!KNOWN_IMAGE_MODELS.has(options.model)) {
        throw new LlmError(
          `Command Code model "${options.model}" does not support image input;`
          + ' switch to a Vision-capable model (see the model registry)',
          'UNSUPPORTED_CONTENT',
        )
      }
      // Attachment seam: images arrive as durable references; resolving them
      // requires the host's attachment service.
      const attachments = this.resolveAttachments?.()
      if (attachments === undefined) {
        throw new LlmError(
          'Command Code image input requires the durable attachment service',
          'UNSUPPORTED_CONTENT',
        )
      }
      readImage = requestImages(attachments, options.signal, timing)
    }

    // The model id reaches key resolution so hosts with model→account routing
    // rules can pick the account that covers this model.
    //
    // 凭据解析与正文装配互不依赖：正文从不携带密钥，健康账号池的解析也只读内存。
    // 两者的等待时间因此重叠，而不是相加 —— 图片读取与正文 JSON 装配（这部分在
    // 带图请求里才是真正的开销）现在与账号池/凭据等待同时进行，线上字节不变。
    //
    // 通道无法提前选定：`protocolCache` 与套餐档位都按账号缓存，必须等密钥。
    // 但 {@link resolveProtocol} 里与密钥无关的三支可以先算 —— 强制 cli、只有
    // messages 端点服务的模型（Claude 家族），以及 Provider API 的默认值。
    // 猜错只多一次重建（与既有的协议回退、账号轮换同价），猜对即直接复用。
    let maxTokens = Math.min(budget.max, learnedOutputLimit(connection.apiBase, options.model))
    const builtMaxTokens = maxTokens

    const liveEfforts = modelEntry?.reasoningEfforts
    const supported = liveEfforts === undefined ? KNOWN_EFFORTS[options.model] : liveEfforts ?? []
    // The intention for this call. Which level may actually travel is decided
    // per body by {@link effortOnWire}, which pairs the snapshot with the wire
    // the body is being built for. Keeping the steps apart is what lets `off`
    // reach the two `reasoning_effort` transports — where it is a real DeepSeek
    // V4 level and where #88 depends on it — and stay out of the Messages body,
    // whose `output_config.effort` has no such value.
    const effortIntent = options.purpose === 'session-title'
      ? titleEffortIntent(connection.titleEffort, supported, options.reasoningEffort as string | undefined)
      : options.reasoningEffort as string | undefined

    const systemText = [
      options.system ?? '',
      ...options.messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content.map(blockText).filter(Boolean).join('\n')),
    ]
      .filter(Boolean)
      .join('\n\n')

    // Image budget (issue #37): the body is built from the PROJECTED history,
    // never the raw one. Rung 0 is the standing budget; a 413 below steps down
    // the ladder. The session surface owns the offload set, so an over-budget
    // history fails with `IMAGE_OFFLOAD_REQUIRED`.
    //
    // This first pass is the ACCOUNTING half only: it runs before any I/O and
    // deliberately does NOT throw. Throwing here would report an image problem
    // before the credential is resolved, and the host reacts to that error by
    // durably (irreversibly) offloading the oldest images — for a request that
    // could never have been sent because its key is missing. The one error is
    // raised below, once the credential and the real transport are known.
    const projected = projectSurfaceBudget(options, this.surfaceOffload, REQUEST_IMAGE_BUDGETS[0]!)
    let requestOptions = projected.options
    const requestCarriesImages = messagesCarryImages(requestOptions.messages)
    const buildBody = async (target: CommandCodeProtocol): Promise<Record<string, unknown>> => {
      const finishBody = timing.phase('body')
      try {
      // Per target, not per call: a protocol fallback rebuilds the body for a
      // different transport, and only the Messages endpoint requires the field.
      const omitMaxTokens = omitOutputTokens(connection.maxOutputTokens, target, options.maxTokens)
      const facts = {
        maxTokens,
        omitMaxTokens,
        effortIntent,
        reasoningEfforts: liveEfforts,
        // Reuse the lookup `stream()` already did: a model with no effort
        // levels offers nothing for the thinking switch to control.
        selectableEffort: supported !== undefined && supported.length > 0,
        systemText,
        readImage,
      }
      const built = target === 'cli'
        ? await buildCliBody(requestOptions, connection, facts)
        : target === 'messages'
          ? await buildMessagesBody(requestOptions, facts)
          : await buildOpenAIBody(requestOptions, facts)
      return built
      } finally { finishBody() }
    }

    const provisionalProtocol: CommandCodeProtocol = connection.protocol === 'cli'
      ? 'cli'
      : this.isMessagesOnly(options.model, modelEntry)
        ? 'messages'
        : connection.protocol === 'openai' || connection.protocol === 'messages'
          ? connection.protocol
          : this.routesToMessages(options.model, modelEntry)
            && !(requestCarriesImages && this.shouldBypassMessagesForImages(connection.apiBase, options.model))
            ? 'messages'
            : 'openai'
    const finishCredentials = timing.phase('credentials')
    const credentials = this.deps.resolveApiKey(connection, options.model)
    // 两条路径都可能在对方完成前失败；先挂处理器，避免其中一条的拒绝变成未处理
    // 拒绝（`await` 仍按原样重抛，错误对象与身份不变）。
    void credentials.catch(() => undefined)
    // The opt-in CLI cache mitigation (issue #64) refuses on a fact only the
    // resolved key can name — the account's transport — and it must refuse
    // BEFORE the first image read, so that one path keeps the strictly
    // sequential order it has always had. Every other request is free to
    // overlap its body with credential resolution. A budget that already asks
    // for an offload is also left sequential: its body could never be sent, so
    // reading and encoding the images first would be pure waste.
    const provisionalBody = connection.offloadSeenImagesForCache === true || projected.budgetMissing > 0
      ? undefined
      : buildBody(provisionalProtocol)
    void provisionalBody?.catch(() => undefined)
    let apiKey: string
    try { apiKey = await credentials } finally { finishCredentials() }
    options.signal?.throwIfAborted()
    // 等待期间别的请求可能刷新过目录或学到更低的上限：重算一次，让正文、指纹
    // 与实发预算描述同一个数字（循环顶部那次收紧仍然兜底）。
    maxTokens = Math.min(budget.max, learnedOutputLimit(connection.apiBase, options.model))

    // Endpoint protocol: billing/cache may know Go plan -> CLI; unknown
    // accounts default to the documented Provider Chat Completions surface
    // (`resolveProtocol()` routes Claude to Messages on Provider API access).
    let protocol: CommandCodeProtocol = this.resolveProtocol(connection, apiKey, options.model, modelEntry, requestCarriesImages)
    // Image gate, now that BOTH the credential and the real transport are known.
    //
    // - The budget half was already counted (pure) before the first I/O.
    // - The cache half applies only on the CLI transport (issue #64).
    // - The two are reported as ONE error with the larger count, exactly like
    //   the pre-batching gate: reporting only the budget first made the host
    //   offload in two rounds (and described a `cache` overflow as `budget`).
    // - Raising it here also keeps a missing credential the primary error:
    //   `await credentials` above already threw in that case, so this check is
    //   never reached for a request that cannot authenticate.
    const cacheMissing = protocol === 'cli' && connection.offloadSeenImagesForCache === true
      ? seenImageOffloadCount(requestOptions.messages, options.model)
      : 0
    const missing = Math.max(projected.budgetMissing, cacheMissing)
    if (missing > 0) {
      throw imageOffloadRequired(missing, cacheMissing > projected.budgetMissing ? 'cache' : 'budget')
    }
    // 反推 messages 端点对本次调用的拒绝（issue #84 权限拒绝 / issue #158 含图拒绝）。
    // 只活在一次 stream() 调用里，并在最终错误文案中留痕：它描述的是这一条链路，
    // 既不能缓存成整个网关的协议结论，也不该覆盖回退通道自己的失败原因。
    let priorMessagesRejection: PriorTransportRejection | undefined
    let messagesImageFallbackPending = false
    let body: Record<string, unknown> = provisionalBody !== undefined && protocol === provisionalProtocol
      ? await provisionalBody
      : await buildBody(protocol)
    // 凭据等待期间别的请求可能学到更低的上限，而正文是在那之前装配的：把新数字
    // 补写进去，指纹与实发预算才描述同一次连接。被省略的字段继续保持省略
    // （issue #74），预算本身则同步收紧，供本轮的降档与拒绝恢复读取。
    if (maxTokens !== builtMaxTokens) {
      budget.max = Math.min(budget.max, maxTokens)
      if (!omitOutputTokens(connection.maxOutputTokens, protocol, options.maxTokens)) {
        assignMaxTokens(body, protocol, maxTokens)
      }
    }
    const serializedBodies = new WeakMap<Record<string, unknown>, string>()

    // The opt-in trace now starts before the first connect attempt so a cache
    // miss can be correlated with the exact request shape that produced it.
    // The record contains hashes and counts only; see requestFingerprint().
    const trace = openStreamTrace(`${options.provider}/${options.model}`)

    // Account rotation loop: the first attempt uses the pool's active key; a
    // pre-stream 429/401 rotates to the next account (at most one attempt per
    // distinct key, hard-capped so a misbehaving hook cannot loop forever).
    // requestTimeoutMs bounds the headers wait of EACH attempt (see
    // connectGenerate); the body is account-independent, nothing has
    // streamed yet, so the switch is invisible to the caller.
    const tried = new Set<string>()
    let attemptNumber = 0
    let responseMetadata: ResponseMetadata = { protocol, headers: {} }
    const connectDeps: GenerateConnectDeps = {
      options, connection, fetchImpl: this.fetchImpl, timing,
      onResponse: (response) => {
        // Any answer from the gateway ends a header-timeout streak, whatever
        // its status: the silence being measured is over.
        this.headerTimeoutStreaks.delete(options.sessionId ?? GLOBAL_HEADER_TIMEOUT_KEY)
        responseMetadata = { protocol, headers: responseIdentifiers(response.headers) }
        const traceEffort = protocol === 'messages' ? recordOrEmpty(body.output_config).effort
          : protocol === 'cli' ? recordOrEmpty(body.params).reasoning_effort : body.reasoning_effort
        trace.record('response', {
          protocol,
          endpoint: protocolEndpoint(protocol, connection.apiBase),
          status: response.status,
          attempt: attemptNumber,
          accountsTried: tried.size,
          maxTokens,
          ...(typeof traceEffort === 'string' ? { reasoningEffort: traceEffort } : {}),
          headers: responseMetadata.headers,
        })
      },
    }
    let connected: { response: Response; cleanup: () => void } | undefined
    try {
      for (;;) {
        tried.add(apiKey)
        attemptNumber++
        responseMetadata = { protocol, headers: {} }
        // 最后一次异步装配之后再收紧，指纹、正文及实发预算必须描述同一次连接。
        const lower = Math.min(maxTokens, learnedOutputLimit(connection.apiBase, options.model))
        if (lower < maxTokens) {
          maxTokens = lower
          budget.max = Math.min(budget.max, lower)
          // The budget is still tracked even when the field is omitted (issue
          // #74): the trace and the refusal recovery read it, and a future
          // attempt on a transport that requires the field must have it. Only
          // the WIRE write is conditional.
          if (!omitOutputTokens(connection.maxOutputTokens, protocol, options.maxTokens)) assignMaxTokens(body, protocol, lower)
          serializedBodies.delete(body)
        }
        budget.sent = maxTokens
        if (trace.enabled) trace.record('request', {
          attempt: attemptNumber,
          sessionId: options.sessionId,
          ...requestFingerprint(protocol, body),
        })
        let serialized = serializedBodies.get(body)
        if (serialized === undefined) {
          const finishSerialization = timing.phase('serialization')
          // The replacer runs at the one boundary every transport and every
          // field crosses, so a lone surrogate anywhere in the body is removed
          // before it can reach the wire. Non-string values pass through the
          // identity path, and a string without surrogates is returned as-is.
          try {
            serialized = JSON.stringify(body, (_key, value: unknown) => sanitizeSurrogates(value))
          } finally { finishSerialization() }
          serializedBodies.set(body, serialized)
        }
        const attempt = await connectGenerate(connectDeps, apiKey, protocol, serialized)
        if ('response' in attempt) {
          if (messagesImageFallbackPending && protocol === 'openai') {
            this.rememberMessagesImageFallback(connection.apiBase, options.model)
          }
          connected = attempt
          break
        }
        // Route migration (command-code@1.95.0): a 404 on the CLI route means
        // this base URL predates `/v1`. Flip the process to the legacy prefix
        // and re-send the same body once; the second 404 is a real error, since
        // `fallBackToLegacyApiRoutes()` then answers false.
        if (protocol === 'cli' && attempt.status === 404 && fallBackToLegacyApiRoutes()) continue
        const providerError = parseProviderError(attempt.errText)
        // 双端点模型在 `/messages` 拒绝含图请求（issue #158，上游 command-code#1238）：
        // auto 模式下自动改走 `/chat/completions` 重试一次，且只在回退成功连上时
        // 按 `(apiBase, model)` 记住短 TTL，既保住纯文本与上游修复后的 Prompt Cache，
        // 又避免多轮含图会话每轮多打一次 400。Claude 等纯 `/messages` 模型及用户显式
        // 锁死的 `protocol: 'messages'` 不走这条回退。
        const canFallbackMessagesImage = protocol === 'messages'
          && !this.isMessagesOnly(options.model, modelEntry)
          && messagesCarryImages(requestOptions.messages)
          && isMessagesImageRejection(attempt.status, attempt.errText, providerError)
        if (canFallbackMessagesImage && connection.protocol !== 'messages') {
          priorMessagesRejection = {
            kind: 'messages-image',
            identifier: providerError.code ?? providerError.type ?? 'invalid_request_error',
          }
          messagesImageFallbackPending = true
          protocol = 'openai'
          body = await buildBody('openai')
          continue
        }
        // The Provider API is the preferred surface for non-Go accounts. If the
        // gateway says the key is on the Go plan (the only plan without API
        // access), retry the same key through /v1/generate without burning
        // the double TTFT on every later request.
        //
        // 第二类触发（issue #84）：messages 端点用 `permission_error` 拒绝。
        // 反代转发 Claude 的那条链路可能单独对该账号失效，而同一把密钥的 CLI
        // 直连仍然可用（2026-10-14 实测：GOAT 账号请求 /alpha/generate +
        // claude-haiku-5-5 正常返回）。触发面由
        // `isMessagesPermissionRejection` 收紧到 403 加结构化 permission_error，
        // 其余权限失败继续原样上报，避免把真实限制伪装成传输问题。
        //
        // The Messages surface is included, but its downgrade is NOT cached:
        // the cache is keyed by gateway and API key, and a Claude-only refusal says
        // nothing about the account's other models, so remembering it would
        // drag DeepSeek, GLM and Qwen off the Provider API for the whole TTL
        // (issue #46). A Go-plan account never reaches here in the first place
        // — its cached billing tier already routes it to the CLI transport.
        const messagesPermissionDenied = protocol === 'messages'
          && isMessagesPermissionRejection(attempt.status, providerError)
        if (
          protocol !== 'cli'
          && (messagesPermissionDenied
            || isUpgradeRequiredError(attempt.status, attempt.errText, providerError))
        ) {
          const wasMessages = protocol === 'messages'
          if (messagesPermissionDenied) {
            priorMessagesRejection = providerError.code ?? providerError.type
          }
          messagesImageFallbackPending = false
          protocol = 'cli'
          if (!wasMessages) this.rememberProtocol(connection.apiBase, apiKey, 'cli')
          requestOptions = withSurfaceOffload(
            options, this.surfaceOffload, REQUEST_IMAGE_BUDGETS[0]!,
            connection.offloadSeenImagesForCache === true ? options.model : undefined,
          )
          body = await buildBody('cli')
          continue
        }
        // Request too large (issue #37): the standing budget is only an
        // estimate — the cap also covers text and tool bytes — so one 413 steps
        // the image budget down and asks for another offload, as a durable
        // surface mutation rather than a local edit, so the extra omissions
        // survive the retry. Zero missing means the images are already gone and
        // the body is simply too big: fall through to the 413 diagnosis instead
        // of asking for an offload that cannot happen, which is also what keeps
        // the branch from looping.
        if (attempt.status === 413 && REQUEST_IMAGE_BUDGETS.length > 1) {
          const missing = this.surfaceOffload.requiredImageOffload(
            requestOptions.messages,
            coreBudget(REQUEST_IMAGE_BUDGETS[1]!),
            imageVersionBytes,
          )
          if (missing > 0) throw imageOffloadRequired(missing)
        }
        const rotate = this.deps.rotateApiKey
        // Account-scoped rejection (429/RATE_LIMITED, 401, or "this account
        // cannot serve"): retry the same body with another account when the host
        // has one. The tried set travels along so a rejection that does not mark
        // the key cannot make the pool re-offer it forever.
        const rejection = classifyAccountRejection(attempt.status, attempt.errText, providerError)
        if (
          rejection !== undefined
          && rotate !== undefined
          && options.signal?.aborted !== true
          && tried.size < MAX_ACCOUNT_ROTATIONS
        ) {
          let rotationReason = rejection.reason
          if (rotationReason === 'invalid-credential') {
            const alive = await this.isAccountKeyAlive(
              connection.apiBase,
              apiKey,
              connection.requestTimeoutMs,
              options.signal,
            )
            if (alive) rotationReason = 'unavailable'
          }
          const next = await rotate(apiKey, rotationReason, connection, options.model, {
            tried: [...tried],
            ...(rejection.resetAtMs !== undefined && { resetAtMs: rejection.resetAtMs }),
          })
          if (next !== undefined && !tried.has(next)) {
            apiKey = next
            // 降级只描述上一账号；新账号必须按自己的套餐/缓存重新选择通道。
            // 权限拒绝同理：它属于刚被换下的那把密钥，不能跟着新账号继续报。
            priorMessagesRejection = undefined
            messagesImageFallbackPending = false
            const nextProtocol = this.resolveProtocol(connection, apiKey, options.model, modelEntry, messagesCarryImages(requestOptions.messages))
            if (nextProtocol !== protocol) {
              protocol = nextProtocol
              requestOptions = withSurfaceOffload(
                options, this.surfaceOffload, REQUEST_IMAGE_BUDGETS[0]!,
                connection.offloadSeenImagesForCache === true && protocol === 'cli' ? options.model : undefined,
              )
              body = await buildBody(protocol)
            }
            continue
          }
        }
        // The provider named a window limit — or refused the request as a plain
        // throttle — and no other account could serve. The turn must fail as a
        // RATE_LIMIT carrying that reset rather than as the generic
        // `PROVIDER_HTTP_ERROR` this status maps to: the CLI accepts the
        // `RATE_LIMITED` code on ANY status, and `PROVIDER_HTTP_ERROR` sits
        // outside dsh-llm-retry's whitelist — so without this the turn dies on
        // the spot even though the provider said exactly when the same request
        // would work again.
        //
        // The two reasons keep their own wording: only a NAMED window may be
        // described as a spent window (issue #54), while a plain throttle says
        // what it is and leaves the window verdict to the pool's own diagnosis.
        // 只有明确的额度窗口保留长等待；普通限流使用独立的短重试预算。
        if (
          rejection !== undefined
          && (rejection.reason === 'rate-limit' || rejection.reason === 'throttled')
        ) {
          const reset = rejection.resetAtMs
          const wait = reset === undefined
            ? (attempt.retryAfterMs ?? 0)
            : Math.min(Math.max(1000, reset - Date.now()), RETRY_MAX_DELAY_MS)
          const when = reset === undefined ? undefined : new Date(reset).toISOString()
          const window = rejection.reason === 'rate-limit'
          throw bilingual(
            window ? 'RATE_LIMIT' : THROTTLED_CODE,
            (window
              ? 'llm-commandcode: the Command Code account is rate limited'
              : 'llm-commandcode: the Command Code account is rate limited (429)'
                + ' — the provider did not report an exhausted usage window')
              + (when === undefined ? '' : ` — the provider reports it resets at ${when}`),
            (window
                ? '当前 Command Code 账户已被限流'
                : '当前 Command Code 账户被限流（429），服务商未报告用量窗口用尽')
              + (when === undefined ? '' : `，服务商给出的重置时间为 ${when}`),
            { status: attempt.status, ...(wait > 0 && wait <= RETRY_MAX_DELAY_MS ? { providerRetryAfterMs: wait } : {}) },
          )
        }
        throw generateHttpError(
          attempt.status, attempt.errText, attempt.retryAfterMs, providerError, priorMessagesRejection,
          zdrModeFor(connection, options.model),
          canFallbackMessagesImage && connection.protocol === 'messages',
        )
      }
    } catch (error) {
      trace.record('connect-error', { message: boundTraceText(errorChain(error)), responseMetadata })
      trace.close()
      if (options.signal?.aborted) throw error
      throw failureWithRequestId(
        this.gradeHeaderTimeout(
          error, protocol, body, connection.requestTimeoutMs, options.sessionId,
          serializedBodies.get(body),
        ),
        responseMetadata,
      )
    }
    if (connected === undefined) {
      // Unreachable: the loop only exits via `break` or `throw`. The guard
      // keeps the narrowing explicit.
      throw new LlmError('Command Code API connection failed without a response', 'TRANSPORT')
    }
    const { response, cleanup } = connected
    yield* settleStreamResponse(response, {
      protocol, signal: options.signal, maxTokens,
      hasTools: (requestOptions.tools?.length ?? 0) > 0,
      apiBase: connection.apiBase, streamIdleTimeoutMs: connection.streamIdleTimeoutMs,
      cleanup, trace, timing, responseMetadata,
    })
  }
}
