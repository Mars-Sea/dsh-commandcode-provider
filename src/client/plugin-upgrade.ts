import { randomId } from './random-id.ts'
import { createSnapshotStore, type SnapshotStore } from './snapshot-store.ts'

export interface PluginUpdateTarget {
  from: string
  version: string
  registry: string | null
}

export type PluginUpdateStep = 'checking' | 'removing' | 'installing' | 'restoring'
export type PluginUpdateOutcome = 'applied' | 'restart-required' | 'overridden' | 'restored' | 'restore-failed' | 'failed' | 'unknown'

interface UpdateChange {
  application: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled'
}

export type PluginUpdateReply =
  | { ok: false }
  | { ok: true; value: { result: UpdateChange; restore?: UpdateChange } }

export type PluginUpdateState =
  | { phase: 'idle' }
  | { phase: 'running'; target: PluginUpdateTarget; requestId: string; step: PluginUpdateStep }
  | { phase: 'finished'; target: PluginUpdateTarget; outcome: PluginUpdateOutcome }

// Updating this bundle can unmount its own Client module. Keep just the operation
// and its result in the current tab, so the next module instance can render them.
const storeKey = Symbol.for('@mars-sea/dsh-commandcode-provider/update-state/v1')

export function pluginUpdateStore(tab?: Window): SnapshotStore<PluginUpdateState> {
  const owner = tab as (Window & { [storeKey]?: SnapshotStore<PluginUpdateState> }) | undefined
  if (owner === undefined) return createSnapshotStore({ phase: 'idle' })
  return owner[storeKey] ??= createSnapshotStore({ phase: 'idle' })
}

export function reportPluginUpdateProgress(
  store: SnapshotStore<PluginUpdateState>,
  progress: { requestId: string; step: PluginUpdateStep },
): void {
  const current = store.getSnapshot()
  if (current.phase === 'running' && current.requestId === progress.requestId && current.step !== progress.step) {
    store.set({ ...current, step: progress.step })
  }
}

function updateOutcome(reply: PluginUpdateReply): PluginUpdateOutcome {
  if (!reply.ok) return 'unknown'
  const { result, restore } = reply.value
  if (result.application !== 'failed' && result.application !== 'cancelled') return result.application
  if (restore === undefined) return 'failed'
  return restore.application === 'failed' || restore.application === 'cancelled' ? 'restore-failed' : 'restored'
}

/** Start one update from an explicit confirmation. The Host owns the install and rollback. */
export function startPluginUpdate(
  store: SnapshotStore<PluginUpdateState>,
  target: PluginUpdateTarget,
  update: (requestId: string) => Promise<PluginUpdateReply>,
): boolean {
  if (store.getSnapshot().phase === 'running') return false
  const requestId = randomId()
  store.set({ phase: 'running', target, requestId, step: 'checking' })
  void (async () => {
    let outcome: PluginUpdateOutcome
    try { outcome = updateOutcome(await update(requestId)) } catch { outcome = 'unknown' }
    store.set({ phase: 'finished', target, outcome })
  })()
  return true
}
