/**
 * 自定义模型名称（issue #121）的共享纯规则：清洗与有效显示名解析。
 * 与 tests/context-window.test.ts 同形，node:test + 零依赖。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { disambiguatedModelNames, effectiveModelName, readModelNames } from '../src/model-names.ts'

test('readModelNames keeps non-blank string entries and trims the value', () => {
  assert.deepEqual(
    readModelNames({ 'deepseek/deepseek-v4.1-flash': '  DeepSeek V4.1 Flash  ', 'xai/grok-4.7': 'Grok' }),
    { 'deepseek/deepseek-v4.1-flash': 'DeepSeek V4.1 Flash', 'xai/grok-4.7': 'Grok' },
  )
})

test('readModelNames drops bad entries and reads an empty map as unset', () => {
  assert.equal(readModelNames(undefined), undefined)
  assert.equal(readModelNames(null), undefined)
  assert.equal(readModelNames([]), undefined)
  assert.equal(readModelNames('names'), undefined)
  assert.equal(readModelNames({}), undefined)
  assert.equal(readModelNames({ '': 'blank id', whitespace: '   ', number: 42, nested: { a: 1 } }), undefined)
  assert.deepEqual(readModelNames({ '': 'blank id', good: 'Name', bad: 42 }), { good: 'Name' })
  // Returns a fresh object; the caller's config is never mutated.
  const source = { m: ' Name ' }
  assert.notStrictEqual(readModelNames(source), source)
  assert.deepEqual(source, { m: ' Name ' })
})

test('effectiveModelName defaults to the catalog name plus (CC)', () => {
  assert.equal(effectiveModelName('DeepSeek V4.1 Flash (latest)', 'deepseek/deepseek-v4.1-flash', undefined), 'DeepSeek V4.1 Flash (latest) (CC)')
  assert.equal(effectiveModelName('Claude Sonnet 5.5', 'claude-sonnet-5-5', {}), 'Claude Sonnet 5.5 (CC)')
})

test('effectiveModelName lets a custom name win, including one without suffixes', () => {
  const options = { modelNames: { 'deepseek/deepseek-v4.1-flash': 'DeepSeek V4.1 Flash' } }
  assert.equal(effectiveModelName('DeepSeek V4.1 Flash (latest)', 'deepseek/deepseek-v4.1-flash', options), 'DeepSeek V4.1 Flash')
  // A model without an entry keeps the default.
  assert.equal(effectiveModelName('Claude Sonnet 5.5', 'claude-sonnet-5-5', options), 'Claude Sonnet 5.5 (CC)')
})

test('effectiveModelName falls back to the bare id for an unknown catalog model', () => {
  assert.equal(effectiveModelName(undefined, 'custom/model', undefined), 'custom/model')
  assert.equal(effectiveModelName(undefined, 'custom/model', { modelNames: { 'custom/model': 'My model' } }), 'My model')
})

test('effectiveModelName re-judges programmatic values that bypass the cleaner', () => {
  const options = { modelNames: { m: '   ' as unknown as string, n: 42 as unknown as string, p: '  Named  ' } }
  assert.equal(effectiveModelName('Catalog', 'm', options), 'Catalog (CC)')
  assert.equal(effectiveModelName('Catalog', 'n', options), 'Catalog (CC)')
  assert.equal(effectiveModelName('Catalog', 'p', options), 'Named')
})

// ---------------------------------------------------------------------------
// 同名模型（issue #149）：按分段公共前后缀提取区分标签
// ---------------------------------------------------------------------------

test('disambiguatedModelNames tags the :free twin that shares a catalog name', () => {
  const names = disambiguatedModelNames([
    { id: 'meta/muse-ember-1.1', name: 'Muse Ember 1.1' },
    { id: 'meta/muse-ember-1.1:free', name: 'Muse Ember 1.1' },
    { id: 'subquadratic/subq-savant-1.4', name: 'SubQ Savant 1.4' },
    { id: 'subquadratic/subq-savant-1.4:free', name: 'SubQ Savant 1.4' },
    { id: 'claude-opus-5', name: 'Claude Opus 5' },
  ])
  assert.equal(names.get('meta/muse-ember-1.1'), 'Muse Ember 1.1')
  assert.equal(names.get('meta/muse-ember-1.1:free'), 'Muse Ember 1.1 (Free)')
  assert.equal(names.get('subquadratic/subq-savant-1.4'), 'SubQ Savant 1.4')
  assert.equal(names.get('subquadratic/subq-savant-1.4:free'), 'SubQ Savant 1.4 (Free)')
  assert.equal(names.get('claude-opus-5'), 'Claude Opus 5')
})

test('disambiguatedModelNames compares on token boundaries instead of splitting words', () => {
  const dates = disambiguatedModelNames([
    { id: 'vendor/model-0902', name: 'Model' },
    { id: 'vendor/model-1019', name: 'Model' },
  ])
  assert.equal(dates.get('vendor/model-0902'), 'Model (0902)')
  assert.equal(dates.get('vendor/model-1019'), 'Model (1019)')

  const sharedInitial = disambiguatedModelNames([
    { id: 'vendor/model-fast', name: 'Model' },
    { id: 'vendor/model-free', name: 'Model' },
  ])
  assert.equal(sharedInitial.get('vendor/model-fast'), 'Model (Fast)')
  assert.equal(sharedInitial.get('vendor/model-free'), 'Model (Free)')

  const sharedRoot = disambiguatedModelNames([
    { id: 'vendor/model-pro', name: 'Model' },
    { id: 'vendor/model-preview', name: 'Model' },
  ])
  assert.equal(sharedRoot.get('vendor/model-pro'), 'Model (Pro)')
  assert.equal(sharedRoot.get('vendor/model-preview'), 'Model (Preview)')
})

test('disambiguatedModelNames keeps 3+ same-name rows distinct without mid-word cuts', () => {
  const chain = disambiguatedModelNames([
    { id: 'foo/bar', name: 'Bar' },
    { id: 'foo/bar:v1', name: 'Bar' },
    { id: 'foo/bar:v1:free', name: 'Bar' },
  ])
  assert.equal(chain.get('foo/bar'), 'Bar')
  assert.equal(chain.get('foo/bar:v1'), 'Bar (V1)')
  assert.equal(chain.get('foo/bar:v1:free'), 'Bar (V1 Free)')

  const siblings = disambiguatedModelNames([
    { id: 'foo/bar', name: 'Bar' },
    { id: 'foo/bar:free', name: 'Bar' },
    { id: 'foo/bar:fast', name: 'Bar' },
  ])
  assert.equal(siblings.get('foo/bar'), 'Bar')
  assert.equal(siblings.get('foo/bar:free'), 'Bar (Free)')
  assert.equal(siblings.get('foo/bar:fast'), 'Bar (Fast)')
})

test('disambiguatedModelNames strips shared suffixes and falls back to raw id on exact token collisions', () => {
  const vendors = disambiguatedModelNames([
    { id: 'anthropic/claude-5', name: 'Claude 5' },
    { id: 'bedrock/claude-5', name: 'Claude 5' },
  ])
  assert.equal(vendors.get('anthropic/claude-5'), 'Claude 5 (Anthropic)')
  assert.equal(vendors.get('bedrock/claude-5'), 'Claude 5 (Bedrock)')

  const separatorOnly = disambiguatedModelNames([
    { id: 'vendor/foo-bar', name: 'Foo Bar' },
    { id: 'vendor/foo_bar', name: 'Foo Bar' },
  ])
  assert.equal(separatorOnly.get('vendor/foo-bar'), 'Foo Bar (vendor/foo-bar)')
  assert.equal(separatorOnly.get('vendor/foo_bar'), 'Foo Bar (vendor/foo_bar)')

  // Duplicate entries of the exact same id do not invent a suffix.
  const duplicate = disambiguatedModelNames([
    { id: 'meta/muse-ember-1.1', name: 'Muse Ember 1.1' },
    { id: 'meta/muse-ember-1.1', name: 'Muse Ember 1.1' },
  ])
  assert.equal(duplicate.get('meta/muse-ember-1.1'), 'Muse Ember 1.1')
})
