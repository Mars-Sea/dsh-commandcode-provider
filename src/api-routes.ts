/**
 * Wire route prefixes for the Command Code API.
 *
 * command-code@1.95.0 moved every route the CLI calls from `/alpha/*` to
 * `/v1/*` — its changelog reads "The CLI now calls the API at /v1", and the
 * artifact's route table went from `GENERATE: "/alpha/generate"` to
 * `"/v1/generate"` for all 24 literals. The base URL did not change.
 *
 * Measured 2026-12-05 against api.commandcode.ai: both prefixes answer
 * (`/v1/whoami`, `/v1/billing/credits`, `/v1/generate` and their `/alpha`
 * twins all 200, the two generate streams identical), so the plugin follows
 * the official client instead of the deprecated spelling.
 *
 * 只有 CLI 生成请求在新路径收到 404 才能判定该网关需要回退。
 * 账号、登录和搜索跟随同一网关的选择，不独立重试。
 */
export const API_ROUTE_PREFIX = '/v1'
export const LEGACY_API_ROUTE_PREFIX = '/alpha'

// 反代路径也是网关身份的一部分，不能只按 origin 记忆。
const legacyBases = new Set<string>()
/** 身份键与最终请求使用相同路径，禁止把 URL 凭据交给 fetch 或诊断文本。 */
export function normalizeApiBase(apiBase: string): string {
  const trimmed = apiBase.trim()
  const parsed = URL.parse(trimmed)
  if (parsed?.username || parsed?.password) throw new TypeError('apiBase 不能包含用户名或密码，请改用凭据设置。')
  let end = trimmed.length
  while (end > 0 && trimmed[end - 1] === '/') end--
  return trimmed.slice(0, end)
}

export function apiRoute(apiBase: string, path: string): string {
  return (usingLegacyApiRoutes(apiBase) ? LEGACY_API_ROUTE_PREFIX : API_ROUTE_PREFIX) + path
}

export function usingLegacyApiRoutes(apiBase: string): boolean {
  return legacyBases.has(normalizeApiBase(apiBase))
}

export function fallBackToLegacyApiRoutes(apiBase: string): void {
  legacyBases.add(normalizeApiBase(apiBase))
}

/** 测试用，清除进程内的网关选择。 */
export function resetApiRoutePrefix(): void {
  legacyBases.clear()
}
