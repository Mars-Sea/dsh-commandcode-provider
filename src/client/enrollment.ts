/** 每次设置页挂载独立拥有一个开通控制器；共享设置/用量控制器仍保持插件生命周期。 */
import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import type { EnrollmentAction, EnrollmentInput, EnrollmentMessageKey, EnrollmentPage, EnrollmentState } from '../enrollment-wire.ts'
import { createSnapshotStore } from './snapshot-store.ts'
import { openLoginPage } from './login-page.ts'
import { randomId } from './random-id.ts'

export interface EnrollmentRemote {
  enrollmentBegin(input: EnrollmentInput): Promise<RemoteResult<EnrollmentState>>
  enrollmentStatus(input: EnrollmentAction): Promise<RemoteResult<EnrollmentState>>
  enrollmentCancel(input: EnrollmentAction): Promise<RemoteResult<EnrollmentState>>
  enrollmentName(input: EnrollmentAction): Promise<RemoteResult<EnrollmentState>>
  enrollmentRetry(input: EnrollmentAction): Promise<RemoteResult<EnrollmentState>>
  enrollmentPending(input: EnrollmentPage): Promise<RemoteResult<EnrollmentState[]>>
  enrollmentWatch(input: EnrollmentPage): RemoteStreamHandle<boolean, never>
}
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteMap {
    'commandcode/enrollmentBegin': EnrollmentRemote['enrollmentBegin']
    'commandcode/enrollmentStatus': EnrollmentRemote['enrollmentStatus']
    'commandcode/enrollmentCancel': EnrollmentRemote['enrollmentCancel']
    'commandcode/enrollmentName': EnrollmentRemote['enrollmentName']
    'commandcode/enrollmentRetry': EnrollmentRemote['enrollmentRetry']
    'commandcode/enrollmentPending': EnrollmentRemote['enrollmentPending']
    'commandcode/enrollmentWatch': EnrollmentRemote['enrollmentWatch']
  }
}
/**
 * 页面状态。`error` 与宿主状态里的 `messageKey` 一样只存语义键：传输失败时这一侧
 * 产出的也是键（如 `enrollmentDisconnected`），渲染时才按界面语言取文案，所以本
 * 控制器不持有任何成品文本。
 */
export interface EnrollmentPageState { active: EnrollmentState | undefined; pending: EnrollmentState[]; error: EnrollmentMessageKey | undefined }
const live = (state: EnrollmentState) => ['creating', 'waiting', 'writing', 'cancelling'].includes(state.phase)
/**
 * How many CONSECUTIVE refused reads the page retries before it stops asking.
 *
 * A refused read is not a verdict on the enrollment. The Host keys a task by
 * `peer.id:pageId`, so a reconnect, a re-mounted contribution or a task that was
 * momentarily not owned answers `{ok:false}` while the account is already being
 * written — the exact shape of "the page says it failed, reopening shows it was
 * added". Retrying is what lets the page end on the Host's own answer; the bound
 * keeps a permanently refused id (a pruned task, an older Host) from polling
 * forever. 20 reads at the default 750 ms cadence is 15 seconds — longer than a
 * write plus a credential confirm, far shorter than a user's patience.
 */
export const ENROLLMENT_STATUS_RETRY_LIMIT = 20
export class AccountEnrollmentController {
  readonly store = createSnapshotStore<EnrollmentPageState>({ active: undefined, pending: [], error: undefined })
  private id: string | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private pageId: string
  private watch: RemoteStreamHandle<boolean, never> | undefined
  private ready: Promise<void> | undefined
  private openedPage = false
  /** Consecutive refused reads for the current enrollment (see the limit). */
  private statusFailures = 0
  constructor(private readonly remote: () => EnrollmentRemote, private readonly changed: () => void, private readonly pollMs = 750, private readonly newId = randomId, private readonly openPage = openLoginPage) { this.pageId = newId() }
  /** 支持 React 开发模式的挂载检查；每次挂载仍重新读取宿主事实。 */
  activate(): void { if (this.disposed) this.pageId = this.newId(); this.disposed = false; void this.refresh() }
  reset(): void { if (!this.id) this.store.set({ ...this.store.getSnapshot(), active: undefined, error: undefined }) }
  async refresh(): Promise<void> {
    try {
      const result = await this.remote().enrollmentPending({ pageId: this.pageId })
      if (result.ok && !this.disposed) this.store.set({ ...this.store.getSnapshot(), pending: result.value })
    } catch { /* 旧宿主或连接暂不可用，开始开通时再提供明确提示。 */ }
  }
  async begin(input: Omit<EnrollmentInput, 'id' | 'pageId'>): Promise<void> {
    if (this.id || this.disposed) return
    const id = this.newId()
    const pageId = this.pageId
    this.id = id
    this.openedPage = false
    // 本地先行显示的状态与宿主同键，避免同一条状态在两侧各写一份文案。
    this.store.set({ ...this.store.getSnapshot(), error: undefined, active: { id, ref: '', phase: 'creating', messageKey: 'enrollmentCreating' } })
    let sent = false
    try {
      await this.ensureWatch()
      if (this.disposed || this.id !== id || this.pageId !== pageId) return
      sent = true
      const result = await this.remote().enrollmentBegin({ ...input, id, pageId })
      if (this.disposed || this.id !== id) {
        // begin 回复晚到时再取消一次，覆盖传输层乱序或早到的取消失败。
        await this.remote().enrollmentCancel({ id, pageId })
        return
      }
      // A refused begin is no more a verdict than a lost one: the Host may have
      // accepted the enrollment before answering. Reconcile, don't fail.
      if (!result.ok) { await this.reconcileBegin(id); return }
      this.receive(id, result)
    } catch {
      // The reply was lost, not the request: ask the Host whether it knows this
      // id before reporting a failure it may already have contradicted. A begin
      // that never left (no watch) has nothing to reconcile.
      if (!sent) {
        this.cancel()
        this.failure('enrollmentBeginFailed')
        return
      }
      await this.reconcileBegin(id)
    }
  }
  /** 页面可立即离开；宿主仍等待写入和补偿收尾。 */
  cancel(): void {
    const id = this.id
    const pageId = this.pageId
    this.id = undefined
    this.stopTimer()
    if (!this.disposed) this.store.set({ ...this.store.getSnapshot(), active: undefined })
    if (id) void Promise.resolve().then(() => this.remote().enrollmentCancel({ id, pageId })).then(() => { this.changed(); void this.refresh() }, () => this.failure('enrollmentCancelUnconfirmed'))
  }
  async name(name?: string): Promise<void> {
    const id = this.id
    if (!id) return
    try { this.receive(id, await this.remote().enrollmentName({ id, pageId: this.pageId, ...(name ? { name } : {}) })) }
    catch { this.failure('enrollmentNameRequestFailed') }
  }
  async recover(record: EnrollmentState, name?: string): Promise<void> {
    try {
      const result = await this.remote().enrollmentRetry({ id: record.id, pageId: this.pageId, ...(name ? { name } : {}) })
      if (!result.ok) this.failure('enrollmentCleanupPending')
      else if (!this.disposed && this.store.getSnapshot().active?.id === record.id) {
        this.store.set({ ...this.store.getSnapshot(), active: result.value, error: undefined })
      }
      this.changed()
      await this.refresh()
    } catch { this.failure('enrollmentCleanupRequestFailed') }
  }
  dispose(): void { this.disposed = true; this.cancel(); this.watch?.dispose(); this.watch = undefined; this.ready = undefined }
  private ensureWatch(): Promise<void> {
    if (this.ready) return this.ready
    const handle = this.remote().enrollmentWatch({ pageId: this.pageId })
    const iterator = handle[Symbol.asyncIterator]()
    this.watch = handle
    this.ready = iterator.next().then((first) => {
      if (first.done || first.value !== true || this.watch !== handle) throw new Error('页面观察流未建立')
      // 不重连原观察流；载体断开就是该页面过程结束，由宿主补偿。
      void (async () => {
        try { while (!(await iterator.next()).done) { /* 保持调用直到载体结束。 */ } }
        catch { /* 终止统一在 finally 中处理。 */ }
        finally {
          if (this.watch === handle && !this.disposed) {
            this.watch = undefined
            this.ready = undefined
            // The Host reacts to a page leaving by cancelling the task — or by
            // ACCEPTING it when the enrollment already reached its naming phase.
            // Read that outcome instead of reporting a connection failure the
            // account itself disproves a second later.
            void this.reconcileWatchLoss()
          }
        }
      })()
    }).catch((error: unknown) => { handle.dispose(); if (this.watch === handle) { this.watch = undefined; this.ready = undefined }; throw error })
    return this.ready
  }
  private receive(id: string, result: RemoteResult<EnrollmentState>): void {
    if (this.disposed || this.id !== id) return
    if (!result.ok) {
      this.failure('enrollmentHostUnavailable')
      this.retryStatus(id)
      return
    }
    this.statusFailures = 0
    const active = result.value
    // 地址可能由后续轮询返回；只接受仍属于当前页面过程的地址，且每次过程只打开一次。
    if (active.phase === 'waiting' && active.authUrl && !this.openedPage) {
      this.openedPage = true
      this.openPage(active.authUrl)
    }
    this.store.set({ ...this.store.getSnapshot(), active, error: undefined })
    if (live(active)) {
      this.stopTimer()
      this.timer = setTimeout(() => { void this.poll(id) }, this.pollMs)
    } else {
      this.changed()
      void this.refresh()
      if (active.phase !== 'naming') this.id = undefined
    }
  }
  private async poll(id: string): Promise<void> {
    if (this.disposed || this.id !== id) return
    try { this.receive(id, await this.remote().enrollmentStatus({ id, pageId: this.pageId })) }
    catch {
      this.failure('enrollmentStatusUnavailable')
      this.retryStatus(id)
    }
  }
  /**
   * Schedule the next look at one enrollment after a refused/failed read, up to
   * {@link ENROLLMENT_STATUS_RETRY_LIMIT} consecutive failures. Giving up ends
   * the page's own progress (the panel unlocks for a fresh attempt) and asks for
   * the recovery records, which are the only facts the page can still obtain.
   */
  private retryStatus(id: string): void {
    if (this.disposed || this.id !== id) return
    this.stopTimer()
    this.statusFailures += 1
    if (this.statusFailures > ENROLLMENT_STATUS_RETRY_LIMIT) {
      this.statusFailures = 0
      this.id = undefined
      // Nothing more can be learned about this attempt from here: unlock the
      // panel (the notice keeps saying why) instead of leaving it in the
      // optimistic in-flight posture forever.
      this.store.set({ ...this.store.getSnapshot(), active: undefined })
      void this.refresh()
      return
    }
    this.timer = setTimeout(() => { void this.poll(id) }, this.pollMs)
  }
  /**
   * The `begin` reply was lost. The Host may have accepted the enrollment (its
   * write runs whether or not the answer arrives), so adopt whatever it reports
   * for this id; only when it does not know the id is there anything to fail.
   */
  private async reconcileBegin(id: string): Promise<void> {
    if (this.disposed || this.id !== id) return
    try {
      const status = await this.remote().enrollmentStatus({ id, pageId: this.pageId })
      if (this.disposed || this.id !== id) return
      if (status.ok) { this.receive(id, status); return }
    } catch { /* fall through to the failure path */ }
    if (this.disposed || this.id !== id) return
    this.cancel()
    this.failure('enrollmentBeginFailed')
  }
  /**
   * The page's watch stream ended without the page asking. The Host's own
   * reaction (cancel, or accept-when-naming) is the authoritative outcome, so
   * read it and keep polling; only an unreadable Host earns the disconnect copy.
   */
  private async reconcileWatchLoss(): Promise<void> {
    const id = this.id
    // Nothing in flight: a dropped stream is not news the page has to deliver.
    if (id === undefined) return
    try {
      const status = await this.remote().enrollmentStatus({ id, pageId: this.pageId })
      if (this.disposed) return
      if (status.ok && this.id === id) { this.receive(id, status); return }
    } catch { /* fall through */ }
    if (this.disposed) return
    this.cancel()
    this.failure('enrollmentDisconnected')
  }
  /** 记下要显示的语义键；文案在渲染处按界面语言取，本控制器不接触成品文本。 */
  private failure(key: EnrollmentMessageKey): void { if (!this.disposed) this.store.set({ ...this.store.getSnapshot(), error: key }) }
  private stopTimer(): void { if (this.timer) clearTimeout(this.timer); this.timer = undefined }
}
