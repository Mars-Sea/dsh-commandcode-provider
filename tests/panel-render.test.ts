import { register } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import type { PanelComponentProps } from '../src/client/panel-view.tsx'
import type { SettingsPageState } from '../src/client/settings.ts'
import { panelTextEN } from '../src/client/panel-copy.ts'

register(new URL('./_css-module-loader.mjs', import.meta.url).href)
const { CommandCodeFooterEntry, CommandCodePanel } = await import('../src/client/panel-view.tsx')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function props(close: () => void): PanelComponentProps {
  return {
    useCommandCodeUsage: select => select({ status: 'idle', report: undefined, error: undefined, fetchedAt: undefined }),
    useCommandCodeSettings: select => select({ anyAccountConfigured: false } as SettingsPageState),
    useCommandCodePanelMode: select => select('analysis'),
    useCommandCodeAnalytics: select => select({ status: 'ready' }),
    refreshAnalytics: () => {},
    refresh: () => {},
    close,
    startAutoRefresh: () => () => {},
    open: () => {},
  }
}

function closePanel(panel: ReactTestRenderer) {
  const button = panel.root.findAllByType('button').find(node => node.props.className === 'ccp-close')
  assert.ok(button)
  assert.equal(button.props['aria-label'], panelTextEN('close'))
  act(() => { button.props.onClick() })
}

test('the wide quota card exposes the current rate and switch while the rail stays compact', t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-27T03:30:00Z'))
  const footerProps = {
    ...props(() => {}),
    useCommandCodeSettings: <T,>(select: (state: SettingsPageState) => T) =>
      select({ sidebarQuota: true } as SettingsPageState),
    useCommandCodePrices: <T,>(select: (state: import('../src/client/prices.ts').SessionCostPricesState) => T) =>
      select({ status: 'ready', table: { models: [], peakHours: [[1, 4]] }, error: undefined }),
  }
  let footer!: ReactTestRenderer
  act(() => { footer = create(createElement(CommandCodeFooterEntry, { ...footerProps, wide: true })) })
  t.after(() => act(() => { footer.unmount() }))
  const description = footer.root.findByType('button').props['aria-describedby']
  assert.ok(description)
  const rate = footer.root.findByProps({ id: description })
  assert.deepEqual(rate.findByProps({ className: 'ccp-footRateLabel' }).children, ['Peak'])
  assert.match(JSON.stringify(footer.toJSON()), /30m/)

  act(() => { footer.update(createElement(CommandCodeFooterEntry, { ...footerProps, wide: false })) })
  assert.equal(footer.root.findByType('button').props['aria-describedby'], undefined)
  assert.equal(footer.root.findAllByProps({ id: description }).length, 0)
  assert.equal(footer.root.findAllByProps({ className: 'ccp-railDot ccp-railDotPeak' }).length, 1)
})

test('the compact 2-col footer card places the plan badge after Command Code, tracks monthly in the ring, and keeps only 5h + weekly bars', t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-11-27T08:30:00Z'))
  const report = {
    accounts: [{
      id: 'acc-1',
      label: 'Default',
      configured: true,
      active: true,
      mark: '',
      cooldownUntil: 0,
      report: {
        failures: [],
        plan: { planId: 'pro', name: 'Pro', status: 'active', monthlyCredits: 50, currentPeriodStart: 0, currentPeriodEnd: 0 },
        credits: {
          monthlyCredits: 31.6,
          purchasedCredits: 0,
          freeCredits: 0,
          fiveHour: { used: 2.52, cap: 3, exceeded: false, resetAt: 0 },
          weekly: { used: 2.88, cap: 6, exceeded: false, resetAt: 0 },
        },
      },
    }],
  }
  const footerProps = {
    ...props(() => {}),
    useCommandCodeUsage: <T,>(select: (state: import('../src/client/usage.ts').UsagePageState) => T) =>
      select({ status: 'ready', report, error: undefined, fetchedAt: Date.now() }),
    useCommandCodeSettings: <T,>(select: (state: SettingsPageState) => T) =>
      select({ sidebarQuota: true, anyAccountConfigured: true } as SettingsPageState),
    useCommandCodePrices: <T,>(select: (state: import('../src/client/prices.ts').SessionCostPricesState) => T) =>
      select({ status: 'ready', table: { models: [], peakHours: [[1, 4]] }, error: undefined }),
  }
  let footer!: ReactTestRenderer
  act(() => { footer = create(createElement(CommandCodeFooterEntry, { ...footerProps, wide: true })) })
  t.after(() => act(() => { footer.unmount() }))

  const button = footer.root.findByType('button')
  assert.equal(button.props.className, 'ccp-foot ccp-footCaution')
  const top = footer.root.findByProps({ className: 'ccp-footTop' })
  const topClasses = top.children
    .filter((child): child is import('react-test-renderer').ReactTestInstance => typeof child !== 'string')
    .map(child => child.props.className)
  const nameIdx = topClasses.indexOf('ccp-footName')
  const planIdx = topClasses.indexOf('ccp-footPlan')
  assert.ok(nameIdx >= 0 && planIdx === nameIdx + 1, 'plan badge must appear immediately after Command Code')
  assert.deepEqual(footer.root.findByProps({ className: 'ccp-footPlan' }).children, ['Pro'])
  assert.equal(footer.root.findAllByProps({ className: 'ccp-footCell' }).length, 2)
  assert.equal(footer.root.findAllByProps({ className: 'ccp-footCell ccp-footCellSpan' }).length, 0)
  // Ring tracks monthly credits (37% → dashoffset 45.55 * 0.63 = 28.697), not 5-hour (84%)
  const circles = footer.root.findByProps({ className: 'ccp-glyph' }).findAllByType('circle')
  assert.equal(circles.length, 2)
  assert.equal(circles[1]!.props.strokeDashoffset, '28.696')
  const cautionFill = footer.root.findByProps({ className: 'ccp-footFill ccp-footFillCaution' })
  assert.equal(cautionFill.props.style.transform, 'scaleX(0.84)')
})

test('用量分析和返回按钮在宿主未提供浮层定位 Hook 时仍能渲染', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }))
  let closed = 0
  let panel!: ReactTestRenderer
  await act(async () => { panel = create(createElement(CommandCodePanel, props(() => { closed++ }))) })
  assert.ok(panel.root.findByProps({ className: 'ccp-analysis' }))
  assert.equal(panel.root.findAllByType('button').some(node => node.props.className?.startsWith('ccp-statusPill')), true)
  closePanel(panel)
  assert.equal(closed, 1)
  act(() => { panel.unmount() })
})

test('用量面板渲染失败时仍显示提示并可返回会话', t => {
  t.mock.method(console, 'error', () => {})
  let closed = 0
  let panel!: ReactTestRenderer
  const failing = { ...props(() => { closed++ }), useCommandCodeAnalytics: () => { throw new Error('synthetic render failure') } }
  act(() => { panel = create(createElement(CommandCodePanel, failing)) })
  assert.deepEqual(panel.root.findByProps({ role: 'alert' }).children, [panelTextEN('panelRenderFailed')])
  closePanel(panel)
  assert.equal(closed, 1)
  act(() => { panel.unmount() })
})
