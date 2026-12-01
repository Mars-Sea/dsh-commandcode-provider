import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pluginUpdateStore, startPluginUpdate, type PluginUpdateOutcome, type PluginUpdateReply } from '../src/client/plugin-upgrade.ts'

const target = { from: '0.18.1', version: '0.18.2', registry: null }

test('a plugin reload in the same tab retains the running update and its final result', async () => {
  const tab = {} as Window
  const beforeReload = pluginUpdateStore(tab)
  let finish!: (reply: PluginUpdateReply) => void
  const pending = new Promise<PluginUpdateReply>(resolve => { finish = resolve })
  assert.equal(startPluginUpdate(beforeReload, target, () => pending), true)

  const afterReload = pluginUpdateStore(tab)
  assert.equal(afterReload.getSnapshot().phase, 'running')
  assert.equal(pluginUpdateStore({} as Window).getSnapshot().phase, 'idle')
  finish({ ok: true, value: { result: { application: 'applied' } } })
  await pending
  assert.deepEqual(afterReload.getSnapshot(), { phase: 'finished', target, outcome: 'applied' })
})

test('restart, failed restoration, and lost responses have distinct outcomes', async () => {
  const cases: [PluginUpdateReply, PluginUpdateOutcome][] = [
    [{ ok: true, value: { result: { application: 'restart-required' } } }, 'restart-required'],
    [{ ok: true, value: { result: { application: 'failed' }, restore: { application: 'failed' } } }, 'restore-failed'],
    [{ ok: true, value: { result: { application: 'failed' } } }, 'failed'],
    [{ ok: false }, 'unknown'],
  ]
  for (const [reply, outcome] of cases) {
    const store = pluginUpdateStore()
    assert.equal(startPluginUpdate(store, target, async () => reply), true)
    await Promise.resolve()
    assert.deepEqual(store.getSnapshot(), { phase: 'finished', target, outcome })
  }
})
