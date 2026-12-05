/**
 * Live A/B probe for issue #144: a thinking model refuses a history whose
 * earlier assistant turn carries a payload but no reasoning.
 *
 * The probe drives the ADAPTER (not a hand-built body) twice over the same
 * history: once with every synthesized/replayed reasoning stripped out of the
 * serialized request, once untouched. Stripping the request reproduces the
 * pre-fix wire shape exactly, so the pair answers one question — does the
 * gateway accept the placeholder, and does it really reject its absence?
 *
 * Never prints the credential. Cost: a few short calls on a `:free` model.
 *
 *   node --import tsx scripts/probe-reasoning-replay.mjs
 *   PROBE_MODEL=reflection/beam-contributor:free PROBE_PROTOCOL=openai ...
 *   PROBE_SHAPE=tool node --import tsx scripts/probe-reasoning-replay.mjs
 */
import { CommandCodeAdapter, resolveAuthFileApiKey, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_STREAM_IDLE_TIMEOUT_MS } from '../src/adapter.ts'

const KEY = process.env.COMMANDCODE_API_KEY ?? resolveAuthFileApiKey()
if (!KEY) {
  console.error('no credential: set COMMANDCODE_API_KEY, or run `command-code login`')
  process.exit(2)
}

const MODEL = process.env.PROBE_MODEL ?? 'reflection/beam-contributor:free'
const PROTOCOL = process.env.PROBE_PROTOCOL ?? 'openai'
const SHAPE = process.env.PROBE_SHAPE ?? 'text'
const BASE = process.env.COMMANDCODE_API_BASE ?? 'https://api.commandcode.ai'
const MAX_TOKENS = Number(process.env.PROBE_MAX_TOKENS ?? 16)

const user = (id, text) => ({ id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
const assistant = (id, content) => ({
  id,
  role: 'assistant',
  content,
  source: { kind: 'model', provider: 'commandcode', model: 'stealth/glyph-cluster:free' },
})

/** The two history shapes this issue names: a plain answer, and a tool loop. */
function history() {
  if (SHAPE === 'tool') {
    return [
      user('probe-u1', 'Reply with exactly: ok'),
      assistant('probe-a1', [
        { type: 'tool-call', id: 'probe-call-1', name: 'read_file', arguments: '{"path":"README.md"}' },
      ]),
      {
        id: 'probe-t1',
        role: 'tool',
        toolCallId: 'probe-call-1',
        content: [{ type: 'text', text: 'probe tool output' }],
        source: { kind: 'tool', callId: 'probe-call-1' },
        isError: false,
      },
      user('probe-u2', 'Reply with exactly: ok'),
    ]
  }
  return [
    user('probe-u1', 'Reply with exactly: ok'),
    assistant('probe-a1', [{ type: 'text', text: 'ok' }]),
    user('probe-u2', 'Reply with exactly: ok'),
  ]
}

/** Rewrite a serialized request back to the pre-#144 wire shape. */
function stripReasoning(body) {
  const parsed = JSON.parse(body)
  const strip = (messages) => {
    for (const message of messages) {
      if (message?.role === 'assistant') delete message.reasoning_content
      if (Array.isArray(message?.content)) {
        message.content = message.content.filter((part) => part?.type !== 'reasoning')
      }
    }
  }
  if (Array.isArray(parsed.messages)) strip(parsed.messages)
  if (Array.isArray(parsed.params?.messages)) strip(parsed.params.messages)
  return JSON.stringify(parsed)
}

/** The assistant reasoning parts / fields one serialized request carries. */
function reasoningSeen(body) {
  const parsed = JSON.parse(body)
  const messages = Array.isArray(parsed.messages) ? parsed.messages : (parsed.params?.messages ?? [])
  return messages
    .filter((message) => message?.role === 'assistant')
    .map((message) => {
      if (typeof message.reasoning_content === 'string') return message.reasoning_content
      const part = Array.isArray(message.content) ? message.content.find((p) => p?.type === 'reasoning') : undefined
      return part?.text ?? ''
    })
    .filter((text) => text !== '')
}

async function run(label, removeReasoning) {
  let sent = ''
  let errorBody = ''
  const fetchImpl = async (input, init) => {
    const serialized = String(init?.body ?? '')
    const body = removeReasoning && serialized !== '' ? stripReasoning(serialized) : serialized
    sent = body
    const response = await fetch(input, { ...init, body })
    if (!response.ok) errorBody = (await response.clone().text()).slice(0, 600)
    return response
  }
  const adapter = new CommandCodeAdapter({
    options: () => ({
      apiBase: BASE,
      workingDir: process.cwd(),
      modelsCachePath: '/tmp/cc-probe-reasoning-models.json',
      requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      protocol: PROTOCOL,
    }),
    resolveApiKey: async () => KEY,
    fetchImpl,
  })
  const chunks = []
  let failure = ''
  try {
    for await (const chunk of adapter.stream({ provider: 'commandcode', model: MODEL, maxTokens: MAX_TOKENS, messages: history() })) {
      chunks.push(chunk.type)
    }
  } catch (error) {
    failure = `${error?.code ?? 'ERROR'} :: ${String(error?.message ?? error)}`
  }
  const reasoning = sent === '' ? [] : reasoningSeen(sent)
  console.log(`[${label}] model=${MODEL} protocol=${PROTOCOL} shape=${SHAPE}`)
  console.log(`[${label}] outcome=${failure === '' ? 'ok' : 'failed'} chunks=${chunks.length}`)
  console.log(`[${label}] reasoning sent: ${reasoning.length === 0 ? 'none' : JSON.stringify(reasoning.map((text) => text.slice(0, 60)))}`)
  if (errorBody !== '') console.log(`[${label}] provider body: ${errorBody.replace(/\s+/g, ' ')}`)
  if (failure !== '') console.log(`[${label}] error: ${failure.slice(0, 500)}`)
  return { failed: failure !== '', failure, reasoning }
}

const before = await run('before', true)
const after = await run('after', false)

console.log('')
console.log(`reproduced (before fails): ${before.failed}`)
console.log(`fixed (after succeeds):   ${!after.failed}`)
console.log(`placeholder reached the wire: ${after.reasoning.some((text) => text !== '')}`)
if (!before.failed) console.log('NOTE: the gateway accepted the stripped history — this model/protocol does not reproduce #144.')
