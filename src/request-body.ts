import type { ReadRequestImage } from './request-images.ts'
import { messagesToCC, isReasoningModel, messagesToOpenAI, messagesToMessages } from './message-codecs.ts'
import type { GenerateOptions, SessionTitleEffort, CommandCodeConnectionOptions } from './request-options.ts'
import { isRecord, recordOrEmpty } from './wire-guards.ts'
import { KNOWN_EFFORTS, pinsTemperature } from './capabilities.ts'
import { randomUUID, createHash } from 'node:crypto'
import { toolParametersSchema } from './tool-parameters.ts'
import type { CommandCodeProtocol } from './stream-response.ts'

/**
 * The shared facts one generate call needs, computed once up front so the
 * body builders, the connect loop, and the stream pump below all read the
 * same snapshot instead of closing over `stream()` locals.
 */
interface GenerateCallFacts {
  /** Resolved API key for the first attempt (rotation may replace it). */
  apiKey: string
  /** maxTokens cap for the request model (in-memory catalog, else default). */
  maxTokens: number
  /**
   * Whether this attempt must send NO `max_tokens` field (`maxOutputTokens: 0`,
   * issue #74). Carried separately from {@link maxTokens} so the derived budget
   * stays a real number for the trace, the refusal recovery and the diagnostic
   * that names the limit — the flag decides only whether the field reaches the
   * wire. Always false on the Messages transport, which requires the field; see
   * `omitOutputTokens()`.
   */
  omitMaxTokens: boolean
  /**
   * The effort level this call intends to send, or undefined for "unset".
   *
   * This is the INTENT, not the wire value: which levels a body may carry also
   * depends on the transport, so each body builder resolves it through
   * `effortOnWire()` with its own wire. Keep the distinction when adding a
   * transport — an intent that is legal on one wire can be refused by another.
   */
  effortIntent: string | undefined
  /**
   * The gateway's own effort levels for this call's model, when the capability
   * view was read: an array (possibly empty), or `null` when it serves none.
   * Undefined leaves the snapshot in charge. Carried separately from
   * {@link effortIntent} so a body builder can pair the two with its wire.
   */
  reasoningEfforts: readonly string[] | null | undefined
  /**
   * True when the model publishes selectable effort levels, i.e. when thinking
   * is a choice this route can express. A model that neither offers levels nor
   * appears in `KNOWN_THINKING_MODELS` does not reason at all — the official
   * CLI's table marks it neither `reasoning_effort` nor `reasoning:!0` — so
   * the Messages transport must not open its thinking switch for it.
   */
  selectableEffort: boolean
  /** Folded system text (top-level system + system-role messages). */
  systemText: string
  /** Per-call request-image resolver; set only when the request carries images. */
  readImage: ReadRequestImage | undefined
}

/** UUID shape accepted by the official CLI's `toWireThreadId` helper. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// UUIDv5's URL namespace. Keep this stable so a restored DSH session retains
// the same provider thread ID across Host restarts.
const THREAD_ID_NAMESPACE = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex')

/**
 * Map the harness session identity to the CLI transport's UUID thread ID.
 *
 * The official CLI creates one thread ID per agent run and reuses it for the
 * tool-loop requests that follow. DSH stamps its loop-owned session ID onto
 * GenerateOptions, but ordinary IDs are `session-<UUID>`, not bare UUIDs.
 * UUIDv5 gives every non-UUID session ID a stable, wire-compatible mapping.
 * An already valid UUID remains unchanged; a one-shot call without a session
 * ID still gets a fresh thread ID.
 * This alone does not establish cache affinity (issue #64's A/B found none).
 */
function cliThreadId(sessionId: string | undefined): string {
  if (!sessionId) return randomUUID()
  if (UUID_PATTERN.test(sessionId)) return sessionId
  const digest = createHash('sha1')
    .update(THREAD_ID_NAMESPACE)
    .update('dsh-commandcode-provider/session/')
    .update(sessionId)
    .digest()
  digest[6] = (digest[6]! & 0x0f) | 0x50
  digest[8] = (digest[8]! & 0x3f) | 0x80
  const hex = digest.toString('hex', 0, 16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * The CLI wire's explicit system-section form.
 *
 * The official CLI's current transport sends system text as an array and marks
 * stable sections with Anthropic-compatible ephemeral cache control. DSH's
 * adapter has one already-folded system string rather than the CLI's internal
 * section list, so preserve that text as one cacheable section. This does not
 * recover the CLI's separate static/dynamic boundaries or guarantee a hit.
 */
function cliSystem(systemText: string): string | Record<string, unknown>[] {
  if (!systemText) return ''
  return [{
    type: 'text',
    text: systemText,
    cache_control: { type: 'ephemeral' },
  }]
}

/**
 * The Anthropic ephemeral cache marker, shared by every breakpoint this route
 * sets. One object is reused across positions because it is only ever
 * serialized, never mutated.
 *
 * No `ttl` is sent: the default 5-minute entry covers a continuously advancing
 * session, and `ttl: "1h"` is a separate billable tier whose read/write prices
 * are identical — it would only lengthen survival, not reduce cost.
 */
const EPHEMERAL_CACHE_CONTROL = { type: 'ephemeral' }

/**
 * Content-block types that may carry the rolling breakpoint. Matches what the
 * official Command Code provider for pi marks through
 * `@earendil-works/pi-ai`'s `anthropic-messages` transport (its own list also
 * holds pi-internal `tool_addition` / `tool_removal`, which this route never
 * emits). Assistant-side blocks are deliberately excluded: a breakpoint on a
 * `thinking` or `tool_use` block caches a prefix the next turn invalidates.
 */
const CACHEABLE_BLOCK_TYPES: ReadonlySet<string> = new Set(['text', 'image', 'tool_result'])

/**
 * Mark the last user turn as the rolling cache breakpoint.
 *
 * Anthropic caching is explicit — a prefix is stored only when a
 * `cache_control` marker names it — so an unmarked route re-prefills the whole
 * replayed history at the full input price on every turn. Measured cost of that
 * omission on a 10-turn session: $0.5648, all of it at the undiscounted
 * $2/M input rate, against $0.1869 with the three breakpoints this route sets.
 *
 * The final user message is the rolling boundary: DSH resends the whole
 * history each turn, so a marker here grows with the conversation, whereas a
 * fixed `system`-only marker would leave every later turn's history
 * uncached. {@link messagesMessageCodec} renders both user input and tool
 * results as `role: 'user'`, so this covers a tool loop's trailing turn too.
 */
function markLastUserCacheControl(messages: unknown[]): void {
  const last = messages[messages.length - 1]
  if (!isRecord(last) || last.role !== 'user' || !Array.isArray(last.content)) return
  const lastBlock = last.content[last.content.length - 1]
  if (isRecord(lastBlock) && typeof lastBlock.type === 'string'
    && CACHEABLE_BLOCK_TYPES.has(lastBlock.type)) {
    lastBlock.cache_control = EPHEMERAL_CACHE_CONTROL
  }
}

/**
 * The `temperature` field for one chat body — or nothing when the model pins
 * the value itself.
 *
 * Both chat transports spread the result, so the rule lives in one place:
 * {@link pinsTemperature} names the models whose upstream accepts only 1 (see
 * `PINNED_TEMPERATURE_MODELS` in `./capabilities.ts` for the measured refusal),
 * and for those the field is omitted rather than rewritten, matching the
 * Messages transport's handling of the same constraint.
 */
function temperatureField(options: GenerateOptions): Record<string, number> {
  if (pinsTemperature(options.model)) return {}
  return { temperature: options.temperature ?? 0.3 }
}

/**
 * Which wire a body is being built for. `chat` is
 * `/provider/v1/chat/completions`, `cli` is `/v1/generate`, `messages` is
 * `/provider/v1/messages`.
 */
type EffortTransport = 'chat' | 'cli' | 'messages'

/**
 * Levels `/provider/v1/messages` accepts in `output_config.effort`. Measured
 * 2026-09-29 on DeepSeek's Messages API: `low | medium | high | xhigh | max`,
 * with no `none` and no `off` (see `buildMessagesBody`'s doc comment).
 */
const MESSAGES_WIRE_EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

/**
 * The effort level one body may actually carry.
 *
 * Two facts decide it, and neither substitutes for the other: the model
 * snapshot (`KNOWN_EFFORTS`) says whether the level exists for this model at
 * all, and the transport says whether its own field accepts that spelling.
 * `off` is a real DeepSeek V4 level on the two `reasoning_effort` transports
 * and is absent from `output_config.effort`, so one model can be served by a
 * catalog that routes it to Messages while its snapshot still publishes
 * `off` — the request that leaves with `off` on that wire is refused with
 * HTTP 400 `invalid_request_error` (measured 2026-11-25 on
 * `deepseek/deepseek-v4.1-flash`).
 *
 * @param intent - the level the call site asked for, or undefined for "unset".
 * @param model - catalog model id, keyed into the snapshot.
 * @param transport - wire the body is being built for.
 * @returns the level to send, or undefined to omit the field entirely.
 */
function effortOnWire(
  intent: string | undefined,
  model: string,
  transport: EffortTransport,
  liveLevels?: readonly string[] | null,
): string | undefined {
  if (intent === undefined) return undefined
  // The gateway's own list wins when the capability view was read; the snapshot
  // answers otherwise (a failed capability read, or an older disk cache). `null`
  // is the gateway saying "no selectable levels", which the snapshot must not
  // override.
  const levels: readonly string[] = liveLevels === undefined ? KNOWN_EFFORTS[model] ?? [] : liveLevels ?? []
  if (!levels.includes(intent)) return undefined
  if (transport !== 'messages') return intent
  return MESSAGES_WIRE_EFFORTS.includes(intent) ? intent : undefined
}

/**
 * Resolve the title call's intent from the configured policy.
 *
 * `off` deliberately falls back to the caller's choice when the model does not
 * publish the level: that is the pre-existing behavior, and replacing it with a
 * silent drop would change what non-DeepSeek models send. `low` does not fall
 * back — an explicit request for a level the model does not publish must not
 * turn into some other level.
 *
 * @param policy - configured title policy; undefined reads as `off`.
 * @param supported - the model's published levels, or undefined when unknown.
 * @param requested - the caller's own effort, used by `inherit` and as the
 *   `off` fallback.
 * @returns the intent for the title call.
 */
export function titleEffortIntent(
  policy: SessionTitleEffort | undefined,
  supported: readonly string[] | undefined,
  requested: string | undefined,
): string | undefined {
  switch (policy ?? 'off') {
    case 'inherit': return requested
    case 'low': return supported?.includes('low') ? 'low' : undefined
    case 'off': return supported?.includes('off') ? 'off' : requested
    /* v8 ignore next -- closed union exhaustiveness guard */
    default: return requested
  }
}

/** Build the CLI transport (`/v1/generate`) request body for one call. */
export async function buildCliBody(
  options: GenerateOptions,
  connection: CommandCodeConnectionOptions,
  facts: Pick<GenerateCallFacts, 'maxTokens' | 'omitMaxTokens' | 'effortIntent' | 'reasoningEfforts' | 'systemText' | 'readImage'>,
): Promise<Record<string, unknown>> {
  const effort = effortOnWire(facts.effortIntent, options.model, 'cli', facts.reasoningEfforts)
  return {
    config: {
      workingDir: connection.workingDir,
      date: new Date().toISOString().split('T')[0],
      environment: `${process.platform}-${process.arch}, Node.js ${process.version}`,
      structure: [],
      isGitRepo: false,
      currentBranch: '',
      mainBranch: '',
      gitStatus: '',
      recentCommits: [],
    },
    memory: null,
    taste: null,
    skills: null,
    // The official CLI's `toWirePermissionMode()` normalizes an absent/default
    // permission mode to "standard" before it reaches the wire (confirmed by a
    // live-service probe: both "standard" and "default" are accepted enum
    // members, and the CLI's own internal default is "default", not
    // "standard" — the normalization step is what turns it into this). Sent
    // for request-shape parity with the real client; not a cache fix (see
    // docs/issue-64-cache-review.md's "root-cause boundary" section, which
    // already tested this exact value on this transport and excluded it as
    // the cause).
    permissionMode: 'standard',
    params: {
      model: options.model,
      messages: await messagesToCC(options.messages, facts.readImage, isReasoningModel(options.model, facts.reasoningEfforts)),
      tools: (options.tools ?? []).map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        input_schema: toolParametersSchema(tool.parameters, options.model),
      })),
      system: cliSystem(facts.systemText),
      // Omitted entirely when the user asked for it (issue #74): an absent
      // field leaves the per-turn output size to the platform, which is the
      // only way to stop the passive ceiling from cutting an answer short.
      ...(facts.omitMaxTokens ? {} : { max_tokens: facts.maxTokens }),
      ...temperatureField(options),
      stream: true,
      ...(effort === undefined ? {} : { reasoning_effort: effort }),
    },
    threadId: cliThreadId(options.sessionId),
  }
}

/** Build the documented Provider Chat Completions request body for one call. */
export async function buildOpenAIBody(
  options: GenerateOptions,
  facts: Pick<GenerateCallFacts, 'maxTokens' | 'omitMaxTokens' | 'effortIntent' | 'reasoningEfforts' | 'systemText' | 'readImage'>,
): Promise<Record<string, unknown>> {
  const effort = effortOnWire(facts.effortIntent, options.model, 'chat', facts.reasoningEfforts)
  const openAiMessages = [
    ...(facts.systemText ? [{ role: 'system', content: facts.systemText }] : []),
    ...(await messagesToOpenAI(options.messages, facts.readImage, isReasoningModel(options.model, facts.reasoningEfforts))),
  ]
  const openAiTools = (options.tools ?? []).map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: toolParametersSchema(tool.parameters, options.model),
    },
  }))
  return {
    model: options.model,
    messages: openAiMessages,
    ...(openAiTools.length > 0 ? { tools: openAiTools } : {}),
    ...(facts.omitMaxTokens ? {} : { max_tokens: facts.maxTokens }),
    ...temperatureField(options),
    stream: true,
    ...(effort === undefined ? {} : { reasoning_effort: effort }),
  }
}

/**
 * Build the Anthropic Messages request body for one call.
 *
 * Measured deviations from DeepSeek's own Messages API (the shape
 * `dsh-llm-deepseek` implements), all confirmed on 2026-09-29:
 *
 * - `thinking` accepts ONLY `{ type: 'adaptive' }` here. `enabled` and
 *   `disabled` are refused with `"thinking.type.enabled" is not supported for
 *   this model. Use "thinking.type.adaptive" and "output_config.effort" to
 *   control thinking behavior.`, and a `between_tools` value fails validation
 *   outright. The model reasons on its own; this switch only admits it.
 * - Reasoning strength travels in `output_config.effort`, whose accepted
 *   values are `low | medium | high | xhigh | max` — there is no `none`, and
 *   `xhigh` is absent from DeepSeek's own type.
 * - `stop_sequences` is a real field here, but this adapter still rejects
 *   `GenerateOptions.stop` in `stream()` because Command Code documents no
 *   equivalent for the other two transports.
 * - **`temperature` is never sent.** Adaptive thinking constrains it to 1:
 *   `` `temperature` may only be set to 1 when thinking is enabled or in
 *   adaptive mode `` (measured 2026-09-29 — every request carrying the other
 *   transports' 0.3 default was refused with HTTP 400). Omitting the field
 *   is the only way to honour both the thinking switch and a caller that
 *   asked for a temperature, so Claude loses sampling control on this route
 *   because the endpoint, not this adapter, removed it.
 * - `system` travels as a one-block ARRAY carrying `cache_control`, not as the
 *   bare string the other two transports send. Anthropic's caching is opt-in
 *   per block, and this route is the only Claude path, so the marker is what
 *   makes a session's replayed history bill at the cache-read rate instead of
 *   the full input rate. See {@link EPHEMERAL_CACHE_CONTROL}.
 */
export async function buildMessagesBody(
  options: GenerateOptions,
  facts: Pick<GenerateCallFacts, 'maxTokens' | 'effortIntent' | 'reasoningEfforts' | 'selectableEffort' | 'systemText' | 'readImage'>,
): Promise<Record<string, unknown>> {
  // `off` is a real level on the two `reasoning_effort` transports and is
  // absent from this endpoint's `output_config.effort`, so the same intent is
  // legal in a chat body and refused here; see {@link effortOnWire.}
  const effort = effortOnWire(facts.effortIntent, options.model, 'messages', facts.reasoningEfforts)
  const body: Record<string, unknown> = {
    model: options.model,
    // Always sent, even under `maxOutputTokens: 0` (issue #74): this endpoint
    // requires the field and refuses a body without it
    // (`Invalid input: expected number, received undefined at max_tokens`), so
    // omitting it would not lengthen an answer — it would make the whole Claude
    // family unusable. `omitOutputTokens()` keeps the flag false for this
    // transport; the derived budget stands.
    max_tokens: facts.maxTokens,
    stream: true,
    messages: await messagesToMessages(options.messages, facts.readImage),
  }
  // The thinking switch and the effort that drives it are one decision: the
  // endpoint's own wording is "Use `thinking.type.adaptive` AND
  // `output_config.effort` to control thinking behavior". Opening the switch
  // for a model that publishes neither (`claude-haiku-4-5-20251001` — no effort
  // levels, absent from `KNOWN_THINKING_MODELS`, so the official CLI does not
  // mark it `reasoning:!0` either) would ask a non-reasoning model to reason.
  // The field is accepted either way, so this is a correctness call rather than
  // a failure avoidance one.
  if (facts.selectableEffort) body.thinking = { type: 'adaptive' }
  if (facts.systemText) {
    body.system = [{
      type: 'text',
      text: facts.systemText,
      cache_control: EPHEMERAL_CACHE_CONTROL,
    }]
  }
  if (effort !== undefined) body.output_config = { effort }
  const tools: Record<string, unknown>[] = (options.tools ?? []).map((tool) => ({
    name: tool.name,
    description: tool.description,
    // The gateway rejects a tool whose root schema is not `type: 'object'`
    // (`tools.0.custom.input_schema.type: Field required`), so the same
    // normalization the other transports use applies here.
    input_schema: toolParametersSchema(tool.parameters, options.model),
  }))
  if (tools.length > 0) {
    // The last declaration is the one that closes the cached tools prefix;
    // marking an earlier tool would let the suffix re-prefill every turn.
    tools[tools.length - 1]!.cache_control = EPHEMERAL_CACHE_CONTROL
    body.tools = tools
  }
  markLastUserCacheControl(body.messages as unknown[])
  return body
}

/**
 * Write the output budget into an already-built body, each transport in its own
 * shape (the CLI route nests it under `params`). Used to keep a REBUILT body's
 * figure in step with the budget without duplicating the nesting knowledge, and
 * only called when the field is not being omitted (issue #74).
 */
export function assignMaxTokens(body: Record<string, unknown>, target: CommandCodeProtocol, maxTokens: number): void {
  if (target === 'cli') recordOrEmpty(body.params).max_tokens = maxTokens
  else body.max_tokens = maxTokens
}
