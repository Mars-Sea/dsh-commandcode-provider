/**
 * dsh-commandcode-provider — DeepSeek Harness LLM provider plugin for Command
 * Code (unofficial; ported from pi-commandcode-provider@0.5.1, MIT).
 *
 * Registers the `commandcode` provider route on `ctx.llm` and declares it in
 * the configurable-provider directory, so the web Models page shows a
 * "Command Code" card and the model picker lists the live catalog. Connection
 * facts are resolved per request from the live profile Config (volatile
 * fields, unwrapped per read) and the credential seam, so a changed key,
 * endpoint or cache path reaches the next request without a restart.
 *
 * ```yaml
 * - id: llm-commandcode
 *   name: "@mars-sea/dsh-commandcode-provider"
 *   config:
 *     apiKeyEnv: COMMANDCODE_API_KEY
 * ```
 *
 * The `name` is the full package specifier as installed in the profile's
 * node_modules: the loader imports it as a module, and pnpm links packages by
 * their true (scoped) name — a bare `dsh-commandcode-provider` fails to
 * resolve (ERR_MODULE_NOT_FOUND) and crashes the app on boot. The value must
 * be quoted in YAML: an unquoted scalar starting with `@` fails to parse.
 *
 * @module dsh-commandcode-provider
 */

import { Config, type HostCommandCodeOptions, resolveAdapterOptions, DEFAULT_API_KEY_ENV } from './host-config.ts'
export { DEFAULT_MODELS_CACHE_PATH, Config, type ResolvedCommandCodeOptions, resolveAdapterOptions } from './host-config.ts'
import { installCostProjection } from './cost-projection.ts'
import { createAnalyticsReader } from './analytics-history.ts'

import type { Context } from '@deepseek-ai/cordis'
// Type-only: pulls the `ctx.web` service merge into this program. The selection
// itself is typed through `src/web-search.ts`.
import type {} from '@deepseek-ai/dsh-web'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import type {} from '@deepseek-ai/dsh-settings'
import { CommandCodeAdapter, resolveAuthFileApiKey } from './adapter.ts'
import { assertUsableApiKey } from './api-key.ts'
import type { AccountRotationReason } from './adapter.ts'
import { CommandCodeAccountPool, captureAccountSelection } from './accounts.ts'
import type { CommandCodeAccountSlot, CommandCodeModelAccountRule } from './accounts.ts'
import { applyCommands } from './commands.ts'
import { applyUsageRemote } from './usage-remote.ts'
import { probeCommandCode } from './service-probe.ts'
import type { CommandCodeCatalog } from './usage-wire.ts'
import { CommandCodeLoginFlow, loginCredentialRef } from './login.ts'
import type { CommandCodeLoginCredentials } from './login.ts'
import { AccountEnrollmentManager, type EnrollmentSettings } from './enrollment.ts'
import { pickCommandLocale, type LocaleId } from './command-locales.ts'
import { CommandCodeSearchProvider, createCommandCodeSearchSelection } from './web-search.ts'
import type { WebSearchSelectionHandle, WebSelectionLogger, WebSelectionSettings } from './web-search.ts'
import { applyCommandCodeTuiSettings } from './tui-settings.ts'
import { KNOWN_PLANS, supportsZeroDataRetention } from './capabilities.ts'
import { isVolatileRef, unwrapVolatileConfig } from './config-volatile.ts'
import { DEFAULT_API_BASE } from './connection-defaults.ts'
import { normalizeApiBase } from './api-routes.ts'
import { registerRetryHooks } from './host-retry.ts'
import { readAccountReports } from './account-reports.ts'

export {
  COMMAND_CODE_CLI_VERSION,
  DEFAULT_API_BASE,
  DEFAULT_GENERATE_MAX_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  CommandCodeAdapter,
  BILLING_ACCESS_TTL_MS,
  projectSlugFromPath,
  resolveAuthFileApiKey,
} from './adapter.ts'
export {
  KNOWN_EFFORTS,
  KNOWN_IMAGE_MODELS,
  KNOWN_THINKING_MODELS,
  KNOWN_NON_ZDR_MODELS,
  KNOWN_PLANS,
  KNOWN_SUBSCRIPTION_PLANS,
  KNOWN_DEALS,
  KNOWN_PEAK_PRICING,
  PLAN_LABELS,
  PLAN_ORDER,
  capabilityDescription,
  compareByPlan,
  dealLabel,
  formatContext,
  modelVisibleInPlan,
  peakPricingLabel,
  peakPricingState,
  planLabel,
  subscriptionPlanInfo,
  supportsZeroDataRetention,
} from './capabilities.ts'
import { modelAllowanceFor } from './model-prices.ts'
export type { CommandCodeAdapterDeps, CommandCodeConnectionOptions, CommandCodeUsageReport, ResolveAttachments } from './adapter.ts'
export type { CommandCodeBillingAccess } from './capabilities.ts'
export { applyCommands, commandDefinition } from './commands.ts'
export type { CommandCodeCommandDeps } from './commands.ts'
export { applyUsageRemote, CommandCodeUsageService } from './usage-remote.ts'
export type { CommandCodeUsageDeps, LoginFlowFacade } from './usage-remote.ts'
export { USAGE_REPORT_ENDPOINT, usageReportSchema } from './usage-wire.ts'
export type { CommandCodeAccountUsage, CommandCodeAccountsReport } from './usage-wire.ts'
export {
  LOGIN_BEGIN_ENDPOINT,
  LOGIN_STATUS_ENDPOINT,
  LOGIN_CANCEL_ENDPOINT,
  parseLoginStatus,
  loginStatusSchema,
} from './login-wire.ts'
export type {
  CommandCodeLoginStatus,
  CommandCodeLoginFailureReason,
} from './login-wire.ts'
export {
  LOGIN_TIMEOUT_MS,
  LOGIN_START_PORT,
  LOGIN_MAX_PORT_ATTEMPTS,
  LOGIN_BODY_LIMIT_BYTES,
  LOGIN_ALLOWED_ORIGINS,
  buildCommandAuthUrl,
  studioBaseForApiBase,
  validateCommandApiKey,
  CommandCodeLoginFlow,
} from './login.ts'
export type {
  CommandCodeLoginCredentials,
  CommandCodeLoginFlowDeps,
  ApiKeyValidation,
} from './login.ts'
export { CommandCodeAccountPool, accountUsable, selectActiveAccount, matchModelRule, selectAccountForModel } from './accounts.ts'
export type { CommandCodeAccountConfig, CommandCodeAccountSlot, CommandCodeAccountState, CommandCodeModelAccountRule } from './accounts.ts'
export { CommandCodeSearchProvider, COMMANDCODE_SEARCH_PROVIDER_ID, DEFAULT_WEB_SEARCH_PROVIDER_ID, WEB_SELECTION_NAMESPACE, createCommandCodeSearchSelection, commandCodeSearchSelection } from './web-search.ts'
export type { CommandCodeSearchSelection, WebSearchSelectionHandle, WebSelectionSettings, WebSelectionLogger } from './web-search.ts'
export type { CommandCodeSearchProviderDeps } from './web-search.ts'
export { ACTIVE_ACCOUNT_AUTO, LANG_AUTO, applyCommandCodeTuiSettings, buildCommandCodeTuiSection } from './tui-settings.ts'
export type {
  CommandCodeTuiSettingsDeps,
  TuiSettingsField,
  TuiSettingsFieldOption,
  TuiSettingsFieldWrite,
  TuiSettingsGroup,
  TuiSettingsSection,
  TuiSettingsSectionsService,
} from './tui-settings.ts'

export const name = 'llm-commandcode'
export const inject = ['llm']

const NS = 'llm-commandcode'

/** The single provider route this plugin owns. */
export const PROVIDER = 'commandcode'

export function apply(ctx: Context, config: Config): void {
  installCostProjection(ctx)
  // The raw composition config as handed to `apply`. Everything downstream
  // reads through `current()`, which unwraps volatile references on every call
  // — the loader commits a settings write IN PLACE on the reference, so a
  // cached plain snapshot would go stale on the very next write.
  const current = (): Config => unwrapVolatileConfig(config)
  let activeCredentials: { base: string; digests: Map<string, string> } | undefined
  const options = (): HostCommandCodeOptions => {
    const raw = current()
    const connection = resolveAdapterOptions(raw)
    if (activeCredentials?.base !== connection.apiBase) {
      activeCredentials = { base: connection.apiBase, digests: new Map() }
    }
    return { ...connection, credentialDigests: activeCredentials.digests, accountSelection: captureAccountSelection({
      slots: slots(raw), preferredId: preferredId(raw), modelAccountRules: raw.modelAccountRules ?? [],
    }) }
  }

  // 账号定义与连接同步捕获；本次内部轮换固定定义，新调用读取新配置。
  const slots = (raw: Config = current()): CommandCodeAccountSlot[] => {
    const list: CommandCodeAccountSlot[] = [{
      id: 'default',
      label: 'Default',
      ref: credentialRef(raw.apiKeyEnv ?? DEFAULT_API_KEY_ENV),
      literal: raw.apiKey,
      allowAuthFile: true,
    }]
    for (const [index, account] of (raw.accounts ?? []).entries()) {
      const refName = typeof account.apiKeyEnv === 'string' && account.apiKeyEnv.trim() !== ''
        ? account.apiKeyEnv.trim()
        : undefined
      const literal = typeof account.apiKey === 'string' && account.apiKey !== '' ? account.apiKey : undefined
      // 临时账号即使已写入密钥，也不能在开通完成前进入轮转池。
      if (raw.accountEnrollmentTasks?.some((task) => task.ref === refName && task.phase !== 'naming')) continue
      if (refName === undefined && literal === undefined) continue
      list.push({
        // Slot ids must survive account-list edits: an extra's id is its
        // credential reference (stable across reorders/removals), falling
        // back to the positional id only for literal-only composition
        // entries, which no settings document can name anyway.
        id: refName ?? `account-${index + 2}`,
        label: typeof account.label === 'string' && account.label.trim() !== ''
          ? account.label.trim()
          : `Account ${index + 2}`,
        ref: refName === undefined ? undefined : credentialRef(refName),
        literal,
        allowAuthFile: false,
      })
    }
    return list
  }

  // 固定账号与账号列表来自同一次配置读取，避免等待后拼接不同版本。
  const preferredId = (config: Config = current()): string | undefined => {
    const raw = config.activeAccount
    return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
  }

  const resolveRef = async (ref: ReturnType<typeof credentialRef>): Promise<string | undefined> => {
    const credentials = ctx.get('credentials')
    if (credentials !== undefined) {
      // The seam owns the layer order, and that order is engine-dependent: the
      // provider-managed store wins over the inherited environment from
      // 0.2.1-alpha.3 on, where the environment used to win. This call does not
      // care which — it asks for the resolved value — but a miss here is
      // genuinely unconfigured, not "absent from the store".
      const hit = await credentials.resolve(ref)
      return hit?.value
    }
    // No service means the headless profile, which disables the credentials
    // line on purpose: only the launch environment (process, project `.env`,
    // `$DSH_HOME/.env`) is left, so a key saved only in the product store is
    // deliberately invisible to a one-shot run.
    const ambient = launchEnvironmentOf(ctx).get(ref)
    return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
  }

  // The multi-account pool: passive rotation only — a key is marked when a
  // request using it is actually rejected, and the marks are re-checked
  // against the live window limits only once every account is marked, so the
  // steady state costs zero extra API calls.
  // Explicit annotations break the pool↔adapter inference cycle (the pool's
  // probe calls the adapter; the adapter's rotation hook calls the pool).
  const pool: CommandCodeAccountPool = new CommandCodeAccountPool({
    slots,
    resolveRef,
    authFileKey: resolveAuthFileApiKey,
    // The adapter reference is assigned right below; the probe runs only at
    // request time, never during plugin startup.
    probeWindow: (apiKey: string) => adapter.probeWindowLimits(apiKey),
    preferredId,
    modelAccountRules: (): readonly CommandCodeModelAccountRule[] => current().modelAccountRules ?? [],
  })

  // 所有调用者显式持有连接；恢复探测与健康状态不能使用等待后才读取的新网关。
  const scopedPool = (connection: HostCommandCodeOptions, signal?: AbortSignal): CommandCodeAccountPool => pool.scope({
    apiBase: connection.apiBase,
    ...connection.accountSelection,
    ...(signal && { signal }),
    // 异步读取可能跨越网关切换。旧请求只接受切换前已确认属于该引用的密钥。
    checkCredential(slot, digest) {
      if (slot.literal?.trim()) return
      const ref = slot.ref ?? slot.id
      const known = connection.credentialDigests
      const raw: unknown = config.apiBase
      const base = isVolatileRef(raw) ? raw.get() : raw
      if (activeCredentials?.digests === known && activeCredentials.base === connection.apiBase
        && normalizeApiBase(typeof base === 'string' ? base : DEFAULT_API_BASE) === connection.apiBase) {
        known.set(ref, digest)
      } else if (known.get(ref) !== digest) {
        throw new LlmError('网关已变更，请重新发起请求。', 'MISSING_CREDENTIAL')
      }
    },
    probeWindow: (key) => adapter.probeWindowLimits(key, connection, signal),
  })

  const resolveApiKey = async (connection: HostCommandCodeOptions, model?: string, signal?: AbortSignal): Promise<string> => {
    const resolved = await scopedPool(connection, signal).resolveKey(model === undefined ? {} : { model })
    if (resolved !== undefined) {
      return assertUsableApiKey(resolved.key, 'llm-commandcode', resolved.slot.ref ?? `${resolved.slot.label} (config.apiKey)`)
    }
    const ref = connection.apiKeyEnv
    throw new LlmError(
      `llm-commandcode: no API key for provider route "${PROVIDER}"; store ${ref} through the`
      + ' credentials service (the web Models page writes it), export it in the launching'
      + ' environment, set config.apiKey, or run `command-code login` to write'
      + ' ~/.commandcode/auth.json. The headless profile mounts no credentials service, so a'
      + ' key saved only in the store never reaches it: export the variable or put it in a'
      + ' .env file for those runs.',
      'MISSING_CREDENTIAL',
    )
  }

  const adapter: CommandCodeAdapter<HostCommandCodeOptions> = new CommandCodeAdapter({
    options,
    resolveApiKey,
    // Pre-stream account-scoped rejection: mark the rejected key when the
    // reason warrants it and hand the adapter the next account's key. When
    // every account is unusable the pool's own RATE_LIMIT / INVALID_CREDENTIAL
    // error is what the caller sees, not the raw provider rejection.
    rotateApiKey: async (
      rejectedKey: string,
      rejection: AccountRotationReason,
      connection: HostCommandCodeOptions,
      model?: string,
      rotation?: { tried: readonly string[]; resetAtMs?: number },
      signal?: AbortSignal,
    ): Promise<string | undefined> => {
      // Only the two account-health reasons become account marks: an
      // `unavailable` rejection (no credits, a model outside this account's
      // plan) says nothing durable about the KEY — a `:free` model is still
      // served by a credits-empty account. It does say something about this
      // account ON THIS MODEL, though, and forgetting that made every later
      // request pick the same doomed account first (issue #51's remaining
      // half). It therefore lands as a model-scoped, short-lived PREFERENCE
      // demotion: the same model skips the account for a few minutes, while
      // other models and `:free` models keep serving it. `rate-limit` and
      // `throttled` both mark but with different causes, so the pool's own
      // diagnosis never reports a plain throttle as an exhausted usage window
      // (issue #54).
      signal?.throwIfAborted()
      const accounts = scopedPool(connection, signal)
      if (rejection !== 'unavailable') {
        accounts.markRejected(rejectedKey, rejection, rotation?.resetAtMs)
      } else if (model !== undefined) {
        accounts.markModelUnavailable(rejectedKey, model)
      }
      // The whole tried set, not just the rejected key, reaches the pool: a
      // rejection that does not mark the key would otherwise be re-offered on
      // every attempt and a four-account pool could never reach the accounts
      // behind it. The model rides along so model-routing rules pick the next
      // account for the same model. An EMPTY set must not be forwarded — the
      // pool reads it as "nothing was tried" and drops the filter this set
      // exists for.
      const tried = rotation?.tried?.length ? rotation.tried : [rejectedKey]
      const resolved = await accounts.resolveKey(
        model === undefined ? { tried } : { tried, model },
      )
      // Normalize like the initial resolution does: the pool keys its state
      // by the resolved key, so the adapter must send (and report back) the
      // same normalized form or the marks would miss.
      return resolved === undefined
        ? undefined
        : assertUsableApiKey(resolved.key, 'llm-commandcode', resolved.slot.ref ?? `${resolved.slot.label} (config.apiKey)`)
    },
    // The durable attachment service carries image bytes referenced by
    // ImageBlock; resolved lazily only when a request actually has images.
    resolveAttachments: () => {
      const attachments = ctx.get('attachments')
      return attachments === undefined ? undefined : attachments
    },
    // The picker's plan filter asks about the whole pool, not just the account
    // that would serve right now: with several accounts on different plans,
    // keying the list on the serving one made models appear and vanish as
    // rotation moved between them.
    resolveAccountKeys: async (connection): Promise<readonly string[]> => {
      const accounts = await scopedPool(connection).resolvedAccounts()
      return accounts.map((account) => account.key)
    },
  })
  // The Models page card. An empty `settingsPath` means the whole
  // `llm-commandcode` section configures this provider.
  ctx.llm.registerConfigurableProviders([
    { provider: PROVIDER, displayName: 'Command Code', settingsNs: NS, settingsPath: [] },
  ])
  ctx.llm.registerAdapter([PROVIDER], adapter)

  registerRetryHooks(ctx, PROVIDER, () => current().transportMaxRetries)

  const usageReports = (todaySince?: string) => {
    const connection = options()
    return readAccountReports(scopedPool(connection), connection.accountSelection.slots,
      key => adapter.getUsage(key, connection, { todaySince }))
  }

  // The /commandcode usage command rides the optional `commands` service: a
  // child fiber injects it, so it registers whenever the profile mounts
  // dsh-commands and the fiber simply never activates when it does not.
  // The command runs Host-side and has no access to the client's locale
  // service, so its language is resolved per invocation from `Config.lang`
  // (explicit override) and the environment's `LC_ALL`/`LANG` (inferred
  // default), so a settings change reaches the next run without a restart.
  const commandLocale = (): LocaleId => pickCommandLocale(current().lang)
  ctx.inject(['commands'], (commandCtx) => {
    applyCommands(commandCtx, { adapter, reports: usageReports, getLocale: commandLocale })
  })

  // The settings page's account card: getUsage exposed to the browser through
  // the Typert Gateway (`commandcode/report`), plus the browser-login flow the
  // same service carries (the Host binds a loopback callback server and stores
  // the delivered key through the credentials seam). Rides the optional
  // `typert` registry service, so profiles without the web stack never
  // activate it.
  const loginFlow = new CommandCodeLoginFlow({
    apiBase: () => options().apiBase,
    resolveTargetRef: (targetRef) => {
      const config = current()
      return loginCredentialRef(targetRef, config.apiKeyEnv ?? DEFAULT_API_KEY_ENV, config.accounts ?? [])
    },
    storeKey: async ({ apiKey }: CommandCodeLoginCredentials, targetRef): Promise<void> => {
      if (targetRef === undefined) throw new Error('登录目标未确定，请重新登录。')
      const ref = credentialRef(targetRef)
      const credentials = ctx.get('credentials')
      if (credentials === undefined) {
        throw new Error('the credentials service is unavailable in this profile; paste the key manually')
      }
      await credentials.set(ref, apiKey)
    },
  })
  ctx.effect(() => () => loginFlow.dispose(), 'dsh-commandcode-provider: login flow')
  // The full model catalog for the settings page's model editors: served
  // Host-side from the adapter's cached/fetched catalog, so the browser never
  // calls the Command Code API directly. Unfiltered, so an editor never loses
  // its own options — a rule can route a GOAT-only model the picker hides.
  // Each entry carries its plan-tier key so the editors can group under tier
  // headings without importing the Host's capability snapshot.
  const catalogForEditors = async (): Promise<CommandCodeCatalog> => {
    // `catalogNames` keeps the upstream catalog name here, without the ` (CC)`
    // marker or a `modelNames` override: the editors label models by their
    // official name, while the picker alone shows the custom display name
    // (issue #121).
    const { models, bracket } = await adapter.editorCatalog(PROVIDER)
    return {
      models: models.map((model) => {
        const tier = KNOWN_PLANS[model.id]
        const allowance = bracket === undefined ? undefined : modelAllowanceFor(model.id)?.[bracket]
        return {
          id: model.id,
          // `catalogNames: true` already returns the upstream name verbatim,
          // so the old ` (CC)` stripping no longer belongs here (issue #121).
          name: model.name,
          ...(tier === undefined ? {} : { tier }),
          ...(allowance === undefined ? {} : { allowance }),
          // The settings page's ZDR exception picker labels each choice as
          // ZDR-capable or not (issue #155). The default allowlist shows
          // every model, so the browser cannot import the snapshot itself.
          zdr: supportsZeroDataRetention(model.id),
        }
      }),
    }
  }
  let enrollmentSettings: EnrollmentSettings | undefined
  const enrollment = new AccountEnrollmentManager({
    settings: () => enrollmentSettings,
    describe: async (ref) => {
      const credentials = ctx.get('credentials')
      if (!credentials) throw new Error('凭据服务不可用')
      return credentials.describe(credentialRef(ref))
    },
    set: async (ref, key) => {
      const credentials = ctx.get('credentials')
      if (!credentials) throw new Error('凭据服务不可用')
      await credentials.set(credentialRef(ref), key)
    },
    unset: async (ref) => {
      const credentials = ctx.get('credentials')
      if (!credentials) throw new Error('凭据服务不可用')
      await credentials.unset(credentialRef(ref))
    },
    apiBase: () => options().apiBase,
    resolve: ref => resolveRef(credentialRef(ref)),
    login: (storeKey, validateTargetRef) => new CommandCodeLoginFlow({ apiBase: () => options().apiBase, storeKey, validateTargetRef }),
  })
  ctx.effect(() => () => enrollment.dispose(), 'dsh-commandcode-provider: account enrollment')
  applyUsageRemote(ctx, { adapter, reports: usageReports, login: loginFlow, enrollment, listModels: catalogForEditors, analytics: createAnalyticsReader(ctx, adapter), probe: () => probeCommandCode({ apiBase: options().apiBase }) })

  // Web search over the Command Code Provider API, exposed through the web
  // capability seam (`ctx.web`). Rides the optional `web` service: a child
  // fiber injects it, so the provider registers whenever the profile mounts
  // the web stack and the fiber never activates when it does not. It reuses
  // the SAME credential chain and apiBase as the model adapter, so DSH's
  // model-facing web_search tool needs no separate key or endpoint config.
  //
  // Whether `commandcode` WINS over the shipped `deepseek-official` (or a
  // sibling search plugin's pin, e.g. modsearch) is `Config.webSearch`. On
  // 0.2.1-rc.2 that choice lives in the `web` profile entry's volatile
  // `searchProvider`, so the seam writes it through `ctx.settings` — the same
  // path the shipped web-search settings page uses — and keeps the whole
  // policy (who is allowed to take over, what to give back, how to degrade) in
  // `src/web-search.ts`. Two properties matter at this call site:
  //
  // - `settings` is resolved LAZILY, because it may activate after `web` (the
  //   seam would otherwise capture `undefined` at boot and lose the disk write).
  //   The settings inject below re-applies the selection for the opposite order.
  // - Nothing here awaits: `apply()` only records the intent, and the seam's
  //   own serialized writer performs the async write. A failure is logged, so
  //   boot never depends on the settings document being writable.
  const selectionLogger: WebSelectionLogger = {
    warn: (message) => { ctx.logger.warn(message) },
    info: (message) => { ctx.logger.info(message) },
  }
  let searchSelection: WebSearchSelectionHandle | undefined
  const applySearchSelection = (enabled: boolean): void => {
    searchSelection?.apply(enabled)
  }
  ctx.inject(['web'], (webCtx) => {
    searchSelection = createCommandCodeSearchSelection({
      web: webCtx.web,
      settings: () => ctx.get('settings') as unknown as WebSelectionSettings | undefined,
      logger: selectionLogger,
    })
    webCtx.web.registerSearchProvider(new CommandCodeSearchProvider({
      resolveKey: async (apiBase) => {
        const connection = options()
        if (apiBase !== undefined && connection.apiBase !== apiBase) return undefined
        const resolved = await scopedPool(connection).resolveKey()
        return resolved === undefined ? undefined : resolved.key
      },
      apiBase: () => options().apiBase,
    }))
    // Apply the selection at boot too, so a profile WITHOUT the manual
    // `searchProvider: commandcode` cordis patch still routes web search to
    // Command Code once this plugin loads (default `webSearch` on).
    applySearchSelection(current().webSearch ?? true)
    // The fiber's disposer releases the selection the same way the toggle-off
    // path does (`webCtx.effect` registers the inner function as the fiber's
    // teardown; a bare `return` from the inject callback would not). `release()`
    // deliberately writes NO profile: unloading and shutdown must not race the
    // config editor's active-fiber and HMR-lock requirements. It hands the
    // RUNNING reference back instead, so the window where `commandcode` is
    // selected but its provider is already unregistered — every search failing
    // with WEB_PROVIDER_CONFIGURED_MISSING — stays closed.
    webCtx.effect(() => () => {
      searchSelection?.release()
      searchSelection = undefined
    }, 'dsh-commandcode-provider: web search selection')
  })

  // The dsh-TUI settings page: without it a TUI-only user has no way to enter
  // the API key (issue #28). The seam is optional, exactly like `commands` and
  // `web`, so a profile without dsh-TUI never activates this fiber.
  let refreshTuiSettings: (() => void) | undefined
  ctx.inject(['tuiSettingsSections'], (tuiCtx) => {
    refreshTuiSettings = applyCommandCodeTuiSettings(tuiCtx, {
      ns: NS,
      // Read per registration, so a `Config.apiKeyEnv` change re-targets the
      // key field instead of leaving it writing to the previous reference.
      apiKeyRef: () => current().apiKeyEnv ?? DEFAULT_API_KEY_ENV,
      // The section is re-registered when this list changes (the refresh call
      // below), since the host renders a fixed option list per declaration.
      accountSlots: () => slots().map((slot) => ({ id: slot.id, label: slot.label })),
      // Read live, so a checkbox judges its inherited state against the
      // current document, and an id this build's catalog does not place still
      // gets a row of its own.
      visibleModels: () => options().visibleModels ?? [],
      modelVisibility: () => options().modelVisibility,
    })
    tuiCtx.effect(() => () => {
      refreshTuiSettings = undefined
    }, 'dsh-commandcode-provider: tui settings handle')
  })

  // Settings is an optional service. `configure({ auto: false })` declares that
  // this plugin ships its own page, so SettingsForms publishes no auto-generated
  // form for this entry. A profile without a settings service simply keeps
  // using the composition config `apply()` was handed.
  //
  // The one-time settings.yaml import needs no cooperation from here: the
  // section id and the profile entry id are the SAME string
  // (`llm-commandcode`) — never rename one without the other, or a mismatch
  // strands existing users' non-secret settings in `settings.yaml.imported`.
  ctx.inject(['settings'], (settingsCtx) => {
    const settings = settingsCtx.settings
    enrollmentSettings = {
      get writable() { return settings.writable },
      read: () => {
        // 宿主读取完整值，再按字段修改，避免把被遮蔽的组合配置密钥覆盖掉。
        const descriptor = settings.describe().find((item) => item.ns === NS)
        if (!descriptor) throw new Error('账号设置不存在')
        return { value: descriptor.value as Config, revision: descriptor.revision, ...(descriptor.base ? { base: descriptor.base as Config } : {}) }
      },
      mutate: (ops, revision) => settings.mutate(NS, ops, revision),
    }
    settingsCtx.effect(() => () => { enrollmentSettings = undefined }, 'dsh-commandcode-provider: enrollment settings')
    settingsCtx.effect(() => {
      const dispose = settingsCtx.settings.configure({ auto: false }, ctx.fiber)
      return () => {
        dispose()
      }
    }, 'dsh-commandcode-provider: settings auto-form policy')
    // The selection needs settings and `web`, and the two injects settle in
    // either order: when `settings` wins the race, the `web` inject's own call
    // ran with no settings row to read, so re-align once here. The seam
    // coalesces the duplicate intent, so this costs one extra read at most.
    applySearchSelection(current().webSearch ?? true)
  })

  // The loader commits volatile config IN PLACE — no remount — and notifies the
  // OWNING fiber (`loader/volatile-update`, every value already committed
  // before dispatch). That event is scoped to `llm-commandcode`'s OWN fiber, so
  // it reports this entry's own `webSearch` flips and NOT a write to the `web`
  // entry: this listener is the only place that learns the toggle moved, and it
  // is why the selection re-applies here. The other fact that is not re-derived
  // from `current()` per use is the TUI section (its option lists are frozen
  // into the declaration). Typed structurally because the event is declared by
  // `cordis-plugin-loader`, which is not a peer of this bundle.
  const loaderEvents = ctx as unknown as {
    on(event: 'loader/volatile-update', listener: () => void): unknown
  }
  ctx.effect(() => {
    const off = loaderEvents.on('loader/volatile-update', () => {
      applySearchSelection(current().webSearch ?? true)
      refreshTuiSettings?.()
    })
    return () => {
      if (typeof off === 'function') (off as () => void)()
    }
  }, 'dsh-commandcode-provider: volatile config updates')
}
