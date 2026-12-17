/** One path-addressed form edit — the `SettingsPathOp` wire shape. */
export interface SettingsPathOp {
  op: 'set' | 'unset'
  path: readonly string[]
  value?: unknown
}

/** 本地确认结果，不改宿主远端载体；恢复快照不能冒充本次写入成功。 */
export type SettingsMutationResult = 'accepted' | 'conflict' | 'failed' | 'cancelled'

/**
 * 一次写入的确认结论加宿主诊断原文。
 *
 * `result` 仍是唯一的判定依据；`message` 只在宿主或传输层拒绝时出现，用来把
 * 「写锁超时」「版本冲突」「远端未挂载」区分开（issue #110）。它从不参与任何
 * 判定分支——提示文案不能反过来改变写入语义。
 */
export interface SettingsMutationReport {
  result: SettingsMutationResult
  message?: string
}

/** The settings-scope snapshot fields consumed by this controller. */
export interface SettingsScopeSnapshot<T> {
  status: 'loading' | 'ready' | 'unavailable'
  value: T | undefined
  base: unknown
  user: unknown
  revision: number | undefined
  writable: boolean
  mode: 'host'
}

/** Current settings-scope service face used without importing a browser plugin value. */
export interface SettingsScope<T> {
  getSnapshot(): SettingsScopeSnapshot<T>
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<void>
  unset(field: string): Promise<void>
  /** 多字段共用一次宿主版本检查并返回确认；缺少此能力不能提交配置。 */
  mutate?(ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<SettingsMutationReport>
}

/** Result envelope returned by one current Typert Remote call. */
interface RemoteResult<T> {
  ok: boolean
  value?: T
  error?: { message: string }
}

/** Credential facts returned without exposing the credential value. */
interface CredentialInfo {
  configured: boolean
  writable: boolean
}

/** The narrow slice of the wire face this controller needs. */
export interface SettingsPageApi {
  /** Credential methods exposed by the current Typert Remote namespace. */
  credentials: {
    describe(refs: string[]): Promise<RemoteResult<Record<string, CredentialInfo>>>
    set(ref: string, value: string): Promise<RemoteResult<void>>
    unset(ref: string): Promise<RemoteResult<void>>
  }
  /**
   * The model catalog for the model editors (Host-side). Optional: a transport
   * without the Remote mount leaves the editors on the empty-catalog state.
   */
  models?(): Promise<RemoteResult<{ models: CatalogModelOption[] }>>
}

/** One selectable catalog model in the settings page's model editors. */
export interface CatalogModelOption {
  id: string
  name: string
  /**
   * Minimum plan-tier key (a Host `KNOWN_PLANS` value), or undefined for
   * models outside the snapshot / older Hosts. Drives the tier headings in
   * the editor dropdowns; absent tiers render unheaded.
   */
  tier?: string
  /**
   * Per-model MONTHLY allowance in USD, already resolved Host-side against the
   * account pool's highest plan (Go, GOAT and Pro publish one). Undefined for
   * plans without an allowance, for models the page has no row for, and for
  * older Hosts — the row then shows no allowance instead of a guess.
  */
  allowance?: number
  /**
   * Whether the Host's maintained snapshot lists a ZDR-capable upstream for
   * this model (issue #155). The ZDR exception picker labels each option
   * 支持 ZDR / 不支持 ZDR from this; absent on an older Host — no label.
   */
  zdr?: boolean
}
