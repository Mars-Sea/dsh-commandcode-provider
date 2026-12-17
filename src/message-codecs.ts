import { type ContentBlock, type RequestMessage, LlmError } from '@deepseek-ai/dsh-llm'
import type { ImageAttachmentRef, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { ReadRequestImage } from './request-images.ts'
import { isRecord, stringValue, recordOrEmpty } from './wire-guards.ts'
import { KNOWN_THINKING_MODELS, KNOWN_EFFORTS } from './capabilities.ts'

// ---------------------------------------------------------------------------
// Message conversion: harness RequestMessage[] -> Command Code wire messages.
// Both transports replay historical reasoning — as a `reasoning` block on
// `/v1/generate` (the official CLI's `toWireMessages` shape) and as
// `reasoning_content` on `/provider/v1/chat/completions` — because DeepSeek's
// thinking-mode contract requires the previous chain of thought to be passed
// back whenever tool calls are in play (issue #34). Only tool calls with a
// paired tool result are replayed on both transports.
//
// A thinking model ALSO needs a reasoning part on every earlier assistant
// message, not only on the turns that call tools: a turn recorded before a
// mid-session model switch — or by a non-reasoning model — carries none, and
// the gateway then refuses the whole request (issue #144). The two transports
// that can satisfy that (the CLI's content parts and Chat Completions'
// `reasoning_content`) fill the gap with a placeholder; see
// {@link MISSING_REASONING_PLACEHOLDER}.
// ---------------------------------------------------------------------------

/** The tool result one `role: 'tool'` message answers. */
interface ToolResultView {
  readonly toolCallId: string
  readonly isError?: boolean
  readonly content: readonly ContentBlock[]
}

/**
 * The tool result one message answers, or undefined when it answers none.
 *
 * The harness models a tool result as its own `role: 'tool'` message carrying
 * `toolCallId`/`isError` beside raw content blocks (`MessageRoleMap.tool` is
 * the only role a tool result can arrive on). Pairing and emission MUST agree
 * on this same view, or a dropped result either drops its call too (making the
 * model forget completed work) or leaves an unanswered call on the wire.
 */
function toolResultOf(message: RequestMessage): ToolResultView | undefined {
  if (message.role !== 'tool') return undefined
  const { toolCallId, content } = message
  if (typeof toolCallId !== 'string' || toolCallId === '') return undefined
  return { toolCallId, isError: message.isError ?? false, content }
}

/**
 * Collect the tool calls that have a paired tool result, plus each call's
 * name. The name map feeds the `toolName` of replayed tool results: some
 * backends (e.g. Google Gemini `functionResponse`) reject a result whose
 * function name is empty, so the real name must round-trip (the official
 * CLI does the same via its `tool_use_id -> toolName` map).
 */
function pairedToolCalls(messages: readonly RequestMessage[]): {
  ids: Set<string>
  names: Map<string, string>
} {
  const callIds = new Set<string>()
  const names = new Map<string, string>()
  const resultIds = new Set<string>()
  for (const message of messages) {
    const result = toolResultOf(message)
    if (result) resultIds.add(result.toolCallId)
    for (const block of message.content) {
      if (message.role === 'assistant' && block.type === 'tool-call') {
        callIds.add(block.id)
        names.set(block.id, block.name)
      }
    }
  }
  return { ids: new Set([...callIds].filter((id) => resultIds.has(id))), names }
}

/**
 * The Command Code gateway rejects tool call ids longer than 64 characters
 * (`input[N].call_id` must be `<= 64`, issue #23). Cross-provider histories
 * can carry longer ids — e.g. switching to Command Code mid-session after
 * another provider issued the call — so overlong paired ids are remapped to
 * short per-request aliases. Correlation only needs to hold within one
 * request (each call travels with its result in the same body), so a
 * sequential alias is enough: no durable state, and the harness log keeps the
 * original ids.
 */
const MAX_WIRE_TOOL_CALL_ID_LENGTH = 64

/**
 * Map each paired tool-call id to its wire id: ids within the gateway limit
 * pass through verbatim, overlong ids get a collision-free `cc-<n>` alias.
 * Callers must resolve BOTH the tool-call and its paired tool-result through
 * the returned map so the pair stays correlated.
 */
function wireToolCallIds(paired: ReadonlySet<string>): Map<string, string> {
  const wire = new Map<string, string>()
  const taken = new Set<string>()
  for (const id of paired) {
    if (id.length <= MAX_WIRE_TOOL_CALL_ID_LENGTH) {
      wire.set(id, id)
      taken.add(id)
    }
  }
  let seq = 1
  for (const id of paired) {
    if (wire.has(id)) continue
    let alias = `cc-${seq++}`
    while (taken.has(alias)) alias = `cc-${seq++}`
    wire.set(id, alias)
    taken.add(alias)
  }
  return wire
}

export function blockText(block: ContentBlock): string {
  return block.type === 'text' || block.type === 'reasoning' ? block.text : ''
}

/**
 * One paired tool result as the wire needs it: its text and the images the
 * tool returned. Neither wire transport can carry an image inside a tool
 * result (`/provider/v1/chat/completions` forbids non-text `role: 'tool'`
 * content, and the CLI transport's own `tool-result` output is text-only), so
 * those images travel in a user message emitted right after the tool message —
 * the same shape `@deepseek-ai/dsh-llm-deepseek` uses (issue #30).
 */
interface ToolResultMedia {
  /** Visible result text; `''` when the result carried images but no text. */
  text: string
  /** Nested image references, in block order, deduplicated by attachment id. */
  images: ImageAttachmentRef[]
}

/**
 * Collect text and nested images of one tool result. The harness `read_image`
 * tool returns both, so dropping the image half is what made a tool-read image
 * invisible to a Vision model (issue #30); deduplication keeps a result that
 * repeats one attachment from paying for the same pixels twice.
 */
function toolResultMedia(block: ToolResultView): ToolResultMedia {
  const chunks: string[] = []
  const images: ImageAttachmentRef[] = []
  const seen = new Set<string>()
  for (const nested of block.content) {
    if (nested.type === 'text' || nested.type === 'reasoning') {
      if (nested.text) chunks.push(nested.text)
      continue
    }
    if (nested.type === 'image' && !seen.has(nested.attachment.attachmentId)) {
      seen.add(nested.attachment.attachmentId)
      images.push(nested.attachment)
    }
  }
  return { text: chunks.join('\n'), images }
}

/**
 * Result text for the wire's `role: 'tool'` message. A tool that returned only
 * an image (and possibly a nested image-only tool result) has no text at all,
 * and neither transport accepts an empty tool content string, so it gets a
 * descriptor pointing at the user message that follows with the pixels.
 */
function toolResultTextForWire(media: ToolResultMedia): string {
  return media.text || (media.images.length > 0 ? '(image returned; see the attached image)' : '')
}

/** Leading line of the user message that carries a tool result's images. */
const TOOL_RESULT_IMAGE_TEXT = 'Attached image(s) from tool result'

/**
 * The model-visible note introducing the images carried out of one tool
 * result. Neither transport merges them back into the tool result, so this
 * line is what tells the model the image it is about to see belongs to the
 * tool it just ran rather than to the user; it also leads the part list,
 * because an image-first content array is what some gateways reject.
 *
 * The note names the tool call the image came out of: a turn's carriers are
 * emitted as a group after the whole tool group (issue #33), so position
 * cannot carry the association — and every `read_image` result renders the
 * same envelope text, so two parallel calls would produce two identical
 * notes. The id is the WIRE id, the one the model saw on the `tool-call` and
 * on the tool message just above, so an overlong cross-provider id is named
 * by the alias that replaced it. Count and pixel dimensions are appended
 * when the tool's own text does not already state them.
 */
function toolResultImageNote(media: ToolResultMedia, toolCallId: string): string {
  const lead = `${TOOL_RESULT_IMAGE_TEXT} (${toolCallId}):`
  const first = media.images[0]
  if (first === undefined) return lead
  const dimensions = `${first.width}x${first.height} px`
  if (first.width <= 0 || first.height <= 0 || media.text.includes(dimensions)) {
    return lead
  }
  const count = media.images.length > 1 ? `${media.images.length} images, ` : ''
  return `${lead} ${count}${dimensions}`
}

export function hasImageContent(message: RequestMessage): boolean {
  return message.content.some((block) => block.type === 'image')
}

/** True when the projected message list will actually emit at least one image block on the wire (user images or paired tool-result images). */
export function messagesCarryImages(messages: readonly RequestMessage[]): boolean {
  const { ids: paired } = pairedToolCalls(messages)
  for (const message of messages) {
    const result = toolResultOf(message)
    if (message.role === 'user' && !result) {
      if (message.content.some((block) => block.type === 'image')) return true
    } else if (result && paired.has(result.toolCallId)) {
      if (toolResultMedia(result).images.length > 0) return true
    }
  }
  return false
}

/**
 * Base64 payloads keyed by the cached request version itself.
 *
 * `readImageRequest()` returns one codec object per (attachment, encoder
 * target) and `requestImages()` reuses that same object for every occurrence in
 * one generation, but a history that carries an image also replays it in every
 * later message. Encoding per occurrence therefore re-base64s the same
 * multi-megabyte buffer once per replay — the single most expensive
 * per-occurrence step of an image request. Keying on the object makes an
 * occurrence a map hit, and the WeakMap ties the copy's lifetime to the
 * harness's own version cache rather than to this plugin.
 */
const encodedRequestImages = new WeakMap<RequestImageAttachment, { base64: string; dataUrl: string }>()
function encodedRequestImage(version: RequestImageAttachment): { base64: string; dataUrl: string } {
  let encoded = encodedRequestImages.get(version)
  if (encoded === undefined) {
    const base64 = Buffer.from(version.data).toString('base64')
    encoded = { base64, dataUrl: `data:${version.mediaType};base64,${base64}` }
    encodedRequestImages.set(version, encoded)
  }
  return encoded
}

/**
 * Convert one image reference to the final `/v1/generate` wire format.
 * The official CLI accepts a base64 source internally, then toWireMessages()
 * sends a data URL plus mimeType. Use the request version's media type because
 * readImageRequest() can transcode the stored image to JPEG or WebP.
 */
async function imageToCommandCode(
  ref: ImageAttachmentRef,
  readImage: ReadRequestImage,
): Promise<{ type: 'image'; image: string; mimeType: string }> {
  const version = await readImage(ref)
  return {
    type: 'image',
    image: encodedRequestImage(version).dataUrl,
    mimeType: version.mediaType,
  }
}

interface MessageCodec {
  encodeImage: (ref: ImageAttachmentRef, readImage: ReadRequestImage) => Promise<unknown>
  encodeUser: (parts: unknown[]) => unknown
  /**
   * `reasoningRequired` is true when the TARGET model insists on a reasoning
   * part for every earlier assistant message (see {@link isReasoningModel}).
   * The CLI and Chat Completions codecs then synthesize one for a payload turn
   * that recorded none; the Messages codec ignores it, because the endpoint
   * silently drops a `thinking` block that has no recorded signature, so
   * synthesizing one there would be lost work (measured 2026-12-08: HTTP 200,
   * block discarded at the gateway).
   */
  encodeAssistant: (
    message: Extract<RequestMessage, { role: 'assistant' }>,
    paired: ReadonlySet<string>,
    wireIds: ReadonlyMap<string, string>,
    reasoningRequired: boolean,
  ) => unknown | undefined
  encodeTool: (
    result: ToolResultView,
    media: ToolResultMedia,
    wireId: string,
    toolName: string,
    readImage: ReadRequestImage | undefined,
  ) => unknown | Promise<unknown>
  /**
   * True when the transport can carry images inside a tool result, so
   * `convertMessages` must not split them into a following user message.
   * Only the Messages surface can: its `tool_result.content` accepts image
   * blocks, while the CLI's `tool-result.output` is text-only and Chat
   * Completions forbids non-text `role: 'tool'` content (issue #30).
   */
  carriesToolResultMedia: boolean
}

/**
 * The replay metadata recorded for the reasoning block at `position`, or
 * undefined when the block cannot be replayed as a thinking block.
 *
 * The signature is the part that must survive the round trip: the endpoint
 * silently discards a replayed `thinking` block without one. The envelope is
 * adapter-private, so every field is validated before it is trusted — a
 * mismatched protocol, a block count that does not line up with the message
 * content, or an entry that is not a signed reasoning block all mean "no
 * metadata", and the caller omits the reasoning instead of attaching a
 * signature to the wrong block. This mirrors the validation
 * `@deepseek-ai/dsh-llm-deepseek` applies to its own envelope.
 *
 * `redacted` marks an Anthropic `redacted_thinking` passthrough: its
 * `signature` is the gateway's opaque encrypted payload, and the wire branch
 * that sends it back is `redacted_thinking`, not `thinking`.
 */
function messagesReasoningAt(
  message: Extract<RequestMessage, { role: 'assistant' }>,
  position: number,
): { signature: string; redacted: boolean } | undefined {
  const replay = message.source?.replayState
  if (!isRecord(replay)) return undefined
  const response = isRecord(replay.response) ? replay.response : undefined
  if (response?.protocol !== 'messages') return undefined
  if (!Array.isArray(replay.blocks)) return undefined
  // DSH drops the whole envelope when the lengths disagree, so a mismatch here
  // means the metadata belongs to a different block layout.
  if (replay.blocks.length !== message.content.length) return undefined
  const entry = replay.blocks[position]
  if (!isRecord(entry) || entry.type !== 'reasoning') return undefined
  const signature = stringValue(entry.signature)
  if (signature === undefined || signature === '') return undefined
  return { signature, redacted: entry.redacted === true }
}

/**
 * Whether the routed model reads a reasoning part back from history.
 *
 * Selectable efforts (`KNOWN_EFFORTS`) and automatic thinking
 * (`KNOWN_THINKING_MODELS`) both mean the gateway rebuilds the model's request
 * from the replayed parts. An id in neither map answers false: the placeholder
 * below is a compatibility shim, and sending it to a model whose contract we do
 * not know would be guessing.
 */
export function isReasoningModel(modelId: string | undefined, liveLevels?: readonly string[] | null): boolean {
  if (modelId === undefined || modelId === '') return false
  // A gateway-served answer replaces the effort snapshot wholesale: levels
  // mean it reasons on request, and an explicit `null`/empty list means it
  // publishes no selectable effort — consulting `KNOWN_EFFORTS` again would
  // resurrect snapshot levels the gateway no longer serves, disagreeing with
  // `resolveModel()` and `effortOnWire()`. Automatic thinking is a separate
  // fact, so `KNOWN_THINKING_MODELS` still applies either way.
  if (liveLevels !== undefined) {
    return (liveLevels !== null && liveLevels.length > 0) || KNOWN_THINKING_MODELS.has(modelId)
  }
  if (KNOWN_THINKING_MODELS.has(modelId)) return true
  const efforts = KNOWN_EFFORTS[modelId]
  return Array.isArray(efforts) && efforts.length > 0
}

/**
 * The reasoning text replayed for an earlier assistant turn that carries a
 * payload (text or a tool call) but recorded no reasoning — issue #144.
 *
 * A thinking model refuses the WHOLE request when any earlier assistant
 * message arrives without one (`Missing required parameter:
 * 'messages[N].reasoning_content'`). A turn produced before a mid-session
 * model switch — or by a non-reasoning model — can never be re-derived, so
 * without this the conversation was fatal and only a new session recovered.
 *
 * This is a COMPATIBILITY SHIM, not upstream parity: the official CLI's
 * `toWireMessages` (command-code@1.95.0) also emits a reasoning part only for
 * a `thinking` block and synthesizes nothing, so an upstream session hits the
 * same 400 (rashidrazak/opencode-cmd-provider#334). It is gated on
 * {@link isReasoningModel} so a non-reasoning model never receives a field its
 * contract does not mention, and it is never used on the Messages transport,
 * where an unsigned `thinking` block is silently dropped by the endpoint
 * rather than replayed.
 */
const MISSING_REASONING_PLACEHOLDER = '(no reasoning recorded for this earlier turn)'

/**
 * The common pairing and image-carrier ordering for both transports. Each
 * codec owns its wire shape: CLI content blocks and Chat Completions
 * reasoning/tool calls differ beyond the image envelope.
 *
 * `reasoningRequired` is the per-request half of the #144 shim: true when the
 * TARGET model needs a reasoning part on every earlier assistant message the
 * gateway reads back, in which case the codecs that can satisfy it synthesize
 * one. See {@link MISSING_REASONING_PLACEHOLDER}.
 */
async function convertMessages(
  messages: readonly RequestMessage[],
  readImage: ReadRequestImage | undefined,
  codec: MessageCodec,
  reasoningRequired: boolean,
): Promise<unknown[]> {
  const out: unknown[] = []
  const { ids: paired, names: toolNames } = pairedToolCalls(messages)
  if (readImage?.prepare) {
    const refs: ImageAttachmentRef[] = []
    // 只预读投影后实际发送的图片；孤立工具结果和已卸载图片不触碰附件服务。
    for (const message of messages) {
      const result = toolResultOf(message)
      if (message.role === 'user' && !result) {
        for (const block of message.content) if (block.type === 'image') refs.push(block.attachment)
      } else if (result && paired.has(result.toolCallId)) refs.push(...toolResultMedia(result).images)
    }
    await readImage.prepare(refs)
  }
  const wireIds = wireToolCallIds(paired)
  // Consecutive tool results must precede user image carriers, including when
  // an assistant turn has several parallel calls.
  const pendingImages: unknown[] = []
  const flushPendingImages = () => {
    for (const message of pendingImages) out.push(message)
    pendingImages.length = 0
  }
  const encodeImage = (ref: ImageAttachmentRef): Promise<unknown> => {
    if (!readImage) {
      throw new LlmError('Image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
    }
    return codec.encodeImage(ref, readImage)
  }

  for (const message of messages) {
    if (message.role === 'system') continue // folded into params.system by the caller

    const result = toolResultOf(message)
    if (message.role === 'user' && !result) {
      flushPendingImages()
      const parts: unknown[] = []
      for (const block of message.content) {
        if (block.type === 'text') parts.push({ type: 'text', text: block.text })
        if (block.type === 'image') parts.push(await encodeImage(block.attachment))
      }
      if (parts.length > 0) out.push(codec.encodeUser(parts))
      continue
    }

    if (message.role === 'assistant') {
      flushPendingImages()
      const assistant = codec.encodeAssistant(message, paired, wireIds, reasoningRequired)
      if (assistant !== undefined) out.push(assistant)
      continue
    }

    if (!result || !paired.has(result.toolCallId)) continue
    const media = toolResultMedia(result)
    const wireId = wireIds.get(result.toolCallId) ?? result.toolCallId
    out.push(await codec.encodeTool(result, media, wireId, toolNames.get(result.toolCallId) || 'unknown', readImage))
    if (!codec.carriesToolResultMedia && media.images.length > 0) {
      const carried: unknown[] = [{ type: 'text', text: toolResultImageNote(media, wireId) }]
      for (const attachment of media.images) carried.push(await encodeImage(attachment))
      pendingImages.push(codec.encodeUser(carried))
    }
  }
  flushPendingImages()
  return out
}

const ccMessageCodec: MessageCodec = {
  carriesToolResultMedia: false,
  encodeImage: imageToCommandCode,
  encodeUser: (parts) => ({ role: 'user', content: parts }),
  encodeAssistant: (message, paired, wireIds, reasoningRequired) => {
    const parts: unknown[] = []
    let hasPayload = false
    let hasReasoning = false
    for (const block of message.content) {
      if (block.type === 'text') {
        parts.push({ type: 'text', text: block.text })
        hasPayload = true
      } else if (block.type === 'reasoning') {
        // An empty reasoning part can only buy a refusal, so it counts as
        // "no reasoning recorded" and the #144 shim below covers it.
        if (block.text !== '') {
          parts.push({ type: 'reasoning', text: block.text })
          hasReasoning = true
        }
      } else if (block.type === 'tool-call' && paired.has(block.id)) {
        parts.push({
          type: 'tool-call',
          toolCallId: wireIds.get(block.id) ?? block.id,
          toolName: block.name,
          input: recordOrEmpty(block.arguments),
        })
        hasPayload = true
      }
    }
    if (reasoningRequired && hasPayload && !hasReasoning) {
      parts.unshift({ type: 'reasoning', text: MISSING_REASONING_PLACEHOLDER })
    }
    return parts.length > 0 ? { role: 'assistant', content: parts } : undefined
  },
  encodeTool: (result, media, wireId, toolName) => ({
    role: 'tool',
    content: [{
      type: 'tool-result',
      toolCallId: wireId,
      toolName,
      output: result.isError
        ? { type: 'error-text', value: toolResultTextForWire(media) }
        : { type: 'text', value: toolResultTextForWire(media) },
    }],
  }),
}

export async function messagesToCC(
  messages: readonly RequestMessage[],
  readImage?: ReadRequestImage,
  reasoningRequired = false,
): Promise<unknown[]> {
  return convertMessages(messages, readImage, ccMessageCodec, reasoningRequired)
}

/**
 * Convert one image reference to the OpenAI Chat Completions wire format:
 * `{ type: 'image_url', image_url: { url: 'data:...;base64,...' } }`.
 */
async function imageToOpenAI(
  ref: ImageAttachmentRef,
  readImage: ReadRequestImage,
): Promise<{ type: 'image_url'; image_url: { url: string } }> {
  const version = await readImage(ref)
  return {
    type: 'image_url',
    image_url: {
      url: encodedRequestImage(version).dataUrl,
    },
  }
}

/**
 * Convert harness messages to the OpenAI Chat Completions request shape.
 *
 * Unlike the Command Code CLI transport, this transport is the documented
 * Provider API surface. DeepSeek's thinking-mode contract requires historical
 * `reasoning_content` to be passed back whenever tools are in play, so this
 * converter intentionally DOES replay reasoning blocks as `reasoning_content`
 * on assistant messages. Only tool calls with a paired tool result are
 * replayed (same policy as the CLI path).
 *
 * A turn that recorded none is filled with {@link MISSING_REASONING_PLACEHOLDER}
 * when the target model needs the field (issue #144); without that, one turn
 * from a non-reasoning model made every later turn of the session fail.
 */
const openAiMessageCodec: MessageCodec = {
  carriesToolResultMedia: false,
  encodeImage: imageToOpenAI,
  encodeUser: (parts) => {
    const hasImage = parts.some((part) => (part as { type?: string }).type === 'image_url')
    return !hasImage && parts.length === 1
      ? { role: 'user', content: (parts[0] as { text: string }).text }
      : { role: 'user', content: parts }
  },
  encodeAssistant: (message, paired, wireIds, reasoningRequired) => {
    const text = message.content
      .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('')
    const reasoning = message.content
      .filter((block): block is Extract<ContentBlock, { type: 'reasoning' }> => block.type === 'reasoning')
      .map((block) => block.text)
      .join('')
    const toolCalls = message.content
      .filter((block): block is Extract<ContentBlock, { type: 'tool-call' }> => block.type === 'tool-call' && paired.has(block.id))
      .map((block) => ({
        id: wireIds.get(block.id) ?? block.id,
        type: 'function' as const,
        function: { name: block.name, arguments: block.arguments },
      }))
    if (text === '' && reasoning === '' && toolCalls.length === 0) return undefined
    // `content: null` is only legal BESIDE `tool_calls`. A turn that produced
    // reasoning and nothing else — a thinking-only stop, or an empty answer —
    // has no tool calls to justify the null, and the endpoint refuses the whole
    // request with `Invalid assistant message: content or tool_calls must be
    // set` (issue #122). The refusal arrives as a bare 400 with no field name,
    // so it surfaced as the generic "服务端拒绝了本次请求" diagnostic even though
    // the model, plan and settings were all fine.
    //
    // Measured 2026-11-11 on `/provider/v1/chat/completions` with
    // `deepseek/deepseek-v4.1-flash`, one minimal request per shape:
    // `content: null` + `reasoning_content` → 400; `content: ''` + the same
    // `reasoning_content` → 200; the `content` key absent → 400. So the empty
    // STRING is the accepted spelling and is what a textless, tool-less turn
    // must send. `tool_calls` keeps the null (also measured 200), because that
    // is the shape the OpenAI schema documents for a call turn.
    //
    // Only this transport is affected: `/v1/generate` carries reasoning as a
    // content PART with no null/empty distinction (measured 200 for the same
    // history), which is why the same session works on the CLI path.
    const assistant: Record<string, unknown> = {
      role: 'assistant',
      content: text !== '' ? text : (toolCalls.length > 0 ? null : ''),
    }
    // #144: a thinking model wants the field on EVERY earlier assistant
    // message, and this one has a payload but recorded none. The early return
    // above leaves only shapes that carry text and/or tool calls.
    if (reasoning !== '') assistant.reasoning_content = reasoning
    else if (reasoningRequired) assistant.reasoning_content = MISSING_REASONING_PLACEHOLDER
    if (toolCalls.length > 0) assistant.tool_calls = toolCalls
    return assistant
  },
  encodeTool: (_result, media, wireId) => ({
    role: 'tool',
    tool_call_id: wireId,
    content: toolResultTextForWire(media),
  }),
}

export async function messagesToOpenAI(
  messages: readonly RequestMessage[],
  readImage?: ReadRequestImage,
  reasoningRequired = false,
): Promise<unknown[]> {
  return convertMessages(messages, readImage, openAiMessageCodec, reasoningRequired)
}

// ---------------------------------------------------------------------------
// Anthropic Messages transport (`/provider/v1/messages`)
// ---------------------------------------------------------------------------

/**
 * Convert one image reference to the Messages wire shape. Unlike the other two
 * transports this one keeps the native media type rather than a data URL, and
 * it may be used INSIDE a tool result — `tool_result.content` accepts image
 * blocks, which is why this codec sets `carriesToolResultMedia`.
 */
async function imageToMessages(
  ref: ImageAttachmentRef,
  readImage: ReadRequestImage,
): Promise<{ type: 'image'; source: { type: 'base64'; media_type: string; data: string } }> {
  const version = await readImage(ref)
  return {
    type: 'image',
    source: { type: 'base64', media_type: version.mediaType, data: encodedRequestImage(version).base64 },
  }
}

/** A tool call's `arguments` is a raw JSON string in the harness, an object here. */
function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Convert harness messages to the Anthropic Messages request shape.
 *
 * Differences from the other two transports, all measured against the live
 * endpoint on 2026-09-29 and re-measured on 2026-12-08:
 *
 * - Content is always a block array; there is no string shorthand, so a
 *   single-text user turn is still `{ role: 'user', content: [{type:'text'…}] }`.
 * - Tool results live in a `user` turn as `tool_result` blocks (not a
 *   `role: 'tool'` message) and may carry images natively, so no image is
 *   split into a separate user message here.
 * - A replayed `thinking` block without its `signature` is SILENTLY DROPPED
 *   by the endpoint, not rejected. The 2026-09-29 measurement recorded
 *   `thinking.signature: Field required` here, but a re-run on 2026-12-08
 *   returned HTTP 200 for both spellings: sending `{type:'thinking',
 *   thinking, no signature}` and omitting the block entirely. A marker placed
 *   only inside an unsigned block never reaches the model — it could not
 *   repeat a codeword it had "seen" there, while the identical marker in a
 *   `text` block was repeated back — so the block is discarded at the
 *   gateway. Those lost signatures are the whole cost of this transport:
 *   nothing in history is replayed, and the model loses that context with no
 *   error to observe (issue #145). The provider therefore never sends an
 *   unsigned `thinking` block, and never converts one to `text` either: a
 *   signed block is replayed as `thinking`, and everything without a usable
 *   signature is left out of the request — the omission rule documented on
 *   `encodeAssistant` below. An empty thinking text with a blank signature is
 *   likewise accepted (200, same run).
 * - The conversation must end with a user turn; the endpoint refuses an
 *   assistant prefill (`This model does not support assistant message
 *   prefill`), which `convertMessages` already guarantees for a tool loop.
 */
const messagesMessageCodec: MessageCodec = {
  carriesToolResultMedia: true,
  encodeImage: imageToMessages,
  encodeUser: (parts) => ({ role: 'user', content: parts }),
  encodeAssistant: (message, paired, wireIds) => {
    const parts: unknown[] = []
    // Iterate with the content index rather than a separate counter: an
    // unpaired tool call does not advance a counter, so a later reasoning
    // block would read the wrong replay entry and lose its signature.
    for (const [position, block] of message.content.entries()) {
      if (block.type === 'text') {
        parts.push({ type: 'text', text: block.text })
        continue
      }
      if (block.type === 'reasoning') {
        // Only a block that goes back byte-identical to what the gateway sent
        // is replayed: a signed one as `thinking`, a redacted one with its
        // payload as `redacted_thinking`. Everything else is left out of the
        // request rather than sent as `text`:
        // - Unsigned reasoning: the endpoint silently discards an unsigned
        //   `thinking` block (issue #145), so replaying one would lose the
        //   reasoning with no error to observe, and sending it as assistant
        //   prose would present the model's scratchpad as something it said.
        //   The signature fixes above are what keep this path rare.
        // - A `redacted_thinking` entry with no payload: the opaque payload is
        //   the content, so there is nothing to preserve, and its stored text
        //   is the `[Reasoning redacted]` display marker, which must never
        //   become assistant prose.
        const reasoning = messagesReasoningAt(message, position)
        if (reasoning?.redacted === true) {
          // Anthropic's opaque encrypted payload is not thinking text: it goes
          // back as `redacted_thinking`, carrying the payload verbatim.
          parts.push({ type: 'redacted_thinking', data: reasoning.signature })
        } else if (reasoning !== undefined) {
          // A signed block's text must stay byte-identical to what the gateway
          // signed, so it is never normalized here.
          parts.push({ type: 'thinking', thinking: block.text, signature: reasoning.signature })
        }
        continue
      }
      if (block.type === 'tool-call' && paired.has(block.id)) {
        parts.push({
          type: 'tool_use',
          id: wireIds.get(block.id) ?? block.id,
          name: block.name,
          input: parseToolArguments(block.arguments),
        })
      }
    }
    return parts.length > 0 ? { role: 'assistant', content: parts } : undefined
  },
  encodeTool: async (result, media, wireId, _toolName, readImage) => {
    const content: unknown[] = []
    // Only this transport can carry the bytes here, so the resolver must exist
    // whenever the session holds a tool-result image; `convertMessages` has
    // already refused a request that carries one without it.
    if (readImage) {
      for (const attachment of media.images) content.push(await imageToMessages(attachment, readImage))
    }
    content.push({ type: 'text', text: toolResultTextForWire(media) })
    const toolResult: Record<string, unknown> = { type: 'tool_result', tool_use_id: wireId, content }
    if (result.isError) toolResult.is_error = true
    return { role: 'user', content: [toolResult] }
  },
}

export async function messagesToMessages(
  messages: readonly RequestMessage[],
  readImage?: ReadRequestImage,
): Promise<unknown[]> {
  // The Messages transport must never carry a synthesized `thinking` block. It
  // has no recorded signature, and the endpoint silently drops an unsigned one
  // (HTTP 200, block discarded — re-measured 2026-12-08; #144 assumed a 400).
  return convertMessages(messages, readImage, messagesMessageCodec, false)
}
