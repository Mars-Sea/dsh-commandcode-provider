import { readFileSync } from 'node:fs'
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


/**
 * Source facts for the hook-order contract.
 *
 * A component that returns early and THEN calls a hook renders a different
 * number of hooks depending on the branch, so React throws #310 (`Rendered
 * more hooks than during the previous render`) the moment the branch flips.
 * The slot shell contains that crash by dropping the entry — the surface does
 * not blink, it disappears for good. The quota card hit exactly this: it
 * returned null while hidden, with three `useState`, a `useCallback` and a
 * `useId` below that return, so hiding then showing it killed the card.
 *
 * `react-test-renderer` did NOT reproduce the crash here (its `update()` kept
 * the render green on the buggy source), so a render-based regression test
 * would have been a false green. This is a static read of the component
 * body instead: it fails on the buggy shape without depending on React's
 * runtime strictness.
 */
const PANEL_VIEW_SOURCE = readFileSync(new URL('../src/client/panel-view.tsx', import.meta.url), 'utf8')

/** A `useXxx(` call in value position, excluding type-only mentions and JSX props. */
const HOOK_CALL_RE = /\buse[A-Z][A-Za-z0-9]*\s*[(<]/u

/**
 * Every `export function Component(...)` body in `panel-view.tsx`, as
 * `{ name, lines }` — brace-balanced so a nested function's hooks are not
 * attributed to the component that contains it.
 */
function componentBodies(source: string): Array<{ name: string, lines: string[] }> {
  const bodies: Array<{ name: string, lines: string[] }> = []
  const starts = [...source.matchAll(/^export function ([A-Z][A-Za-z0-9]*)\(/gmu)]
  for (const start of starts) {
    const open = source.indexOf('{', start.index)
    if (open < 0) continue
    let depth = 0
    for (let at = open; at < source.length; at++) {
      if (source[at] === '{') depth++
      else if (source[at] === '}') {
        depth--
        if (depth === 0) {
          bodies.push({ name: start[1]!, lines: source.slice(open, at + 1).split('\n') })
          break
        }
      }
    }
  }
  return bodies
}

test('no component in the quota panel calls a hook after an early return (React #310 guard)', () => {
  const offenders: string[] = []
  for (const body of componentBodies(PANEL_VIEW_SOURCE)) {
    // Only a TOP-LEVEL return ends a render; one nested in a callback or a JSX
    // branch does not change this render's hook count. A single-line guard
    // (`if (!visible) return null`) is just as fatal as a bare `return`, and it
    // is the shape this component actually used — matching only `^return` is
    // what made the first version of this guard green on the buggy source.
    let returned = false
    let depth = 0
    for (const line of body.lines) {
      const atTopLevel = depth === 1
      const trimmed = line.trim()
      const returnsHere = atTopLevel && /^(?:if\s*\([^)]*\)\s*)?return\b/u.test(trimmed)
      // Count braces BEFORE branching on this line: a `continue` here would skip
      // the bookkeeping and desynchronize every later line's depth.
      const opens = [...line].filter((ch) => ch === '{').length
      const closes = [...line].filter((ch) => ch === '}').length
      if (returnsHere) {
        if (returned) { depth += opens - closes; break }
        returned = true
      } else if (returned && atTopLevel && HOOK_CALL_RE.test(trimmed)) {
        offenders.push(`${body.name}: ${trimmed.slice(0, 80)}`)
      }
      depth += opens - closes
    }
  }
  assert.deepEqual(offenders, [], 'a hook below an early return makes the hook count branch-dependent')
})

test('footer card and quota panel render today spend and tokens when todayUsage is present', t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-10T01:30:00Z'))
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
        todayUsage: {
          totalCount: 60,
          completedCount: 60,
          failedCount: 0,
          totalCost: 0.2631,
          totalCredits: 0.26,
          totalTokensIn: 3_380_000,
          totalTokensOut: 64_000,
          successRate: 100,
          periodBasis: 'billing-period',
          periodStart: Date.parse('2026-12-09T16:00:00.000Z'),
        },
      },
    }],
  }
  const baseProps = {
    ...props(() => {}),
    useCommandCodePanelMode: <T,>(select: (mode: 'quota' | 'analysis') => T) => select('quota'),
    useCommandCodeUsage: <T,>(select: (state: import('../src/client/usage.ts').UsagePageState) => T) =>
      select({ status: 'ready', report, error: undefined, fetchedAt: Date.now() }),
    useCommandCodeSettings: <T,>(select: (state: SettingsPageState) => T) =>
      select({ sidebarQuota: true, anyAccountConfigured: true } as SettingsPageState),
    useCommandCodePrices: <T,>(select: (state: import('../src/client/prices.ts').SessionCostPricesState) => T) =>
      select({ status: 'ready', table: { models: [], peakHours: [[1, 4]] }, error: undefined }),
  }
  let footer!: ReactTestRenderer
  act(() => { footer = create(createElement(CommandCodeFooterEntry, { ...baseProps, wide: true })) })
  t.after(() => act(() => { footer.unmount() }))
  // The plan arrived without the billing balance: the card leads with the dash
  // (muted, never an invented $0.00) and today's spend follows it.
  assert.deepEqual(footer.root.findByProps({ className: 'ccp-footHeroCost ccp-footHeroCostMuted' }).children, ['—'])
  assert.deepEqual(footer.root.findAllByProps({ className: 'ccp-footHeroTag' }).map((node) => node.children), [['Remaining'], ["Today's spend"]])
  assert.deepEqual(footer.root.findByProps({ className: 'ccp-footHeroTodayCost' }).children, ['$0.26'])
  assert.equal(footer.root.findAllByProps({ className: 'ccp-footHeroTokens' }).length, 0, 'tokens leave the card for the hover panel')
  assert.equal(footer.root.findAllByProps({ className: 'ccp-footAmount' }).length, 0, 'Option B keeps 2-col bars to 2 lines when the hero is present')

  let panel!: ReactTestRenderer
  act(() => { panel = create(createElement(CommandCodePanel, baseProps)) })
  t.after(() => act(() => { panel.unmount() }))
  const json = JSON.stringify(panel.toJSON())
  assert.match(json, /Today's usage/)
  assert.match(json, /\$0\.2631/)
  assert.match(json, /3\.4M/)

  // When both todayUsage and billing-period usage exist, the card renders one
  // compact block with a Today / Period segmented toggle instead of two stacked blocks.
  const bothReport = {
    accounts: [{
      ...report.accounts[0]!,
      report: {
        ...report.accounts[0]!.report,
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
  }
  act(() => {
    panel.update(createElement(CommandCodePanel, {
      ...baseProps,
      useCommandCodeUsage: <T,>(select: (state: import('../src/client/usage.ts').UsagePageState) => T) =>
        select({ status: 'ready', report: bothReport, error: undefined, fetchedAt: Date.now() }),
    }))
  })
  assert.equal(panel.root.findAllByProps({ className: 'ccp-hero' }).length, 1)
  const segButtons = panel.root.findAll((node) => node.type === 'button' && String(node.props.className).includes('ccp-segBtn'))
  assert.equal(segButtons.length, 2)
  assert.match(JSON.stringify(panel.toJSON()), /\$0\.2631/)
  act(() => { segButtons[1]!.props.onClick() })
  assert.match(JSON.stringify(panel.toJSON()), /\$12\.3400/)
})
