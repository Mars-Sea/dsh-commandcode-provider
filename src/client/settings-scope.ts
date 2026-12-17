/**
 * Browser settings scope over the `remote.settings` Typert namespace.
 *
 * The harness's own `settingsScope` client wrapper was REMOVED by the 0.1.7
 * settings rewrite and has no replacement, so this module IS the client half:
 * it speaks the `describe()` / `mutate(namespace, ops, revision)` wire directly
 * and implements the `SettingsScope<T>` face the settings-page controller
 * consumes. `view.writable` is the Host's own authorization fact — the client
 * never infers write permission from localhost, URL shape or origin.
 *
 * **Capture the namespace from an inject-scoped context, never read it off
 * `ctx.remote`.** React-free so `tests/settings-scope.test.ts` can drive the
 * lifecycle over a fake remote.
 *
 * @module dsh-commandcode-provider/client/settings-scope
 */

import type { SettingsScope, SettingsScopeSnapshot, SettingsPathOp, SettingsMutationReport, SettingsMutationResult } from './settings-contract.ts'
export type { SettingsPathOp, SettingsMutationReport, SettingsMutationResult } from './settings-contract.ts'
import { createSnapshotStore, type SnapshotStore } from './snapshot-store.ts'
import { readableErrorText } from '../readable-error.ts'

/** Result envelope of one current Typert Remote call. */
type Envelope<T> = {
  ok: true
  value: T
} | {
  ok: false
  /**
   * The Host's failure. `code` is the machine-readable half (`settings/conflict`,
   * `settings/rejected`, `gateway/*`); `message` is human text and is used only
   * for diagnostics. Classification reads `code` (see {@link isConflict}).
   */
  error?: { message?: string; code?: string } | undefined
}

/**
 * Whether one write refusal means "someone else changed this namespace first".
 *
 * The Host answers a stale fence with `RemoteError('settings/conflict', ...)`
 * whose message is prose (`settings namespace "x" changed since it was read
 * (expected revision 3, now 4)`) — the old check grepped that prose for
 * `SETTINGS_CONFLICT`, a code the wire never carries, so every real conflict was
 * reported as "unconfirmed" and the dedicated copy never appeared. The code is
 * the contract; the message check stays as a fallback for a Host that predates
 * the taxonomy.
 */
function isConflict(error: { message?: string; code?: string } | undefined): boolean {
  if (error === undefined) return false
  return error.code === 'settings/conflict' || error.code === 'SETTINGS_CONFLICT' || error.message?.includes('SETTINGS_CONFLICT') === true
}

/** 组装报告；没有原文时不带 `message` 键（`exactOptionalPropertyTypes`）。 */
function mutationReport(result: SettingsMutationResult, message?: string): SettingsMutationReport {
  return message === undefined ? { result } : { result, message }
}

/** One entry's row inside a `settings.describe()` view — `SettingsNamespaceView`. */
interface SettingsNamespaceRow {
  ns?: unknown
  value?: unknown
  base?: unknown
  user?: unknown
  revision?: unknown
}

/** The `settings.describe()` view: the directory plus the Host's write posture. */
interface SettingsView {
  namespaces?: SettingsNamespaceRow[] | undefined
  writable?: boolean | undefined
}

/** The `remote.settings` namespace this scope calls. Structural: never imported. */
export interface SettingsRemoteNamespace {
  describe(): Promise<Envelope<SettingsView>>
  /** A write answers with the fresh ROW for its namespace, not the directory. */
  mutate(
    namespace: string,
    ops: readonly SettingsPathOp[],
    revision?: number,
  ): Promise<Envelope<SettingsNamespaceRow>>
}

/**
 * Reads the `remote.settings` namespace object, or `undefined` while it is not
 * mounted.
 *
 * This is a SEAM rather than a property on {@link SettingsScopeContext}
 * because the namespace has to be captured inside a context that declares it
 * (`ctx.inject(['remote.settings'], (settingsCtx) => …)`). Reading it off our
 * own `ctx.remote` throws `cannot get property "remote.settings" without
 * inject` inside this module's `try`/`catch` — silently, with no describe ever
 * sent and the scope stuck on its initial `writable: false` snapshot. Do not
 * "simplify" this seam away (AGENTS.md has the full incident).
 */
export type SettingsRemoteResolver = () => SettingsRemoteNamespace | undefined

/**
 * The client `Context` slice this module consumes, typed structurally so the
 * browser bundle never imports a version-specific module value and node tests
 * can hand in a plain object. Only `remote` itself (a declared service) is read
 * here — never `remote.<namespace>`, which requires its own inject.
 */
export interface SettingsScopeContext {
  remote: {
    $on?: ((event: string, listener: () => void) => (() => void) | undefined) | undefined
  }
  /** Connection lifecycle; older clients and tests may omit it. */
  on?: ((event: string, listener: () => void) => unknown) | undefined
}

/** Mirror snapshot: one in-flight-or-idle describe read and its held view. */
interface MirrorState {
  status: 'idle' | 'loading' | 'ready'
  view: SettingsView | null
  error: string | null
}

/**
 * Backoff before re-reading a directory whose FIRST read failed, in millis.
 *
 * Only a failure with NOTHING held retries. With no view the scope keeps its
 * initial `{ status: 'loading', writable: false }` snapshot and the settings
 * page renders fully disabled, while the forwarded invalidation signals need a
 * live Host to fire and the namespace only re-mounts on a reload. A failure
 * with a held view retries nothing — the page already shows the last good
 * document (`tests/settings-scope.test.ts` pins both).
 */
export const SETTINGS_DESCRIBE_RETRY_MS: readonly number[] = [1000, 2000, 4000]

/** Timer seam for the bounded describe retry; tests drive it without waiting. */
export interface SettingsRetryTimer {
  set(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

/** The production timer: a browser/node timeout, no polling. */
const REAL_SETTINGS_TIMER: SettingsRetryTimer = {
  set(callback, ms) {
    const handle = setTimeout(callback, ms)
    ;(handle as { unref?: () => void }).unref?.()
    return handle
  },
  clear(handle) { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}

/** Shallow equality over the snapshot fields, so an unchanged derive never churns subscribers. */
function sameSnapshot(a: SettingsScopeSnapshot<never>, b: SettingsScopeSnapshot<never>): boolean {
  return a.status === b.status
    && Object.is(a.value, b.value)
    && Object.is(a.base, b.base)
    && Object.is(a.user, b.user)
    && Object.is(a.revision, b.revision)
    && a.writable === b.writable
    && a.mode === b.mode
}

/** Accept a decoded row value only when it is the object a settings section is. */
function decodeRow(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/**
 * One shared mirror of the Host `settings.describe()` view.
 *
 * The run loop is the harness's own: serialize behind `inFlight`, fold a
 * concurrent invalidation into exactly one rerun, and hold the previous view
 * across a failed read (status stays `ready` with an `error`, or returns to
 * `idle` when nothing was ever held).
 */
class SettingsDescribeMirror {
  private readonly store: SnapshotStore<MirrorState>
  private inFlight: Promise<void> | undefined
  private rerun = false
  private generation = 0
  /** Pending retry handle and how many of {@link SETTINGS_DESCRIBE_RETRY_MS} are spent. */
  private retryHandle: unknown
  private retries = 0
  private disposed = false

  constructor(
    private readonly resolveRemote: SettingsRemoteResolver,
    private readonly timer: SettingsRetryTimer = REAL_SETTINGS_TIMER,
  ) {
    this.store = createSnapshotStore<MirrorState>({
      status: 'idle',
      view: null,
      error: null,
    })
  }

  getSnapshot(): MirrorState {
    return this.store.getSnapshot()
  }

  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener)
  }

  private binding = 0

  /** 不同宿主可以从较小的版本号重新开始，旧请求也不能阻塞新连接。 */
  reset(): void {
    if (this.disposed) return
    this.binding++
    this.generation++
    this.rerun = false
    this.inFlight = undefined
    this.retries = 0
    this.clearRetry()
    this.store.set({ status: 'idle', view: null, error: null })
  }

  /** 传输重连后作废旧连接在途读取并立即重读，但保留当前视图避免瞬断白屏。 */
  reconnect(): void {
    if (this.disposed) return
    this.binding++
    this.generation++
    this.rerun = false
    this.inFlight = undefined
    this.retries = 0
    this.clearRetry()
    void this.load()
  }

  /** The cheap idempotent entry: kick a first read. */
  ensure(): void {
    void this.load()
  }

  /**
   * Refresh from the Host. A call during an in-flight read marks one rerun
   * after it settles instead of racing a second wire read.
   * @returns settlement after this call's freshness is reflected.
   */
  load(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    // A live read supersedes a scheduled retry: the retry exists only to
    // revive a mirror that nothing else would ever re-read.
    this.clearRetry()
    if (this.inFlight !== undefined) {
      this.rerun = true
      return this.inFlight
    }
    const binding = this.binding
    const run = Promise.resolve().then(() => this.run(binding))
    this.inFlight = run
    return run
  }

  /**
   * Fold one write answer's namespace ROW into the held view without a wire
   * read, and invalidate any read still in flight: a read begun before the
   * write committed must not publish the pre-write document over it. With no
   * held document the answer is not published as a partial document — the
   * next read (or the failed-write recovery) picks it up.
   * @param row - The namespace view a settings write answered with.
   */
  acceptView(row: SettingsNamespaceRow): void {
    const before = this.store.getSnapshot()
    this.generation += 1
    if (this.inFlight !== undefined) this.rerun = true
    if (before.view === null) return
    const held = before.view
    const namespaces = held.namespaces?.some((candidate) => candidate.ns === row.ns)
      ? held.namespaces.map((candidate) => (candidate.ns === row.ns ? row : candidate))
      : [...(held.namespaces ?? []), row]
    this.store.set({ ...before, view: { ...held, namespaces } })
  }

  private async run(binding = this.binding): Promise<void> {
    try {
      while (!this.disposed && binding === this.binding) {
        this.clearRetry()
        const before = this.store.getSnapshot()
        if (before.status === 'idle') this.store.set({ ...before, status: 'loading' })
        this.rerun = false
        const generation = ++this.generation
        let outcome: { view: SettingsView } | { failure: string }
        try {
          const namespace = this.resolveRemote()
          if (namespace === undefined) throw new Error('the settings remote namespace is not mounted')
          const response = await namespace.describe()
          if (response.ok) {
            const value: unknown = response.value
            // The mirror holds a VIEW or nothing: an empty/malformed answer
            // must not be published as `ready` with an undefined view, or the
            // derive below would read through it. (Upstream guards the same way
            // by testing the held view for `undefined`.)
            outcome = typeof value === 'object' && value !== null
              ? { view: value as SettingsView }
              : { failure: 'settings describe answered no view' }
          } else {
            outcome = { failure: response.error?.message ?? 'settings describe failed' }
          }
        } catch (error: unknown) {
          outcome = { failure: readableErrorText(error) }
        }
        if (this.disposed || binding !== this.binding) return
        if (generation !== this.generation) continue
        if ('view' in outcome) {
          this.retries = 0
          this.store.set({ status: 'ready', view: outcome.view, error: null })
        } else {
          const held = this.store.getSnapshot()
          this.store.set({
            status: held.view === null ? 'idle' : 'ready',
            view: held.view,
            error: outcome.failure,
          })
          // Nothing held → nothing can heal this but a retry (see
          // SETTINGS_DESCRIBE_RETRY_MS). A held view is no reason to give up
          // either: it is the document the failed read was trying to replace, and
          // a dropped `settings/document-updated` or another surface's write
          // leaves it stale with nothing else to re-read it. The ladder is the
          // same and still bounded.
          this.scheduleRetry()
        }
        if (!this.rerun) break
      }
    } finally {
      if (binding === this.binding) this.inFlight = undefined
    }
  }

  /**
   * Schedule the next retry of a failed FIRST read ({@link SETTINGS_DESCRIBE_RETRY_MS}).
   * Bounded: once the ladder is spent the scope keeps its degraded snapshot,
   * exactly as before, until an invalidation or a namespace re-mount arrives.
   */
  private scheduleRetry(): void {
    if (this.disposed || this.retries >= SETTINGS_DESCRIBE_RETRY_MS.length) return
    const delay = SETTINGS_DESCRIBE_RETRY_MS[this.retries]!
    this.retries += 1
    this.retryHandle = this.timer.set(() => {
      this.retryHandle = undefined
      void this.load()
    }, delay)
  }

  /** Cancel a pending retry (a live read is starting, or the scope is going away). */
  private clearRetry(): void {
    if (this.retryHandle !== undefined) this.timer.clear(this.retryHandle)
    this.retryHandle = undefined
  }

  /** Stop the mirror: no further reads, and no retry may fire after disposal. */
  dispose(): void {
    this.disposed = true
    this.clearRetry()
  }
}

/**
 * One namespace's derived scope over the shared mirror, plus its serialized
 * Host writes — the face `CommandCodeSettingsController` consumes
 * (`getSnapshot` / `subscribe` / `set` / `unset`).
 */
class RemoteSettingsScope<T> implements SettingsScope<T> {
  private readonly resolveRemote: SettingsRemoteResolver
  private readonly store: SnapshotStore<SettingsScopeSnapshot<T>>
  private readonly mirror: SettingsDescribeMirror
  private readonly namespace: string
  private tail: Promise<void> = Promise.resolve()
  private binding = 0
  private writeGeneration = 0
  private disposed = false
  private unsubscribe: (() => void) | undefined
  /** Revision answered by a superseded write still ahead of the mirror. */
  private pendingRevision: number | undefined
  /** 重连后允许下一次新视图放行更低版本号，同时在重读失败时维持原视图不白屏。 */
  private awaitingReconnectView = false
  private reconnectOriginView: SettingsView | null = null

  constructor(
    resolveRemote: SettingsRemoteResolver,
    mirror: SettingsDescribeMirror,
    namespace: string,
  ) {
    this.resolveRemote = resolveRemote
    this.mirror = mirror
    this.namespace = namespace
    this.store = createSnapshotStore<SettingsScopeSnapshot<T>>({
      status: 'loading',
      value: undefined,
      base: undefined,
      user: undefined,
      revision: undefined,
      writable: false,
      mode: 'host',
    })
    this.unsubscribe = mirror.subscribe(() => { this.derive() })
    this.derive()
  }

  getSnapshot(): SettingsScopeSnapshot<T> {
    return this.store.getSnapshot()
  }

  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener)
  }

  reset(): void {
    this.binding++
    this.pendingRevision = undefined
    this.awaitingReconnectView = false
    this.reconnectOriginView = null
    this.mirror.reset()
    this.store.set({ status: 'loading', writable: false, mode: 'host', value: undefined, user: undefined, base: undefined, revision: undefined })
  }

  /** 重连时保留现有页面视图，但解除旧版本号下界并立即从新宿主重读。 */
  reconnect(): void {
    this.binding++
    this.pendingRevision = undefined
    this.awaitingReconnectView = true
    this.reconnectOriginView = this.mirror.getSnapshot().view
    this.mirror.reconnect()
  }

  /** Queue one field write (the single-path `set` op form). */
  async set(field: string, value: unknown): Promise<void> {
    await this.mutate([{ op: 'set', path: [field], value }])
  }

  /** Queue one field clear (the single-path `unset` op form). */
  async unset(field: string): Promise<void> {
    await this.mutate([{ op: 'unset', path: [field] }])
  }

  /**
   * Queue one atomic namespace mutation behind the single-flight fence.
   * A rejected write (e.g. `SETTINGS_CONFLICT`) re-reads the Host so the
   * snapshot reports what actually landed; an accepted one folds its answer
   * in directly — unless a newer write already superseded it, in which case
   * that answer's revision becomes the next write's fence.
   */
  mutate(ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<SettingsMutationReport> {
    const ownedOps = structuredClone(ops)
    const generation = ++this.writeGeneration
    const binding = this.binding
    return this.enqueue(async () => {
      if (binding !== this.binding) return mutationReport('cancelled')
      const observed = this.getSnapshot().revision
      const revision = expectedRevision ?? (this.pendingRevision === undefined ? observed : Math.max(observed ?? 0, this.pendingRevision))
      const response = await this.mutateRemote(ownedOps, revision)
      if (binding !== this.binding) return mutationReport('cancelled')
      if (!response.ok) {
        await this.recover(generation)
        const message = response.error?.message
        return isConflict(response.error) ? mutationReport('conflict', message) : mutationReport('failed', message)
      }
      const row = response.value
      if (row?.ns !== this.namespace || decodeRow(row.value) === undefined || typeof row.revision !== 'number') {
        await this.recover(generation)
        return mutationReport('failed')
      }
      // 提交曾成功，但更高版本的推送已经取代它，不能回滚镜像或排队写入的版本。
      if (this.disposed || row.revision < (this.getSnapshot().revision ?? 0)) return mutationReport('accepted')
      if (generation === this.writeGeneration) {
        this.pendingRevision = undefined
        this.mirror.acceptView(row)
      } else {
        this.pendingRevision = typeof row.revision === 'number' ? row.revision : undefined
      }
      return mutationReport('accepted')
    })
  }

  private async mutateRemote(
    ops: readonly SettingsPathOp[],
    revision: number | undefined,
  ): Promise<Envelope<SettingsNamespaceRow>> {
    try {
      const namespace = this.resolveRemote()
      if (namespace === undefined) {
        return { ok: false, error: { message: 'the settings remote namespace is not mounted' } }
      }
      return await namespace.mutate(this.namespace, ops, revision)
    } catch (error: unknown) {
      return { ok: false, error: { message: readableErrorText(error) } }
    }
  }

  /** Reload Host state for the latest failed write; superseded failures leave recovery to it. */
  private async recover(generation: number): Promise<void> {
    if (this.disposed || generation !== this.writeGeneration) return
    this.pendingRevision = undefined
    await this.mirror.load()
  }

  /** Derive this namespace's snapshot from the mirror's held view. */
  private derive(): void {
    if (this.disposed) return
    const mirrored = this.mirror.getSnapshot()
    // `undefined` as well as `null`: the held view is only ever the wire's
    // answer, and a malformed one never reaches the store (see `run`).
    if (mirrored.view === null || mirrored.view === undefined) return
    const writable = mirrored.view.writable === true
    const row = mirrored.view.namespaces?.find((candidate) => candidate.ns === this.namespace)
    if (row === undefined) {
      this.publish({ status: 'unavailable', writable })
      return
    }
    const freshAfterReconnect = this.awaitingReconnectView && mirrored.view !== this.reconnectOriginView
    if (!freshAfterReconnect && typeof row.revision === 'number' && row.revision < (this.getSnapshot().revision ?? 0)) return
    const decoded = decodeRow(row.value)
    if (decoded === undefined) return
    if (freshAfterReconnect) {
      this.awaitingReconnectView = false
      this.reconnectOriginView = null
    }
    this.publish({
      status: 'ready',
      writable,
      value: decoded as T,
      base: row.base,
      user: row.user,
      revision: typeof row.revision === 'number' ? row.revision : undefined,
    })
  }

  /** Publish `next` over the current snapshot, skipping the write when nothing changed. */
  private publish(next: {
    status: SettingsScopeSnapshot<T>['status']
    writable: boolean
    value?: T
    base?: unknown
    user?: unknown
    revision?: number | undefined
  }): void {
    const current = this.store.getSnapshot()
    const candidate: SettingsScopeSnapshot<T> = {
      status: next.status,
      value: 'value' in next ? next.value : current.value,
      base: 'base' in next ? next.base : current.base,
      user: 'user' in next ? next.user : current.user,
      revision: 'revision' in next ? next.revision : current.revision,
      writable: next.writable,
      mode: current.mode,
    }
    if (sameSnapshot(candidate as SettingsScopeSnapshot<never>, current as SettingsScopeSnapshot<never>)) return
    this.store.set(candidate)
  }

  /** Queue operations one at a time; disposal makes the queue inert. */
  private enqueue(operation: () => Promise<SettingsMutationReport>): Promise<SettingsMutationReport> {
    if (this.disposed) return Promise.resolve(mutationReport('cancelled'))
    const task = this.tail.then(async () => {
      if (this.disposed) return mutationReport('cancelled')
      return operation()
    })
    this.tail = task.then(() => {}, () => {})
    return task
  }

  /** Stop queued operations, stop deriving, and wait for the current wire call to settle. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.writeGeneration += 1
    this.unsubscribe?.()
    await this.tail
  }
}

/** The scope plus the handles the plugin entry wires into its fiber lifecycle. */
export interface ManagedSettingsScope<T> extends SettingsScope<T> {
  mutate(ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<SettingsMutationReport>
  /** Re-read the Host — used when the `remote.settings` namespace mounts after boot. */
  refresh(): void
  reset(): void
  /** Stop deriving, drop the forwarded-event subscriptions, and settle in-flight work. */
  dispose(): Promise<void>
}

/**
 * Build the plugin's settings scope for one namespace.
 *
 * Subscribes the two signals that can move the Host view — the forwarded
 * `settings/document-updated` invalidation and (when the client exposes it)
 * `connection/reset` — kicks the first describe read, and derives the namespace
 * row on every mirror change.
 *
 * `resolveRemote` must be the INJECT-CAPTURED namespace (see
 * {@link SettingsRemoteResolver}), and the caller that owns that inject calls
 * {@link ManagedSettingsScope.refresh} once the namespace lands — that is what
 * turns the first, namespace-less read into a served one. A profile that never
 * mounts the namespace leaves the page in its degraded (`unavailable`,
 * read-only) state instead of throwing.
 *
 * @param namespace - Settings namespace (profile entry id) this scope binds.
 */
export function createSettingsScope<T>(
  context: SettingsScopeContext,
  namespace: string,
  resolveRemote: SettingsRemoteResolver,
  timer: SettingsRetryTimer = REAL_SETTINGS_TIMER,
): ManagedSettingsScope<T> {
  const mirror = new SettingsDescribeMirror(resolveRemote, timer)
  const scope = new RemoteSettingsScope<T>(resolveRemote, mirror, namespace)
  const disposers: Array<() => void> = []
  if (typeof context.remote.$on === 'function') {
    const off = context.remote.$on('settings/document-updated', () => { mirror.ensure() })
    if (typeof off === 'function') disposers.push(off)
  }
  if (typeof context.on === 'function') {
    const off = context.on('connection/reset', () => { scope.reconnect() })
    if (typeof off === 'function') disposers.push(off as () => void)
  }
  mirror.ensure()
  return {
    getSnapshot: () => scope.getSnapshot(),
    subscribe: (listener) => scope.subscribe(listener),
    set: (field, value) => scope.set(field, value),
    unset: (field) => scope.unset(field),
    mutate: (ops, revision) => scope.mutate(ops, revision),
    refresh: () => { void mirror.load() },
    reset: () => scope.reset(),
    dispose: async () => {
      for (const dispose of disposers.splice(0)) dispose()
      // Before the scope: a pending describe retry would otherwise re-read a
      // directory nobody is rendering any more.
      mirror.dispose()
      await scope.dispose()
    },
  }
}
