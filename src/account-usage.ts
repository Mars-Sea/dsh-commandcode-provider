import type { JsonAnswer } from './account-http.ts'
import { readableErrorText } from './readable-error.ts'
import { httpOrigin, transportFailureReason } from './transport-failure.ts'
import { isUtcIsoDatetime, localDayStartIso } from './wire-shared.ts'
import { apiRoute } from './api-routes.ts'
import { subscriptionPlanInfo } from './capabilities.ts'
import { isRecord, stringValue } from './wire-guards.ts'
import type { CommandCodeUsageReport } from './usage-types.ts'
import { type UsageEndpointFailure, parseAccountIdentity, periodTimestampValue, parseUsageTotals, parseCreditLimits, classifyTotalFailure } from './usage-parser.ts'

/** 身份决定组织范围，订阅决定账期。只有同一阶段内的端点可以并发。 */
export async function readAccountUsage(
  base: string,
  usageOptions: { todaySince?: string | undefined } | undefined,
  get: (path: string, share: boolean) => Promise<JsonAnswer>,
): Promise<CommandCodeUsageReport> {
  const failures: string[] = []
  // Keep received-but-unreadable bodies separate from requests that never
  // received a response. The former used to be counted as "network".
  const failed: UsageEndpointFailure[] = []

  const getJson = async (path: string, share = true): Promise<Record<string, unknown> | undefined> => {
    try {
      // Identity and billing facts are shared with the picker's plan filter:
      // whichever surface asked for this exact URL most recently already paid
      // for it, and a 30 s old org id or plan tier is still the truth. The
      // CARD's own budget is still the one a real fetch runs under.
      // `retryOnce`: the card is the one surface with no retry chain behind
      // it, so a fast transport/5xx failure gets one more GET before the
      // report books it (see `accountJsonGet`).
      const { status, record, responseFailure } = await get(path, share)
      if (record === undefined) {
        failures.push(`${path}: HTTP ${status}${responseFailure ? `；${responseFailure}` : ''}`)
        failed.push(responseFailure ? { kind: 'invalid-response', status } : { kind: 'http', status })
        return undefined
      }
      return record
    } catch (error: unknown) {
      // 网络层失败带上目标与原因：反代换了端口、代理没起、API 真挂了，在
      // 这三项信息出现之前都只是同一句 `fetch failed`（issue #111）。
      const reason = transportFailureReason(error)
      const origin = httpOrigin(base)
      failures.push(`${path}: ${readableErrorText(error)}${reason === undefined ? '' : `；${reason}`}${origin === undefined ? '' : `；目标 ${origin}`}`)
      failed.push({ kind: 'transport' })
      return undefined
    }
  }

  const report: CommandCodeUsageReport = { failures }

  // 与官方命令行一致：先固定组织，再并行读取余额和订阅；汇总必须等账期起点。
  // 不使用本地自然月作为替代，订阅失败时仍让汇总独立降级。
  const whoami = await getJson(apiRoute(base, '/whoami'))
  const { account, orgId } = parseAccountIdentity(whoami)
  if (account !== undefined) report.account = account
  const scopedPath = (path: string, since?: string): string => {
    const params = new URLSearchParams()
    if (orgId !== undefined) params.set('orgId', orgId)
    if (since !== undefined) params.set('since', since)
    const query = params.toString()
    return query ? `${path}?${query}` : path
  }
  const [credits, subscription] = await Promise.all([
    getJson(scopedPath(apiRoute(base, '/billing/credits'))),
    getJson(scopedPath(apiRoute(base, '/billing/subscriptions'))),
  ])
  const subData = subscription !== undefined && isRecord(subscription.data) ? subscription.data : undefined
  const rawStart = subData?.currentPeriodStart
  const periodStart = periodTimestampValue(rawStart)
  const validStart = periodStart > 0 && Number.isFinite(new Date(periodStart).getTime())
  // 保留上游时间的字符串/毫秒表示，仅编码查询值，不重算日期或时区。
  const since = validStart ? String(rawStart) : undefined
  // 官方 /v1/usage/summary?since= 只接受 Z 结尾的 UTC ISO 8601 字符串，
  // 优先使用调用方（浏览器本地时区）传入的今日零点，缺失或非法时退回宿主本地零点。
  const todaySince = isUtcIsoDatetime(usageOptions?.todaySince) ? usageOptions.todaySince : localDayStartIso()
  const todayStartMs = Date.parse(todaySince)
  // Not shared: these are the numbers on the card, and the timestamp beside
  // them must describe when they were actually read.
  const [usage, todayRaw] = await Promise.all([
    getJson(scopedPath(apiRoute(base, '/usage/summary'), since), false),
    getJson(scopedPath(apiRoute(base, '/usage/summary'), todaySince), false),
  ])

  // usage/summary -> totals.
  const totals = parseUsageTotals(usage)
  if (totals !== undefined) report.usage = totals
  // 只有服务端回显的 periodStart 与请求的今日零点一致时，才确认这是今日统计，
  // 避免忽略 since 参数的旧端或代理把整月汇总误报为今日消费。
  const todayTotals = parseUsageTotals(todayRaw)
  if (todayTotals !== undefined && todayTotals.periodStart === todayStartMs) {
    report.todayUsage = todayTotals
  }

  // billing/credits -> credit + window limits.
  const limits = parseCreditLimits(credits)
  if (limits !== undefined) report.credits = limits

  // billing/subscriptions -> plan identity + billing period. The credits
  // response may also carry a planId; it is the fallback when the
  // subscriptions endpoint fails.
  const creditsData = credits !== undefined && isRecord(credits.credits) ? credits.credits : undefined
  const planId = stringValue(subData?.planId) ?? stringValue(creditsData?.planId)
  if (subData !== undefined || planId !== undefined) {
    const info = planId === undefined ? undefined : subscriptionPlanInfo(planId)
    report.plan = {
      planId: planId ?? '',
      name: info?.name ?? planId ?? '',
      status: stringValue(subData?.status) ?? '',
      monthlyCredits: info?.monthlyCredits ?? null,
      currentPeriodEnd: periodTimestampValue(subData?.currentPeriodEnd),
    }
    if (validStart) report.plan.currentPeriodStart = periodStart
  }

  const blocked = classifyTotalFailure(failures, failed)
  if (blocked !== undefined) report.blocked = blocked

  return report
}
