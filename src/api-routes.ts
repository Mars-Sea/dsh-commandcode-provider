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
 * The legacy prefix stays reachable as a ONE-SHOT fallback for a base URL that
 * has not moved yet (a self-hosted or staging `apiBase`). A 404 on the
 * generate route is unambiguous — the route either exists or the turn cannot
 * be sent at all — so the caller flips this process to `/alpha` and re-sends
 * once. The account endpoints simply follow whatever prefix is in effect:
 * they already degrade gracefully, and a probe that fails is not worth a
 * second round trip.
 */
export const API_ROUTE_PREFIX = '/v1'

/** The prefix the CLI used before 1.95.0; kept as the fallback above. */
export const LEGACY_API_ROUTE_PREFIX = '/alpha'

let routePrefix: string = API_ROUTE_PREFIX

/** One wire path under the prefix currently in effect (`/whoami`, not `/alpha/whoami`). */
export function apiRoute(path: string): string {
  return `${routePrefix}${path}`
}

/** Whether a `/v1` route was refused and this process fell back to the legacy prefix. */
export function usingLegacyApiRoutes(): boolean {
  return routePrefix === LEGACY_API_ROUTE_PREFIX
}

/**
 * Switch this process to the legacy prefix.
 *
 * Returns true when the switch was made, so the caller knows to retry; false
 * when the prefix was already legacy, which makes a repeated 404 a real error
 * rather than a route mismatch.
 */
export function fallBackToLegacyApiRoutes(): boolean {
  if (routePrefix === LEGACY_API_ROUTE_PREFIX) return false
  routePrefix = LEGACY_API_ROUTE_PREFIX
  return true
}

/** Restore the shipped prefix. Tests only; production never resets it. */
export function resetApiRoutePrefix(): void {
  routePrefix = API_ROUTE_PREFIX
}