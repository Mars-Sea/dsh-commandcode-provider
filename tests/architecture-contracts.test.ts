/**
 * Architecture & boundary contract tests (node:test, zero extra deps).
 *
 * Enforces repository invariants as executable CI checks instead of prose:
 *   - Host public exports (`name`, `inject`, `Config`, `apply`) & `cordis.patch.yml`
 *   - Real `Config` schema volatile + secret/credential-ref declarations
 *   - Forbidden seams (no pi/OMP auth-file scanning, no approval/systemone hook)
 *   - Module & bundle boundaries (Cordis-free adapter, structural TUI seam,
 *     no capabilities snapshot in browser bundle, single Typert augmentation,
 *     no bare nested `ctx.remote.<ns>` reads, no occupied single-slot hijacks)
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import * as hostEntry from '../src/index.ts'

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
const SRC_ROOT = join(REPO_ROOT, 'src')

function walkSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkSourceFiles(full))
    else if (/\.(?:ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out.sort()
}

/** Strip line and block comments so regex guards check executable code & literals. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

const ALL_SRC_FILES = walkSourceFiles(SRC_ROOT)
const CLIENT_SRC_FILES = ALL_SRC_FILES.filter((file) => relative(SRC_ROOT, file).startsWith('client/'))

test('Host entrypoint preserves public Harness loader exports', () => {
  assert.equal(hostEntry.name, 'llm-commandcode')
  assert.deepEqual(hostEntry.inject, ['llm'])
  assert.equal(typeof hostEntry.Config, 'function')
  assert.equal(typeof hostEntry.apply, 'function')
})

test('cordis.patch.yml pins the scoped quoted package name and settings id', () => {
  const patch = readFileSync(join(REPO_ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /^\s*-\s*id:\s*llm-commandcode\s*$/m)
  // Unquoted `@` starts a YAML reserved indicator and fails parsing; unscoped
  // names fail pnpm resolution on boot.
  assert.match(patch, /^\s*name:\s*"@mars-sea\/dsh-commandcode-provider"\s*$/m)
  assert.match(patch, /^\s*apiKeyEnv:\s*COMMANDCODE_API_KEY\s*$/m)
})

test('Config schema marks every top-level field volatile except the composition-only apiKey secret', () => {
  const dict = (hostEntry.Config as unknown as {
    dict: Record<string, { meta?: { volatile?: boolean; role?: string }; inner?: { dict?: Record<string, { meta?: { role?: string } }> } }>
  }).dict
  assert.ok(dict && typeof dict === 'object', 'Config must expose a schemastery object dict')

  const keys = Object.keys(dict)
  assert.ok(keys.includes('apiKey'), 'Config must declare apiKey')
  assert.ok(keys.includes('apiKeyEnv'), 'Config must declare apiKeyEnv')

  for (const [field, schema] of Object.entries(dict)) {
    if (field === 'apiKey') {
      assert.notEqual(schema.meta?.volatile, true, 'apiKey must stay non-volatile (composition-only secret)')
      assert.equal(schema.meta?.role, 'secret', 'apiKey must declare role("secret")')
    } else {
      assert.equal(
        schema.meta?.volatile,
        true,
        `Config.${field} must be marked volatile so settings writes reach the live fiber without remount`,
      )
    }
  }
  assert.equal(dict.apiKeyEnv?.meta?.role, 'credential-ref', 'apiKeyEnv must declare role("credential-ref")')
  assert.equal(
    dict.accounts?.inner?.dict?.apiKey?.meta?.role,
    'secret',
    'accounts[].apiKey must declare role("secret")',
  )
  assert.equal(
    dict.accounts?.inner?.dict?.apiKeyEnv?.meta?.role,
    'credential-ref',
    'accounts[].apiKeyEnv must declare role("credential-ref")',
  )
})

test('source code never scans pi or OMP credential files', () => {
  const forbidden = [
    /['"`][^'"`]*\/\.pi\/[^'"`]*['"`]/,
    /['"`][^'"`]*\/\.omp\/[^'"`]*['"`]/,
    /['"`]\.pi['"`]/,
    /['"`]\.omp['"`]/,
    /pi-coding-agent/,
    /agent\/auth\.json/,
  ]
  const offenders: string[] = []
  for (const file of ALL_SRC_FILES) {
    const code = stripComments(readFileSync(file, 'utf8'))
    for (const pattern of forbidden) {
      if (pattern.test(code)) offenders.push(`${relative(REPO_ROOT, file)} matched ${pattern}`)
    }
  }
  assert.deepEqual(offenders, [], `Forbidden pi/OMP auth-file scanning detected:\n${offenders.join('\n')}`)
})

test('plugin stays out of the approval and System One decision paths', () => {
  const forbidden = [
    /['"`]approval\/request['"`]/,
    /['"`]tools\/pre-execute['"`]/,
    /\/provider\/v1\/systemone/,
    /inject\s*\(\s*\[[^\]]*['"`]approval['"`]/,
  ]
  const offenders: string[] = []
  for (const file of ALL_SRC_FILES) {
    const code = stripComments(readFileSync(file, 'utf8'))
    for (const pattern of forbidden) {
      if (pattern.test(code)) offenders.push(`${relative(REPO_ROOT, file)} matched ${pattern}`)
    }
  }
  assert.deepEqual(offenders, [], `Forbidden approval/systemone seam detected:\n${offenders.join('\n')}`)
})

test('module and bundle boundaries stay intact', () => {
  const adapterCode = stripComments(readFileSync(join(SRC_ROOT, 'adapter.ts'), 'utf8'))
  assert.doesNotMatch(
    adapterCode,
    /from\s+['"]@deepseek-ai\/cordis['"]/,
    'src/adapter.ts must remain Cordis-free',
  )

  for (const file of ALL_SRC_FILES) {
    const code = stripComments(readFileSync(file, 'utf8'))
    assert.doesNotMatch(
      code,
      /from\s+['"]@deepseek-harness-tui\/dsh-tui/,
      `${relative(REPO_ROOT, file)} must not import @deepseek-harness-tui/dsh-tui (use the structural seam)`,
    )
  }

  for (const file of CLIENT_SRC_FILES) {
    const code = stripComments(readFileSync(file, 'utf8'))
    assert.doesNotMatch(
      code,
      /from\s+['"]\.\.\/(?:capabilities|model-snapshot|model-prices)(?:\.ts)?['"]/,
      `${relative(REPO_ROOT, file)} must not pull Host capabilities snapshots into the browser bundle`,
    )
    assert.doesNotMatch(
      code,
      /\buseAnchoredPosition\b/,
      `${relative(REPO_ROOT, file)} must not import useAnchoredPosition (absent on older supported DSH releases)`,
    )
    assert.doesNotMatch(
      code,
      /['"]conversation\.input\.model\.label['"]/,
      `${relative(REPO_ROOT, file)} must not register the occupied single-slot conversation.input.model.label`,
    )
    // Reading nested remote namespaces off the root `ctx.remote` throws in Cordis
    // because only inject-scoped contexts (or ctx.get) may access nested services.
    assert.doesNotMatch(
      code,
      /\bctx\.remote\.(?:settings|credentials|commandcode)\b/,
      `${relative(REPO_ROOT, file)} must access nested remote namespaces via ctx.inject(['remote.<ns>']), never bare ctx.remote.<ns>`,
    )
  }

  const remoteAugmenters = CLIENT_SRC_FILES.filter((file) =>
    /interface\s+TypertRemoteNamespaceMap\b/.test(stripComments(readFileSync(file, 'utf8'))),
  ).map((file) => relative(REPO_ROOT, file))
  assert.deepEqual(
    remoteAugmenters,
    ['src/client/usage.ts'],
    'TypertRemoteNamespaceMap augmentation must live in a single client module to avoid conflicting declarations',
  )
})

test('agent-facing prose stays bounded and contains no pruned reference docs or skills', () => {
  const agentsBytes = statSync(join(REPO_ROOT, 'AGENTS.md')).size
  assert.ok(
    agentsBytes <= 1024,
    `AGENTS.md grew to ${agentsBytes} bytes (>1024 byte budget); convert new rules into tests/types/lints instead of prose`,
  )
  assert.equal(existsSync(join(REPO_ROOT, 'docs/agent-reference')), false, 'docs/agent-reference/ was pruned by ablation eval')
  assert.equal(existsSync(join(REPO_ROOT, 'GLOSSARY.md')), false, 'GLOSSARY.md was pruned by ablation eval')
  assert.equal(existsSync(join(REPO_ROOT, '.agents/skills')), false, '.agents/skills/ prose was pruned by ablation eval')
})

test('every local markdown doc link or source doc reference points to an existing file', () => {
  const broken: string[] = []
  const mdFiles = ['AGENTS.md', 'README.md', 'README.zh-CN.md', 'docs/DETAIL.md', 'docs/DETAIL.zh.md']
  for (const rel of mdFiles) {
    const text = readFileSync(join(REPO_ROOT, rel), 'utf8')
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1]!.split('#')[0]!
      if (!target || /^(?:https?:|mailto:|#)/.test(target)) continue
      const resolved = join(REPO_ROOT, rel, '..', target)
      if (!existsSync(resolved)) broken.push(`${rel} -> ${target}`)
    }
  }
  for (const file of ALL_SRC_FILES) {
    const text = readFileSync(file, 'utf8')
    // Check explicit local repo doc paths (excluding external URLs like https://.../docs/...)
    for (const match of text.matchAll(/(?:^|[\s(`'"])((?:docs\/[^\s`'"()]+?\.md|GLOSSARY\.md|\.agents\/skills\/[^\s`'"()]+))/gm)) {
      const target = match[1]!
      if (!existsSync(join(REPO_ROOT, target))) {
        broken.push(`${relative(REPO_ROOT, file)} -> ${target}`)
      }
    }
  }
  assert.deepEqual(broken, [], `Broken local doc references found:\n${broken.join('\n')}`)
})
