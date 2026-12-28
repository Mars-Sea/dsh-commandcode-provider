import type { Context } from '@deepseek-ai/cordis'
import { absorbTransientFailure, resetTransientFailures, transientBudgetMessage } from './transient-retry.ts'
import {
  DEFAULT_TRANSPORT_MAX_RETRIES,
  MAX_TRANSPORT_MAX_RETRIES,
  TRANSPORT_FAILURE_CODE,
  absorbTransportFailure,
  resetTransportFailures,
  transportBudgetMessage,
  transportResetAction,
} from './transport-retry.ts'

/** Failure facts shared by the DSH 0.3 and 0.4 request waterfalls. */
interface RequestFailureFacts {
  readonly code: string
  readonly message: string
}

/**
 * The two supported host generations declare different request waterfalls:
 * DSH 0.3 knows only `agent/request-error`, while DSH 0.4 removed it and
 * declares `agent/request-finish` instead. Typing the narrow listener
 * surfaces locally keeps both registrations compilable against either
 * generation's `Events` map; it does not alter the runtime dispatch.
 */
interface LegacyRequestHost {
  on(
    name: 'agent/request-error',
    listener: (
      payload: {
        agent: object
        provider: string
        failure: RequestFailureFacts
        signal: AbortSignal
      },
      next: () => Promise<unknown>,
    ) => Promise<unknown>,
    options: { prepend: true },
  ): () => boolean
}

interface RequestFinishHost {
  on(
    name: 'agent/request-finish',
    listener: (
      payload: {
        agent: object
        config: { readonly provider: string }
        reason: { readonly kind: string; readonly failure?: RequestFailureFacts }
        signal: AbortSignal
      },
      next: () => Promise<unknown>,
    ) => Promise<unknown>,
    options: { prepend: true },
  ): () => boolean
}

/** 宿主负责事件顺序和计数重置，等待与实际重试由引擎负责。 */
export function registerRetryHooks(ctx: Context, providerId: string, readBudget: () => number | undefined): void {
  // Bounded retry for TRANSPORT failures (issue #39). The route policy allows
  // long recovery for a confirmed usage window; ordinary 520s now have their
  // own three-retry cap. A connection that cannot be established needs its
  // separate budget, or the shared cadence
  // turned a 10-second connect timeout into an ~8-minute stall, so the first
  // few transport failures are absorbed here and the rest surface with a
  // diagnosis. `dsh-llm-retry` still owns the wait between allowed attempts.
  //
  // The failure is surfaced by THROWING out of the waterfall: the agent loop
  // wraps the rejection into the turn's error, so the retry chain stops here.
  // The failure's own message is carried in the thrown message, and the
  // diagnostic also goes to the log, which nothing can rewrite.
  const transportMaxRetries = (): number => {
    const value = readBudget()
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return DEFAULT_TRANSPORT_MAX_RETRIES
    return Math.min(Math.trunc(value), MAX_TRANSPORT_MAX_RETRIES)
  }
  // `async` is a type-level requirement, not a behavior change: the waterfall's
  // listener contract is `=> Promise<RequestErrorAction>`, and only an `async`
  // handler's `throw` is guaranteed to reject that promise (which is how an
  // exhausted budget surfaces the failure instead of scheduling a retry).
  //
  // The session → agent map exists for the reset below: `session/event` carries
  // the session, and the agent is the natural budget key (it is what both
  // request-failure payloads hand over). Weak on BOTH sides so a long-lived
  // Host cannot be held open by sessions whose turn never appended a `turn/end`.
  const sessionAgents = new WeakMap<object, object>()

  /** One failed attempt, whichever waterfall delivered it. */
  const onFailure = async <Action>(
    agent: object,
    provider: string,
    failure: { readonly code: string; readonly message: string },
    signal: AbortSignal,
    next: () => Promise<Action>,
  ): Promise<Action> => {
    // Checked BEFORE the budget: a cancelled turn is the user's own stop, so it
    // must neither be answered with a retry nor consume the slot a later live
    // failure needs.
    if (signal.aborted || provider !== providerId) return next()
    const session: unknown = Reflect.get(agent, 'session')
    if (typeof session === 'object' && session !== null) sessionAgents.set(session, agent)
    if (absorbTransientFailure(agent, failure.code) === 'exhausted') {
      throw new Error(transientBudgetMessage(failure.code, failure.message))
    }
    // 官方重试器可以直接作出决定，计数必须先于它，退避仍由它负责。
    const budget = transportMaxRetries()
    const decision = absorbTransportFailure(agent, failure.code, budget)
    if (decision === 'ignored') return next()
    // Leave transport backoff to the official executor (#136).
    if (decision === 'retry') return next()
    const message = transportBudgetMessage(failure.message, budget)
    ctx.logger.warn(`llm-commandcode: transport retry budget exhausted for ${providerId} (${TRANSPORT_FAILURE_CODE})`)
    throw new Error(message)
  }

  // DSH 0.3.x: dispatched only for a failed attempt, with the provider and
  // failure at the top level. Still registered so the plugin keeps its retry
  // budgets on every host line its engines.dsh admits. Cast only for the
  // old event name: DSH 0.4 removed it from its Events declaration.
  const legacyRequestHost = ctx as unknown as LegacyRequestHost
  legacyRequestHost.on('agent/request-error', async ({ agent, provider, failure, signal }, next) => {
    return onFailure(agent, provider, failure, signal, next)
  }, { prepend: true })

  /*
   * DSH 0.4.0-alpha.1 replaced that waterfall with `agent/request-finish`
   * (upgrade guide v0.3.0-rc.4/agent-request-finish-event): it fires for EVERY
   * finished attempt, carries `config.provider` and `reason: FinishReason`,
   * and the old `agent/request-error` event is gone. Without this listener the
   * old hook is never called on 0.4 — transport and transient budgets silently
   * stop working and an outage rides the route policy's near-unbounded backoff.
   *
   * The payload is typed structurally because this bundle still has to build
   * against the 0.3 event declarations, whose Context does not know the new
   * event name. Only failed attempts reach the shared handler; successful
   * finishes delegate untouched, as the guide requires.
   */
  const requestFinishHost = ctx as unknown as RequestFinishHost
  requestFinishHost.on('agent/request-finish', async ({ agent, config, reason, signal }, next) => {
    if (reason.kind !== 'error' && reason.kind !== 'aborted') return next()
    if (reason.failure === undefined) return next()
    return onFailure(agent, config.provider, reason.failure, signal, next)
  }, { prepend: true })
  // Reset the budget at each new STEP — one step is exactly one model request
  // (`step/start` is appended immediately before the call), so this is what
  // makes the cap "per logical request" and gives the next step of the same
  // turn its own grace. `agent/status` → `idle` is deliberately NOT the reset
  // signal: `setPhase` emits it only on a status CHANGE, and a turn's steps run
  // inside one `running` phase, so it never fires between them — a budget reset
  // only there would be per-turn, and a network outage would fail every later
  // step of that turn instantly instead of retrying each. `assistant/attempt`
  // is wrong for the opposite reason: the loop appends it for the FAILED
  // attempt before dispatching `agent/request-error` (0.3) or
  // `agent/request-finish` (0.4+), so resetting on it would clear the budget
  // on every failure. `idle` still clears the agent's count,
  // and the WeakMap drops a finished session on its own.
  ctx.on('session/event', (session, event) => {
    const action = transportResetAction(event.type)
    if (action === 'forget') {
      sessionAgents.delete(session)
      return
    }
    if (action !== 'reset') return
    const agent = sessionAgents.get(session)
    if (agent !== undefined) {
      resetTransportFailures(agent)
      resetTransientFailures(agent)
    }
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') {
      resetTransportFailures(agent)
      resetTransientFailures(agent)
    }
  })
}
