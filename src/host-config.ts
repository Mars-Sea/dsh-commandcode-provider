import { normalizeApiBase } from './api-routes.ts'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { SessionTitleEffort, CommandCodeConnectionOptions } from './request-options.ts'
import { DEFAULT_API_BASE, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS } from './connection-defaults.ts'
import type { CommandCodeAccountConfig, CommandCodeModelAccountRule, CommandCodeAccountSelection } from './accounts.ts'
import type { EnrollmentRecord } from './enrollment-wire.ts'
import z from '@deepseek-ai/schemastery'
import { markVolatileFields } from './config-volatile.ts'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { MAX_TRANSPORT_MAX_RETRIES } from './transport-retry.ts'
import { CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX, isValidContextWindow, readContextWindowOverrides } from './context-window.ts'
import { OMIT_OUTPUT_TOKENS, MAX_OUTPUT_TOKEN_LIMIT, isValidMaxOutputTokens } from './output-budget.ts'
import { type CredentialRef, credentialRef } from '@deepseek-ai/dsh-credentials'
import { readModelNames } from './model-names.ts'
import { readZdrOverrides } from './zdr.ts'

export const DEFAULT_API_KEY_ENV = 'COMMANDCODE_API_KEY'

/** Default models cache path (mirrors the pi plugin's on-disk cache). */
export const DEFAULT_MODELS_CACHE_PATH = join(homedir(), '.commandcode', 'models-cache.json')

/**
 * Plugin config, validated by the same-named schemastery schema and doubling
 * as the `llm-commandcode` settings-section shape. Every field is optional:
 * a missing API key resolves through {@link Config.apiKeyEnv} at each request
 * (the web Models page writes it), with the official Command Code CLI auth
 * file (`~/.commandcode/auth.json`) as the last fallback.
 */
export interface Config {
  /** Credential reference (environment-variable name) resolved per request; defaults to `COMMANDCODE_API_KEY`. */
  apiKeyEnv?: string
  /** Literal API key override (composition config only); takes precedence over `apiKeyEnv`. */
  apiKey?: string
  /** API base; defaults to the public Command Code Provider API. */
  apiBase?: string
  /** Working directory reported to the API; defaults to the process cwd. */
  workingDir?: string
  /** Model catalog cache path; defaults to `~/.commandcode/models-cache.json`. */
  modelsCachePath?: string
  /** Milliseconds to wait for the generate response's first byte; defaults to 300s. */
  requestTimeoutMs?: number
  /** Milliseconds a stream may stall before being treated as a dead connection; defaults to 300s. */
  streamIdleTimeoutMs?: number
  /**
   * Opt-in cache mitigation for the CLI route: after this model has answered,
   * durably offload its earlier images before later turns. Old pixels then
   * require a fresh read/attachment if the model needs to inspect them again.
   * Defaults to false to preserve full image history.
   */
  offloadSeenImagesForCache?: boolean
  /**
   * Transport failures one request absorbs before the failure is surfaced;
   * defaults to 5. The route's policy allows long waits for confirmed usage
   * windows, while ordinary transient errors have a separate three-retry
   * budget. A transport failure is not
   * one of those, and after ~15.5 s of grace the wait is pure stall, so it is
   * capped here (issue #39). 0 surfaces every transport failure immediately.
   */
  transportMaxRetries?: number
  /**
   * Whether the model picker hides models above the account's subscription
   * tier; defaults to true. The filter fails open (unknown plan, billing
   * endpoint failure, or a positive on-demand credit balance all keep the
   * full catalog visible). Set false to always list every model.
   */
  filterModelsByPlan?: boolean
  /**
   * Visible-model allowlist: catalog model ids shown in pickers. Empty or
   * unset means "show everything"; applied after the subscription-tier filter.
   */
  visibleModels?: string[]
  /**
   * Per-model visibility overrides from the terminal settings page's checkbox
   * list, keyed by catalog id (`true` = listed, `false` = hidden). An id here
   * decides that model on its own; an id absent here follows `visibleModels`.
   * dsh-TUI keys a staged edit by the field's path, so the checkboxes need one
   * path per model — a map.
   */
  modelVisibility?: Record<string, boolean>
  /**
   * 自定义模型名称（issue #121）：按目录模型 id 覆盖宿主模型选择器里的显示名，
   * 值是要显示的确切文本。用于让按模型名称判断条件的外部插件（如峰谷提醒、
   * 缓存计价插件）能匹配上——默认显示名带 ` (CC)` 后缀，上游目录名还可能带
   * ` (latest)`，两者都会让这类匹配落空。
   *
   * 默认空表＝沿用 `${catalogName} (CC)`，行为不变。只改 `LlmModelInfo.name`：
   * 模型 id、请求体里的 `model`、本插件的计价与峰谷、价格表、选择器排序都不受
   * 影响（排序仍按目录原名）。设置页目录、模型分析与搜索仍显示目录原名。
   */
  modelNames?: Record<string, string>
  /**
   * 自定义上下文长度（全局值，issue #86）：宣告给宿主的上下文窗口不再取
   * 模型目录的 `context_length`，而用这个值——上下文计量、自动压缩时机与
   * 选择器上的上下文标注都跟随它。对没有 {@link contextWindowOverrides}
   * 条目的每个目录模型生效；留空（默认）跟随目录。只对目录中存在的模型
   * 生效，未知模型保持既有的「无上下文宣告」。范围 1 – 10 000 000 个整数 token。
   */
  contextWindow?: number
  /**
   * 按模型的自定义上下文长度，键为目录模型 id；优先于全局
   * {@link contextWindow}。配置校验拒绝非整数及越界值；绕过校验的程序化
   * 调用还会丢弃无效条目，按全局值、目录值的顺序回落。
   */
  contextWindowOverrides?: Record<string, number>
  /**
   * 单轮输出预算上限（issue #74）。不填（默认）＝沿用既有推导：模型公布或
   * 运行时学到的输出上限、以及网关总上限（131 072）三者取最小。填正整数＝
   * 再与推导值取最小，永远不会突破三者；越界值由配置校验拒绝。
   * 填 `0`＝**不发送** `max_tokens` 字段，把单轮输出规模交回平台自行限制——
   * 这是报告者要的「不再被硬切」，但仅 CLI（`/v1/generate`）与 OpenAI
   * （`/provider/v1/chat/completions`）两条传输支持：Anthropic Messages 端点
   * 必填该字段，缺失会被上游拒绝，因此 Claude 链路仍按推导值发送。
   * 宿主显式传入的每次调用预算（如会话标题的 64）优先于此设置。
   */
  maxOutputTokens?: number
  /**
   * Effort level session-title auxiliary calls ask for. `off` (default) keeps
   * issue #88's contract: a 64-token title budget cannot survive a thinking
   * stage, so a model that publishes `off` is asked to skip it. `low` asks for
   * the cheapest level every transport accepts — the Messages wire has no
   * `off`, and a body carrying it is refused with HTTP 400 `invalid_request`
   * (measured 2026-11-25 on `deepseek/deepseek-v4.1-flash`, which the catalog
   * now serves through `/provider/v1/messages`). `inherit` leaves the decision
   * to the caller. Whatever the policy asks for is still gated per wire, so an
   * inexpressible level omits the field instead of producing an invalid body.
   */
  titleEffort?: SessionTitleEffort
  /**
   * Extra accounts for multi-account rotation. The top-level
   * `apiKey`/`apiKeyEnv` (plus the CLI auth file) always form the first
   * (`default`) account; each entry here adds one more, and an entry with
   * neither `apiKey` nor `apiKeyEnv` is ignored. A pre-stream 429/401 marks
   * the key and the next account's key is retried transparently.
   */
  accounts?: CommandCodeAccountConfig[]
  /** 账号开通恢复日志，只保留引用与阶段。 */
  accountEnrollmentTasks?: EnrollmentRecord[]
  /**
   * Manually selected active account: a slot id — `default`, or an extra
   * account's credential reference (e.g. `COMMANDCODE_API_KEY_2`). It serves
   * whenever usable; an unknown id or an exhausted one falls back to rotation
   * order. Unset means "first usable account".
   */
  activeAccount?: string
  /**
   * Model → account routing rules, each listing catalog model ids for an
   * account slot id. A matching rule's account serves before {@link
   * activeAccount} and the passive rotation order; an unusable routed account
   * falls back, so the router is a hint, never a hard gate. First match wins.
   */
  modelAccountRules?: CommandCodeModelAccountRule[]
  /**
   * Whether to use Command Code as the backend for dsh's model-facing
   * `web_search` tool. Enabled registers a `commandcode` search provider on
   * `ctx.web` AND selects it over the shipped `deepseek-official` (or a sibling
   * plugin's pin), reusing the SAME key and apiBase as chat. Selection is the
   * `web` profile entry's volatile `searchProvider`, written through the host
   * settings service and read by `WebRuntime.search()` on the next call, so a
   * toggle change lands without a restart or a remount. Disabling gives the
   * field back to the deployment's composed value, so a sibling search plugin
   * (e.g. modsearch) keeps working (issue #26) — EXCEPT when the user layer
   * already carries someone else's explicit pin (the shipped web-search
   * settings page writes `deepseek-search-api`): that choice is never
   * displaced, and the provider stays registered but unselected. Defaults true.
   */
  webSearch?: boolean
  /**
   * Whether the Web sidebar shows the plans & quota card
   * (`sidebar.footer.action`). Defaults to false, so an unset document mounts
   * no sidebar quota surface and no background usage poll for it; the
   * dashboard cell behind it stays registered. Read by the browser client; the
   * adapter ignores it.
   */
  showSidebarQuota?: boolean
  /**
   * Whether requests enforce zero data retention: the provider then routes
   * them only through upstreams that keep no prompts/completions and never
   * train on them (its own opt-in, `CMD_ZDR=1` in the CLI / `x-cmd-zdr: 1` on
   * the Provider API). Defaults to FALSE: `zdr` changes WHERE a request is
   * served. Every chat request carries the header when enabled, and a model
   * with no ZDR-capable upstream fails with 422 `cmd_zdr_no_providers` rather
   * than losing the guarantee. ZDR capacity is priced pass-through and usually
   * costs more; the price readout keeps quoting the ordinary catalog rates
   * (the real per-request price shows in Command Code's Studio).
   */
  zdr?: boolean
  /**
   * 按目录模型 id 覆盖 ZDR（issue #155）：`false` 让该模型在全局 {@link zdr}
   * 开启时不发 `x-cmd-zdr: 1`（设置页里的「ZDR 例外模型」）；`true` 或缺省沿用
   * 全局选择。整张表只在全局开启时生效：`zdr: false` 时无效（全部放开），
   * 且 `true` 不会单独开启 ZDR——开启始终是全局 opt-in。默认空表＝行为与
   * 之前完全一致。命中例外的模型不受 ZDR 保护；设置页的「ZDR 例外模型」
   * 选择器会给每个选项标注它是否支持 ZDR。
   */
  zdrOverrides?: Record<string, boolean>
  /**
   * Language override for the `/commandcode` Host-side command's user-facing
   * copy. Host commands cannot read the client's `ctx.locale`, so this is the
   * 命令语言显式配置优先，缺省依次取 LC_ALL、LANG，无法识别时使用中文。
   */
  lang?: string
  /**
   * Wire-protocol override (issue #145). Unset/`auto` keeps the shipped
   * routing: billing and cache facts pick the transport, with the Provider API
   * as the fallback. `'openai'` prefers `/provider/v1/chat/completions`,
   * `'cli'` forces `/v1/generate`, and `'messages'` forces the Anthropic
   * Messages translation layer at `/provider/v1/messages`.
   *
   * The Messages endpoint is the one transport where a non-Claude model can
   * leak DSML tool-call markup into its thinking block and lose every replayed
   * thinking signature (issue #145), so this is the escape hatch a user needs
   * in order to leave it without patching the plugin. It relaxes routing, not
   * safety: the leak detectors fire on every transport, so switching here
   * changes the failure mode, never whether a fabricated turn is rejected.
   */
  protocol?: 'auto' | 'cli' | 'openai' | 'messages'
}

/**
 * The Config schema: every field volatile except the composition-only `apiKey`
 * secret. 0.1.7's settings forms are projected from the schema's
 * `meta.volatile` nodes, so an unmarked field would be invisible to AND
 * unwritable from the settings page. The loader also hands `apply()` a live
 * reference per marked field, so writes commit in place without remounting
 * this fiber — the `loader/volatile-update` listener at the bottom of `apply`
 * re-derives the two facts that are not re-read per request.
 */
export const Config: z<Config> = z.object(markVolatileFields({
  apiKeyEnv: z.string().role('credential-ref').default(DEFAULT_API_KEY_ENV),
  // `role('secret')` is load-bearing, not decoration: a literal key is the one
  // credential path this plugin cannot keep out of a profile Config document
  // (the page writes through the credentials seam instead), so the harness must
  // strip it from every descriptor read (`settings.describe()` runs with
  // `redactSecrets: true`). Without the role the literal rides back to the
  // browser verbatim — including on a remote-Host setup, where that is another
  // machine.
  // DELIBERATELY not volatile: no settings surface writes it (both the web
  // page and the dsh-TUI section write keys through the credentials seam), so
  // it stays composition-only, and a config-file edit to it reloading this
  // fiber is the correct behavior for a secret literal.
  apiKey: z.string().role('secret'),
  apiBase: z.string(),
  workingDir: z.string(),
  modelsCachePath: z.string(),
  requestTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS),
  streamIdleTimeoutMs: z.number().min(1).max(MAX_TIMER_DELAY_MS),
  offloadSeenImagesForCache: z.boolean().default(false),
  transportMaxRetries: z.number().min(0).max(MAX_TRANSPORT_MAX_RETRIES),
  filterModelsByPlan: z.boolean(),
  visibleModels: z.array(z.string()),
  modelVisibility: z.dict(z.boolean()),
  modelNames: z.dict(z.string()),
  // 自定义上下文长度（issue #86）：全局值与按模型覆盖共用同一边界，越界
  // 在 schema 层就被拒绝，页面输入用相同常量在输入时报错。
  contextWindow: z.number().min(CONTEXT_WINDOW_MIN).max(CONTEXT_WINDOW_MAX).step(1),
  contextWindowOverrides: z.dict(z.number().min(CONTEXT_WINDOW_MIN).max(CONTEXT_WINDOW_MAX).step(1)),
  // 输出预算（issue #74）：0 是「不发送该字段」的省略哨兵，正数是最小值上限，
  // 两者都不得超过网关总上限——用户填得更大也只会被网关拒绝。
  maxOutputTokens: z.number().min(OMIT_OUTPUT_TOKENS).max(MAX_OUTPUT_TOKEN_LIMIT).step(1),
  titleEffort: z.union(['off', 'low', 'inherit']).default('off'),
  webSearch: z.boolean().default(true),
  showSidebarQuota: z.boolean().default(false),
  accounts: z.array(z.object({
    label: z.string(),
    apiKeyEnv: z.string().role('credential-ref'),
    /** Literal key for one extra slot; see the top-level `apiKey` secret note. */
    apiKey: z.string().role('secret'),
  })),
  activeAccount: z.string(),
  // 与账户移除原子提交的清理队列，仅存引用；凭据服务失败或页面中断后可重试。
  credentialCleanupRefs: z.array(z.string().role('credential-ref')),
  accountEnrollmentTasks: z.array(z.object({
    id: z.string(), ref: z.string().role('credential-ref'),
    phase: z.union(['pending', 'naming', 'cleanup']), label: z.string(),
  })),
  modelAccountRules: z.array(z.object({
    models: z.array(z.string()),
    account: z.string(),
  })),
  // Off by default: turning it on changes which upstream serves the request
  // (and usually what it costs), so nobody gets ZDR routing by accident.
  zdr: z.boolean().default(false),
  // 按模型 ZDR 例外（issue #155）：空表＝沿用上面的全局开关。
  zdrOverrides: z.dict(z.boolean()),
  lang: z.string().pattern(/^(zh|en)$/),
  // Issue #145: the escape hatch out of the Messages translation layer. Absent
  // means `auto`, so an untouched document keeps the shipped routing.
  protocol: z.union(['auto', 'cli', 'openai', 'messages']),
}, ['apiKey']))

/** One resolution's complete request facts: connection plus credential reference. */
export interface ResolvedCommandCodeOptions extends CommandCodeConnectionOptions {
  apiKeyEnv: CredentialRef
  /** 本次调用的账号定义，与连接从同一次易变配置读取。 */
  accountSelection?: CommandCodeAccountSelection
}

/** 宿主入口总是携带账号定义；程序化连接解析仍兼容既有返回形状。 */
export type HostCommandCodeOptions = ResolvedCommandCodeOptions & {
  accountSelection: CommandCodeAccountSelection
  /** 只保留该网关配置生效期间确认过的摘要，切换后旧请求只能复用已知值。 */
  credentialDigests: Map<string, string>
}

/**
 * The one explicit resolve step from raw config to validated connection
 * facts. Programmatic construction may bypass Schemastery normalization, so
 * every default is re-judged here — for the composition entry at load and for
 * every settings-backed read.
 */
export function resolveAdapterOptions(config: Config): ResolvedCommandCodeOptions {
  return {
    apiKeyEnv: credentialRef(config.apiKeyEnv ?? DEFAULT_API_KEY_ENV),
    apiBase: normalizeApiBase(config.apiBase ?? DEFAULT_API_BASE),
    workingDir: config.workingDir ?? process.cwd(),
    modelsCachePath: config.modelsCachePath ?? DEFAULT_MODELS_CACHE_PATH,
    requestTimeoutMs: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    streamIdleTimeoutMs: config.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    offloadSeenImagesForCache: config.offloadSeenImagesForCache === true,
    filterModelsByPlan: config.filterModelsByPlan ?? true,
    visibleModels: Array.isArray(config.visibleModels)
      ? config.visibleModels.filter((id) => typeof id === 'string' && id !== '')
      : undefined,
    // Only real booleans survive: a hand-edited document can carry anything,
    // and a malformed flag must fall back to the array rather than hide a
    // model.
    modelVisibility: readModelVisibility(config.modelVisibility),
    // 自定义模型名称（issue #121）：只保留非空字符串，程序化构造绕过 schema
    // 时也清洗一次；空表读为「未设置」，显示名沿用目录名 + (CC)。
    modelNames: readModelNames(config.modelNames),
    // 自定义上下文长度：程序化构造可能绕过 schemastery 归一化，这里重新
    // 判定一次，越界或非数值回落到目录公布值（见 context-window.ts）。
    contextWindow: isValidContextWindow(config.contextWindow) ? config.contextWindow : undefined,
    contextWindowOverrides: readContextWindowOverrides(config.contextWindowOverrides),
    // 输出预算（issue #74）：程序化构造可能绕过 schemastery，这里重新判定一次，
    // 越界或非整数回落到「未设置」，而不是让请求带上一个网关会拒绝的预算。
    maxOutputTokens: isValidMaxOutputTokens(config.maxOutputTokens) ? config.maxOutputTokens : undefined,
    // 标题档位（issue #88 的补充）：枚举由 schema 收口，程序化构造可能绕过它，
    // 未知值回落到 off，而不是把一个未经校验的字符串交给连接。
    titleEffort: isSessionTitleEffort(config.titleEffort) ? config.titleEffort : 'off',
    // The connection carries the switch; the adapter enforces it on every
    // chat request rather than depending on a client-side coverage snapshot.
    zdr: config.zdr === true,
    // 按模型 ZDR 例外（issue #155）：程序化构造可能绕过 schema，这里像
    // modelVisibility 一样清洗成布尔表；无条目读为未设置。
    zdrOverrides: readZdrOverrides(config.zdrOverrides),
    // 协议覆盖（issue #145）：schema 收口了枚举，程序化构造可能绕过它，
    // 未知值回落到 auto（= 未设置），而不是把一个未经校验的字符串交给连接。
    // auto 与未设置同义，两者都不写出该字段（exactOptionalPropertyTypes）。
    ...(isProtocolOverride(config.protocol) && config.protocol !== 'auto'
      ? { protocol: config.protocol }
      : {}),
  }
}

/** Narrow a programmatic config value to the protocol override enum. */
function isProtocolOverride(
  value: unknown,
): value is 'auto' | 'cli' | 'openai' | 'messages' {
  return value === 'auto' || value === 'cli' || value === 'openai' || value === 'messages'
}

/** Narrow a programmatic config value to the title-effort enum. */
function isSessionTitleEffort(value: unknown): value is SessionTitleEffort {
  return value === 'off' || value === 'low' || value === 'inherit'
}

/**
 * Per-model visibility overrides, cleaned for the adapter: a non-object or a
 * non-boolean entry is dropped rather than reaching the picker filter, and an
 * all-empty map reads as no map. Returns a fresh id → boolean map, or
 * undefined when nothing is set.
 */
function readModelVisibility(raw: unknown): Readonly<Record<string, boolean>> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const entries = Object.entries(raw).filter(
    (entry): entry is [string, boolean] => entry[0] !== '' && typeof entry[1] === 'boolean',
  )
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}
