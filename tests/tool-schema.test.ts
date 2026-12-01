/** Tool JSON Schema sanitization tests (surrogate patterns & Google non-root $ref). */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inlineGoogleSchemaRefs, isGoogleModel, patternNamesSurrogate, stripSurrogatePatterns } from '../src/tool-schema.ts'

test('patternNamesSurrogate catches UTF-16 surrogate escapes and raw surrogates, skips escaped backslashes', () => {
  assert.equal(patternNamesSurrogate('^[^\\uD800-\\uDFFF]*$'), true)
  assert.equal(patternNamesSurrogate('\\u{D800}'), true)
  assert.equal(patternNamesSurrogate('\\x{dfff}'), true)
  assert.equal(patternNamesSurrogate('foo\uD800bar'), true)
  assert.equal(patternNamesSurrogate('^\\\\uD800$'), false, 'escaped backslash before uD800 is literal text')
  assert.equal(patternNamesSurrogate('^[a-z0-9_-]+$'), false)
})

test('stripSurrogatePatterns removes surrogate pattern keywords without touching properties named pattern', () => {
  const schema = {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'file path',
        pattern: '^[^\\uD800-\\uDFFF]*$',
      },
      pattern: {
        type: 'string',
        description: 'ripgrep regex',
        pattern: '^.+$',
      },
      nested: {
        anyOf: [
          { type: 'string', pattern: '\\u{D900}' },
          { type: 'null' },
        ],
      },
    },
  }
  const cleaned = stripSurrogatePatterns(schema)
  assert.notEqual(cleaned, schema)
  assert.deepEqual(cleaned.properties.path, { type: 'string', description: 'file path' })
  assert.deepEqual(cleaned.properties.pattern, { type: 'string', description: 'ripgrep regex', pattern: '^.+$' })
  assert.deepEqual(cleaned.properties.nested.anyOf, [{ type: 'string' }, { type: 'null' }])
})

test('stripSurrogatePatterns returns the identical reference when nothing needs stripping', () => {
  const clean = { type: 'object', properties: { q: { type: 'string', pattern: '^[a-z]+$' } } }
  assert.equal(stripSurrogatePatterns(clean), clean)
})

test('inlineGoogleSchemaRefs inlines non-root $ref while preserving root $defs/$definitions refs', () => {
  const schema = {
    type: 'object',
    $defs: {
      Tag: { type: 'string' },
    },
    properties: {
      func: {
        type: 'object',
        properties: {
          triggers: {
            type: 'array',
            items: { type: 'object', properties: { kind: { type: 'string' } } },
          },
        },
      },
      extraTrigger: {
        $ref: '#/properties/func/properties/triggers/items',
        description: 'reused trigger item',
      },
      tag: {
        $ref: '#/$defs/Tag',
      },
    },
  }
  const out = inlineGoogleSchemaRefs(schema)
  assert.deepEqual(out.properties.extraTrigger, {
    type: 'object',
    properties: { kind: { type: 'string' } },
    description: 'reused trigger item',
  })
  assert.deepEqual(out.properties.tag, { $ref: '#/$defs/Tag' })
})

test('inlineGoogleSchemaRefs terminates cleanly on self-referential $ref cycles', () => {
  const schema = {
    type: 'object',
    properties: {
      node: {
        type: 'object',
        properties: {
          child: { $ref: '#/properties/node', description: 'recursive child' },
        },
      },
    },
  }
  const out = inlineGoogleSchemaRefs(schema)
  const child = (out.properties.node as { properties: { child: Record<string, unknown> } }).properties.child
  assert.equal(child.type, 'object')
  assert.equal(child.description, 'recursive child')
})

test('isGoogleModel matches google/* and */gemini* models only', () => {
  assert.equal(isGoogleModel('google/gemini-3.8-flash'), true)
  assert.equal(isGoogleModel('gemini-2.5-pro'), true)
  assert.equal(isGoogleModel('deepseek/deepseek-v4.1-flash'), false)
  assert.equal(isGoogleModel('claude-sonnet-5'), false)
  assert.equal(isGoogleModel(undefined), false)
})
