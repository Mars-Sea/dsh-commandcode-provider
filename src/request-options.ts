import type { GenerateOptions as HarnessGenerateOptions } from '@deepseek-ai/dsh-llm'
import type { CommandCodeProtocol } from './stream-response.ts'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'

// Producers own the newer engine's purpose registry. A forwarding adapter must
// also accept calls from producers whose type augmentation is not imported here.
// Omit keeps this shape usable with older, non-generic GenerateOptions too.
export type GenerateOptions = Omit<HarnessGenerateOptions, 'purpose'> & { purpose?: string }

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
 * Effort level the session-title auxiliary call asks for.
 *
 * `off` (default) keeps #88's contract: 64 output tokens cannot survive a
 * thinking stage, so a model that publishes `off` is asked to skip it.
 * `low` asks for the cheapest level that every transport accepts (the Messages
 * wire has no `off`), at the cost of some thinking tokens. `inherit` leaves the
 * decision to the caller.
 */
export type SessionTitleEffort = 'off' | 'low' | 'inherit'
