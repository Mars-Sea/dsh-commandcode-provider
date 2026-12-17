import type { Context } from '@deepseek-ai/cordis'
import type { UsageRemote } from './usage.ts'
import type { LoginRemote } from './login.ts'
import { readableErrorText } from '../readable-error.ts'
import { USAGE_REMOTE_CONTRIBUTION, MODELS_REMOTE_CONTRIBUTION, PRICES_REMOTE_CONTRIBUTION } from '../usage-wire.ts'
import { PROBE_REMOTE_CONTRIBUTION } from '../service-probe-wire.ts'
import { LOGIN_REMOTE_CONTRIBUTION } from '../login-wire.ts'
import { ENROLLMENT_REMOTE_CONTRIBUTION } from '../enrollment-wire.ts'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { ANALYTICS_REMOTE_CONTRIBUTION } from '../analytics-wire.ts'

export function mountProviderRemote(ctx: Context, on: { connected(): void; disconnected(): void }) {
  let generation = 0
  // One mount carries every endpoint this plugin serves (report, catalog, price
  // table, login), keeping the Client's bookkeeping 1:1 with the Host's single
  // registry registration. Cordis only serves services a fiber declares in
  // `inject`, and the namespace service exists only after the mount — so the
  // `remote.commandcode` inject is registered DYNAMICALLY once the mount
  // lands; a static one would deadlock the plugin, the mounter waiting for its
  // own mount. A Host half that predates the Remote fails the calls instead,
  // and the surfaces render their error branches.
  let usageNamespace: ((typeof ctx.remote)['commandcode'] & LoginRemote) | undefined
  let usageMountError: string | undefined
  let reportRejectsTodaySince = false
  const contribution: TypertRemoteContribution = {
    package: USAGE_REMOTE_CONTRIBUTION.package,
    descriptors: [
      ...USAGE_REMOTE_CONTRIBUTION.descriptors,
      ...MODELS_REMOTE_CONTRIBUTION.descriptors,
      ...PRICES_REMOTE_CONTRIBUTION.descriptors,
      ...ANALYTICS_REMOTE_CONTRIBUTION.descriptors,
      ...PROBE_REMOTE_CONTRIBUTION.descriptors,
      ...LOGIN_REMOTE_CONTRIBUTION.descriptors,
      ...ENROLLMENT_REMOTE_CONTRIBUTION.descriptors,
    ],
  }
  ctx.effect(() => {
    let cancelled = false
    let unmount: (() => Promise<void>) | undefined
    void ctx.remote.$mount(contribution).then((dispose: () => Promise<void>) => {
      if (cancelled) {
        void dispose()
        return
      }
      unmount = dispose
      ctx.inject(['remote.commandcode'], (namespaceCtx) => {
        // 只能从注入的子上下文取服务。旧连接迟到的清理不能撤销后来的挂载。
        if (usageNamespace !== undefined) on.disconnected()
        const mounted = ++generation
        usageNamespace = namespaceCtx.remote.commandcode
        reportRejectsTodaySince = false
        on.connected()
        namespaceCtx.effect(() => () => {
          if (generation !== mounted) return
          generation++
          usageNamespace = undefined
          on.disconnected()
        }, 'dsh-commandcode-provider: usage namespace')
      })
    }, (error: unknown) => {
      // A mount failure (e.g. a harness without the Remote mount) leaves the
      // namespace unset; keep the reason so the card can surface it.
      usageMountError = readableErrorText(error)
    })
    return () => {
      generation++
      cancelled = true
      usageNamespace = undefined
      if (unmount !== undefined) void unmount()
    }
  }, 'dsh-commandcode-provider: usage remote')
  const usageRemote: UsageRemote = {
    report: async (todaySince?: string) => {
      const mounted = generation
      const namespace = usageNamespace
      if (namespace === undefined) {
        return { ok: false, error: { message: usageMountError ?? 'commandcode/report remote is not mounted' } }
      }
      const stale = { ok: false as const, error: { message: '用量服务已重新连接' } }
      const since = reportRejectsTodaySince ? undefined : todaySince
      const result = await namespace.report(since)
      if (mounted !== generation) return stale
      // 老宿主只接受空参数，降级记忆仅限本次挂载。
      if (since !== undefined && !result.ok && /todaySince|unexpected|argument|parameter/i.test(result.error.message)) {
        const retry = await namespace.report(undefined)
        if (mounted !== generation) return stale
        if (retry.ok) {
          reportRejectsTodaySince = true
          return retry
        }
      }
      return result
    },
    models: async () => {
      const namespace = usageNamespace
      if (namespace === undefined) {
        return { ok: false, error: { message: usageMountError ?? 'commandcode/models remote is not mounted' } }
      }
      return namespace.models()
    },
    prices: async () => {
      const namespace = usageNamespace
      if (namespace === undefined) {
        return { ok: false, error: { message: usageMountError ?? 'commandcode/prices remote is not mounted' } }
      }
      const call = namespace.prices
      // A Host half older than the price table mounts no such descriptor, so
      // the namespace member is genuinely missing. Report it as a permanent
      // failure the readout understands rather than throwing.
      if (typeof call !== 'function') {
        return { ok: false, error: { message: 'the Host serves no commandcode/prices endpoint', permanent: true } }
      }
      return call.call(namespace)
    },
  }
  const loginRemote: LoginRemote = {
    loginBegin: async (targetRef?: string) => {
      if (usageNamespace === undefined) {
        return { ok: false, error: { message: usageMountError ?? 'commandcode remote is not mounted' } }
      }
      return usageNamespace.loginBegin(targetRef)
    },
    loginStatus: async () => {
      if (usageNamespace === undefined) {
        return { ok: false, error: { message: usageMountError ?? 'commandcode remote is not mounted' } }
      }
      return usageNamespace.loginStatus()
    },
    loginCancel: async () => {
      if (usageNamespace === undefined) {
        return { ok: false, error: { message: usageMountError ?? 'commandcode remote is not mounted' } }
      }
      return usageNamespace.loginCancel()
    },
  }
  return { usageRemote, loginRemote, get namespace() { return usageNamespace } }
}
