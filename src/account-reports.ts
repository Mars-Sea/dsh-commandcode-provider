import { accountUsable, type CommandCodeAccountPool, type CommandCodeAccountSlot } from './accounts.ts'
import { readableErrorText } from './readable-error.ts'
import { subscriptionActive, windowVerdict } from './usage-parser.ts'
import type { CommandCodeUsageReport } from './usage-types.ts'
import type { CommandCodeAccountsReport } from './usage-wire.ts'

/** 展示按槽位，读取按本次解析到的凭据。一个槽位换钥不能继承上一份报告。 */
export async function readAccountReports(
  accounts: CommandCodeAccountPool,
  slots: readonly CommandCodeAccountSlot[],
  read: (key: string) => Promise<CommandCodeUsageReport>,
): Promise<CommandCodeAccountsReport> {
  const initial = await accounts.describeAccounts()
  const keyed = new Map(initial.map(account => [account.slot.id, account.key]))
  const unique = new Map(initial.map(account => [account.key, account]))
  const reports = new Map<string, CommandCodeUsageReport>()
  await Promise.all([...unique].map(async ([key, started]) => {
    try {
      const report = await read(key)
      if (report.credits) {
        accounts.noteWindowReport(key, windowVerdict([report.credits.fiveHour, report.credits.weekly]), started)
      }
      // 订阅到期/失效是账号级事实：报告已经读到，就同步给账号池，让「当前使用」
      // 徽标、侧边栏卡片和自动轮换都跳过它（issue #163）。
      accounts.noteSubscriptionReport(key, subscriptionActive(report.plan))
      reports.set(key, report)
    } catch (error) {
      reports.set(key, { failures: [readableErrorText(error)] })
    }
  }))
  // activeAccount() (not the bare selectActiveAccount import) so a stale
  // `unknown` mark on the pinned account self-heals the same way a real
  // request would, instead of the badge reading it forever until the next
  // chat message happens to clear it (issue #51's follow-up report).
  const active = await accounts.activeAccount()
  // 先完成共享恢复，再读健康事实；不能用探测前的标记展示已恢复账号。
  const described = await accounts.describeAccounts()
  const byId = new Map(described.map((account) => [account.slot.id, account]))
  const entries = slots.map((slot) => {
    const account = byId.get(slot.id)
    const original = keyed.get(slot.id)
    const report = original !== account?.key ? { failures: ['凭据已变更，请刷新用量。'] }
      : original === undefined ? { failures: [] } : reports.get(original)!
    const state = account?.state
    // The mark mirrors servability: a usable account (never marked, or a
    // cooldown whose reset passed) shows no mark; a cooldown without a
    // known reset still shows "rate-limit" (it is not serving).
    const usable = accountUsable(state)
    return {
      id: slot.id,
      label: slot.label,
      configured: account !== undefined,
      active: account !== undefined && active?.slot.id === slot.id && active.key === account.key,
      mark: usable ? '' : state?.kind === 'disabled' ? 'invalid-credential' : 'rate-limit',
      cooldownUntil: !usable && state?.kind === 'cooldown' ? state.until : 0,
      report,
    }
  })
  return { accounts: entries }
}
