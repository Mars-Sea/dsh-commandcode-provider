/** 设置写入过程：同一控制器的意图按顺序执行，配置确认与凭据确认分别保留。
 * 生产使用现有远端设置／凭据，测试替换这些依赖；不提供跨服务事务。 */
import { readVisibility } from '../model-visibility.ts'
import { readableErrorText } from '../readable-error.ts'
import type { SettingsPageApi, SettingsScope, SettingsScopeSnapshot } from './settings-contract.ts'
import type { SettingsMutationReport, SettingsPathOp } from './settings-contract.ts'

export const DEFAULT_API_KEY_REF = 'COMMANDCODE_API_KEY'
export interface StoredRule { models: string[]; account: string }

/** 与宿主路由的第一条匹配规则一致，重复模型只归属于先出现的账号。 */
export function accountModelMap(rules: readonly StoredRule[]): Map<string, string[]> {
  const claimed = new Set<string>()
  const map = new Map<string, string[]>()
  for (const rule of rules) {
    const list = map.get(rule.account) ?? []
    for (const model of rule.models) {
      if (claimed.has(model)) continue
      claimed.add(model)
      list.push(model)
    }
    map.set(rule.account, list)
  }
  return map
}

export interface SettingsWriteResult {
  config: 'none' | 'confirmed' | 'conflict' | 'unconfirmed'
  credential: 'none' | 'not-issued' | 'confirmed' | 'unconfirmed'
  issue: 'target-changed' | 'closed' | 'cleanup-pending' | undefined
  refreshFailed: boolean
  /** 实际发出调用的原引用，仅用于核对；从不包含密钥内容。 */
  credentialRef: string | undefined
  /** 宿主（或传输层）拒绝配置写入时的原始 message，只用于提示里的诊断，不参与判定。 */
  hostError?: string
}

export type SettingsWriteIntent =
  | { kind: 'save'; ops: readonly SettingsPathOp[]; visibleModels?: readonly string[]; visibleModelsHidden?: readonly string[]; contextWindowOverrides?: Record<string, number>; modelNames?: Record<string, string>; zdrOverrides?: Record<string, boolean>; key?: string; keyRef?: string }
  | { kind: 'rename'; ref: string; label: string }
  | { kind: 'remove' | 'cleanup'; ref: string }
  | { kind: 'key'; target: string; value?: string }
  | { kind: 'active'; id: string }
  | { kind: 'models'; target: string; models: readonly string[] }

type Snapshot = SettingsScopeSnapshot<Record<string, unknown>>
type CredentialInfo = { configured: boolean; writable: boolean }
type FieldBaseline = { value: unknown; base: unknown; user: unknown; overridden: boolean }
interface Command {
  intent: SettingsWriteIntent
  ops: readonly SettingsPathOp[]
  baseline: Map<string, FieldBaseline>
  defaultRef: string | undefined
}
interface QueuedWrite { command: Command; resolve(result: SettingsWriteResult): void }

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const result = (): SettingsWriteResult => ({ config: 'none', credential: 'none', issue: undefined, refreshFailed: false, credentialRef: undefined })
const closedResult = (): SettingsWriteResult => ({ ...result(), issue: 'closed' })
const fieldBaseline = (snapshot: Snapshot, field: string): FieldBaseline => ({
  value: snapshot.value?.[field], base: record(snapshot.base)[field], user: record(snapshot.user)[field],
  overridden: Object.hasOwn(record(snapshot.user), field),
})

/** 不用显示文本比较配置；数组顺序与显式覆盖／继承也是写入事实。 */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => sameValue(value, b[i]))
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  const left = record(a), right = record(b)
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
}

export function writeCompleted(outcome: SettingsWriteResult): boolean {
  return outcome.issue === undefined && outcome.config !== 'conflict' && outcome.config !== 'unconfirmed'
    && outcome.credential !== 'not-issued' && outcome.credential !== 'unconfirmed'
}

export class SettingsWriter {
  private readonly pending: QueuedWrite[] = []
  private running = false
  private closed = false
  private readonly facts = new Map<string, CredentialInfo>()
  /** 每个引用独立的写世代（仅在凭据写操作前后递增），防止写前旧描述覆盖写后结果。 */
  private readonly writeVersions = new Map<string, number>()
  /** 每个引用最近一次成功落地的刷新世代，防止晚到的旧刷新覆盖更新的刷新结果。 */
  private readonly factRefreshGen = new Map<string, number>()
  private refreshGeneration = 0
  private refreshFailed = false

  constructor(
    private readonly scope: SettingsScope<Record<string, unknown>>,
    private readonly credentials: SettingsPageApi['credentials'],
    private readonly onFactsChanged: () => void,
  ) {}

  credential(ref: string): CredentialInfo | undefined { return this.facts.get(ref) }
  factsRefreshFailed(): boolean { return this.refreshFailed }

  /** 在入队时捕获意图与目标；执行者不能重新读取页面草稿。 */
  submit(intent: SettingsWriteIntent): Promise<SettingsWriteResult> {
    if (this.closed) return Promise.resolve(closedResult())
    const owned = structuredClone(intent)
    const snapshot = this.scope.getSnapshot()
    const ops = owned.kind === 'save' ? [...owned.ops] : []
    if (owned.kind === 'save' && owned.visibleModels !== undefined) {
      const list = [...owned.visibleModels]
      // 白名单为空本身表示「显示全部」，所以「一个都不显示」只能由逐模型开关表达：
      // `visibleModelsHidden` 给出要显式置 false 的模型（页面传当前目录），此时
      // 白名单同样清空——两个字段一起写，单独写哪一个都会退化成「显示全部」。
      const hidden = owned.visibleModelsHidden
      const keys = new Set<string>()
      for (const layer of [snapshot.base, snapshot.user, snapshot.value]) {
        for (const id of Object.keys(readVisibility(record(layer).modelVisibility))) keys.add(id)
      }
      for (const id of hidden ?? []) keys.add(id)
      ops.push({ op: 'set', path: ['visibleModels'], value: list },
        { op: 'set', path: ['modelVisibility'], value: Object.fromEntries([...keys].map(id => [id, hidden === undefined && (list.length === 0 || list.includes(id))])) })
    }
    // 自定义上下文长度（issue #86）：整表一次写入（含清空后的空表，写在
    // 用户层以遮蔽基础层，而不是 unset 让基础层重新露出）。
    if (owned.kind === 'save' && owned.contextWindowOverrides !== undefined) {
      ops.push({ op: 'set', path: ['contextWindowOverrides'], value: owned.contextWindowOverrides })
    }
    // 自定义模型名称（issue #121）：同样是整表一次写入，清空写 `{}` 以遮蔽
    // 基础层，而不是 unset 让组合配置的旧名称重新露出。
    if (owned.kind === 'save' && owned.modelNames !== undefined) {
      ops.push({ op: 'set', path: ['modelNames'], value: owned.modelNames })
    }
    // 按模型 ZDR 例外（issue #155）：整表一次写入；清空写 `{}` 以遮蔽组合
    // 配置里的旧例外，而不是 unset 让它们重新露出、悄悄收回用户的隐私选择。
    if (owned.kind === 'save' && owned.zdrOverrides !== undefined) {
      ops.push({ op: 'set', path: ['zdrOverrides'], value: owned.zdrOverrides })
    }
    const baseline = new Map(ops.map(op => [op.path[0]!, structuredClone(fieldBaseline(snapshot, op.path[0]!))]))
    const defaultRef = owned.kind === 'save' && owned.key !== undefined
      ? owned.keyRef ?? this.defaultRef()
      : owned.kind === 'key' && owned.target === 'default' ? this.defaultRef() : undefined
    return new Promise(resolve => {
      this.pending.push({ command: { intent: owned, ops, baseline, defaultRef }, resolve })
      if (!this.running) void this.drain()
    })
  }

  /** 销毁不等待远端；未发出的任务立即结束，已发调用只能自然收束。 */
  dispose(): void {
    this.closed = true
    for (const task of this.pending.splice(0)) task.resolve(closedResult())
    this.facts.clear()
    this.writeVersions.clear()
    this.factRefreshGen.clear()
  }

  private async drain(): Promise<void> {
    this.running = true
    try {
      for (;;) {
        const task = this.pending.shift()
        if (task === undefined) break
        let outcome: SettingsWriteResult
        try { outcome = this.closed ? closedResult() : await this.execute(task.command) }
        catch { outcome = { ...result(), config: 'unconfirmed' } }
        task.resolve(outcome)
      }
    } finally { this.running = false }
  }

  private defaultRef(): string {
    const ref = this.scope.getSnapshot().value?.apiKeyEnv
    return typeof ref === 'string' && ref !== '' ? ref : DEFAULT_API_KEY_REF
  }
  private value(field: string): unknown { return this.scope.getSnapshot().value?.[field] }
  private accounts(): Record<string, unknown>[] {
    const raw = this.value('accounts')
    return Array.isArray(raw) ? raw.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item)) as Record<string, unknown>[] : []
  }
  private rules(): StoredRule[] {
    const raw = this.value('modelAccountRules')
    if (!Array.isArray(raw)) return []
    return raw.flatMap(item => {
      const rule = record(item)
      const models = Array.isArray(rule.models) ? rule.models.filter((id): id is string => typeof id === 'string' && id !== '') : []
      return models.length ? [{ models, account: typeof rule.account === 'string' && rule.account !== '' ? rule.account : 'default' }] : []
    })
  }
  /**
   * The index the USER layer's own `accounts` array holds for `ref`, or
   * undefined when that layer has no array of its own.
   *
   * Array-element path ops (`['accounts','0','label']`, and `unset` on
   * `['accounts','0']`) edit ONE entry in place — the Host's path walker accepts
   * numeric segments and splices on `unset`. That matters because
   * `accounts[].apiKey` is a `secret`: the wire redacts it, so rewriting the whole
   * array from a describe view silently drops every literal key in it (and a
   * removal then deletes keys belonging to OTHER, surviving accounts).
   *
   * A layer with no array of its own (accounts inherited from the composition
   * config) cannot be addressed that way, and shadowing the base requires
   * writing the array; that case keeps the whole-array write.
   */
  private userAccountIndex(ref: string): number | undefined {
    const user = record(this.scope.getSnapshot().user).accounts
    if (!Array.isArray(user)) return undefined
    const index = user.findIndex(item => record(item).apiKeyEnv === ref)
    if (index < 0) return undefined
    // An index is only usable while the user layer is the effective list: arrays
    // replace, never merge, so a mismatch means the snapshot moved under us.
    const effective = this.accounts()
    const aligned = user.length === effective.length && user.every((item, at) => record(item).apiKeyEnv === effective[at]?.apiKeyEnv)
    return aligned ? index : undefined
  }
  private cleanupRefs(): string[] {
    const raw = this.value('credentialCleanupRefs')
    return Array.isArray(raw) ? [...new Set(raw.filter((ref): ref is string => typeof ref === 'string' && ref !== ''))] : []
  }
  private bumpWrite(ref: string): number {
    const next = (this.writeVersions.get(ref) ?? 0) + 1
    this.writeVersions.set(ref, next)
    return next
  }

  /** 只刷新事实；此入口永远不重放凭据修改。缺少条目不能解释为不存在。 */
  async refreshCredentials(extra: readonly string[] = []): Promise<boolean> {
    if (this.closed) return false
    const refs = [...new Set([this.defaultRef(), ...this.accounts().flatMap(account => typeof account.apiKeyEnv === 'string' ? [account.apiKeyEnv] : []), ...extra])]
    const generation = ++this.refreshGeneration
    const startedWriteVersions = new Map(refs.map(ref => [ref, this.writeVersions.get(ref) ?? 0]))
    let success = false
    let updated = false
    try {
      const response = await this.credentials.describe(refs)
      if (this.closed) return false
      const valid = response.ok && refs.every(ref => typeof response.value?.[ref]?.configured === 'boolean')
      if (valid) {
        let staleByWrite = false
        for (const ref of refs) {
          // 读取期间该引用经历过写操作，旧描述已过时，既不能覆盖 facts 也不算有效回读。
          if ((this.writeVersions.get(ref) ?? 0) !== startedWriteVersions.get(ref)) {
            staleByWrite = true
            continue
          }
          // 已有更新的并发刷新落地了更新事实，跳过覆写但视为本次事实已最新，不误报刷新失败。
          if ((this.factRefreshGen.get(ref) ?? 0) > generation) continue
          const view = response.value![ref]!
          this.facts.set(ref, { configured: view.configured, writable: view.writable ?? true })
          this.factRefreshGen.set(ref, generation)
          updated = true
        }
        success = !staleByWrite
      }
    } catch { /* 未读到新事实时保留最后已确认结果，不猜测不存在。 */ }
    if (!this.closed) {
      if (generation === this.refreshGeneration) {
        this.refreshFailed = !success
        this.onFactsChanged()
      } else if (updated) {
        this.onFactsChanged()
      }
    }
    return success
  }

  private async commit(ops: readonly SettingsPathOp[], baseline?: ReadonlyMap<string, FieldBaseline>): Promise<SettingsMutationReport> {
    if (this.closed) return { result: 'cancelled' }
    const snapshot = this.scope.getSnapshot()
    if (!snapshot.writable || this.scope.mutate === undefined) return { result: 'failed' }
    if (baseline && [...baseline].some(([field, before]) => !sameValue(before, fieldBaseline(snapshot, field)))) return { result: 'conflict' }
    try { return await this.scope.mutate(ops, snapshot.revision) }
    catch (error: unknown) { return { result: 'failed', message: readableErrorText(error) } }
  }

  private async configure(outcome: SettingsWriteResult, ops: readonly SettingsPathOp[], baseline?: ReadonlyMap<string, FieldBaseline>): Promise<boolean> {
    if (ops.length === 0) return true
    const confirmation = await this.commit(ops, baseline)
    outcome.config = confirmation.result === 'accepted' ? 'confirmed' : confirmation.result === 'conflict' ? 'conflict' : 'unconfirmed'
    // 只有「失败」带诊断原文：冲突有专门文案，成功不需要。原文从不参与上面的判定。
    if (confirmation.result === 'failed' && confirmation.message !== undefined) outcome.hostError = confirmation.message
    if (confirmation.result === 'cancelled' || this.closed) outcome.issue = 'closed'
    return confirmation.result === 'accepted' && !this.closed
  }

  private async changeCredential(outcome: SettingsWriteResult, ref: string, value: string | undefined, defaultRef?: string): Promise<void> {
    outcome.credential = 'not-issued'
    if (this.closed) { outcome.issue = 'closed'; return }
    if (defaultRef !== undefined && this.defaultRef() !== defaultRef) { outcome.issue = 'target-changed'; return }
    outcome.credentialRef = ref
    this.bumpWrite(ref)
    try {
      const response = value === undefined ? await this.credentials.unset(ref) : await this.credentials.set(ref, value)
      outcome.credential = response.ok ? 'confirmed' : 'unconfirmed'
    } catch { outcome.credential = 'unconfirmed' }
    if (this.closed) { outcome.issue = 'closed'; return }
    this.bumpWrite(ref)
    // 远端写入确认说明引用已修改；后续读回不提供密钥内容校验。
    if (outcome.credential === 'confirmed') {
      this.facts.set(ref, { configured: value !== undefined, writable: this.facts.get(ref)?.writable ?? true })
      this.factRefreshGen.set(ref, this.refreshGeneration)
      this.onFactsChanged()
    }
    if (defaultRef !== undefined && this.defaultRef() !== defaultRef) outcome.issue = 'target-changed'
    outcome.refreshFailed = !(await this.refreshCredentials([ref]))
    if (defaultRef !== undefined && this.defaultRef() !== defaultRef) outcome.issue = 'target-changed'
    if (this.closed) outcome.issue = 'closed'
  }

  private async execute(command: Command): Promise<SettingsWriteResult> {
    const outcome = result()
    const intent = command.intent
    if (!this.scope.getSnapshot().writable) return {
      ...outcome,
      config: intent.kind === 'key' || (intent.kind === 'save' && command.ops.length === 0) ? 'none' : 'unconfirmed',
      credential: intent.kind === 'key' || (intent.kind === 'save' && intent.key !== undefined) ? 'not-issued' : 'none',
    }
    if (intent.kind === 'save') {
      if (intent.key !== undefined) outcome.credential = 'not-issued'
      if (!(await this.configure(outcome, command.ops, command.baseline))) return outcome
      if (intent.key !== undefined) await this.changeCredential(outcome, command.defaultRef!, intent.key, command.defaultRef)
    } else if (intent.kind === 'key') {
      if (intent.value !== undefined && intent.value.trim() === '') return { ...outcome, credential: 'not-issued' }
      await this.changeCredential(outcome, command.defaultRef ?? intent.target, intent.value, command.defaultRef)
    } else if (intent.kind === 'rename') {
      if (intent.label === '') return { ...outcome, config: 'unconfirmed' }
      const index = this.userAccountIndex(intent.ref)
      await this.configure(outcome, [index !== undefined
        ? { op: 'set', path: ['accounts', String(index), 'label'], value: intent.label }
        : { op: 'set', path: ['accounts'], value: this.accounts().map(account => account.apiKeyEnv === intent.ref ? { ...account, label: intent.label } : { ...account }) }])
    } else if (intent.kind === 'active') {
      // 恢复自动轮换与恢复继承不同；基础层有固定账号时必须显式覆盖为空。
      const base = record(this.scope.getSnapshot().base).activeAccount
      const op: SettingsPathOp = intent.id !== '' || (typeof base === 'string' && base !== '')
        ? { op: 'set', path: ['activeAccount'], value: intent.id } : { op: 'unset', path: ['activeAccount'] }
      await this.configure(outcome, [op])
    } else if (intent.kind === 'models') {
      const chosen = [...new Set(intent.models.filter(id => id !== ''))]
      const taken = new Set(chosen)
      const map = accountModelMap(this.rules())
      for (const [account, models] of map) if (account !== intent.target) map.set(account, models.filter(id => !taken.has(id)))
      map.set(intent.target, chosen)
      const rules = [...map].flatMap(([account, models]) => models.length ? [{ account, models }] : [])
      await this.configure(outcome, [{ op: 'set', path: ['modelAccountRules'], value: rules }])
    } else {
      if (intent.kind === 'remove') {
        if (!this.accounts().some(account => account.apiKeyEnv === intent.ref) && !this.cleanupRefs().includes(intent.ref)) return { ...outcome, config: 'unconfirmed' }
        const snapshot = this.scope.getSnapshot()
        // 移除同样逐条寻址：整表重写会把其余账号的字面密钥（wire 上已脱敏）一起抹掉。
        const index = this.userAccountIndex(intent.ref)
        const ops: SettingsPathOp[] = [
          index !== undefined
            ? { op: 'unset', path: ['accounts', String(index)] }
            : { op: 'set', path: ['accounts'], value: this.accounts().filter(account => account.apiKeyEnv !== intent.ref).map(account => ({ ...account })) },
          { op: 'set', path: ['modelAccountRules'], value: this.rules().filter(rule => rule.account !== intent.ref) },
          { op: 'set', path: ['credentialCleanupRefs'], value: [...new Set([...this.cleanupRefs(), intent.ref])] },
        ]
        if (this.value('activeAccount') === intent.ref) ops.push(record(snapshot.base).activeAccount === intent.ref
          ? { op: 'set', path: ['activeAccount'], value: '' } : { op: 'unset', path: ['activeAccount'] })
        if (!(await this.configure(outcome, ops))) return outcome
      }
      await this.cleanRemoved(outcome, intent.ref)
    }
    return outcome
  }

  private async cleanRemoved(outcome: SettingsWriteResult, ref: string): Promise<void> {
    if (!this.cleanupRefs().includes(ref)) {
      if (outcome.config !== 'confirmed') outcome.config = 'unconfirmed'
      outcome.issue = 'cleanup-pending'
      return
    }
    if (this.closed) { outcome.issue = 'closed'; return }
    if (!(await this.refreshCredentials([ref]))) { outcome.credential = 'not-issued'; outcome.refreshFailed = true; return }
    if (this.closed) { outcome.issue = 'closed'; return }
    const inherited = record(this.scope.getSnapshot().base).accounts
    const referenced = ref === this.defaultRef() || this.accounts().some(account => account.apiKeyEnv === ref)
      || (Array.isArray(inherited) && inherited.some(account => record(account).apiKeyEnv === ref))
      || this.rules().some(rule => rule.account === ref) || this.value('activeAccount') === ref
    if (!referenced && this.facts.get(ref)?.configured === true) {
      await this.changeCredential(outcome, ref, undefined)
      if (!writeCompleted(outcome) || outcome.refreshFailed) {
        if (outcome.issue === undefined && outcome.credential === 'confirmed') outcome.issue = 'cleanup-pending'
        return
      }
    }
    if (this.closed) { outcome.issue = 'closed'; return }
    // 最后一步失败不能抹掉前面已经确认的账号移除／凭据清理事实。
    const cleanup = result()
    if (!(await this.configure(cleanup, [{ op: 'set', path: ['credentialCleanupRefs'], value: this.cleanupRefs().filter(entry => entry !== ref) }]))) {
      if (outcome.config === 'none') {
        outcome.config = cleanup.config
        if (cleanup.hostError !== undefined) outcome.hostError = cleanup.hostError
      }
      outcome.issue = cleanup.issue ?? 'cleanup-pending'
    } else if (outcome.config === 'none') {
      outcome.config = cleanup.config
      if (cleanup.hostError !== undefined) outcome.hostError = cleanup.hostError
    }
  }
}
