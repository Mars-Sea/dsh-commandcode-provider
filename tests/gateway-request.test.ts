import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CommandCodeAdapter, type CommandCodeConnectionOptions } from '../src/adapter.ts'
import { MessageId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { resetApiRoutePrefix } from '../src/api-routes.ts'

// 用真实适配器入口和可控异步等待验证跨模块时序，所有密钥及网关均为合成值。
const model = 'synthetic/request-facts'
const request = { provider: 'commandcode', model, messages: [{ id: MessageId('message'), role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }] } as GenerateOptions
function connection(apiBase: string): CommandCodeConnectionOptions {
  return { apiBase, workingDir: '/tmp', modelsCachePath: '', requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000, filterModelsByPlan: false }
}
function gate() {
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const waiting = new Promise<void>(resolve => { release = resolve })
  return { enter, release, entered, waiting }
}
const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
function answer(url: string): Response {
  if (url.endsWith('/v1/generate')) return new Response(sse({ type: 'text-delta', text: 'ok' }) + sse({ type: 'finish', finishReason: 'stop' }))
  if (url.endsWith('/messages')) return new Response([
    { type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(sse).join(''))
  return new Response(sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n')
}
const catalog = (limit: number, endpoint = '/chat/completions') => new Response(JSON.stringify({ object: 'list', data: [{ id: model, name: '合成模型', context_length: 1000000, max_output_tokens: limit, supported_endpoints: [endpoint] }] }))
async function collect<C extends CommandCodeConnectionOptions>(adapter: CommandCodeAdapter<C>) { for await (const _ of adapter.stream(request)) { /* 读取到真实收束。 */ } }
const budget = (init?: RequestInit): number => { const body = JSON.parse(String(init?.body)); return body.max_tokens ?? body.params?.max_tokens }

test('401 身份复核期间取消，终止探测，保留取消原因并停止轮换', async () => {
  const control = new AbortController(), barrier = gate()
  let rotated = false, cancelled = false
  const adapter = new CommandCodeAdapter({
    options: () => connection('https://cancel-identity.invalid'),
    resolveApiKey: async () => 'synthetic',
    rotateApiKey: async () => { rotated = true; return undefined },
    fetchImpl: async (url, init) => {
      if (!String(url).endsWith('/whoami')) return new Response('', { status: 401 })
      barrier.enter()
      await barrier.waiting
      cancelled = init?.signal?.aborted === true
      return Response.json({})
    },
  })
  const running = adapter.stream({ ...request, signal: control.signal })[Symbol.asyncIterator]().next()
  await barrier.entered
  control.abort(new Error('已停止'))
  barrier.release()
  await assert.rejects(running, error => error === control.signal.reason)
  assert.equal(cancelled, true)
  assert.equal(rotated, false)
})

test('两次并发 CLI 请求都从实发的新路径独立回退，旧路径再次 404 时不再重试', async t => {
  t.after(resetApiRoutePrefix)
  const barrier = gate()
  let modern = 0, legacy = 0
  const adapter = new CommandCodeAdapter({
    options: () => ({ ...connection('https://legacy.invalid/proxy'), protocol: 'cli' as const }),
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async url => {
      if (String(url).endsWith('/proxy/v1/generate')) {
        if (++modern === 2) barrier.release()
        await barrier.waiting
        return new Response('', { status: 404 })
      }
      assert.equal(new URL(String(url)).pathname, '/proxy/alpha/generate')
      return ++legacy <= 2 ? answer('/v1/generate') : new Response('', { status: 404 })
    },
  })
  await Promise.all([collect(adapter), collect(adapter)])
  await assert.rejects(collect(adapter))
  assert.deepEqual({ modern, legacy }, { modern: 2, legacy: 3 })
})

test('同域不同反代前缀独立记忆 CLI 和账户路径', async t => {
  t.after(resetApiRoutePrefix)
  let base = 'https://switch.invalid/a'
  const paths: string[] = []
  const adapter = new CommandCodeAdapter({
    options: () => ({ ...connection(base), protocol: 'cli' as const }),
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async url => {
      const path = new URL(String(url)).pathname
      paths.push(path)
      if (path === '/a/v1/generate') return new Response('', { status: 404 })
      return path.endsWith('/generate') ? answer('/v1/generate') : Response.json({})
    },
  })
  for (const prefix of ['a', 'b', 'a']) {
    base = 'https://switch.invalid/' + prefix
    await collect(adapter)
    await adapter.getUsage()
  }
  assert.deepEqual(paths.filter(p => p.endsWith('/generate')), ['/a/v1/generate', '/a/alpha/generate', '/b/v1/generate', '/a/alpha/generate'])
  assert.deepEqual(paths.filter(p => p.endsWith('/whoami')), ['/a/alpha/whoami', '/b/v1/whoami'])
})

test('同一凭据并发冷读仅合并三个可共享端点，两份摘要各自实时读取', async () => {
  const calls: string[] = []
  const adapter = new CommandCodeAdapter({
    options: () => connection('https://shared.invalid'),
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async url => { calls.push(new URL(String(url)).pathname); return Response.json({}) },
  })
  await Promise.all([adapter.getUsage(), adapter.getUsage()])
  assert.equal(calls.filter(p => p.endsWith('/summary')).length, 4)
  assert.equal(calls.length, 7)
})

test('身份 GET 连接异常后又返回 503 只重试一次，失败正文释放且不缓存', async () => {
  let calls = 0, cancelled = 0
  const adapter = new CommandCodeAdapter({
    options: () => connection('https://retry.invalid'),
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async url => {
      if (!String(url).endsWith('/whoami')) return Response.json({})
      if (++calls === 1) throw new Error('offline')
      return new Response(new ReadableStream({ cancel() { cancelled++ } }), { status: 503 })
    },
  })
  await adapter.getUsage()
  assert.deepEqual({ calls, cancelled }, { calls: 2, cancelled: 1 })
  await adapter.getUsage()
  assert.deepEqual({ calls, cancelled }, { calls: 4, cancelled: 3 })
})

test('省略输出上限时收到数字拒绝不重发相同请求', async () => {
  let calls = 0
  const adapter = new CommandCodeAdapter({
    options: () => ({ ...connection('https://omitted.invalid'), maxOutputTokens: 0, protocol: 'openai' as const }),
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async (_, init) => {
      assert.equal(budget(init), undefined)
      calls++
      return Response.json({ error: { type: 'invalid_request_error', message: 'max_tokens: 131072 > 32000' } }, { status: 400 })
    },
  })
  await assert.rejects(collect(adapter))
  assert.equal(calls, 1)
})

test('分析批量投影与选择器逐项解析一致，筛选为空区别于目录读取失败', async () => {
  const cfg = { ...connection('https://batch.invalid'), modelNames: { [model]: '本地别名' }, visibleModels: [model] }
  const adapter = new CommandCodeAdapter({
    options: () => cfg,
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async () => Response.json({ object: 'list', data: [model, model + ':free'].map(id => ({
      id, name: '同名', context_length: 64000, reasoningEfforts: ['low', 'high'],
    })) }),
  })
  const listed = await adapter.listModels('commandcode', { catalogNames: true })
  assert.equal(listed.length, 1)
  const expected = await Promise.all(listed.map(async row => {
    const info = await adapter.resolveModel('commandcode', row.id)
    return {
      id: row.id, name: row.name, contextWindow: info.context?.contextWindow ?? null,
      images: info.inputModalities?.includes('image') ?? false, efforts: info.reasoning?.efforts.map(e => e.id) ?? [],
    }
  }))
  assert.deepEqual(await adapter.listAnalysisModels(), expected)
  cfg.visibleModels = ['none']
  assert.deepEqual(await adapter.listAnalysisModels(), [])
  const offline = new CommandCodeAdapter({
    options: () => connection('https://offline.invalid'),
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async () => { throw new Error('offline') },
  })
  await assert.rejects(offline.listAnalysisModels(), /目录/)
})

test('登录校验、连通性探测和搜索只跟随对应反代路径的 CLI 回退', async t => {
  t.after(resetApiRoutePrefix)
  const { validateCommandApiKey } = await import('../src/login.ts')
  const { probeCommandCode } = await import('../src/service-probe.ts')
  const { CommandCodeSearchProvider } = await import('../src/web-search.ts')
  const seen: string[] = []
  const first = 'https://scoped.invalid/old'
  const fetchImpl: typeof fetch = async input => {
    const path = new URL(String(input)).pathname
    seen.push(path)
    if (path === '/old/v1/generate') return new Response('', { status: 404 })
    if (path.endsWith('/generate')) return answer('/v1/generate')
    return Response.json({ results: [] })
  }
  await collect(new CommandCodeAdapter({
    options: () => ({ ...connection(first), protocol: 'cli' as const }),
    resolveApiKey: async () => 'synthetic',
    fetchImpl,
  }))
  for (const apiBase of [first, 'https://scoped.invalid/new']) {
    await validateCommandApiKey(fetchImpl, apiBase, 'synthetic')
    await probeCommandCode({ apiBase, fetchImpl })
    const search = new CommandCodeSearchProvider({ apiBase: () => apiBase, resolveKey: async () => 'synthetic', fetchImpl })
    await search.search({ query: 'test' })
  }
  assert.deepEqual(seen, [
    '/old/v1/generate', '/old/alpha/generate',
    '/old/alpha/whoami', '/old/alpha/whoami', '/old/alpha/web-search',
    '/new/v1/whoami', '/new/v1/whoami', '/new/v1/web-search',
  ])
})

test('目录按套餐过滤时，计费探测沿用同一份连接配置', async () => {
  let reads = 0
  const adapter = new CommandCodeAdapter({
    options: () => {
      reads++
      return { ...connection('https://bill.invalid'), filterModelsByPlan: true }
    },
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async url => String(url).includes('/models') ? catalog(1234) : Response.json({}),
  })
  await adapter.listModels('commandcode')
  assert.equal(reads, 1)
})

test('凭据等待后连接、协议与隐私仍使用调用开始时的事实', async () => {
  const current = { ...connection('https://frozen-connection.invalid'), protocol: 'openai' as const, zdr: true }
  const barrier = gate(), sent: Array<{ url: string; zdr: string | null }> = []
  const adapter = new CommandCodeAdapter({ options: () => current,
    resolveApiKey: async () => { barrier.enter(); await barrier.waiting; return 'synthetic-key' },
    fetchImpl: (async (input, init) => { sent.push({ url: String(input), zdr: new Headers(init?.headers).get('x-cmd-zdr') }); return answer(String(input)) }) as typeof fetch,
  })
  const running = collect(adapter)
  await barrier.entered
  Object.assign(current, { apiBase: 'https://other-connection.invalid', protocol: 'cli', zdr: false })
  barrier.release()
  await running
  assert.deepEqual(sent, [{ url: 'https://frozen-connection.invalid/provider/v1/chat/completions', zdr: '1' }])
})

test('调用返回迭代器时就捕获连接，延后消费不读取新配置', async () => {
  let current = connection('https://iterator-created-a.invalid')
  const sent: string[] = []
  const adapter = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async input => { sent.push(String(input)); return answer(String(input)) }) as typeof fetch,
  })
  const stream = adapter.stream(request)
  current = connection('https://iterator-created-b.invalid')
  for await (const _ of stream) { /* 调用后才开始消费。 */ }
  assert.deepEqual(sent, ['https://iterator-created-a.invalid/provider/v1/chat/completions'])
})

test('旧迭代器延后消费不能撤销新网关目录刷新', async () => {
  const a = 'https://delayed-source-a.invalid', b = 'https://delayed-source-b.invalid'
  let current = connection(a)
  const barrier = gate(), sent: Array<{ url: string; max: number }> = []
  const adapter = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async (input, init) => {
      const url = String(input)
      if (url.endsWith('/models')) { barrier.enter(); await barrier.waiting; return catalog(20000) }
      sent.push({ url, max: budget(init) }); return answer(url)
    }) as typeof fetch,
  })
  const old = adapter.stream(request)
  current = connection(b)
  const refreshing = adapter.listModels('commandcode', { unfiltered: true })
  await barrier.entered
  for await (const _ of old) { /* 在新来源的刷新等待中消费旧迭代器。 */ }
  barrier.release()
  await refreshing
  await collect(adapter)
  assert.deepEqual(sent, [
    { url: `${a}/provider/v1/chat/completions`, max: 131072 },
    { url: `${b}/provider/v1/chat/completions`, max: 20000 },
  ])
})

test('账号轮换不读取另一网关刚刷新的目录路由或预算', async () => {
  const a = 'https://frozen-route-a.invalid', b = 'https://frozen-route-a.invalid.review.invalid'
  let current = connection(a)
  const barrier = gate(), sent: Array<{ url: string; max: number }> = []
  const adapter = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-first',
    rotateApiKey: async () => { barrier.enter(); await barrier.waiting; return 'synthetic-second' },
    fetchImpl: (async (input, init) => {
      const url = String(input)
      const target = new URL(url)
      if (target.pathname === '/provider/v1/models') {
        const originalGateway = target.origin === a
        return catalog(originalGateway ? 20000 : 90000, originalGateway ? '/messages' : '/chat/completions')
      }
      sent.push({ url, max: budget(init) })
      return sent.length === 1 ? new Response('invalid credential', { status: 401 }) : answer(url)
    }) as typeof fetch,
  })
  await adapter.listModels('commandcode', { unfiltered: true })
  const running = collect(adapter)
  await barrier.entered
  current = connection(b)
  await adapter.listModels('commandcode', { unfiltered: true })
  barrier.release()
  await running
  assert.deepEqual(sent, [1, 2].map(() => ({ url: `${a}/provider/v1/messages`, max: 20000 })))
})

test('旧缓存来源的刷新晚到不能覆盖已接管的共享上限', async () => {
  const base = 'https://publication-generation.invalid'
  let current = { ...connection(base), modelsCachePath: '/dev/null/old.json' }
  const barrier = gate(), sent: number[] = []
  let refreshes = 0
  const adapter = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async (input, init) => {
      if (String(input).endsWith('/models')) {
        if (++refreshes === 1) { barrier.enter(); await barrier.waiting; return catalog(20000) }
        return catalog(90000)
      }
      sent.push(budget(init)); return answer(String(input))
    }) as typeof fetch,
  })
  const old = adapter.listModels('commandcode', { unfiltered: true })
  await barrier.entered
  current = { ...current, modelsCachePath: '/dev/null/new.json' }
  await adapter.listModels('commandcode', { unfiltered: true })
  await collect(adapter)
  barrier.release()
  await old
  await collect(adapter)
  assert.deepEqual(sent, [90000, 90000])
})

test('另一实例解析空目录失败不能清除有效公布上限', async () => {
  const current = connection('https://invalid-publication.invalid'), sent: number[] = []
  const first = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async (input, init) => {
      if (String(input).endsWith('/models')) return catalog(90000)
      sent.push(budget(init)); return answer(String(input))
    }) as typeof fetch,
  })
  await first.listModels('commandcode', { unfiltered: true })
  const second = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async () => new Response(JSON.stringify({ object: 'list', data: [] }))) as typeof fetch,
  })
  await second.listModels('commandcode', { unfiltered: true })
  // 冷实例没有自己的目录，必须仍受上次有效的共享事实约束。
  const cold = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async (input, init) => { sent.push(budget(init)); return answer(String(input)) }) as typeof fetch,
  })
  await collect(cold)
  assert.deepEqual(sent, [90000])
})

test('并发已有较低学习值不会吞掉本次唯一降档机会', async () => {
  const current = connection('https://concurrent-downshift.invalid'), barrier = gate(), sent: number[] = []
  let requests = 0
  const adapter = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async (input, init) => {
      sent.push(budget(init))
      const index = ++requests
      if (index === 1) { barrier.enter(); await barrier.waiting; return new Response('max_tokens: 131072 > 40000, which is the maximum allowed number of output tokens', { status: 400 }) }
      if (index === 2) return new Response('max_tokens: 131072 > 20000, which is the maximum allowed number of output tokens', { status: 400 })
      return answer(String(input))
    }) as typeof fetch,
  })
  const late = collect(adapter)
  // 防止缺陷复现的拒绝被运行器认作未处理；仍在末尾等待并验证原承诺。
  void late.catch(() => undefined)
  await barrier.entered
  await collect(adapter)
  barrier.release()
  await late
  assert.deepEqual(sent, [131072, 131072, 20000, 20000])
})

for (const mode of ['账号轮换', '协议回退'] as const) {
  test(`${mode}发出前采纳其他请求刚学到的更低上限`, async () => {
    const current = connection(`https://lower-before-${mode === '账号轮换' ? 'rotation' : 'protocol'}.invalid`)
    const barrier = gate(), sent: number[] = []
    let attempts = 0
    const first = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-first',
      rotateApiKey: async () => { barrier.enter(); await barrier.waiting; return 'synthetic-next' },
      fetchImpl: (async (input, init) => {
        if (String(input).endsWith('/models')) return catalog(90000)
        sent.push(budget(init))
        if (++attempts === 1) {
          if (mode === '协议回退') { barrier.enter(); await barrier.waiting; return new Response(JSON.stringify({ error: { code: 'upgrade_required', message: 'upgrade_required' } }), { status: 403 }) }
          return new Response('invalid credential', { status: 401 })
        }
        return answer(String(input))
      }) as typeof fetch,
    })
    await first.listModels('commandcode', { unfiltered: true })
    const running = collect(first)
    await barrier.entered
    let secondAttempts = 0
    const second = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-other',
      fetchImpl: (async input => ++secondAttempts === 1
        ? new Response('max_tokens: 90000 > 20000, which is the maximum allowed number of output tokens', { status: 400 })
        : answer(String(input))) as typeof fetch,
    })
    await collect(second)
    barrier.release()
    await running
    assert.deepEqual(sent, [90000, 20000])
  })
}

test('唯一降档重试固定原网关，后续新调用才使用新配置', async () => {
  const a = 'https://downshift-frozen-a.invalid', b = 'https://downshift-frozen-b.invalid'
  let current = connection(a)
  const sent: Array<{ url: string; max: number }> = []
  const adapter = new CommandCodeAdapter({ options: () => current, resolveApiKey: async () => 'synthetic-key',
    fetchImpl: (async (input, init) => {
      sent.push({ url: String(input), max: budget(init) })
      if (sent.length === 1) {
        current = connection(b)
        return new Response('max_tokens: 131072 > 20000, which is the maximum allowed number of output tokens', { status: 400 })
      }
      return answer(String(input))
    }) as typeof fetch,
  })
  await collect(adapter)
  await collect(adapter)
  assert.deepEqual(sent, [
    { url: `${a}/provider/v1/chat/completions`, max: 131072 },
    { url: `${a}/provider/v1/chat/completions`, max: 20000 },
    { url: `${b}/provider/v1/chat/completions`, max: 131072 },
  ])
})

test('反代尾斜杠不产生双斜杠或错误的旧网关记忆', async t => {
  t.after(resetApiRoutePrefix)
  const paths: string[] = []
  const current = connection('https://slash.invalid/proxy/')
  const adapter = new CommandCodeAdapter({
    options: () => ({ ...current, protocol: 'cli' as const }),
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async url => {
      const path = new URL(String(url)).pathname
      paths.push(path)
      return path === '/proxy/v1/generate' ? answer(path) : new Response('', { status: 404 })
    },
  })
  await collect(adapter)
  current.apiBase = current.apiBase.slice(0, -1)
  await collect(adapter)
  assert.deepEqual(paths, ['/proxy/v1/generate', '/proxy/v1/generate'])
})

test('拒绝含用户信息的网关，账户失败不携带 URL 凭据', async () => {
  let calls = 0
  const config = connection('https://example:synthetic-marker@invalid.test/proxy')
  const adapter = new CommandCodeAdapter({ options: () => config, resolveApiKey: async () => 'synthetic',
    fetchImpl: async () => { calls++; return Response.json({}) } })
  const report = await adapter.getUsage('synthetic', config)
  assert.ok(report.failures.length > 0)
  assert.equal(JSON.stringify(report).includes('synthetic-marker'), false)
  await assert.rejects(collect(adapter), /apiBase/)
  assert.equal(calls, 0)
})

test('编辑器在目录加载期间更换网关，目录和月额度仍取自同一次调用', async () => {
  let current = connection('https://test.invalid/a')
  const pending = gate()
  const adapter = new CommandCodeAdapter({
    options: () => current,
    resolveApiKey: async () => 'synthetic',
    fetchImpl: async input => {
      const path = new URL(String(input)).pathname
      const first = path.startsWith('/a/')
      if (path.endsWith('/models')) {
        if (first) { pending.enter(); await pending.waiting }
        return Response.json({ object: 'list', data: [{ id: 'deepseek/deepseek-v4-pro', name: first ? 'A' : 'B', context_length: 100000 }] })
      }
      if (path.endsWith('/subscriptions')) return Response.json({ data: { status: 'active', planId: first ? 'individual-go' : 'individual-pro' } })
      return Response.json({})
    },
  })
  const old = adapter.editorCatalog('commandcode')
  await pending.entered
  current = connection('https://test.invalid/b')
  const fresh = await adapter.editorCatalog('commandcode')
  pending.release()
  const prior = await old
  assert.deepEqual([prior.models[0]?.name, prior.bracket], ['A', 'go'])
  assert.deepEqual([fresh.models[0]?.name, fresh.bracket], ['B', 'pro'])
})

test('错误响应体读取被取消时正常释放读锁且不产生未处理拒绝', async t => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))
  const abort = new AbortController()
  const started = gate()
  const body = new ReadableStream<Uint8Array>({
    pull() {
      started.enter()
      return new Promise(() => {})
    },
  })
  const adapter = new CommandCodeAdapter({
    options: () => connection('https://error-body-abort.invalid'),
    resolveApiKey: async () => 'synthetic-key',
    fetchImpl: async () => new Response(body, { status: 500 }),
  })
  const running = (async () => {
    for await (const _ of adapter.stream({ ...request, signal: abort.signal })) { /* 预期因取消中止 */ }
  })()
  await started.entered
  abort.abort(new Error('caller cancelled'))
  await assert.rejects(running, /caller cancelled/)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(unhandled, [])
})
