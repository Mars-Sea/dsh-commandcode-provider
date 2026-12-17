/**
 * AccountsCard 首屏读取接线的真实渲染测试（node:test + react-test-renderer）。
 *
 * 为什么需要真的渲染：`refreshUsageAuto()` 存在性测试只能证明注入面提供了入口，
 * 证明不了「账户卡片首屏真的走它」。17b2b5d 修过一次「提交说明说走 auto、实现
 * 却停在显式」的错，且没有任何行为测试能发现回退——把组件改回 `onRefresh()` 时
 * 全量测试仍然全绿。这里用真实 React 树钉住两条线：
 *   1. 首屏 effect 必须调用 `onRefreshAuto()`（可被 5 秒窗口合并）；
 *   2. 刷新按钮必须调用 `onRefresh()`（用户点的，永远重新读取）。
 *
 * 运行环境说明：`section.tsx` 会导入宿主的 UI primitives 与 `*.module.css`，
 * 两者在 node 下都不可直接解析，所以先注册 `_css-module-loader.mjs`（它把 CSS
 * 映射为空模块、把 primitives 换成最小替身），再动态 import 组件——静态 import
 * 会提升到 `register()` 调用之前。
 */

import { register } from 'node:module'

register(new URL('./_css-module-loader.mjs', import.meta.url).href)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots'

import type { SettingsCommandCodeKey } from '../src/client/locales.ts'
import { PAGE_CSS } from '../src/client/page-styles.ts'
import type { SettingsPageState, StagedField } from '../src/client/settings.ts'
import { CommandCodeUsageController, USAGE_AUTO_RETRY_LIMIT, USAGE_AUTO_RETRY_MS, type UsagePageState } from '../src/client/usage.ts'
import type { CommandCodeAccountsReport } from '../src/usage-wire.ts'
import type { LoginPageState } from '../src/client/login.ts'
import type { AccountEnrollmentController } from '../src/client/enrollment.ts'
import type { PluginUpdateState, PluginUpdateTarget } from '../src/client/plugin-upgrade.ts'

const { AccountsCard, CommandCodeSettingsPage } = await import('../src/client/section.tsx')

// React 18 的 act 环境标记：不设置会为 effect 打印 "not wrapped in act" 警告。
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function stagedField(): StagedField {
  return { text: '', clear: false, overridden: false, invalid: false, invalidReason: undefined }
}

/** 完整的 SettingsPageState；本用例只关心读取接线，其余字段取空值。 */
function makeState(overrides: Partial<SettingsPageState> = {}): SettingsPageState {
  return {
    available: true,
    writable: true,
    apiKeyConfigured: false,
    apiKeyKnown: true,
    anyAccountConfigured: false,
    apiKeyWritable: true,
    apiKey: stagedField(),
    apiBase: stagedField(),
    requestTimeoutMs: stagedField(),
    streamIdleTimeoutMs: stagedField(),
    transportMaxRetries: stagedField(),
    offloadSeenImagesForCache: stagedField(),
    filterModelsByPlan: stagedField(),
    webSearch: stagedField(),
    showSidebarQuota: stagedField(),
    zdr: stagedField(),
    zdrOverrides: [],
    sidebarQuota: false,
    activeAccount: '',
    accounts: [],
    accountModels: {},
    accountBusy: false,
    accountFailed: undefined,
    pendingCredentialCleanup: [],
    accountEnrollmentRefs: [],
    visibleModels: [],
    visibleModelsAll: true,
    contextWindow: stagedField(),
    maxOutputTokens: stagedField(),
    contextWindowOverrides: [],
    modelNames: [],
    catalogModels: [],
    catalogFailed: false,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    savedCount: 0,
    saveResult: undefined,
    accountResult: undefined,
    credentialRefreshFailed: false,
    ...overrides,
  }
}

const usageIdle: UsagePageState = { status: 'idle', report: undefined, error: undefined, fetchedAt: undefined }
const loginIdle: LoginPageState = {
  phase: 'idle',
  authUrl: undefined,
  userName: undefined,
  keyName: undefined,
  reason: undefined,
  message: undefined,
}

/** 账户卡会接上的动作面；异步操作一律立即成功。 */
const actions = {
  refreshCredentials: () => {},
  cleanup: async () => true,
  rename: async () => true,
  remove: async () => true,
  setKey: async () => true,
  clearKey: async () => true,
  setActive: async () => true,
  setModels: async () => true,
  beginLogin: () => {},
  cancelLogin: () => {},
}

/** 开通控制器在首屏只被 activate/dispose；给一个不会联网的最小替身。 */
const ENROLLMENT_SNAPSHOT = { active: undefined, pending: [] as const, error: undefined }
const enrollment = {
  store: {
    subscribe: () => () => {},
    // React 要求 getSnapshot 返回稳定引用，否则会反复重渲染。
    getSnapshot: () => ENROLLMENT_SNAPSHOT,
  },
  activate: () => {},
  dispose: () => {},
  refresh: async () => {},
} as unknown as AccountEnrollmentController

type CardProps = ComponentProps<typeof AccountsCard>

function makeProps(calls: string[]): CardProps {
  return {
    t: ((key: string) => key) as unknown as Translate<SettingsCommandCodeKey>,
    state: makeState(),
    usage: usageIdle,
    login: loginIdle,
    disabled: false,
    actions,
    onRefresh: () => { calls.push('explicit') },
    onRefreshAuto: () => { calls.push('auto') },
    createEnrollment: () => enrollment,
    expanded: true,
    onToggle: () => {},
  } as unknown as CardProps
}

/** 递归取出一棵 React children 里的纯文本（图标是元素，不能 JSON 序列化）。 */
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node !== null && typeof node === 'object' && 'props' in node) {
    return textOf((node as { props: { children?: unknown } }).props.children)
  }
  return ''
}

/** 找到标题为「刷新」的按钮（`t` 在这里返回 key 本身）。 */
function refreshButton(root: ReactTestRenderer) {
  const button = root.root.findAllByType('button').find((node) =>
    textOf(node.props.children).includes('usageRefresh'))
  assert.ok(button, '账户卡必须有刷新按钮')
  return button
}

test('账户卡片首屏只调用自动路径，不调用显式路径', () => {
  const calls: string[] = []
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, makeProps(calls))) })
  assert.deepEqual(calls, ['auto'], '首屏不是用户点的，必须走可合并的 auto 路径')
  act(() => { root.unmount() })
})

test('账户卡片的刷新按钮走显式路径，不调用自动路径', () => {
  const calls: string[] = []
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, makeProps(calls))) })
  // 首屏那次是 auto；只看按钮点击，先把记录清空。
  calls.length = 0
  act(() => { refreshButton(root).props.onClick({}) })
  assert.deepEqual(calls, ['explicit'], '用户点刷新必须走显式路径，永远重新读取')
  act(() => { root.unmount() })
})

/** 一份最小的可用报告；`failures` 非空即「读到了但有的端点没读到」。 */
function makeReport(failures: string[] = []): CommandCodeAccountsReport {
  return {
    accounts: [{
      id: 'default',
      label: 'Default',
      configured: true,
      active: true,
      mark: '',
      cooldownUntil: 0,
      report: { failures },
    }],
  }
}

/** 报告里的一条账户行；`id` 由宿主给定：有引用名就是引用名，字面量账号是 `account-N`。 */
function reportRow(id: string, label: string): CommandCodeAccountsReport['accounts'][number] {
  return { id, label, configured: true, active: false, mark: '', cooldownUntil: 0, report: { failures: [] } }
}

/** 账户卡一行一个 `cc-accountName`；`t` 返回 key 本身，所以默认行读作 `accountDefault`。 */
function accountLabels(root: ReactTestRenderer): string[] {
  return root.root.findAll((node) => typeof node.type === 'string' && String(node.props.className ?? '').split(' ').includes('cc-accountName'))
    .map((node) => textOf(node.props.children))
}

test('设置文档里没有的按引用名账户不再画成幽灵行', (t) => {
  // 报告是删除之前发出的快照（或镜像还没收到那次变更）。设置文档只承认 B，
  // 把 A 画出来只会得到一行没有重命名、没有移除入口的「幽灵」。
  const props = makeProps([])
  props.state = makeState({ accounts: [{ id: 'B_KEY', ref: 'B_KEY', label: 'B', configured: true, credentialKnown: true, writable: true }] })
  props.usage = {
    status: 'ready', error: undefined, fetchedAt: 1,
    report: { accounts: [makeReport().accounts[0]!, reportRow('B_KEY', 'B'), reportRow('A_KEY', 'A')] },
  }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, props)) })
  t.after(() => { act(() => { root.unmount() }) })
  assert.deepEqual(accountLabels(root), ['accountDefault', 'B'])
})

test('没有引用名的字面量账户仍然靠报告展示', (t) => {
  // 宿主给这类账号编号为 `account-N`，设置文档里没有它们对应的行——它们只能从
  // 报告里来，不能和上面的幽灵行一起被过滤掉。
  const props = makeProps([])
  props.usage = { status: 'ready', error: undefined, fetchedAt: 1, report: { accounts: [makeReport().accounts[0]!, reportRow('account-2', 'Literal')] } }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, props)) })
  t.after(() => { act(() => { root.unmount() }) })
  assert.deepEqual(accountLabels(root), ['accountDefault', 'Literal'])
})

test('设置文档还没到时照常显示报告里的账户行', (t) => {
  // 首屏两次读取不同步：这时「文档里没有」还说明不了任何事，过滤会让行闪一下。
  const props = makeProps([])
  props.state = makeState({ available: false })
  props.usage = { status: 'ready', error: undefined, fetchedAt: 1, report: { accounts: [makeReport().accounts[0]!, reportRow('A_KEY', 'A')] } }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, props)) })
  t.after(() => { act(() => { root.unmount() }) })
  assert.deepEqual(accountLabels(root), ['accountDefault', 'A'])
})

test('错误状态首屏会复检，并按 30 秒节奏继续重试', (t) => {
  // 旧行为是只在 idle 时读一次：一次失败就永久挂在卡片上（用户读作「经常出错」）。
  // 现在 error 也算待复检，节奏由 USAGE_AUTO_RETRY_MS 约束、由 controller 的冷却窗兜底。
  t.mock.timers.enable({ apis: ['setInterval'] })
  const calls: string[] = []
  let root!: ReactTestRenderer
  const props = makeProps(calls)
  props.usage = { status: 'error', report: undefined, error: 'boom', fetchedAt: undefined }
  act(() => { root = create(createElement(AccountsCard, props)) })
  assert.deepEqual(calls, ['auto'], '错误状态首屏就要重新读取，而不是继续显示旧错误')
  act(() => { t.mock.timers.tick(USAGE_AUTO_RETRY_MS) })
  assert.deepEqual(calls, ['auto', 'auto'], '间隔到点再试一次')
  act(() => { root.unmount() })
})

test('部分端点失败的报告同样会进入复检循环', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const calls: string[] = []
  let root!: ReactTestRenderer
  const props = makeProps(calls)
  props.usage = { status: 'ready', report: makeReport(['/v1/usage/summary: HTTP 503']), error: undefined, fetchedAt: 1 }
  act(() => { root = create(createElement(AccountsCard, props)) })
  assert.deepEqual(calls, ['auto'], '不完整的报告值得再要一次')
  act(() => { t.mock.timers.tick(USAGE_AUTO_RETRY_MS) })
  assert.deepEqual(calls, ['auto', 'auto'])
  act(() => { root.unmount() })
})

test('干净的报告不会启动复检循环，也不会额外请求', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const calls: string[] = []
  let root!: ReactTestRenderer
  const props = makeProps(calls)
  props.usage = { status: 'ready', report: makeReport(), error: undefined, fetchedAt: 1 }
  act(() => { root = create(createElement(AccountsCard, props)) })
  assert.deepEqual(calls, [], '数据完整时不该再请求')
  act(() => { t.mock.timers.tick(USAGE_AUTO_RETRY_MS * 3) })
  assert.deepEqual(calls, [], '没有待修的事就没有循环')
  act(() => { root.unmount() })
})

test('复检预算耗尽后停下，把决定权交回用户', (t) => {
  // 循环为抖动而设，不为永久性拒绝而设：失效密钥每 30 秒打一轮（每轮四次上游调用）
  // 没有意义。上限在卡片层，侧边栏面板的 2 分钟 tick 不受影响。
  t.mock.timers.enable({ apis: ['setInterval'] })
  const calls: string[] = []
  let root!: ReactTestRenderer
  const props = makeProps(calls)
  props.usage = { status: 'error', report: undefined, error: 'boom', fetchedAt: undefined }
  act(() => { root = create(createElement(AccountsCard, props)) })
  act(() => { t.mock.timers.tick(USAGE_AUTO_RETRY_MS * (USAGE_AUTO_RETRY_LIMIT + 3)) })
  assert.equal(calls.length, USAGE_AUTO_RETRY_LIMIT, '预算耗尽后不再安排自动请求')
  act(() => { root.unmount() })
})

for (const mode of ['writable', 'read-only', 'busy'] as const) {
  test(`组合配置账户的取消固定入口保留并遵守写入状态：${mode}`, t => {
    const selected = 'composition-account'
    const calls: string[] = []
    const props = makeProps([])
    props.state = makeState({ activeAccount: selected, writable: mode !== 'read-only', accountBusy: mode === 'busy' })
    props.disabled = mode === 'read-only'
    props.usage = {
      status: 'ready', error: undefined, fetchedAt: 1,
      report: { accounts: [
        { ...makeReport().accounts[0]!, active: false },
        { id: selected, label: 'Composition account', configured: true, active: true, mark: '', cooldownUntil: 0, report: { failures: [] } },
      ] },
    }
    props.actions = { ...actions, setActive: async (id: string) => { calls.push(id); return true } }
    let root!: ReactTestRenderer
    act(() => { root = create(createElement(AccountsCard, props)) })
    t.after(() => { act(() => { root.unmount() }) })
    const unpin = root.root.findAllByType('button').find(node => textOf(node.props.children) === 'accountActionUnpin')
    assert.ok(unpin, '凭据只读不应隐藏清除 activeAccount 的配置操作')
    assert.equal(unpin.props.disabled, mode !== 'writable')
    if (mode === 'writable') act(() => { unpin.props.onClick() })
    assert.deepEqual(calls, mode === 'writable' ? [''] : [])
  })
}

test('当前使用账户在用量报告到达后默认展开，用户折叠后不再自动弹开', () => {
  const props = makeProps([])
  props.usage = usageIdle
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, props)) })
  const details = () => root.root.find((node) => node.props.id === 'cc-account-default-details')
  assert.equal(details().props.hidden, true, '报告未到之前没有「当前账户」可展开')

  act(() => {
    root.update(createElement(AccountsCard, {
      ...props,
      usage: { status: 'ready', report: makeReport(), error: undefined, fetchedAt: 1 },
    }))
  })
  assert.equal(details().props.hidden, false, '报告说明 default 正在服务时必须自动展开')

  act(() => { root.root.findAll((node) => node.props.className === 'cc-accountToggle')[0]!.props.onClick() })
  assert.equal(details().props.hidden, true, '用户主动折叠后立即收起')
  act(() => {
    root.update(createElement(AccountsCard, {
      ...props,
      usage: { status: 'ready', report: makeReport(), error: undefined, fetchedAt: 2 },
    }))
  })
  assert.equal(details().props.hidden, true, '报告刷新不能把用户折叠的面板重新弹开')
  act(() => { root.unmount() })
})

test('固定但未服务的账户不与正在服务的账户同时默认展开', () => {
  const props = makeProps([])
  props.state = makeState({
    activeAccount: 'work',
    accounts: [{ id: 'work', ref: 'credential:work', label: '工作', configured: true, credentialKnown: true, writable: true }],
  })
  props.usage = {
    status: 'ready', error: undefined, fetchedAt: 1,
    report: { accounts: [
      { ...makeReport().accounts[0]!, active: true },
      { id: 'work', label: '工作', configured: true, active: false, mark: 'rate-limit', cooldownUntil: 1, report: { failures: [] } },
    ] },
  }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, props)) })
  assert.equal(root.root.find((node) => node.props.id === 'cc-account-default-details').props.hidden, false)
  assert.equal(root.root.find((node) => node.props.id === 'cc-account-work-details').props.hidden, true)
  act(() => { root.unmount() })
})

test('账户头部右侧固定为「快速操作 → 折叠箭头 → ⋯」，箭头仍然能折叠', () => {
  // 2026-11-15 用户反馈：带「恢复自动切换」的卡片把箭头挤到左边，两张卡的头
  // 对不齐（第一张是 箭头⋯，第二张是 箭头恢复自动切换⋯）。现在箭头永远紧挨
  // ⋯，快速操作排在它左边；箭头仍是折叠入口，语义由名称按钮承担，箭头本身
  // 对屏幕阅读器隐藏、不进 Tab 序。
  const selected = 'work'
  const props = makeProps([])
  props.state = makeState({
    activeAccount: selected,
    accounts: [{ id: selected, ref: `credential:${selected}`, label: '工作', configured: true, credentialKnown: true, writable: true }],
  })
  props.usage = {
    status: 'ready', error: undefined, fetchedAt: 1,
    report: { accounts: [
      { ...makeReport().accounts[0]!, active: false },
      { id: selected, label: '工作', configured: true, active: true, mark: '', cooldownUntil: 0, report: { failures: [] } },
    ] },
  }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, props)) })
  const details = (id: string) => root.root.findAll((node) => node.props.id === `cc-account-${id}-details`)

  const heads = root.root.findAll((node) => node.props.className === 'cc-accountHead')
  assert.equal(heads.length, 2)
  const order = (head: (typeof heads)[number]): string[] => head.findAllByType('button').map((button) => {
    if (button.props.className === 'cc-accountToggle') return 'toggle'
    if (button.props['aria-haspopup'] === 'menu') return 'menu'
    if (button.props['aria-hidden'] === 'true') return 'chevron'
    return textOf(button.props.children)
  })

  // 第二张卡被固定：快速操作在箭头左边，箭头永远紧挨 ⋯。
  assert.deepEqual(order(heads[1]!), ['toggle', 'accountActionUnpin', 'chevron', 'menu'])
  // 没有快速操作的卡片顺序不变。
  assert.deepEqual(order(heads[0]!), ['toggle', 'chevron', 'menu'])

  const chevron = heads[1]!.findAllByType('button').find((button) => button.props['aria-hidden'] === 'true')
  assert.ok(chevron, '折叠箭头必须留在头部')
  assert.equal(chevron.props.tabIndex, -1, '重复的折叠入口不进 Tab 序')
  assert.equal(details(selected).length, 1)
  assert.equal(details(selected)[0]!.props.hidden, false, '进入插件时，当前使用账户的详情默认展开')
  act(() => { chevron.props.onClick({}) })
  assert.equal(details(selected)[0]!.props.hidden, true, '点箭头必须真的折叠详情')
  const rotated = root.root.findAll((node) => typeof node.type === 'string' && node.props.className === 'cc-chevronOpen')
  assert.equal(rotated.length, 0, '折叠后箭头要转回来')

  act(() => { root.unmount() })
})

/** 设置页夹具：状态由调用方持有，`update()` 前后要读到最新的一份。 */
function makePageProps(current: () => SettingsPageState): ComponentProps<typeof CommandCodeSettingsPage> {
  const usageReady: UsagePageState = { status: 'ready', report: makeReport(), error: undefined, fetchedAt: 1 }
  return {
    t: ((key: string) => key) as unknown as Translate<SettingsCommandCodeKey>,
    useCommandCodeSettings: <T,>(sel: (s: SettingsPageState) => T) => sel(current()),
    useCommandCodeUsage: <T,>(sel: (s: UsagePageState) => T) => sel(usageReady),
    useCommandCodeLogin: <T,>(sel: (s: LoginPageState) => T) => sel(loginIdle),
    useCommandCodePluginNavigation: <T,>(select: (available: boolean) => T) => select(false),
    useCommandCodePluginUpdate: <T,>(select: (update: PluginUpdateState) => T) => select({ phase: 'idle' }),
    openPluginDetails: () => false,
    findPluginUpdate: async () => undefined,
    applyPluginUpdate: () => false,
    edit: () => {},
    resetField: () => {},
    save: () => {},
    discard: () => {},
    refreshUsage: () => {},
    refreshUsageAuto: () => {},
    refreshCredentials: () => {},
    beginLogin: () => {},
    cancelLogin: () => {},
    createEnrollment: () => ({ ...enrollment, reset: () => {} } as unknown as AccountEnrollmentController),
    renameAccount: async () => true,
    removeAccount: async () => true,
    retryCredentialCleanup: async () => true,
    setAccountKey: async () => true,
    clearAccountKey: async () => true,
    setActiveAccount: async () => true,
    setAccountModels: async () => true,
    editVisibleModels: () => {},
    clearVisibleModels: () => {},
    hideAllVisibleModels: () => {},
    editContextWindowOverrides: () => {},
    editModelNames: () => {},
    editZdrOverrides: () => {},
  }
}

test('设置页只在成功打开用量分析后关闭宿主设置弹窗', () => {
  const calls: string[] = []
  let selected = false
  const props = {
    ...makePageProps(() => makeState()),
    openAnalytics: () => { calls.push('select'); return selected },
    close: () => { calls.push('close') },
  }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(CommandCodeSettingsPage, props)) })
  const action = root.root.findAllByType('button').find(node => textOf(node.props.children) === 'openAnalytics')
  assert.ok(action)
  act(() => { action.props.onClick() })
  assert.deepEqual(calls, ['select'])
  selected = true
  act(() => { action.props.onClick() })
  assert.deepEqual(calls, ['select', 'select', 'close'])
  act(() => { root.unmount() })
})

test('插件详情独立跳转，设置内更新只有确认后才开始', async () => {
  const calls: string[] = []
  const target = { from: '1.0.0', version: '1.1.0', registry: 'https://registry.npmjs.org' }
  let state = makeState()
  let update: PluginUpdateState = { phase: 'idle' }
  let allowed = true
  const props = {
    ...makePageProps(() => state),
    useCommandCodePluginNavigation: <T,>(select: (available: boolean) => T) => select(true),
    useCommandCodePluginUpdate: <T,>(select: (current: PluginUpdateState) => T) => select(update),
    useRemoteAccess: () => allowed,
    findPluginUpdate: async () => target,
    applyPluginUpdate: (confirmed: PluginUpdateTarget) => {
      assert.deepEqual(confirmed, target)
      calls.push('update')
      update = { phase: 'running', target, requestId: 'test', step: 'checking' }
      return true
    },
    openPluginDetails: () => { calls.push('open'); return true },
    close: () => { calls.push('close') },
  }
  let root!: ReactTestRenderer
  const button = (key: string) => root.root.findAllByType('button').find(node => textOf(node.props.children) === key)
  const showsStatus = (key: string) => root.root.findAllByProps({ role: 'status' }).some(node => textOf(node.props.children).includes(key))
  await act(async () => { root = create(createElement(CommandCodeSettingsPage, props)) })
  act(() => { button('pluginDetails')!.props.onClick() })
  assert.deepEqual(calls, ['open', 'close'])

  state = { ...state, dirty: true }
  act(() => { root.update(createElement(CommandCodeSettingsPage, props)) })
  assert.equal(button('pluginUpdateTo')!.props.disabled, true)
  assert.equal(button('pluginDetails')!.props.disabled, false)
  assert.ok(showsStatus('pluginSaveBeforeUpdate'))

  state = { ...state, dirty: false, accountBusy: true }
  act(() => { root.update(createElement(CommandCodeSettingsPage, props)) })
  assert.equal(button('pluginUpdateTo')!.props.disabled, true)
  assert.ok(showsStatus('pluginAccountBusyBeforeUpdate'))
  state = { ...state, accountBusy: false }
  act(() => { root.update(createElement(CommandCodeSettingsPage, props)) })

  act(() => { button('pluginUpdateTo')!.props.onClick() })
  assert.ok(button('pluginUpdateConfirm'))
  act(() => { button('cancel')!.props.onClick() })
  assert.equal(button('pluginUpdateConfirm'), undefined)
  assert.deepEqual(calls, ['open', 'close'])

  act(() => { button('pluginUpdateTo')!.props.onClick() })
  allowed = false
  act(() => { root.update(createElement(CommandCodeSettingsPage, props)) })
  assert.equal(button('pluginUpdateConfirm')!.props.disabled, true)
  assert.deepEqual(calls, ['open', 'close'])
  allowed = true
  await act(async () => { root.update(createElement(CommandCodeSettingsPage, props)) })
  act(() => { button('pluginUpdateConfirm')!.props.onClick() })
  assert.deepEqual(calls, ['open', 'close', 'update'])
  assert.equal(button('pluginUpdateTo'), undefined)
  assert.ok(showsStatus('pluginUpdateChecking'))

  update = { phase: 'finished', target, outcome: 'restart-required' }
  await act(async () => { root.update(createElement(CommandCodeSettingsPage, props)) })
  assert.ok(showsStatus('pluginUpdateRestart'))
  act(() => { root.unmount() })
})

test('方案 A 设置页直接复用原生分组与按需底栏，不挂载顶部重复仪表盘', () => {
  let state = makeState()
  const pageProps = makePageProps(() => state)
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(CommandCodeSettingsPage, pageProps)) })

  // 连接参数已从表单里撤下：设置页不再挂载宿主的 SettingsValueField 文本字段。
  const fieldIds = root.root
    .findAll((node) => typeof node.props['data-cc-settings-field'] === 'string')
    .map((node) => node.props['data-cc-settings-field'] as string)
  assert.deepEqual(fieldIds, [])

  // 四个分组按页面顺序渲染：账户 → 模型显示配置 → 上下文配置 → 高级设置。
  const bodies = root.root
    .findAll((node) => typeof node.props.id === 'string' && /^cc-group-.+-body$/.test(node.props.id))
    .map((node) => ({ id: node.props.id as string, className: String(node.props.className) }))
  assert.deepEqual(
    bodies.map((body) => body.id),
    ['cc-group-accounts-body', 'cc-group-models-body', 'cc-group-context-body', 'cc-group-advanced-body'],
  )
  assert.deepEqual(
    bodies.filter((body) => body.className.includes('cc-accountGroupBody')).map((body) => body.id),
    ['cc-group-accounts-body'],
    '只有账户分组体去掉缩进，其余三组保持原样',
  )

  // 连接参数不再渲染（行为仍由配置层保留）：四个旧输入 id 一个都不在树里。
  const removedIds = ['cc-api-base', 'cc-request-timeout', 'cc-stream-idle-timeout', 'cc-transport-max-retries']
  assert.equal(
    root.root.findAll((node) => removedIds.includes(String(node.props.id))).length,
    0,
    'API 地址与三个网络参数只撤下 UI，不应再挂控件',
  )

  // 高级设置保留四个开关，顺序与需求一致：ZDR → 联网搜索 → 侧边栏额度 → 图片缓存。
  // ZDR 下面是例外模型多选（issue #155）。
  const advancedBody = root.root.find((node) => node.props.id === 'cc-group-advanced-body')
  assert.deepEqual(
    advancedBody.findAll((node) => node.type === 'button' && node.props.role === 'switch').map((node) => node.props['aria-label']),
    ['zdr', 'webSearch', 'showSidebarQuota', 'offloadSeenImagesForCache'],
  )
  assert.equal(
    advancedBody.findAll((node) => node.type === 'button' && node.props.id === 'cc-zdr-overrides').length,
    1,
    '高级设置必须有 ZDR 例外模型选择器',
  )
  // 旧的连接字段（API 地址、超时）仍不在这里；唯一允许的 input 是模型多选
  // 自己的搜索框。
  assert.ok(
    advancedBody.findAll((node) => node.type === 'input')
      .every((node) => node.props['data-cc-search-input'] === true),
    '高级设置里不应再有旧的文本/数字输入',
  )

  // 无未保存改动时不渲染底部保存栏，也没有旧版顶部 StatusStrip。
  assert.equal(root.root.findAll((node) => node.props.className === 'cc-saveFooter').length, 0)
  assert.equal(root.root.findAll((node) => node.props.className === 'cc-statusStrip').length, 0)

  // 点击添加账户按钮后，方式切换由宿主的 SegmentedControl (role="tablist") 承载。
  const addBtn = root.root.findAllByType('button').find((node) => textOf(node.props.children).includes('accountAdd'))
  assert.ok(addBtn, '账户分组必须有添加账户文本按钮')
  act(() => { addBtn.props.onClick() })
  assert.equal(root.root.findAll((node) => node.props.role === 'tablist').length, 1)

  // 草稿进入 dirty 状态后，底部 SettingsForm 风格保存栏按需挂载。
  state = makeState({ dirty: true })
  act(() => { root.update(createElement(CommandCodeSettingsPage, pageProps)) })
  assert.equal(root.root.findAll((node) => node.props.className === 'cc-saveFooter').length, 1)

  act(() => { root.unmount() })
})

/**
 * 账户分组的排版两条铁律（2026-11-15 用户反馈）：
 *   1. 账户卡片和「添加账户／用量分析」那一行跟上方的分组行同宽（去掉分组体的
 *      22px 缩进），但下面三个分组不动；
 *   2. 「添加账户」不再是紧贴最后一张卡片的一行，间距与卡片之间一致（8px）。
 *
 * 这两条只有「组件挂上 cc-accountGroupBody」+「样式表里的规则排在默认缩进之后」
 * 同时成立才生效：任何一半丢掉都不会报错，只会静默回到旧版排版。
 */
test('账户分组体铺满整栏，并与上方卡片保持同一 8px 间距', () => {
  const rule = /\.cc-accountGroupBody\{([^}]*)\}/.exec(PAGE_CSS)
  assert.ok(rule, '样式表必须提供铺满整栏的账户分组体规则')
  assert.match(rule[1]!, /(?:^|;)padding-left:0(?:;|$)/, '铺满整栏靠去掉分组体默认的 22px 缩进')
  assert.match(rule[1]!, /(?:^|;)gap:8px(?:;|$)/, '卡片与下方操作行之间留出和卡片间距一致的 8px')
  assert.ok(
    PAGE_CSS.indexOf('.cc-accountGroupBody{') > PAGE_CSS.indexOf('.cc-groupBody{'),
    '同特异性下后者胜出：这条规则必须排在 .cc-groupBody 之后，否则 22px 缩进会盖回来',
  )
})

/**
 * 模型显示配置 / 上下文配置的排版：
 *   1. 两个分组分开：显示范围与显示名称在前，上下文长度与单轮输出在后；
 *   2. 上下文组内顺序：自定义上下文长度 → 专属上下文长度 → 单轮输出上限；
 *   3. 每张表一行表头：标题 + 条目数 + 右端「添加」；空列表下面是说明。
 */
test('模型显示与上下文分组的顺序、表头与行内重置', () => {
  const overridden = { text: 'false', clear: false, overridden: true, invalid: false, invalidReason: undefined }
  const state = makeState({ filterModelsByPlan: overridden })
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(CommandCodeSettingsPage, makePageProps(() => state))) })

  const blocks = root.root
    .findAll((node) => typeof node.props.className === 'string' && node.props.className.startsWith('cc-block'))
    .map((node) => node.props.className as string)
  assert.deepEqual(
    blocks,
    ['cc-block cc-list', 'cc-block cc-blockRows', 'cc-block cc-list', 'cc-block cc-blockRows'],
    '显示名称表在前；上下文组依次是长度字段、专属列表、输出上限',
  )

  // 默认预算的两个字段是真正的行：标签和输入框在同一行、输入框走行式宽度。
  const rowInputs = root.root.findAll((node) => node.type === 'input' && String(node.props.className).includes('cc-fieldRowInput'))
  assert.deepEqual(rowInputs.map((node) => node.props.id), ['cc-context-window', 'cc-max-output-tokens'])
  for (const input of rowInputs) {
    const row = root.root.findAll((node) => node.props.className === 'cc-row').find((candidate) =>
      candidate.findAll((child) => child.props.id === input.props.id).length > 0)
    assert.ok(row, `${String(input.props.id)} 必须在行里，而不是标签在上、输入在下`)
    assert.equal(row.findAll((child) => child.type === 'label' && child.props.htmlFor === input.props.id).length, 1)
  }

  // 页面顺序先模型名称表、后上下文表；两张表都带条目数与「添加」。
  const heads = root.root.findAll((node) => node.props.className === 'cc-listHead')
  assert.equal(heads.length, 2, '两张每模型表各有一个表头行')
  assert.match(textOf(heads[0]!.props.children), /modelNamesTitle.*listCountMany.*modelNamesAdd/)
  assert.match(textOf(heads[1]!.props.children), /contextOverridesTitle.*listCountMany.*contextOverrideAdd/)
  const hints = root.root.findAll((node) => node.props.className === 'cc-listHint').map((node) => textOf(node.props.children))
  assert.deepEqual(hints, ['modelNamesEmpty', 'contextOverrideEmpty'], '空列表要说清「空＝跟随默认」')

  const controlRows = root.root.findAll((node) => node.props.className === 'cc-rowControl')
  const filterRow = controlRows.find((row) =>
    row.findAll((node) => node.type === 'button' && node.props.className === 'cc-resetLink').length === 1)
  assert.ok(filterRow, '重置必须落在控制列里，和开关同一格')
  assert.equal(
    root.root.findAll((node) => node.props['data-tone'] === 'neutral' && textOf(node.props.children) === 'overridden').length,
    0,
    '标签行不再挂「已自定义」胶囊：状态由重置按钮本身表达',
  )

  act(() => { root.unmount() })
})

test('自定义显示范围：取消全选收敛为「一个都不显示」，不是回到显示全部', () => {
  // 空白名单的含义是「显示全部」，所以下拉把「一个都不选」当成 list=[] 提交时，
  // 卡片会当场又全选回去：点「取消全选」看着毫无反应，而收窄到几个模型的范围
  // 反而被放宽成全部。这里钉住真实点击路径：批量取消必须走 onEmpty（收敛为全不
  // 显示），而不是 editVisibleModels([])（显示全部）。
  const calls: string[] = []
  const state = () => makeState({
    catalogModels: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    visibleModels: ['a', 'b'],
    visibleModelsAll: true,
  })
  const props = {
    ...makePageProps(state),
    editVisibleModels: (ids: string[]) => { calls.push(`list:${ids.join(',')}`) },
    clearVisibleModels: () => { calls.push('all') },
    hideAllVisibleModels: () => { calls.push('none') },
  }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(CommandCodeSettingsPage, props)) })
  const anchor = root.root.findAll((node) => node.type === 'button' && node.props.id === 'cc-visible-models')[0]
  assert.ok(anchor, '可见范围下拉必须挂在固定 id 上')
  act(() => { anchor.props.onClick() })
  const entries = root.root.findAll((node) => node.props['data-cc-menu-item'] === true)
  const deselectAll = entries.find((node) => textOf(node.props.children) === 'modelDeselectAll')
  assert.ok(deselectAll, '全选状态下批量入口应当显示「取消全选」')
  act(() => { deselectAll.props.onClick() })
  assert.deepEqual(calls, ['none'])
  act(() => { root.unmount() })
})

test('自定义显示范围：搜索框由弹层承载，输入可见、可清除，选中模型后自动清空', () => {
  // 搜索框曾挂在 Menu 的 anchor（触发区）里：弹层是按锚点测量定位的，而输入框在
  // open 之后才挂载，于是被弹层压住——输入的文字看不见，选中模型后也够不着去删。
  // 现在改用宿主 Menu 自带的 search 契约（输入框在弹层内部），这里钉住三条：
  // 输入立即可见、清除按钮真的清空、选中后搜索词自动归零。
  const picked: string[][] = []
  const state = () => makeState({
    catalogModels: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }],
    visibleModels: ['a', 'b', 'c'],
    visibleModelsAll: true,
  })
  const props = { ...makePageProps(state), editVisibleModels: (ids: string[]) => { picked.push(ids) } }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(CommandCodeSettingsPage, props)) })
  act(() => { root.root.findAll((n) => n.type === 'button' && n.props.id === 'cc-visible-models')[0]!.props.onClick() })

  const searchInput = () => root.root.findAll((n) => n.props['data-cc-search-input'] === true)[0]
  assert.ok(searchInput(), '弹层里必须有一个受控搜索框')
  assert.equal(searchInput()!.props.value, '')
  assert.equal(
    root.root.findAll((n) => n.props['data-cc-search-clear'] === true).length,
    0,
    '空搜索不显示清除按钮：输入框右侧的 X 不该被误认成弹窗关闭按钮',
  )
  act(() => { searchInput()!.props.onChange({ target: { value: 'glm' } }) })
  assert.equal(searchInput()!.props.value, 'glm', '输入的文字必须回显在框里')
  // 没有匹配时由弹层的空态行说明，而不是渲染我们自己的空行。
  assert.equal(root.root.findAll((n) => n.props['data-cc-search-empty'] === true).length, 1)

  const clearButton = root.root.findAll((n) => n.props['data-cc-search-clear'] === true)[0]
  assert.ok(clearButton, '有搜索内容时才显示清除按钮')
  assert.equal(clearButton.props['aria-label'], 'modelSearchClear')
  act(() => { clearButton.props.onClick() })
  assert.equal(searchInput()!.props.value, '', '清除按钮必须真的清空搜索词')

  // 选中一个模型后，搜索词跟着归零，下一次挑选不用先手动删字。
  act(() => { searchInput()!.props.onChange({ target: { value: 'b' } }) })
  const row = root.root.findAll((n) => n.props['data-cc-menu-item'] === true)
    .find((node) => textOf(node.props.children) === 'B')
  assert.ok(row, '搜索后必须只留下匹配的行')
  act(() => { row!.props.onClick() })
  assert.deepEqual(picked, [['a', 'c']], '点行是把该项从选择里移除')
  assert.equal(searchInput()!.props.value, '', '选中后搜索词必须自动清空')
  act(() => { root.unmount() })
})

test('ZDR 例外模型：选项标注是否支持 ZDR，多选把选中的模型 id 交给控制器（issue #155）', () => {
  const picked: string[][] = []
  const state = () => makeState({
    catalogModels: [
      { id: 'a', name: 'A', zdr: true },
      { id: 'b', name: 'B', zdr: false },
    ],
    zdrOverrides: ['a'],
  })
  const props = { ...makePageProps(state), editZdrOverrides: (ids: string[]) => { picked.push(ids) } }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(CommandCodeSettingsPage, props)) })
  const anchor = root.root.findAll((node) => node.type === 'button' && node.props.id === 'cc-zdr-overrides')[0]
  assert.ok(anchor, 'ZDR 例外模型下拉必须挂在固定 id 上')
  // The stub Menu renders its rows regardless of `open`; scope the search to
  // THIS dropdown's menu so another model editor's row is not clicked.
  let menu = anchor.parent
  while (menu !== null && menu.props['data-cc-menu'] !== true) menu = menu.parent
  assert.ok(menu, 'ZDR 例外模型选择器必须被 Menu 包住')
  act(() => { anchor.props.onClick() })
  const rows = menu.findAll((node) => node.props['data-cc-menu-item'] === true)
  const rowA = rows.find((node) => textOf(node.props.children).includes('A'))
  const rowB = rows.find((node) => textOf(node.props.children).includes('B'))
  assert.ok(rowA, '例外模型下拉必须列出目录模型')
  assert.ok(rowB, '例外模型下拉必须列出目录模型')
  assert.ok(textOf(rowA.props.children).includes('zdrSupportedTag'), '支持 ZDR 的模型要带标记')
  assert.ok(textOf(rowB.props.children).includes('zdrUnsupportedTag'), '不支持 ZDR 的模型要带标记')
  act(() => { rowB.props.onClick() })
  assert.deepEqual(picked, [['a', 'b']], '点第二项后应把完整的例外集合交给 editZdrOverrides')
  assert.equal(
    menu.findAll((node) => node.props['data-cc-search-input'] === true)[0]?.props.value,
    '',
    '选中后搜索词应自动清空',
  )
  // Only the ZDR exception picker opts into the capability labels; the same
  // model list elsewhere on the page stays unlabelled.
  const visibleAnchor = root.root.findAll((node) => node.type === 'button' && node.props.id === 'cc-visible-models')[0]
  let visibleMenu = visibleAnchor!.parent
  while (visibleMenu !== null && visibleMenu.props['data-cc-menu'] !== true) visibleMenu = visibleMenu.parent
  assert.ok(visibleMenu)
  const visibleRows = visibleMenu.findAll((node) => node.props['data-cc-menu-item'] === true)
  assert.ok(visibleRows.some((node) => textOf(node.props.children).includes('A')))
  assert.ok(visibleRows.every((node) => !textOf(node.props.children).includes('zdrSupportedTag')))
  act(() => { root.unmount() })
})

test('账户卡片存在今日汇总时以单条紧凑统计配合今日/本账期切换展示', () => {
  const props = makeProps([])
  props.state = makeState({ anyAccountConfigured: true, apiKeyConfigured: true })
  props.usage = {
    status: 'ready',
    error: undefined,
    fetchedAt: Date.parse('2026-12-10T01:30:00Z'),
    report: {
      accounts: [{
        id: 'default',
        label: 'Default',
        configured: true,
        active: true,
        mark: '',
        cooldownUntil: 0,
        report: {
          failures: [],
          todayUsage: {
            totalCount: 18,
            completedCount: 18,
            failedCount: 0,
            totalCost: 0.2631,
            totalCredits: 0.26,
            totalTokensIn: 3_380_000,
            totalTokensOut: 64_000,
            successRate: 100,
            periodBasis: 'billing-period',
            periodStart: Date.parse('2026-12-09T16:00:00.000Z'),
          },
          usage: {
            totalCount: 120,
            completedCount: 119,
            failedCount: 1,
            totalCost: 12.34,
            totalCredits: 12.34,
            totalTokensIn: 10_000_000,
            totalTokensOut: 500_000,
            successRate: 99.2,
            periodBasis: 'billing-period',
          },
        },
      }],
    },
  }
  let root!: ReactTestRenderer
  act(() => { root = create(createElement(AccountsCard, props)) })
  assert.equal(root.root.findAll((node) => node.props.className === 'cc-usageHeroSpend').length, 1, '只渲染一个对称消费区，不垂直堆叠两条')
  const segButtons = root.root.findAll((node) => node.type === 'button' && String(node.props.className).includes('cc-usageSegBtn'))
  assert.deepEqual(segButtons.map((b) => textOf(b.props.children)), ['usageToday', 'usagePeriodSection'])
  // 消费列自己的标签说明这列数字是今日花费；切换按钮只写作用域（今日/本账期）。
  const statsHead = root.root.findAll((node) => node.props.className === 'cc-usageStatsHead')
  assert.equal(statsHead.length, 1)
  const spendLabels = statsHead[0]!.findAll((node) => node.props.className === 'cc-balanceLabel')
  assert.deepEqual(spendLabels.map((node) => textOf(node.props.children)), ['usageTodaySpend'])
  const todayValues = root.root.findAll((node) => node.props.className === 'cc-balanceValue')
  assert.equal(textOf(todayValues.at(-1)?.props.children), '$0.26')
  assert.equal(todayValues.at(-1)?.props.title, '$0.2631')
  assert.match(JSON.stringify(root.toJSON()), /3\.4M/)
  act(() => { segButtons[1]!.props.onClick() })
  const periodValues = root.root.findAll((node) => node.props.className === 'cc-balanceValue')
  assert.equal(textOf(periodValues.at(-1)?.props.children), '$12.34')
  assert.equal(periodValues.at(-1)?.props.title, undefined)
  act(() => { root.unmount() })
})

for (const partial of [false, true]) {
  test('真实 loading 状态不能重置自动复检预算，部分失败=' + partial, async t => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
    let calls = 0, release!: () => void
    const controller = new CommandCodeUsageController({
      async report() {
        calls++
        await new Promise<void>(resolve => { release = resolve })
        if (!partial) throw new Error('offline')
        const value = makeReport()
        value.accounts[0]!.report.failures.push('offline')
        return { ok: true, value }
      },
      async models() { throw new Error('unexpected') },
    })
    const props = makeProps([])
    props.onRefresh = () => { void controller.refresh() }
    props.onRefreshAuto = () => { void controller.refresh({ auto: true }) }
    let root!: ReactTestRenderer
    act(() => { root = create(createElement(AccountsCard, props)) })
    const update = () => root.update(createElement(AccountsCard, { ...props, usage: controller.state() }))
    const off = controller.subscribe(update)
    act(update)
    for (let i = 0; i < 12; i++) {
      await act(async () => { release() })
      act(() => { t.mock.timers.tick(USAGE_AUTO_RETRY_MS) })
    }
    assert.equal(calls, USAGE_AUTO_RETRY_LIMIT)
    act(() => { refreshButton(root).props.onClick({}) })
    assert.equal(calls, USAGE_AUTO_RETRY_LIMIT + 1)
    await act(async () => { release() })
    act(() => { t.mock.timers.tick(USAGE_AUTO_RETRY_MS) })
    assert.equal(calls, USAGE_AUTO_RETRY_LIMIT + 2)
    await act(async () => { release() })
    off()
    act(() => { root.unmount() })
    t.mock.timers.tick(USAGE_AUTO_RETRY_MS * 2)
    assert.equal(calls, USAGE_AUTO_RETRY_LIMIT + 2)
    controller.dispose()
  })
}
