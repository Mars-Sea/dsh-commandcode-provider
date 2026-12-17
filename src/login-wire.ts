/**
 * Wire contract for the Command Code login Remote endpoints
 * (`commandcode/loginBegin`, `commandcode/loginStatus`,
 * `commandcode/loginCancel`).
 *
 * The settings page can start a browser login against the official Command
 * Code Studio instead of pasting an API key. The loopback server must live
 * in the Host half — it binds a local port and receives the key — so the page
 * drives it through the Typert Gateway exactly like the usage report.
 *
 * This module is the single source both halves share, deliberately
 * dependency-free (`import type` edges only): the strict status validator the
 * client trusts, the three descriptors both halves register, and the two
 * contribution objects. The state shape mirrors the Host-only flow machine in
 * `src/login.ts` as plain JSON.
 *
 * @module dsh-commandcode-provider/login-wire
 */

import type { InvocationDescriptor, TypertRemoteContribution, TypertSchema } from '@deepseek-ai/dsh-typert-protocol'
import {
  makeBoundaryValidator,
  makeRemoteDescriptor,
  makeStrictCodec,
  REMOTE_PACKAGE,
} from './wire-shared.ts'

// 复用旧版本理解的 error 类型，用固定详情让新客户端可本地化提示。
export const LOGIN_TARGET_CHANGED_AFTER_WRITE = '凭据已写入原引用，但登录目标已变更。请核对原账号并重新登录。'
export const LOGIN_TARGET_CHANGED = '网关或凭据引用已变更，请重新登录。'

/** Why a login attempt ended in `failed` (stable across versions for copy). */
export type CommandCodeLoginFailureReason =
  /** The Studio page reported the authorization was denied by the user. */
  | 'denied'
  /** No callback arrived within the flow's timeout window. */
  | 'timeout'
  /** The delivered key failed `/v1/whoami` validation (401). */
  | 'invalid-key'
  /** The validation request could not reach the API. */
  | 'network'
  /** The key could not be stored (credentials seam unavailable). */
  | 'unavailable'
  /** The attempt was cancelled by the user or torn down with the plugin. */
  | 'cancelled'
  /** Anything else. */
  | 'error'

/** One login attempt's full state face, as carried over the wire. */
export interface CommandCodeLoginStatus {
  /**
   * `idle` — no attempt; `waiting` — the loopback server is up and the
   * Studio URL is live; `success` — the key validated and was stored;
   * `failed` — see `reason`/`message`.
   */
  state: 'idle' | 'waiting' | 'success' | 'failed'
  /** The Studio authorization URL while `waiting`. */
  authUrl?: string
  /** The account display name reported by the Studio, on `success`. */
  userName?: string
  /** The key's label from the Studio, on `success`. */
  keyName?: string
  /** Why the attempt failed, when `failed`. */
  reason?: CommandCodeLoginFailureReason
  /** Human-readable failure detail, when `failed` (secondary to `reason`). */
  message?: string
}

/** The canonical endpoint paths of the three login Remotes. */
export const LOGIN_BEGIN_ENDPOINT = 'commandcode/loginBegin'
export const LOGIN_STATUS_ENDPOINT = 'commandcode/loginStatus'
export const LOGIN_CANCEL_ENDPOINT = 'commandcode/loginCancel'

const REASONS: readonly CommandCodeLoginFailureReason[] = [
  'denied', 'timeout', 'invalid-key', 'network', 'unavailable', 'cancelled', 'error',
]

/** The shared read/validate helpers, prefixed with the login endpoint so
 * rejection messages name the offending boundary. */
const { reject, record, stringField } =
  makeBoundaryValidator('commandcode/login result:')

/**
 * Parse one untrusted boundary value into a {@link CommandCodeLoginStatus}.
 * Every field is shape-checked so a malformed frame fails the boundary
 * instead of leaking into the page.
 */
export function parseLoginStatus(value: unknown): CommandCodeLoginStatus {
  const source = record(value, 'status')
  const state = source.state
  if (state === 'idle' || state === 'waiting' || state === 'success' || state === 'failed') {
    const status: CommandCodeLoginStatus = { state }
    if (source.authUrl !== undefined) {
      status.authUrl = stringField(source, 'authUrl', 'authUrl')
    }
    if (source.userName !== undefined) {
      status.userName = stringField(source, 'userName', 'userName')
    }
    if (source.keyName !== undefined) {
      status.keyName = stringField(source, 'keyName', 'keyName')
    }
    if (source.reason !== undefined) {
      const reason = source.reason
      if (typeof reason === 'string' && REASONS.includes(reason as CommandCodeLoginFailureReason)) {
        status.reason = reason as CommandCodeLoginFailureReason
      } else {
        reject('reason')
      }
    }
    if (source.message !== undefined) {
      status.message = stringField(source, 'message', 'message')
    }
    return status
  }
  return reject('state')
}

/** The strict result codec shared by all three login endpoints. */
export const loginStatusSchema: TypertSchema<CommandCodeLoginStatus> = {
  parse: parseLoginStatus,
}

/** Optional account target; the Host still checks it against saved slots. */
const loginTargetSchema: TypertSchema<string | undefined> = {
  parse(value: unknown): string | undefined {
    if (value === undefined || typeof value === 'string') return value
    return reject('targetRef')
  },
}

/** Build one login invocation descriptor. Only begin accepts an account ref. */
function loginDescriptor(endpoint: string, method: string): InvocationDescriptor {
  const descriptor = makeRemoteDescriptor<CommandCodeLoginStatus>(
    endpoint,
    method,
    `${REMOTE_PACKAGE}#CommandCodeLoginStatus`,
    loginStatusSchema,
  )
  return method === 'loginBegin'
    ? {
        ...descriptor,
        parameters: [{
          name: 'targetRef', wire: 'targetRef', source: 'json',
          codec: makeStrictCodec(`${REMOTE_PACKAGE}#CommandCodeLoginTargetRef`, loginTargetSchema),
          acceptsUndefined: true,
        }],
      }
    : descriptor
}

/** The three login descriptors, shared verbatim by Host registration and Client mount. */
export const LOGIN_DESCRIPTORS: readonly InvocationDescriptor[] = [
  loginDescriptor(LOGIN_BEGIN_ENDPOINT, 'loginBegin'),
  loginDescriptor(LOGIN_STATUS_ENDPOINT, 'loginStatus'),
  loginDescriptor(LOGIN_CANCEL_ENDPOINT, 'loginCancel'),
]

/** The Host-face contribution fragment registered on `ctx.typert`. */
export const LOGIN_HOST_CONTRIBUTION = {
  package: REMOTE_PACKAGE,
  face: 'host' as const,
  schemas: [],
  invocations: LOGIN_DESCRIPTORS,
}

/** The Client-face contribution fragment mounted on `ctx.remote`. */
export const LOGIN_REMOTE_CONTRIBUTION: TypertRemoteContribution = {
  package: REMOTE_PACKAGE,
  descriptors: LOGIN_DESCRIPTORS,
}
