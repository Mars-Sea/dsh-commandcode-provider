/**
 * Client-boot integration tests (node:test). Run with `npm test`.
 *
 * These drive the *real* `apply()` from `src/client/index.ts` against a Cordis
 * context mirroring the dsh 0.2.1-alpha.1 client assembly, and assert that every
 * browser surface registers: the settings page (`settings.section`, id
 * `commandcode`), the Models-page provider card
 * (`settings.models.provider-card`, key `llm-commandcode`), the panel's `main`
 * cell + `sidebar.footer.action` row, and the composer dock entry.
 *
 * Registration is gated on `remote.credentials` — the harness exposes
 * credentials as a Typert Remote namespace and the plugin parks on
 * `ctx.inject(['remote.credentials'], …)`, the suspicion raised in issue #15.
 * These tests prove the opposite for the real assembly, and then carry the
 * `remote.settings` scope path end to end (directory read, invalidation
 * re-read, a save over the path-op wire, the degraded profile).
 */

import { register } from 'node:module'

// Present *.module.css as empty modules BEFORE the React tree is imported.
// (Static imports hoist above this call, so `apply` must be loaded dynamically.)
register(new URL('./_css-module-loader.mjs', import.meta.url).href)

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Context, Service } from '@deepseek-ai/cordis'
import { buildAnalytics } from '../src/analytics.ts'
import type { PluginUpdateReply, PluginUpdateState, PluginUpdateTarget } from '../src/client/plugin-upgrade.ts'
// `apply`/`inject` pull in the React tree, which imports `*.module.css`; static
// imports hoist above the `register()` above, so this must stay dynamic.
const { apply, inject } = await import('../src/client/index.ts')

// Helpers

/**
 * Boot the real plugin `apply()` on a fresh Cordis root provisioned with the
 * dsh 0.2.1-alpha.1 client service set: `remote` (carrying the `credentials` +
 * `commandcode` namespaces and the `settings` directory the plugin's own scope
 * reads), `slots`, `locale`, and — when `mountLayout` is set — `layout`.
 *
 * There is deliberately NO `settingsScope` service: 0.1.7 removed it. The
 * settings transport is modelled where it really lives — the `remote.settings`
 * namespace — so the boot exercises the same wire the browser uses.
 *
 * @param options `mountCredentials` gates the `remote.credentials` namespace
 *   (false models a profile that mounts no such contribution);
 *   `mountLayout` the `layout` service, whose `selectPanel` is what makes the
 *   sidebar card openable; `mountSettings` the settings directory;
 *   `declaredSlots` the seats the engine declares; `immediateUsageMount`
 *   whether `remote.commandcode` lands on the same tick as `$mount`.
 * @returns the registered slot surfaces, keyed by `id` (settings.section,
 *   panel entries) or `key` (provider-card), after boot settles. Every
 *   registration per key is kept, in registration order.
 */
async function boot(
  {
    mountCredentials = true,
    failCredentialSet = false,
    mountLayout = true,
    // The core contribution's `remote.settings` namespace is on every real
    // profile (api-remotes mounts it with `immediately: true`); `false` models
    // the degraded profile the scope must survive without gating the plugin.
    mountSettings = true,
    // The slots the engine declares; the default is the full dsh 0.2.1-alpha.1 set.
    // A narrower set models a client assembly that declares fewer seats (a
    // composition difference, not an engine version).
    declaredSlots = new Set([
      'settings.section',
      'settings.models.provider-card',
      'main',
      'sidebar.footer.action',
      'conversation.composer.dock',
      'conversation.chat.turnTail',
    ]),
    // `false` defers `remote.commandcode` by a macrotask, as the real gateway
    // does — the window a surface can lose a report race in.
    immediateUsageMount = true,
  }: {
    mountCredentials?: boolean
    failCredentialSet?: boolean
    mountLayout?: boolean
    mountSettings?: boolean
    declaredSlots?: Set<string>
    immediateUsageMount?: boolean
  } = {},
) {
  const ctx = new Context()
  const selectedPanels: Array<string | null> = []
  /** Listeners the plugin registered through the forwarded-event face. */
  const remoteListeners = new Map<string, Set<(payload?: unknown) => void>>()
  const fireRemoteEvent = (event: string, payload?: unknown): void => {
    for (const listener of remoteListeners.get(event) ?? []) listener(payload)
  }
  /** Calls the plugin's own Remote namespace received, by method. */
  const credentialCalls = { describe: 0, set: 0, unset: 0 }
  const credentialStore = new Map<string, string>()
  const commandCodeCalls = { report: 0, models: 0, prices: 0, loginStatus: 0, analytics: 0 }

  /**
   * Mount one Remote namespace exactly as api-gateway does: a Cordis `Service`
   * named `remote.<ns>`, constructed inside its own child fiber.
   *
   * That shape is load-bearing, not cosmetic. A Cordis context resolves a
   * nested service name ONLY on an `inject(['remote.<ns>'])`-scoped read; any
   * other read answers `cannot get property "remote.<ns>" without inject`. A
   * fake hanging each namespace off a plain object would let the plugin read
   * `ctx.remote.<ns>` without declaring the inject — which is how the 0.1.7
   * settings page shipped read-only.
   */
  const mountNamespace = async (namespace: string, implementation: Record<string, unknown> = {}): Promise<void> => {
    await ctx.plugin({
      name: `remote.${namespace}`,
      apply(c: Context) {
        new (class extends Service {
          constructor(owner: Context) {
            super(owner, `remote.${namespace}`)
            Object.assign(this, implementation)
          }
        })(c)
      },
    })
  }

  // The api-gateway `ClientRemoteService` stand-in: a real Service (so nested
  // namespace resolution behaves like the engine's) reporting the `$mount`
  // contribution installer and `$on` forwarded-event face the plugin reads.
  class FakeRemoteService extends Service {
    constructor(owner: Context) {
      super(owner, 'remote')
    }

    async $mount(contribution: { package: string; descriptors: Array<{ namespace: string; method: string }> }) {
      const groups = new Map<string, string[]>()
      for (const descriptor of contribution.descriptors) {
        const group = groups.get(descriptor.namespace) ?? []
        group.push(descriptor.method)
        groups.set(descriptor.namespace, group)
      }
      for (const [ns, methods] of groups) {
        const implementation: Record<string, unknown> = {}
        for (const method of methods) {
          implementation[method] = async (..._args: unknown[]) => {
            if (ns === 'commandcode' && method in commandCodeCalls) {
              commandCodeCalls[method as keyof typeof commandCodeCalls] += 1
            }
            if (ns === 'credentials') {
              if (method === 'describe') {
                credentialCalls.describe++
                const refs = _args[0] as string[]
                return { ok: true, value: Object.fromEntries(refs.map(ref => [ref, { configured: credentialStore.has(ref), writable: true }])) }
              }
              if (method === 'set') {
                credentialCalls.set++
                if (failCredentialSet) return { ok: false, error: { message: '合成凭据拒绝' } }
                credentialStore.set(_args[0] as string, _args[1] as string)
              }
              if (method === 'unset') { credentialCalls.unset++; credentialStore.delete(_args[0] as string) }
            }
            if (ns === 'commandcode' && method === 'analytics') return { ok: true, value: buildAnalytics([], _args[0] as import('../src/analytics-wire.ts').AnalyticsQuery, { models: [], peakHours: [] }, []) }
            return { ok: true, value: ns === 'commandcode' && method === 'report' ? { accounts: [] } : undefined }
          }
        }
        // A deferred namespace lands one macrotask after `$mount` resolves,
        // which is the window the plugin's mount callback must survive.
        if (ns === 'commandcode' && !immediateUsageMount) {
          setTimeout(() => { void mountNamespace(ns, implementation).catch(() => undefined) }, 0)
          continue
        }
        await mountNamespace(ns, implementation)
      }
      return async () => {}
    }

    $on(event: string, listener: (payload?: unknown) => void) {
      const listeners = remoteListeners.get(event) ?? new Set<(payload?: unknown) => void>()
      listeners.add(listener)
      remoteListeners.set(event, listeners)
      return () => {
        listeners.delete(listener)
      }
    }
  }

  const clientRemote = new FakeRemoteService(ctx)

  await clientRemote.$mount({
    package: 'boot',
    descriptors: [
      // The credentials namespace (dsh-api-settings-controller in alpha2).
      ...(mountCredentials ? ['describe', 'set', 'unset'].map(method => ({ namespace: 'credentials', method })) : []),
      // The plugin's own report/models/prices/login namespace. Not pre-mounted
      // in the deferred variant: there it must NOT exist until the plugin's own
      // `$mount` installs it, which is the whole point of that model.
      ...(immediateUsageMount ? [{ namespace: 'commandcode', method: 'report' }] : []),
    ],
  })

  const localeNamespaces: string[] = []
  ctx.provide('locale', {
    register: (ns: string) => {
      localeNamespaces.push(ns)
      return () => {}
    },
    bind: (ns: string) => (key: string) => `${ns}:${key}`,
    getLocale: () => ({ active: 'en' }),
  })
  // The settings transport: the core contribution's `remote.settings` namespace,
  // NOT the ≤0.1.6 `settingsScope` wrapper service — 0.1.7 removed that one. One
  // in-memory namespace row stands in for the Host: `describe()` answers the
  // directory, `mutate()` applies the path ops and answers the fresh ROW.
  const settingsRow = {
    ns: 'llm-commandcode',
    value: { apiKeyEnv: 'COMMANDCODE_API_KEY', apiBase: 'https://from-host.example' } as Record<string, unknown>,
    user: {} as Record<string, unknown>,
    revision: 1,
  }
  const settingsCalls = {
    describe: 0,
    mutate: [] as Array<{ ns: string; ops: readonly { op: string; path: readonly string[]; value?: unknown }[]; revision: number | undefined }>,
  }
  const settingsRowView = () => ({
    ...settingsRow,
    value: { ...settingsRow.value },
    user: { ...settingsRow.user },
  })
  if (mountSettings) {
    await mountNamespace('settings', {
      async describe() {
        settingsCalls.describe += 1
        return { ok: true, value: { writable: true, hasDocument: true, namespaces: [settingsRowView()] } }
      },
      async mutate(
        ns: string,
        ops: Array<{ op: string; path: readonly string[]; value?: unknown }>,
        revision?: number,
      ) {
        settingsCalls.mutate.push({ ns, ops, revision })
        for (const op of ops) {
          const [field] = op.path
          if (field === undefined) continue
          if (op.op === 'set') {
            settingsRow.value[field] = op.value
            settingsRow.user[field] = op.value
          } else {
            delete settingsRow.value[field]
            delete settingsRow.user[field]
          }
        }
        settingsRow.revision += 1
        return { ok: true, value: settingsRowView() }
      },
    })
  }

  // ui-layout's selection seam.
  if (mountLayout) {
    ctx.provide('layout', {
      selectPanel: (id: string | null) => {
        // The real controller throws on a non-null key the `main` registry does
        // not hold; `null` is the "show the Conversation" selection and never
        // throws.
        if (id !== null && !declaredSlots.has('main')) {
          throw new Error(`layout.selectPanel: main panel "${id}" is not registered`)
        }
        selectedPanels.push(id)
      },
    })
  }

  // Keyed by slot id/key, but ACCUMULATING: the panel registers one `main` cell
  // and one `sidebar.footer.action` row under the same id, so a last-write-wins
  // map would hide one of them. Each entry keeps the registration's `inject`
  // factory, which is how the card's click path is driven below.
  const registered = new Map<string, Array<{ name: string; id?: string; key?: string; locale?: string; inject?: () => object }>>()
  const record = (options: { name: string; id?: string; key?: string; locale?: string; inject?: () => object }): void => {
    const key = options.id ?? options.key ?? options.name
    const entries = registered.get(key) ?? []
    entries.push(options)
    registered.set(key, entries)
  }
  // The real `slots.inject` runs its callback ONLY while the named declaration
  // is live, so a slot the engine does not declare never registers. A stub that
  // fires for every name would hide exactly the cross-version behavior these
  // tests exist to pin.
  ctx.provide('slots', {
    inject(name: string, fn: () => void) {
      if (declaredSlots.has(name)) fn()
    },
    entries(name: string) {
      return registered.get(name) ?? []
    },
    register(options: { id?: string; key?: string; name: string; locale?: string; store?: unknown; inject?: () => object }, _component: unknown) {
      record(options)
      return () => {}
    },
  })

  await ctx.plugin({
    name: 'plugin',
    inject,
    apply(c: Context) {
      return apply(c)
    },
  })
  // The `inject(['remote.credentials'])` gate, the plugin's own async remote
  // mount, and the controller's fire-and-forget describe all settle on the
  // macrotask queue, so flush a few timer rounds before asserting (cordis wakes
  // a parked inject fiber on a TIMER TICK, not on `setImmediate`, so the rounds
  // are timer rounds).
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))

  return { ctx, mountNamespace, registered, selectedPanels, localeNamespaces, settingsCalls, settingsRow, fireRemoteEvent, commandCodeCalls, credentialCalls, credentialStore }
}

// Client boot

test('设置页使用宿主提供的可安装版本和源，在确认后调用宿主更新', async () => {
  const { ctx, mountNamespace, registered, fireRemoteEvent } = await boot()
  const face = registered.get('commandcode')![0]!.inject!() as {
    openPluginDetails(): boolean
    findPluginUpdate(signal: AbortSignal): Promise<PluginUpdateTarget | undefined>
    applyPluginUpdate(target: PluginUpdateTarget): boolean
    edit(field: string, text: string): void
    discard(): void
    hooks: {
      commandCodePluginNavigation: { getSnapshot(): boolean }
      commandCodePluginUpdate: { getSnapshot(): PluginUpdateState }
    }
  }
  const { commandCodePluginNavigation, commandCodePluginUpdate } = face.hooks
  const { signal } = new AbortController()
  assert.equal(commandCodePluginNavigation.getSnapshot(), false)
  assert.equal(face.openPluginDetails(), false)
  assert.equal(await face.findPluginUpdate(signal), undefined)

  const bundleName = '@mars-sea/dsh-commandcode-provider'
  const opened: string[] = []
  const mount = ctx.reflect.provide('pluginNavigation', { openBundle: (name: string) => { opened.push(name) } })
  let listed = false
  let finishUpdate!: (reply: PluginUpdateReply) => void
  const reply = new Promise<PluginUpdateReply>(resolve => { finishUpdate = resolve })
  const updateCalls: string[] = []
  await mountNamespace('pluginManager', {
    updateBundle: (name: string, version: string, options: { registry: string | null; requestId: string }) => {
      assert.equal(name, bundleName)
      assert.equal(version, '1.1.0')
      assert.equal(options.registry, null)
      updateCalls.push(options.requestId)
      return reply
    },
    listVersions: async (name: string, options: object, requestSignal: AbortSignal) => {
      assert.equal(name, bundleName)
      assert.deepEqual(options, {})
      assert.equal(requestSignal, signal)
      return { ok: true, value: listed ? {
        status: 'listed',
        installed: '1.0.0',
        registry: null,
        versions: [
          { version: '2.0.0', bundle: true, incompatible: {}, prerelease: false },
          { version: '1.4.0', bundle: false, prerelease: false },
          { version: '1.3.0', bundle: true, deprecated: 'withdrawn', prerelease: false },
          { version: '1.2.0-rc.1', bundle: true, prerelease: true },
          { version: '1.1.0', bundle: true, prerelease: false },
        ],
      } : { status: 'refused' } }
    },
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(commandCodePluginNavigation.getSnapshot(), true)
  assert.equal(face.openPluginDetails(), true)
  assert.deepEqual(opened, [bundleName])
  assert.equal(await face.findPluginUpdate(signal), undefined)
  listed = true
  const target = await face.findPluginUpdate(signal)
  assert.deepEqual(target, { from: '1.0.0', version: '1.1.0', registry: null })
  assert.ok(target)
  assert.deepEqual(updateCalls, [])
  face.edit('maxOutputTokens', '100')
  assert.equal(face.applyPluginUpdate(target), false)
  face.discard()
  assert.equal(face.applyPluginUpdate(target), true)
  assert.equal(face.applyPluginUpdate(target), false)
  assert.equal(updateCalls.length, 1)
  const requestId = updateCalls[0]!
  assert.ok(requestId)
  fireRemoteEvent('plugin-manager/update-state', { requestId: 'other-update', step: 'installing' })
  assert.deepEqual(commandCodePluginUpdate.getSnapshot(), { phase: 'running', target, requestId, step: 'checking' })
  fireRemoteEvent('plugin-manager/update-state', { requestId, step: 'restoring' })
  assert.deepEqual(commandCodePluginUpdate.getSnapshot(), { phase: 'running', target, requestId, step: 'restoring' })
  finishUpdate({ ok: true, value: { result: { application: 'failed' }, restore: { application: 'applied' } } })
  await reply
  assert.deepEqual(commandCodePluginUpdate.getSnapshot(), { phase: 'finished', target, outcome: 'restored' })

  await mount()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(commandCodePluginNavigation.getSnapshot(), false)
  assert.equal(face.openPluginDetails(), false)
})

test('设置页可直接打开模型分析，未打开时不扫描历史，钩子传递查询结果', async () => {
  const { registered, selectedPanels, commandCodeCalls } = await boot({ immediateUsageMount: false })
  const settings = registered.get('commandcode')![0]!.inject!() as { openAnalytics(): boolean }
  const panel = registered.get('commandcode-panel')!.find(entry => entry.name === 'main')!.inject!() as import('../src/client/panel-view.tsx').PanelInjected
  assert.equal(commandCodeCalls.analytics, 0)
  assert.equal(panel.hooks.commandCodeSettings.getSnapshot().sidebarQuota, false)
  // The status pill's two inputs are wired: the injected face carries the Host
  // probe, and an older Host whose namespace lacks `probe` degrades instead of throwing.
  assert.equal(typeof panel.probeService, 'function')
  const probe = await panel.probeService!()
  assert.equal(typeof probe.ok, 'boolean')
  assert.equal(settings.openAnalytics(), true)
  assert.equal(selectedPanels.at(-1), 'commandcode-panel')
  assert.equal(panel.hooks.commandCodePanelMode!.getSnapshot(), 'analysis')
  panel.refreshAnalytics!({ mode: 'recent', limit: 3 })
  await new Promise(resolve => setTimeout(resolve, 0))
  const snapshot = panel.hooks.commandCodeAnalytics!.getSnapshot()
  assert.equal(snapshot.status, 'ready')
  assert.deepEqual(snapshot.report!.query, { mode: 'recent', limit: 3 })
  panel.open()
  assert.equal(panel.hooks.commandCodePanelMode!.getSnapshot(), 'quota')
  const degraded = await boot({ mountLayout: false })
  const face = degraded.registered.get('commandcode')![0]!.inject!() as { openAnalytics?: () => void }
  assert.equal(face.openAnalytics, undefined)
})

test('设置页首屏自动读取走 auto 路径，刷新按钮走显式路径', async () => {
  // 账户卡片首屏那次读取不是用户点的：面板、卡片、重挂载都可能在同一秒里各问一次
  // 同一个账号的同一份报告，所以它必须带上 auto 以便合并。而点击「刷新」是用户的
  // 明确要求，读到的必须是新的，不能走合并。
  const { registered } = await boot()
  const face = registered.get('commandcode')![0]!.inject!() as {
    refreshUsage(): void
    refreshUsageAuto(): void
  }
  assert.equal(typeof face.refreshUsageAuto, 'function', '首屏自动路径必须存在')
  assert.equal(typeof face.refreshUsage, 'function')
})

test('app registers the settings page and Models provider card when remote.credentials is mounted', async () => {
  const { registered } = await boot()

  assert.equal(registered.has('commandcode'), true, 'settings.section id commandcode should register')
  assert.equal(
    registered.get('commandcode')![0]!.name,
    'settings.section',
    'the registered surface should be the settings section',
  )

  assert.equal(registered.has('llm-commandcode'), true, 'settings.models.provider-card key llm-commandcode should register')
  assert.equal(
    registered.get('llm-commandcode')![0]!.name,
    'settings.models.provider-card',
    'the registered surface should be the provider card',
  )
})

test('the same apply() also seats the sidebar panel and the composer cost readout', async () => {
  const { registered } = await boot()

  // The plans & quota panel: one keyed `main` cell (the dashboard) and one
  // `sidebar.footer.action` row (the card that opens it), sharing one id so
  // `layout.selectPanel('commandcode-panel')` resolves the cell the card means.
  const panel = registered.get('commandcode-panel') ?? []
  assert.deepEqual(
    panel.map((entry) => entry.name).sort(),
    ['main', 'sidebar.footer.action'],
    'the panel id must occupy both the layout cell and the sidebar row',
  )
  assert.equal(panel.find((entry) => entry.name === 'main')?.key, 'commandcode-panel')

  // The session-cost entry exists for its SEATS: it renders nothing itself and
  // must NOT take the shipped `stats` cell's id, which would replace the
  // harness's own token/cache-hit/throughput readout instead of decorating it.
  const dock = registered.get('commandcode-session-cost') ?? []
  assert.equal(dock.length, 1)
  assert.equal(dock[0]?.name, 'conversation.composer.dock')
  assert.equal(registered.has('stats'), false, 'the shipped stats cell must keep its seat')
  const turnCost = registered.get('commandcode-turn-cost') ?? []
  assert.equal(turnCost.length, 1)
  assert.equal(turnCost[0]?.name, 'conversation.chat.turnTail')
  assert.equal(turnCost[0]?.locale, 'panel.commandcode')

  // Every registration above is keyed by its own slot, so the shipped
  // settings/provider surfaces are still registered alongside them.
  assert.equal(registered.get('commandcode')![0]!.name, 'settings.section')
  assert.equal(registered.get('llm-commandcode')![0]!.name, 'settings.models.provider-card')
})

test('app registers no surface when remote.credentials is absent (the gate holds)', async () => {
  const { registered } = await boot({ mountCredentials: false })

  assert.deepEqual([...registered.keys()], [], 'no surface should register without remote.credentials')
})

test('the sidebar card is withheld when the layout cannot open the panel', async () => {
  // The regression this pins: `sidebar.footer.action` RENDERS on every release
  // that declares it, so `slots.inject` fires and an ungated card would register
  // — and then do nothing when clicked, because `layout.selectPanel` may never
  // arrive. A visible button that silently ignores a click is worse than none.
  // `mountLayout: false` still seats the `main` cell (that registration is
  // gated by the slot declaration, not by the service).
  const { registered } = await boot({ mountLayout: false })
  assert.deepEqual(
    (registered.get('commandcode-panel') ?? []).map((entry) => entry.name),
    ['main'],
    'no layout means no card to open a panel with',
  )

  // A layout that mounts the service but declares no keyed `main` seat still
  // gets the CARD: the seat exists and the layout can select panels, but the
  // cell it points at never registers. The composer readout needs only the dock
  // slot and is independent of that seam.
  const noMain = await boot({
    declaredSlots: new Set(['settings.section', 'settings.models.provider-card', 'sidebar.footer.action', 'conversation.composer.dock']),
  })
  assert.deepEqual(
    (noMain.registered.get('commandcode-panel') ?? []).map((entry) => entry.name),
    ['sidebar.footer.action'],
    'a layout without a keyed main seat gets no dashboard cell',
  )
  assert.equal(noMain.registered.has('commandcode-session-cost'), true)
  assert.equal(noMain.registered.get('commandcode')![0]!.name, 'settings.section')
  assert.equal(noMain.registered.get('llm-commandcode')![0]!.name, 'settings.models.provider-card')
})

test('the footer card reads the sidebar-quota toggle through its inject face', async () => {
  // The card gates its own render on `showSidebarQuota`, so the settings
  // snapshot must reach it through the same inject face that carries `open()`.
  const { registered } = await boot()
  const footer = registered.get('commandcode-panel')?.find((entry) => entry.name === 'sidebar.footer.action')
  assert.ok(footer?.inject, 'the footer row carries its inject face')
  const face = footer.inject() as { hooks?: { commandCodeSettings?: unknown } }
  assert.ok(face.hooks?.commandCodeSettings, 'the card needs the settings snapshot to gate itself')
})

test('the footer card opens the panel cell it shares an id with', async () => {
  const { registered, selectedPanels } = await boot()

  // Registration alone opens nothing: the card must not select a panel as a
  // side effect of being mounted.
  assert.deepEqual(selectedPanels, [], 'registration must not open anything')

  const footer = registered.get('commandcode-panel')?.find((entry) => entry.name === 'sidebar.footer.action')
  assert.ok(footer?.inject, 'the footer row carries its inject face')
  const face = footer.inject() as { open: () => void }
  face.open()
  // The id the card selects must be the one the `main` cell registered under,
  // or `selectPanel` would throw and the click would be a dead end.
  assert.deepEqual(selectedPanels, ['commandcode-panel'])
})

test('the dashboard has an exit: close returns to the conversation', async () => {
  // Issue #41: the dashboard replaces the Conversation in the center column and
  // the sidebar card only re-selects it, so without this action the panel is a
  // one-way door. `null` is layout's "show the Conversation" selection.
  const { registered, selectedPanels } = await boot()
  const cell = registered.get('commandcode-panel')?.find((entry) => entry.name === 'main')
  assert.ok(cell?.inject, 'the main cell carries its inject face')
  const face = cell.inject() as { close: () => void }
  face.close()
  assert.deepEqual(selectedPanels, [null])
})

test('close() with no layout mounted is a no-op, never a throw', async () => {
  // The footer card is gated on the layout service, but `close()` is reachable
  // from the dashboard cell whether or not that service is still live.
  const { registered, selectedPanels } = await boot({ mountLayout: false })
  const cell = registered.get('commandcode-panel')?.find((entry) => entry.name === 'main')
  assert.ok(cell?.inject, 'the main cell carries its inject face')
  const face = cell.inject() as { close: () => void }
  face.close()
  assert.deepEqual(selectedPanels, [])
})

test('both panel seats bind the panel locale namespace, which is registered', async () => {
  // The panel follows the harness language through a `t` seat, and a seat only
  // exists when the registration declares the namespace — a missing declaration
  // silently leaves the surfaces English.
  const { registered, localeNamespaces } = await boot()
  assert.deepEqual(localeNamespaces, ['settings.commandcode', 'panel.commandcode'])
  const panel = registered.get('commandcode-panel') ?? []
  assert.deepEqual(
    panel.map((entry) => [entry.name, entry.locale]),
    [['main', 'panel.commandcode'], ['sidebar.footer.action', 'panel.commandcode']],
  )
})

test('the settings page converges on the Host row and saves through the settings wire', async () => {
  const { registered, settingsCalls, settingsRow, fireRemoteEvent } = await boot()
  const card = registered.get('llm-commandcode')?.find((entry) => entry.name === 'settings.models.provider-card')
  assert.ok(card?.inject, 'the provider card carries its inject face')
  const face = card.inject() as {
    hooks: {
      commandCodeSettings: {
        getSnapshot: () => { apiBase: { text: string }; dirty: boolean; failed: boolean }
      }
    }
    edit: (field: string, text: string) => void
    save: () => void
  }
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  // 1. The boot scope read the directory over `remote.settings` (never the
  // removed `settingsScope` service) and derived the row for both surfaces.
  assert.ok(settingsCalls.describe >= 1, 'the client scope read the settings directory at boot')
  assert.equal(face.hooks.commandCodeSettings.getSnapshot().apiBase.text, 'https://from-host.example')

  // 2. A forwarded invalidation re-reads the Host and re-derives the row.
  const describes = settingsCalls.describe
  settingsRow.value.apiBase = 'https://changed-elsewhere.example'
  fireRemoteEvent('settings/document-updated')
  await settle()
  assert.equal(settingsCalls.describe, describes + 1, 'one invalidation, one re-read')
  assert.equal(face.hooks.commandCodeSettings.getSnapshot().apiBase.text, 'https://changed-elsewhere.example')

  // 3. A save rides the revision-fenced path-op wire and folds the answered ROW
  //    back in — what the controller reads as "the write landed".
  face.edit('apiBase', 'https://saved.example')
  face.save()
  await settle()
  const [write] = settingsCalls.mutate
  assert.ok(write, 'the save issued one mutate')
  assert.equal(write.ns, 'llm-commandcode')
  assert.deepEqual(write.ops, [{ op: 'set', path: ['apiBase'], value: 'https://saved.example' }])
  assert.equal(write.revision, 1, 'the write fences with the revision it read')
  const settled = face.hooks.commandCodeSettings.getSnapshot()
  assert.equal(settled.failed, false, 'a folded write marks the save landed')
  assert.equal(settled.dirty, false, 'the staged draft was accepted')
  assert.equal(settled.apiBase.text, 'https://saved.example')
})

test('a namespace that mounts late still gets the usage report re-read', async () => {
  // The race this pins: a surface can ask for the report BEFORE the plugin's
  // `remote.commandcode` namespace lands (`$mount` is a wire round-trip, and
  // the quota card's first paint always does). That answer is the synthetic
  // "remote is not mounted" failure, stored as `status: 'error'` — and
  // `shouldRefresh` only fires from `idle`, so without a refresh from the mount
  // callback the stale error would sit until the panel's two-minute tick.
  const { commandCodeCalls } = await boot({ immediateUsageMount: false })
  // The deferred namespace lands on a macrotask; the plugin's inject callback
  // fires then and issues exactly that refresh.
  for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(commandCodeCalls.report >= 1, 'the mount callback must re-read the usage report')
})

test('a profile without the settings transport still registers every surface', async () => {
  // `remote.settings` is mounted by the core contribution on every real
  // profile, but the plugin must degrade rather than gate: the scope stays
  // unavailable and every registration is unaffected.
  const { registered, settingsCalls } = await boot({ mountSettings: false })
  assert.equal(registered.has('commandcode'), true, 'the settings page registers without the transport')
  assert.equal(registered.has('llm-commandcode'), true, 'the provider card registers too')
  assert.equal((registered.get('commandcode-panel') ?? []).length, 2, 'the panel surfaces are unaffected')
  assert.equal(settingsCalls.describe, 0, 'there is no directory to read')
})

test('the client apply gates only on the services every surface needs', () => {
  // `settingsScope` must NOT return to this list: 0.1.7's settings rewrite
  // removed that wrapper service, so gating on it would silently disable every
  // client surface. The scope speaks `remote.settings` directly and degrades on
  // its own. `connection` is gone too — nothing reads that service any more,
  // and a gate on it would park the whole bundle.
  assert.deepEqual(inject, ['slots', 'locale', 'remote'])
})


test('设置页与模型卡共享确认结果，部分成功刷新用量；事实重试不重写密钥', async () => {
  const { registered, commandCodeCalls, credentialCalls, settingsCalls } = await boot({ failCredentialSet: true, immediateUsageMount: false })
  type Face = {
    hooks: { commandCodeSettings: { getSnapshot(): import('../src/client/settings.ts').SettingsPageState } }
    edit(field: string, text: string): void
    save(): void
    refreshCredentials(): void
  }
  const page = registered.get('commandcode')![0]!.inject!() as Face
  const card = registered.get('llm-commandcode')![0]!.inject!() as Face
  assert.equal(page.hooks.commandCodeSettings, card.hooks.commandCodeSettings)
  page.edit('requestTimeoutMs', '2')
  card.edit('apiKey', 'synthetic-key')
  const usageBefore = commandCodeCalls.report
  page.save()
  for (let round = 0; round < 6; round++) await new Promise(resolve => setTimeout(resolve, 0))
  const state = card.hooks.commandCodeSettings.getSnapshot()
  assert.equal(settingsCalls.mutate.length, 1)
  assert.equal(state.saveResult?.config, 'confirmed')
  assert.equal(state.saveResult?.credential, 'unconfirmed')
  assert.equal(state.failed, true)
  assert.equal(state.apiKey.text, 'synthetic-key')
  assert.ok(commandCodeCalls.report > usageBefore, `整体失败不能抑制已确认配置的用量刷新：${usageBefore} -> ${commandCodeCalls.report}`)
  assert.equal(credentialCalls.set, 1)
  const reads = credentialCalls.describe
  card.refreshCredentials()
  for (let round = 0; round < 4; round++) await new Promise(resolve => setTimeout(resolve, 0))
  assert.ok(credentialCalls.describe > reads)
  assert.equal(credentialCalls.set, 1)
  assert.equal(credentialCalls.unset, 0)
  assert.equal(page.hooks.commandCodeSettings.getSnapshot().apiKey.text, 'synthetic-key')
})

test('导航图标：通过宿主 settings.section.icon 按 section id 注册', async () => {
  const declared = new Set([
    'settings.section',
    'settings.models.provider-card',
    'main',
    'sidebar.footer.action',
    'conversation.composer.dock',
    'settings.section.icon',
  ])
  const ctx = await boot({ declaredSlots: declared })
  const glyph = ctx.registered.get('commandcode')!.find(entry => entry.name === 'settings.section.icon')
  assert.ok(glyph !== undefined, 'declared slot must be registered')
  assert.equal(glyph.id, 'commandcode', 'keyed by the section id the shell filters on')

})

test('the footer card opens Command Code settings directly when sidebar.settings exposes openSection', async () => {
  const openedSections: string[] = []
  const { registered, selectedPanels } = await boot()
  registered.set('sidebar.settings', [{
    name: 'sidebar.settings',
    store: {
      create: () => ({
        actions: {
          openSection: (id: string) => { openedSections.push(id) },
        },
      }),
    },
  } as unknown as { name: string; id?: string; key?: string; locale?: string; inject?: () => object }])
  const footer = registered.get('commandcode-panel')?.find((entry) => entry.name === 'sidebar.footer.action')
  assert.ok(footer?.inject)
  const face = footer.inject() as { open: () => void }
  face.open()
  assert.deepEqual(openedSections, ['commandcode'])
  assert.deepEqual(selectedPanels, [], 'opening settings directly must not switch the center panel')
})
