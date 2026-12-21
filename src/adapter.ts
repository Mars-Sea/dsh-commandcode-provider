/**
 * DeepSeek Harness LLM adapter for the Command Code Provider API.
 *
 * Ported from pi-commandcode-provider@0.5.1 (MIT). This is an unofficial,
 * community-maintained integration; you need your own Command Code account
 * and API key or subscription, and Command Code's terms apply.
 *
 * 负责目录投影、请求快照与出流前调度。正文编码、连接、响应结算和账户查询
 * 分别由 request-body、generate-connection、stream-response、account-usage 负责。
 * The wire protocol is reverse-engineered from official Command Code releases
 * and pinned by `tests/adapter.test.ts`.
 *
 * The adapter is deliberately free of cordis/schemastery: it receives a
 * per-request options thunk and an API-key resolver from the plugin entry
 * (src/index.ts), so a settings change reaches the very next request.
 */

import { decideGenerateRejection, modelRoutes, protocolBeforeAccount } from './request-policy.ts'
import { readAccountUsage } from './account-usage.ts'
import type { CommandCodeConnectionOptions, ResolveAttachments, GenerateOptions } from './request-options.ts'
import {
  type SurfaceImagePolicy, ENGINE_IMAGE_POLICY, priceRequestImage, type ReadRequestImage, requestImages,
  projectSurfaceBudget, REQUEST_IMAGE_BUDGETS, seenImageOffloadCount, imageOffloadRequired,
  withSurfaceOffload, coreBudget, imageVersionBytes,
} from './request-images.ts'
import { hasImageContent, blockText, messagesCarryImages } from './message-codecs.ts'
import { titleEffortIntent, buildCliBody, buildMessagesBody, buildOpenAIBody, assignMaxTokens } from './request-body.ts'
import type { CommandCodeUsageReport } from './usage-types.ts'
import { windowVerdict, parseWindowLimit } from './usage-parser.ts'
import { type GenerateConnectDeps, connectGenerate, HeaderTimeoutHistory, providerSessionId } from './generate-connection.ts'
export { headersTimeoutAdvice, projectSlugFromPath } from './generate-connection.ts'
export type { SurfaceImagePolicy } from './request-images.ts'
export type { CommandCodeConnectionOptions, ResolveAttachments, SessionTitleEffort } from './request-options.ts'
export type { CommandCodeCredits, UsageBlockReason, CommandCodeUsageReport } from './usage-types.ts'
export { windowVerdict } from './usage-parser.ts'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { waitForResult } from './abortable.ts'
import { AccountHttp } from './account-http.ts'
import { COMMAND_CODE_CLI_VERSION, MODELS_TIMEOUT_MS } from './connection-defaults.ts'
export { COMMAND_CODE_CLI_VERSION, DEFAULT_API_BASE, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS } from './connection-defaults.ts'
import { IDENTITY_ENCODING_HEADER } from './response-encoding.ts'
import { modelIsVisible } from './model-visibility.ts'
import { disambiguatedModelNames, effectiveModelName } from './model-names.ts'
import { effectiveContextWindow } from './context-window.ts'
import { zdrModeFor } from './zdr.ts'
import { applyMaxOutputTokens, omitOutputTokens, MAX_OUTPUT_TOKEN_LIMIT } from './output-budget.ts'
import { bilingual, generateHttpError, type AccountRotationReason, type PriorTransportRejection } from './provider-errors.ts'
export type { AccountRotationReason } from './provider-errors.ts'
import { ownedResponseStream, settleStreamResponse, responseIdentifiers, failureWithRequestId, type CommandCodeProtocol, type ResponseMetadata } from './stream-response.ts'

import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'

import {
  attributionHeaders,
  LlmAdapter,
  LlmError,
  ReasoningEffortId,
  errorChain,
  resolveRetryPolicy,
  type ImageBlock,
  type LlmImageRequestPricing,
  type ResolvedRetryPolicy,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { RETRY_MAX_DELAY_MS } from './accounts.ts'
import { assertUsableApiKey } from './api-key.ts'
import { requestImageTarget } from './image-request.ts'
import { allowanceTierForWeight } from './model-prices.ts'
import { boundTraceText, openStreamTrace } from './stream-trace.ts'
import { openRequestTiming, type RequestTiming, type RequestTimingSink } from './request-timing.ts'
import { THROTTLED_CODE } from './transient-retry.ts'
import { isRecord, numberValue, stringValue, recordOrEmpty } from './wire-guards.ts'
import { apiRoute, fallBackToLegacyApiRoutes, normalizeApiBase } from './api-routes.ts'

import {
  KNOWN_EFFORTS,
  KNOWN_IMAGE_MODELS,
  capabilityDescription,
  compareByPlan,
  modelBadge,
  modelVisibleForAnyAccount,
  subscriptionPlanInfo,
  type CommandCodeBillingAccess,
} from './capabilities.ts'

import {
  GatewayFacts,
  catalogModelMaxTokens,
  mergeCapabilityView,
  modelOutputTokenLimit,
  learnedOutputLimit,
  outputCeilingRefusal,
  type CommandCodeModel,
} from './gateway-facts.ts'
export { DEFAULT_MAX_OUTPUT_TOKENS, MODEL_CATALOG_TTL_MS } from './gateway-facts.ts'

// ---------------------------------------------------------------------------
// Request / connection defaults (protocol constants). The model/plan/deal
// capability snapshot lives in ./capabilities.ts — the sync-only surface.
// ---------------------------------------------------------------------------
/**
 * The output budget this bundle asks for, and the ceiling it will never exceed.
 * The figure and its probe evidence live in `./output-budget.ts` — the module
 * the browser settings page also bounds its input by — and are re-exported here
 * under the historical name so existing importers are unaffected.
 */
export const DEFAULT_GENERATE_MAX_TOKENS = MAX_OUTPUT_TOKEN_LIMIT

/** How long the picker's plan-filter billing facts stay cached before refetching. */
export const BILLING_ACCESS_TTL_MS = 5 * 60_000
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
  resolveApiKey: (connection: C, model?: string, signal?: AbortSignal) => Promise<string>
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
    signal?: AbortSignal,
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

// null 表示服务端明确禁用，只有字段缺失才允许静态快照补全。
function modelEfforts(id: string, entry?: CommandCodeModel) {
  const live = entry?.reasoningEfforts
  return live === undefined ? KNOWN_EFFORTS[id] : live ?? []
}

interface RequestFacts<C> {
  connection: C
  modelEntry: Promise<CommandCodeModel | undefined>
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
      this.http.fetchJson(`${source.apiBase}/provider/v1/models`, headers, MODELS_TIMEOUT_MS),
      this.http.fetchJson(`${source.apiBase}/provider/v1/models?view=client`, headers, MODELS_TIMEOUT_MS),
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
  private readonly http: AccountHttp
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
    return sha256Hex(JSON.stringify([apiBase, apiKey]))
  }
  private readonly headerTimeouts = new HeaderTimeoutHistory()

  constructor(private readonly deps: CommandCodeAdapterDeps<C>) {
    super()
    // Late-bind the default instead of capturing the constructor-time function:
    // a host plugin may patch `globalThis.fetch` AFTER this adapter is built
    // (billion-context installs its prompt-compression interceptor during DSH
    // startup), and a captured reference silently bypassed it — long sessions
    // then overflowed the model window on the uncompressed history (issue #119).
    // Explicit injection is unchanged; it remains the test/custom seam.
    this.fetchImpl = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.http = new AccountHttp(this.fetchImpl)
    this.resolveAttachments = deps.resolveAttachments
    this.surfaceOffload = deps.imageOffload ?? ENGINE_IMAGE_POLICY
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
  private connectionOptions(): C {
    const options = this.deps.options()
    return { ...options, apiBase: normalizeApiBase(options.apiBase) }
  }

  override async listModels(
    provider: string,
    opts?: { unfiltered?: boolean; catalogNames?: boolean },
  ): Promise<readonly LlmModelInfo[]> {
    return this.catalogModels(provider, this.connectionOptions(), opts)
  }

  /** 编辑器的额度和未筛选目录必须使用同一份网关与账户定义。 */
  async editorCatalog(provider: string) {
    const connection = this.connectionOptions()
    const keys = await this.poolAccountKeys(connection)
    if (this.connectionOptions().apiBase !== connection.apiBase) throw new Error('网关已变更，请刷新模型目录。')
    const [bracket, models] = await Promise.all([
      this.allowanceForKeys(connection, keys),
      this.catalogModels(provider, connection, { unfiltered: true, catalogNames: true }),
    ])
    return { models, bracket }
  }

  private async catalogModels(provider: string, connection: C, opts?: { unfiltered?: boolean; catalogNames?: boolean }): Promise<readonly LlmModelInfo[]> {
    const { rows, names } = await this.catalogRows(connection, opts?.unfiltered === true)
    const toInfo = (model: CommandCodeModel) => {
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
    return rows.map(toInfo)
  }

  /** 分析和选择器共享同一次目录读取、同名消歧与可见性判断。 */
  async listAnalysisModels() {
    const connection = this.connectionOptions()
    const { rows, names } = await this.catalogRows(connection, false, true)
    return rows.map(row => ({
      id: row.id,
      name: names.get(row.id) ?? row.name,
      contextWindow: effectiveContextWindow(row.contextWindow, row.id, connection) ?? null,
      images: KNOWN_IMAGE_MODELS.has(row.id),
      efforts: [...(modelEfforts(row.id, row) ?? [])],
    }))
  }

  private async catalogRows(connection: C, unfiltered: boolean, requireCatalog = false) {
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
    // 网关不接受原始空目录；过滤后为空才是合法的空结果。
    if (requireCatalog && catalog.length === 0) throw new Error('模型目录暂不可用')
    const names = disambiguatedModelNames(catalog)
    // Unfiltered: the settings page's catalog endpoint serves the full catalog
    // so the filter editor can always offer every model. Sort on the CATALOG
    // rows (before the display name is applied) so custom names cannot reorder
    // the picker (issue #121).
    if (unfiltered) return { rows: catalog.sort(compareByPlan), names }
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
    const allow = new Set(Array.isArray(visible) ? visible.filter((id) => typeof id === 'string' && id !== '') : [])
    const overrides = connection.modelVisibility
    // The picker renders rows in the order returned: sort by plan tier
    // (Go first, … Provider last) so the models a Go-plan user can actually
    // use lead the list, then alphabetically within each tier. Sorting happens
    // on the CATALOG rows, before `toInfo` applies a custom display name, so
    // renaming a model never changes its position (issue #121).
    const rows = catalog
      .filter((model) => modelVisibleForAnyAccount(model.id, accesses))
      .filter((model) => modelIsVisible(model.id, allow, overrides))
      .sort(compareByPlan)
    return { rows, names }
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
    const connection = this.connectionOptions()
    return this.allowanceForKeys(connection, await this.poolAccountKeys(connection))
  }

  private async allowanceForKeys(connection: C, keys: readonly string[]) {
    const accesses = await this.loadPoolBillingAccess(connection, keys)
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
    const connection = this.connectionOptions()
    const warmCatalog = this.gatewayFacts.knownCatalog(connection)
    const warmEntry = warmCatalog.find((m) => m.id === model)
    const catalog = warmEntry !== undefined
      ? warmCatalog
      : await this.gatewayFacts.refresh(connection, signal)
    const entry = warmEntry ?? catalog.find((m) => m.id === model)
    const catalogName = entry === undefined
      ? undefined
      : (disambiguatedModelNames(catalog).get(entry.id) ?? entry.name)

    const efforts = modelEfforts(model, entry)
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
  private async usableAccountKey(apiKey: string | undefined, connection: C): Promise<string> {
    const raw = apiKey ?? (await this.deps.resolveApiKey(connection))
    const named = (connection as { apiKeyEnv?: unknown }).apiKeyEnv
    const ref = typeof named === 'string' && named !== '' ? named : 'the stored credential'
    return assertUsableApiKey(raw, 'llm-commandcode', ref)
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
   * Every account's billing facts behind the picker's plan filter, in the
   * pool's rotation order and cached per key for {@link BILLING_ACCESS_TTL_MS}
   * (so the extra accounts cost their three requests once per TTL, not once
   * per picker load). `undefined` means the filter cannot be evaluated at all
   * — no key resolved — which {@link modelVisibleForAnyAccount} reads as
   * "show everything".
   */
  private async loadPoolBillingAccess(connection: C, captured?: readonly string[]): Promise<readonly (CommandCodeBillingAccess | undefined)[] | undefined> {
    const keys = captured ?? await this.poolAccountKeys(connection)
    if (keys.length === 0) return undefined
    return Promise.all(keys.map((key) => this.loadBillingAccessForKey(connection, key)))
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
  private async loadBillingAccessForKey(connection: C, apiKey: string): Promise<CommandCodeBillingAccess | undefined> {
    const apiBase = connection.apiBase
    const cacheKey = this.accountCacheKey(apiBase, apiKey)
    const cached = this.billingAccess.get(cacheKey)
    if (cached !== undefined && Date.now() - cached.at < BILLING_ACCESS_TTL_MS) return cached.value
    const existing = this.billingAccessInflight.get(cacheKey)
    if (existing !== undefined) return existing
    const inflight = this.fetchBillingAccess(connection, apiKey)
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

  private accountJsonGet(apiBase: string, apiKey: string, path: string, timeoutMs: number, share = true, retryOnce = false) {
    return this.http.get(this.accountCacheKey(apiBase, apiKey), apiBase + path, this.accountHeadersFor(apiKey), timeoutMs, share, retryOnce)
  }

  /**
   * 401 二次核实：在把账户永久标为 `invalid-credential` 之前直连查一次 `/v1/whoami`（不走共享缓存）。
   * 仅当 whoami 明确返回 2xx 时判定密钥仍然有效，避免偶发网关 401 误伤正常账号。
   */
  private async isAccountKeyAlive(
    apiBase: string,
    apiKey: string,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    signal?.throwIfAborted()
    try {
      // 身份复核只属于当前尝试，既不共享用量缓存，也不应在取消后继续探测。
      const limit = Math.min(timeoutMs, 5_000)
      const timeout = AbortSignal.timeout(limit)
      const answer = await this.http.fetchJson(
        apiBase + apiRoute(apiBase, '/whoami'), this.accountHeadersFor(apiKey), limit,
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      )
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
  private async fetchBillingAccess(connection: C, apiKey: string): Promise<CommandCodeBillingAccess | undefined> {
    const apiBase = connection.apiBase
    try {
      // Validate once, then address the shared per-account records by the key
      // that will actually travel: a usage-report run seconds ago may already
      // have read all three endpoints about this same account.
      const key = await this.usableAccountKey(apiKey, connection)
      // Billing probe fails open silently: any non-record is "unknown".
      const getJson = async (path: string): Promise<Record<string, unknown> | undefined> =>
        (await this.accountJsonGet(apiBase, key, path, MODELS_TIMEOUT_MS)).record
      const whoami = await getJson(apiRoute(apiBase, '/whoami'))
      const orgData = whoami && isRecord(whoami.org) ? whoami.org : undefined
      const orgId = orgData === undefined ? undefined : stringValue(orgData.id)
      const [subscription, credits] = await Promise.all([
        getJson(orgId === undefined
          ? apiRoute(apiBase, '/billing/subscriptions')
          : `${apiRoute(apiBase, '/billing/subscriptions')}?orgId=${encodeURIComponent(orgId)}`),
        getJson(apiRoute(apiBase, '/billing/credits')),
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

  private resolveProtocol(
    connection: C,
    apiKey: string | undefined,
    model: string,
    entry?: CommandCodeModel,
    hasImages = false,
    preferChat = false,
  ): CommandCodeProtocol {
    const { apiBase } = connection
    const selected = protocolBeforeAccount(connection.protocol, modelRoutes(model, entry),
      hasImages && this.shouldBypassMessagesForImages(apiBase, model), preferChat)
    if (selected !== undefined) return selected
    if (apiKey === undefined) return 'openai'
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
   * Code account endpoints (`/v1/whoami`, `/v1/usage/summary`,
   * `/v1/billing/credits`, `/v1/billing/subscriptions`).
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
   * answers `blocked: 'invalid-key'`; and the five endpoints get the SAME
   * per-request budget as a chat call (`connection.requestTimeoutMs`, default
   * 60 s), not the catalog's 10 s probe budget, because on a slow link a 10 s
   * cap made every account query time out while chat kept working.
   */
  async getUsage(
    apiKey?: string,
    capturedConnection?: C,
    usageOptions?: { todaySince?: string | undefined },
  ): Promise<CommandCodeUsageReport> {
    const connection = capturedConnection ?? this.connectionOptions()
    let base: string
    try { base = normalizeApiBase(connection.apiBase) }
    catch { return { failures: ['apiBase 不能包含用户名或密码，请改用凭据设置。'] } }
    let key: string
    try {
      key = await this.usableAccountKey(apiKey, connection)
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
    return readAccountUsage(base, usageOptions, (path, share) =>
      this.accountJsonGet(base, key, path, connection.requestTimeoutMs, share, true))
  }

  /**
   * Probe one account's real usage windows from `/v1/billing/credits`. The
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
  async probeWindowLimits(apiKey: string, connection: C = this.connectionOptions(), signal?: AbortSignal): Promise<{ exceeded: boolean; resetAt: number } | undefined> {
    try {
      const { record: parsed } = await this.http.fetchJson(
        `${connection.apiBase}${apiRoute(connection.apiBase, '/billing/credits')}`,
        this.accountHeadersFor(await this.usableAccountKey(apiKey, connection)),
        MODELS_TIMEOUT_MS,
        signal && AbortSignal.any([signal, AbortSignal.timeout(MODELS_TIMEOUT_MS)]),
      )
      signal?.throwIfAborted()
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
    const connection: C = Object.freeze(this.connectionOptions())
    const facts: RequestFacts<C> = {
      connection,
      // 同时捕获目录状态；旧迭代器消费不能重新绑定并撤销新来源的刷新。
      modelEntry: this.gatewayFacts.snapshotModel(connection, options.model),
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
    const modelEntry = await waitForResult(facts.modelEntry, options.signal)
    options.signal?.throwIfAborted()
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
    const budget: { max: number; sent?: number } = { max: initialMax }
    for (let attempt = 0; ; attempt++) {
      let delivered = false
      try {
        for await (const chunk of this.streamAttempt(options, timing, connection, modelEntry, budget)) {
          delivered = true
          yield chunk
        }
        return
      } catch (error) {
        const ceiling = delivered || budget.sent === undefined ? undefined : outputCeilingRefusal(connection.apiBase, options.model, budget.sent, error)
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
    budget: { max: number; sent?: number },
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
    // Messages has no `off` effort, and DeepSeek on that endpoint thinks even
    // when `thinking` is omitted. A 64-token title call then ends at max_tokens
    // with only reasoning (live repro), so the title stays on the first-prompt
    // fallback forever. Title calls are one-shot and gain nothing from the
    // Messages prompt cache; when `off` is the intent, let a dual-endpoint model
    // take Chat Completions (its reasoning_effort:'off' is real), while normal
    // turns keep Messages for caching (#142).
    const preferChatForTitle = options.purpose === 'session-title' && effortIntent === 'off'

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

    const provisionalProtocol = this.resolveProtocol(connection, undefined, options.model, modelEntry, requestCarriesImages, preferChatForTitle)
    const finishCredentials = timing.phase('credentials')
    const credentials = this.deps.resolveApiKey(connection, options.model, options.signal)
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
    try { apiKey = await waitForResult(credentials, options.signal) } finally { finishCredentials() }
    options.signal?.throwIfAborted()
    // 等待期间别的请求可能刷新过目录或学到更低的上限：重算一次，让正文、指纹
    // 与实发预算描述同一个数字（循环顶部那次收紧仍然兜底）。
    maxTokens = Math.min(budget.max, learnedOutputLimit(connection.apiBase, options.model))

    // Endpoint protocol: billing/cache may know Go plan -> CLI; unknown
    // accounts default to the documented Provider Chat Completions surface
    // (`resolveProtocol()` routes Claude to Messages on Provider API access).
    let protocol: CommandCodeProtocol = this.resolveProtocol(connection, apiKey, options.model, modelEntry, requestCarriesImages, preferChatForTitle)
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
    let body: Record<string, unknown> = await waitForResult(
      provisionalBody !== undefined && protocol === provisionalProtocol ? provisionalBody : buildBody(protocol),
      options.signal,
    )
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
    const resolvedProviderSessionId = providerSessionId(options.sessionId)
    const connectDeps: GenerateConnectDeps = {
      options, connection, sessionId: resolvedProviderSessionId, fetchImpl: this.fetchImpl, timing, headerTimeouts: this.headerTimeouts,
      onResponse: (response, endpoint) => {
        responseMetadata = { protocol, headers: responseIdentifiers(response.headers) }
        const traceEffort = protocol === 'messages' ? recordOrEmpty(body.output_config).effort
          : protocol === 'cli' ? recordOrEmpty(body.params).reasoning_effort : body.reasoning_effort
        trace.record('response', {
          protocol,
          endpoint,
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
        options.signal?.throwIfAborted()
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
        if (omitOutputTokens(connection.maxOutputTokens, protocol, options.maxTokens)) delete budget.sent
        else budget.sent = maxTokens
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
        const decision = decideGenerateRejection(
          attempt, protocol, connection, modelRoutes(options.model, modelEntry).onlyMessages,
          protocol === 'messages' && messagesCarryImages(requestOptions.messages),
        )
        if (decision.kind === 'legacy') {
          fallBackToLegacyApiRoutes(connection.apiBase)
          continue
        }
        if (decision.kind === 'openai') {
          priorMessagesRejection = {
            kind: decision.reason === 'overloaded' ? 'messages-overloaded' : 'messages-image',
            identifier: decision.identifier,
          }
          // 仅含图拒绝写 10 分钟图片旁路记忆；通道过载属于瞬时拥塞，不缓存成图片不兼容。
          messagesImageFallbackPending = decision.reason === 'image'
          protocol = 'openai'
          body = await waitForResult(buildBody('openai'), options.signal)
          continue
        }
        if (decision.kind === 'cli') {
          if (decision.permission) priorMessagesRejection = decision.error.code ?? decision.error.type
          messagesImageFallbackPending = false
          protocol = 'cli'
          if (decision.remember) this.rememberProtocol(connection.apiBase, apiKey, 'cli')
          requestOptions = withSurfaceOffload(
            options, this.surfaceOffload, REQUEST_IMAGE_BUDGETS[0]!,
            connection.offloadSeenImagesForCache === true ? options.model : undefined,
          )
          body = await waitForResult(buildBody('cli'), options.signal)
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
        const { rejection, error: providerError } = decision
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
          // 轮换回调会改变账户池。即便底层请求忽略取消，也不能再发起轮换。
          options.signal?.throwIfAborted()
          const next = await waitForResult(rotate(apiKey, rotationReason, connection, options.model, {
            tried: [...tried],
            ...(rejection.resetAtMs !== undefined && { resetAtMs: rejection.resetAtMs }),
          }, options.signal), options.signal)
          options.signal?.throwIfAborted()
          if (next !== undefined && !tried.has(next)) {
            apiKey = next
            // 降级只描述上一账号；新账号必须按自己的套餐/缓存重新选择通道。
            // 权限拒绝同理：它属于刚被换下的那把密钥，不能跟着新账号继续报。
            priorMessagesRejection = undefined
            messagesImageFallbackPending = false
            const nextProtocol = this.resolveProtocol(connection, apiKey, options.model, modelEntry, messagesCarryImages(requestOptions.messages), preferChatForTitle)
            if (nextProtocol !== protocol) {
              protocol = nextProtocol
              requestOptions = withSurfaceOffload(
                options, this.surfaceOffload, REQUEST_IMAGE_BUDGETS[0]!,
                connection.offloadSeenImagesForCache === true && protocol === 'cli' ? options.model : undefined,
              )
              body = await waitForResult(buildBody(protocol), options.signal)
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
          decision.imageRejected && connection.protocol === 'messages',
        )
      }
    } catch (error) {
      trace.record('connect-error', { message: boundTraceText(errorChain(error)), responseMetadata })
      trace.close()
      if (options.signal?.aborted) throw error
      throw failureWithRequestId(error, responseMetadata)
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
