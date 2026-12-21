import type { ImageAttachmentRef, AttachmentStore, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import {
  projectOffloadedImages,
  requiredImageOffload,
  LlmError,
  type LlmErrorOptions,
  IMAGE_OFFLOAD_REQUIRED_CODE,
  type LlmImageRequestBudget,
  offloadedImageText,
  type RequestMessage,
  type ImageBlock,
  type LlmImageRequestPrice,
  textOnlyImageText,
} from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from './request-options.ts'
import { requestImageTarget } from './image-request.ts'
import type { RequestTiming } from './request-timing.ts'
import { commandCodeImageTokens } from './image-tokens.ts'

// ---------------------------------------------------------------------------
// Request image budget (issue #37)
//
// Both transports inline EVERY historical image as base64, so a long session
// — a vision self-check loop reading back dozens of screenshots — keeps
// growing the body until it crosses the gateway's 32 MiB (33,554,432 bytes)
// whole-request body cap. From that point on every request on this route
// fails with HTTP 413 for the rest of the session, because history is never
// reclaimed, even though the same conversation works on another provider.
//
// The offload set is a DURABLE surface fact, not a local edit: the adapter
// renders the surface's `offloaded` marks with `projectOffloadedImages`, and a
// history that still exceeds the budget does NOT evict — it fails with
// `IMAGE_OFFLOAD_REQUIRED` + `offloadImages`, which the default
// `dsh-compaction-image-offload` plugin turns into one `image/offload` session
// event and a retry. Every later request on the session then carries the same
// placeholder text, across restore and fork. The budget is accounted in the
// encoded form, because it is the base64 the wire actually carries that has to
// fit.
// ---------------------------------------------------------------------------

/**
 * Primary image budget for one request body. Command Code caps the ENTIRE
 * request body at 32 MiB (33,554,432 bytes, matching Anthropic's API), so
 * capping base64 images at 24 MiB leaves 8 MiB of headroom for conversation
 * text, system prompts, tool schemas, and JSON overhead without tripping 413
 * first. The 12 MiB byte quantum frees half the budget per eviction so the
 * prompt prefix stays stable between turns.
 */
const REQUEST_IMAGE_MAX_BASE64_BYTES = 24 * 1024 * 1024
/** Primary image-count budget; a long screenshot loop stays well under it. */
const REQUEST_IMAGE_MAX_COUNT = 60
/** Byte step one eviction removes; keeps the removed prefix stable per request. */
const REQUEST_IMAGE_BYTE_QUANTUM = 12 * 1024 * 1024
/** Count step one eviction removes, so the prefix does not creep per request. */
const REQUEST_IMAGE_COUNT_QUANTUM = 30

/**
 * The retry rung, used only after the gateway actually answered 413. The cap
 * covers text and tool bytes too, so it cannot be budgeted exactly from here;
 * this rung is aggressive on purpose — the alternative to a smaller request is
 * a session that cannot continue at all.
 */
const REQUEST_IMAGE_RETRY_MAX_BASE64_BYTES = 8 * 1024 * 1024
const REQUEST_IMAGE_RETRY_MAX_COUNT = 12
const REQUEST_IMAGE_RETRY_BYTE_QUANTUM = 8 * 1024 * 1024
const REQUEST_IMAGE_RETRY_COUNT_QUANTUM = 12

/** One rung of the image budget ladder: what a request may keep, and in what steps. */
interface RequestImageBudget {
  maxBytes: number
  maxImages: number
  byteQuantum: number
  countQuantum: number
}

/** The budget ladder: the primary rung first, the 413 eviction rung second. */
export const REQUEST_IMAGE_BUDGETS: readonly RequestImageBudget[] = [
  {
    maxBytes: REQUEST_IMAGE_MAX_BASE64_BYTES,
    maxImages: REQUEST_IMAGE_MAX_COUNT,
    byteQuantum: REQUEST_IMAGE_BYTE_QUANTUM,
    countQuantum: REQUEST_IMAGE_COUNT_QUANTUM,
  },
  {
    maxBytes: REQUEST_IMAGE_RETRY_MAX_BASE64_BYTES,
    maxImages: REQUEST_IMAGE_RETRY_MAX_COUNT,
    byteQuantum: REQUEST_IMAGE_RETRY_BYTE_QUANTUM,
    countQuantum: REQUEST_IMAGE_RETRY_COUNT_QUANTUM,
  },
]

/** One occurrence's exact request-version byte length, as the core counter wants it. */
type ImageVersionBytes = (block: { attachment: ImageAttachmentRef }) => number

/**
 * The engine's durable-offload contract, as one object.
 *
 * Both members are required together: a half-populated policy would either lose
 * the surface's marks (re-sending evicted images as pixels) or lose the count
 * (silently sending an over-budget body), and neither is worth a partial
 * opt-in. The defaults are the engine's own helpers; the object exists so tests
 * can substitute a counting stub.
 */
export interface SurfaceImagePolicy {
  /** Render the surface's durable offload marks as placeholder text. */
  projectOffloadedImages: typeof projectOffloadedImages
  /** How many more leading retained occurrences must be offloaded. */
  requiredImageOffload: typeof requiredImageOffload
}

/** The engine's own helpers: what a process that injects nothing speaks. */
export const ENGINE_IMAGE_POLICY: SurfaceImagePolicy = { projectOffloadedImages, requiredImageOffload }

/**
 * The failure a route raises instead of evicting on its own. The count is the
 * ONE thing the harness needs: `dsh-compaction-image-offload` records it as an
 * `image/offload` event, marks that many oldest retained occurrences, and
 * retries the step.
 *
 * Deliberately outside `providerRetryPolicy()`'s whitelist: a byte-identical
 * resend cannot succeed, so the retry belongs to the surface mutation, not to
 * dsh-llm-retry. On a profile that does not mount that plugin the failure is
 * terminal — every shipped profile reaches it through dsh-base.
 */
export function imageOffloadRequired(missing: number, reason: 'budget' | 'cache' = 'budget'): LlmError {
  const options: LlmErrorOptions & { offloadImages: number } = { offloadImages: missing }
  return new LlmError(
    reason === 'cache'
      ? `commandcode cache-aware image history: ${missing} already-seen oldest image occurrence(s) must be offloaded before replay.`
      : `commandcode request images exceed the route budget; ${missing} more oldest occurrence(s) must be offloaded.`,
    IMAGE_OFFLOAD_REQUIRED_CODE,
    options,
  )
}

/** The budget members the core counter reads, plus the wire representation. */
type CoreImageBudget = Pick<
  LlmImageRequestBudget,
  'representation' | 'maxBytes' | 'maxImages' | 'byteQuantum' | 'countQuantum'
>

/** The budget in the shape the core counter takes (representation + the rung). */
export function coreBudget(budget: RequestImageBudget): CoreImageBudget {
  return { representation: 'base64', ...budget }
}

/**
 * Exact request-version bytes of one retained occurrence. The declared
 * normalized size IS what this adapter inlines (the body is built from
 * `attachments.readImage`, base64-encoded), so the accounting matches the wire
 * byte for byte, and the core helper expands it for `base64` on its own.
 */
export const imageVersionBytes: ImageVersionBytes = (block) => block.attachment.bytes

/**
 * The accounting half of the image gate: project the surface's durable offload
 * marks and count what the byte budget still needs — WITHOUT throwing.
 *
 * The throw has to wait until the credential is known. A request that cannot
 * authenticate must not trigger a durable (irreversible) image offload before
 * the caller learns the key is missing; keeping the count pure lets
 * `streamAttempt()` run it before ANY I/O and report ONE error later, once the
 * real transport is known.
 */
export function projectSurfaceBudget(
  options: GenerateOptions,
  policy: SurfaceImagePolicy,
  budget: RequestImageBudget,
): { options: GenerateOptions; budgetMissing: number } {
  const marked = policy.projectOffloadedImages(options.messages, (ref) => offloadedImageText(ref))
  const messages = marked === options.messages ? options.messages : [...marked]
  return {
    options: messages === options.messages ? options : { ...options, messages },
    budgetMissing: policy.requiredImageOffload(messages, coreBudget(budget), imageVersionBytes),
  }
}

/**
 * Request options under one budget rung: the surface's durable marks become
 * placeholder text, and an over-budget history FAILS with the count to offload
 * instead of being evicted here. Throws rather than returning, so no caller can
 * accidentally send a body this route already knows is too large.
 *
 * This is the one-shot form (budget + cache in a single error) used by the 413
 * downshift and the protocol fallback. `streamAttempt()`'s first pass uses
 * {@link projectSurfaceBudget} instead, because there the throw must wait for
 * the credential.
 *
 * The next rung is applied to the CURRENT projection, never to the raw history —
 * otherwise the 413 retry could reintroduce images the first rung had already
 * evicted.
 */
export function withSurfaceOffload(
  options: GenerateOptions,
  policy: SurfaceImagePolicy,
  budget: RequestImageBudget,
  cacheOffloadModel?: string,
): GenerateOptions {
  const projected = projectSurfaceBudget(options, policy, budget)
  const cacheMissing = cacheOffloadModel === undefined ? 0 : seenImageOffloadCount(projected.options.messages, cacheOffloadModel)
  const missing = Math.max(projected.budgetMissing, cacheMissing)
  if (missing > 0) throw imageOffloadRequired(missing, cacheMissing > projected.budgetMissing ? 'cache' : 'budget')
  return projected.options
}

/**
 * Count retained images already followed by an answer from this same model.
 * The current tool result's image has not yet been seen by the model and must
 * stay on the wire. The engine can only offload durable user/tool input nodes;
 * assistant output and request-only input have no selectable surface event.
 */
export function seenImageOffloadCount(messages: readonly RequestMessage[], model: string): number {
  let lastAnswer = -1
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    if (message.role === 'assistant'
      && message.source.kind === 'model'
      && message.source.provider === 'commandcode'
      && message.source.model === model) lastAnswer = index
  }
  if (lastAnswer < 0) return 0
  let count = 0
  for (let index = 0; index < lastAnswer; index++) {
    const message = messages[index]!
    if ((message.role !== 'user' && message.role !== 'tool') || message.id === undefined) continue
    for (const block of message.content) {
      if (block.type === 'image') count++
    }
  }
  return count
}

/**
 * One image's bytes for the wire: the attachment service's REQUEST VERSION.
 *
 * `readImage()` answers the stored original, which is what admission accepted —
 * not what a provider request should carry. `readImageRequest()` re-encodes to
 * the route target in `./image-request.ts` and caches the result under it, so
 * the same attachment costs one encode per target instead of one per occurrence,
 * and the base64 the wire expands is bounded (both the pixel budget and, more to
 * the point here, the encoded bytes).
 */
async function readRequestImage(
  attachments: AttachmentStore,
  ref: ImageAttachmentRef,
): Promise<RequestImageAttachment> {
  return attachments.readImageRequest(ref, requestImageTarget(ref))
}

export type ReadRequestImage = ((ref: ImageAttachmentRef) => Promise<RequestImageAttachment>) & {
  prepare?: (refs: readonly ImageAttachmentRef[]) => Promise<void>
}

/** 同一次生成及其协议切换共享图片读取，最多同时准备四张，避免内存峰值失控。 */
export function requestImages(attachments: AttachmentStore, signal: AbortSignal | undefined, timing: RequestTiming): ReadRequestImage {
  const cache = new Map<string, Promise<RequestImageAttachment>>()
  const read: ReadRequestImage = (ref) => {
    signal?.throwIfAborted()
    const key = JSON.stringify([ref.attachmentId, requestImageTarget(ref)])
    let pending = cache.get(key)
    if (!pending) {
      pending = readRequestImage(attachments, ref)
      cache.set(key, pending)
    }
    return pending
  }
  read.prepare = async (refs) => {
    if (refs.length === 0) return
    const finishImages = timing.phase('images')
    let cursor = 0
    try {
      const workers = Array.from({ length: Math.min(4, refs.length) }, async () => {
        while (cursor < refs.length) {
          signal?.throwIfAborted()
          await read(refs[cursor++]!)
        }
      })
      // 等所有已开始的读取结束再抛错，避免失败请求留下未处理拒绝或后台工作。
      const results = await Promise.allSettled(workers)
      const failure = results.find((result) => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
    } finally { finishImages() }
  }
  return read
}

/**
 * Price one request occurrence.
 *
 * Two cases cost no vision tokens at all, and both are priced as their
 * model-visible TEXT so the caller's estimator can charge that instead (which
 * is what stops the meter counting an evicted image as context): a model that
 * accepts text only (the harness projects those images to placeholder text
 * before the request), and an occurrence the session surface has already
 * offloaded (the same placeholder text rides in every later request). A retained
 * occurrence on this route contributes no text at all — the pixels are inlined —
 * so its price is the family's visual-token count and nothing else.
 */
export function priceRequestImage(
  block: ImageBlock,
  model: string,
  imageCapable: boolean,
): LlmImageRequestPrice {
  const ref = block.attachment
  if (!imageCapable) return { visualTokens: 0, text: textOnlyImageText(ref) }
  if (block.offloaded === true) return { visualTokens: 0, text: offloadedImageText(ref) }
  const target = requestImageTarget(ref)
  return { visualTokens: commandCodeImageTokens(model, target.width, target.height), text: '' }
}
