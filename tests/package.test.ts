/** Package-metadata compatibility contract. */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

interface PackageManifest {
  name?: string
  version?: string
  files?: string[]
  dsh?: {
    bundle?: { patch?: string }
    client?: { platform?: string; inject?: string[] }
    compatibility?: { dshReleases?: Record<string, string>; dsh?: string }
  }
  engines?: { node?: string; dsh?: string }
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean } | undefined>
  devDependencies?: Record<string, string>
}

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as PackageManifest

/** 一个「裸」语义化版本号：不带任何范围操作符（`dshReleases` 的键必须是它）。 */
const BARE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/**
 * 支持范围按版本线声明。每个分支以下界版本起步，上界写成同一 major.minor 的下一个
 * patch 的 `-0` 预发布号。目前并列准入 `0.2.2` 的 RC 与 `0.2.3` 的 alpha.2 及后续版本。
 *
 * 为什么上界必须是 `<X.Y.(Z+1)-0`：按 semver 优先级 `0.2.2-rc.1 < 0.2.2`，所以写成
 * `<0.2.2` 会把下一条线的 RC 放进来；`~0.2.1-rc.2` 更糟（等价于 `>=0.2.1-rc.2 <0.3.0`，
 * 连 0.2.2 与 0.2.3 整段都放行）。`-0` 是唯一能精确排除「下一条线的任何预发布」的写法
 * （node semver 实测）。
 */
const CHANNEL_BRANCH = /^>=(\d+)\.(\d+)\.(\d+)-([0-9A-Za-z.-]+) <(\d+)\.(\d+)\.(\d+)-0$/

/** 预发布类型的 semver 优先级：alpha < beta < rc。 */
const PRERELEASE_ORDER: Record<string, number> = { alpha: 0, beta: 1, rc: 2 }

/**
 * 一条记录在某个通道内的「等级」，用于和该通道下界比较；不属于该通道时返回 undefined。
 * 同通道指 major.minor.patch 完全相同（`0.2.1` 与 `0.2.1-rc.2` 同通道）。
 * 无预发布的正式版高于任何预发布，用 MAX_SAFE_INTEGER 表示。
 */
function releaseRank(version: string, channel: string): number | undefined {
  const dash = version.indexOf('-')
  const bare = dash === -1 ? version : version.slice(0, dash)
  const prerelease = dash === -1 ? undefined : version.slice(dash + 1)
  if (bare !== channel) return undefined
  if (prerelease === undefined) return Number.MAX_SAFE_INTEGER
  const [kind, serial] = prerelease.split('.')
  const order = PRERELEASE_ORDER[kind ?? '']
  assert.ok(order !== undefined, `${version} uses an unsupported prerelease kind ${String(kind)}`)
  return order * 1000 + Number(serial)
}

test('every Harness peer uses the exact verified-release disjunction and dev matches engines.dsh', () => {
  const peers = pkg.peerDependencies ?? {}
  const dev = pkg.devDependencies ?? {}
  const harnessPeers = Object.keys(peers).filter((name) => name.startsWith('@deepseek-ai/dsh-'))
  const engineRange = pkg.engines?.dsh
  assert.ok(typeof engineRange === 'string' && engineRange.length > 0, 'engines.dsh must be declared')

  assert.ok(harnessPeers.length > 0)
  // pnpm 11.28.5 (bundled in DSH Desktop 0.2.2-rc.5) strips prerelease tags when
  // intersecting inequality peer ranges across multiple plugins in a non-empty
  // profile (e.g. `>=0.2.2-rc.1 <0.2.3-0` -> `>=0.2.2 <0.2.3`, issue #138).
  // Keeping peerDependencies as an exact-version disjunction of verified releases
  // avoids that rewrite while engines.dsh continues to admit future same-channel
  // prereleases.
  const declared = Object.keys(pkg.dsh?.compatibility?.dshReleases ?? {})
  const expectedPeerRange = [...declared].sort().join(' || ')
  const peerRanges = new Set(harnessPeers.map((name) => peers[name]))
  assert.equal(peerRanges.size, 1, 'one peer range for every Harness package, never a per-package drift')
  assert.equal([...peerRanges][0], expectedPeerRange, 'Harness peerDependencies must list every verified release as an exact disjunction')
  for (const name of harnessPeers) {
    assert.equal(dev[name], engineRange, `${name} development range`)
  }

  // 每个分支都必须是「>=<该线已验证的预发布> <<同一 major.minor 的下一个 patch>-0」。
  const branches = engineRange.split(' || ').map((branch) => {
    const admitted = CHANNEL_BRANCH.exec(branch)
    assert.ok(
      admitted,
      `engine range branch ${JSON.stringify(branch)} must be ">=<verified prerelease> <next patch>-0"`,
    )
    const [, major, minor, patch, prerelease, upperMajor, upperMinor, upperPatch] = admitted
    // 上界是同一个 major.minor 的下一个 patch 的 `-0`。
    assert.equal(upperMajor, major, `branch ${JSON.stringify(branch)} upper bound must keep the lower bound's major`)
    assert.equal(upperMinor, minor, `branch ${JSON.stringify(branch)} upper bound must keep the lower bound's minor`)
    assert.equal(
      Number(upperPatch),
      Number(patch) + 1,
      `branch ${JSON.stringify(branch)} upper bound must be the next patch line's "-0"`,
    )
    const channel = `${major}.${minor}.${patch}`
    const lowerRank = releaseRank(`${channel}-${prerelease}`, channel)
    assert.ok(lowerRank !== undefined, `branch ${JSON.stringify(branch)} lower bound must be a prerelease`)
    return { channel, lowerRank }
  })
  assert.ok(
    branches.length >= 1 && branches.length <= 2,
    'declare at most the current minor and the one whose prereleases are verified',
  )

  // 记录是「实测过哪些版本」，区间是「放行哪些版本」：方向相反但必须相容——
  // 每条记录都要落在某个分支的通道内，且不得早于该分支已验证的下界。
  for (const version of declared) {
    assert.match(version, BARE_VERSION, `${version} must be a bare version`)
    const owners = branches
      .map((branch) => ({ branch, rank: releaseRank(version, branch.channel) }))
      .filter((entry): entry is { branch: { channel: string; lowerRank: number }; rank: number } => entry.rank !== undefined)
    assert.ok(owners.length > 0, `${version} is not in any declared channel of ${JSON.stringify(engineRange)}`)
    assert.ok(
      owners.some(({ branch, rank }) => rank >= branch.lowerRank),
      `${version} is older than the verified lower bound of its channel, so the range cannot admit it`,
    )
  }
})

test('per-release DSH compatibility lists only verified releases', () => {
  // DSH STORE only restores a listing from exact per-release records under
  // dsh.compatibility.dshReleases, and a release with no record reads as
  // `unknown`. DSH itself refuses to load a plugin whose declared engine range
  // does not admit the running engine, so every record here must name a bare
  // version the honest peer range also admits — never a range, and never an
  // engine that no `test:engine` run covers.
  const releases = pkg.dsh?.compatibility?.dshReleases ?? {}
  const declared = Object.keys(releases)
  assert.ok(declared.length > 0, 'at least one declared-compatible release')
  for (const version of declared) {
    assert.match(version, BARE_VERSION, `${version} must be a bare version`)
    assert.equal(releases[version], 'compatible')
  }
})

test('DSH compatibility records every verified release of the admitted channel range', () => {
  // 两份引擎矩阵使用这些已验证版本。2026-12-11 用 0.3.0-alpha.1 换掉了 0.2.3 的 alpha 线：0.2.3 仍属 alpha，0.2.2-rc.5 才是 latest。
  const declared = Object.keys(pkg.dsh?.compatibility?.dshReleases ?? {})
  assert.deepEqual(
    [...declared].sort(),
    ['0.2.2-rc.1', '0.2.2-rc.2', '0.2.2-rc.3', '0.2.2-rc.4', '0.2.2-rc.5', '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2'],
  )
})

test('the published Host bundle owns its cross-engine API key check', () => {
  const bundle = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.doesNotMatch(
    bundle,
    /import\s*\{[^}]*\bassertUsableApiKey\b[^}]*\}\s*from\s*["']@deepseek-ai\/dsh-llm["']/s,
    'newer DSH engines removed assertUsableApiKey from dsh-llm',
  )
  assert.doesNotMatch(
    bundle,
    /import\s*\{[^}]*\bnormalizeApiKey\b[^}]*\}\s*from\s*["']@deepseek-ai\/dsh-credentials["']/s,
    'older supported DSH engines do not export normalizeApiKey from dsh-credentials',
  )
})

test('the manifest declares the same engine range it supports', () => {
  // **`engines.dsh` 不是装饰**：自 dsh `0.2.1-alpha.4` 起，
  // 宿主 `evaluatePluginCompatibility` 在包自带 `engines.dsh` 时**只**看它，
  // 完全忽略 `@deepseek-ai/dsh*` peer（`app-boot/src/plugin-compatibility.ts`）；
  // 判定不通过时插件行被禁用、bundle 层被静默跳过、安装被拒绝。
  // `compatibility.dsh` 仍是我们自己的声明面（宿主不读它），由外部目录消费；
  // 两者必须逐字相等（peerDependencies 改为精确版本析取以规避 pnpm 11.28.5 的区间剥离 bug，见 #138）。
  const supported = pkg.engines?.dsh
  assert.ok(typeof supported === 'string' && supported.length > 0)
  assert.equal(pkg.dsh?.compatibility?.dsh, supported)
  // 两条受支持版本线都要求 Node 24.9。
  assert.equal(pkg.engines?.node, '>=24.9')
})

test('the Web client remains enabled without dsh-client-runtime', () => {
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.equal(pkg.peerDependencies?.['@deepseek-ai/dsh-client-runtime'], undefined)
  assert.equal(pkg.devDependencies?.['@deepseek-ai/dsh-client-runtime'], undefined)
})

test('the client manifest contains only live client graph edges', () => {
  assert.deepEqual(pkg.dsh?.client?.inject, [
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-api-remotes',
  ])
  assert.equal(pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-connection'), false)
  assert.equal(pkg.peerDependencies?.['@deepseek-ai/dsh-client-connection'], undefined)
  assert.equal(pkg.devDependencies?.['@deepseek-ai/dsh-client-connection'], undefined)
})

test('only the client-seeded UI peers are optional, and each stays a development package', () => {
  // The Web frontend hands every client bundle a module table — shell seeds plus
  // the modules a mounted Client row provides; since dsh `0.2.3-alpha.4`, React
  // comes from the `@deepseek-ai/dsh-client-ui-react` row instead of the shell —
  // and lib/client.js requires exactly three entries: react, react/jsx-runtime
  // and @deepseek-ai/dsh-client-ui-primitives. No installed copy is needed at
  // runtime, while a Desktop release — which validates the whole peer closure of
  // every active plugin and ships host packages only — refuses to start unless
  // those three are optional (`desktop profile: … requires missing …`).
  //
  // The set is load-bearing in BOTH directions:
  //   - an optional peer is NEVER installed (npm and pnpm auto-install only
  //     missing non-optional peers), so every name here must also be a
  //     devDependency or the authortime tree silently loses it. `react` is the
  //     live case: tests/client-boot.test.ts imports the React component tree at
  //     runtime and nothing else would pull `react` in.
  //   - a host-required peer marked optional here would stop being installed in a
  //     fresh marketplace generation, and no other check can see that.
  const optional = Object.entries(pkg.peerDependenciesMeta ?? {})
    .filter(([, meta]) => meta?.optional === true)
    .map(([name]) => name)
    .sort()

  assert.deepEqual(optional, [
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-slots',
    'react',
  ])
  for (const name of optional) {
    assert.ok(
      pkg.peerDependencies?.[name] !== undefined,
      `${name} is marked optional but declares no peer range, which makes that entry inert`,
    )
    assert.ok(
      pkg.devDependencies?.[name] !== undefined,
      `${name} is an optional peer, so no package manager installs it: keep it in devDependencies`,
    )
  }
})

test('the published manifest keeps the bundle eligible for dsh plugin updates', () => {
  // dsh 的「插件更新」不是插件实现的接口，而是宿主 `pluginManager` 的资格判定：
  // `updateRefusal()` 要求已安装的第三方 profile 依赖、合法 semver 版本、以自身包名
  // 保存的注册表 spec；`listVersions` / `updateBundle` 再用
  // `pnpm view <name>@<version> name version engines peerDependencies deprecated dsh`
  // 读目标版本，缺 `dsh.bundle` 或 `engines.dsh` 不接纳当前引擎时更新停在 `check`。
  // 安装方式（registry / link:）属于用户 profile，仓库无法断言；这里只钉死发布清单
  // 能守住的字段，避免改清单时静默失去「可更新」资格。依据：dsh-plugin-manager
  // `updateRefusal` / `versionFacts` 与 `listVersions` / `updateBundle`。
  assert.equal(pkg.name, '@mars-sea/dsh-commandcode-provider')
  assert.match(pkg.version ?? '', BARE_VERSION, 'version must be a bare semver for updateRefusal')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(pkg.engines?.dsh, 'engines.dsh decides whether a newer version can be installed')
  for (const file of ['cordis.patch.yml', 'icon.svg', 'locale']) {
    assert.ok(pkg.files?.includes(file), `files must ship ${file} so an updated bundle still loads`)
  }
})

test('every declared detail document exists and ships in the tarball', () => {
  // 插件页的「详细介绍」不是固定文件名，而是 locale 里的 `meta.detail` 指向的 Markdown：
  // dsh-plugin-detail 的 `readPackageDocument()` 沿语言链（zh-CN → zh-cn → zh → en）取第一个
  // 声明了 `meta.detail` 的 locale 文件，都没有才回退到包 README。两个后果必须在这里钉死：
  //   - 声明的文件**必须存在**：缺失或路径非法时详情区直接显示失败与「重试」，不会回退 README；
  //   - 声明的文件**必须进 `files`**：漏了它，本地 link 安装能读到（`files` 不过滤链接目录），
  //     但 npm 安装的副本读不到，只有发布后才暴露。
  // 另外 `docs/` 是内部工程笔记（提交历史、决策记录等），不能整个目录进 `files`，所以逐个文件列。
  const locales = ['en', 'zh'] as const
  const declared: string[] = []
  for (const language of locales) {
    const file = new URL(`../locale/${language}.json`, import.meta.url)
    const meta = (JSON.parse(readFileSync(file, 'utf8')) as { meta?: { detail?: unknown } }).meta
    const detail = meta?.detail
    assert.equal(typeof detail, 'string', `locale/${language}.json must declare meta.detail`)
    assert.match(detail as string, /^[^\\:]+\.(?:md|markdown)$/u, 'meta.detail must be a relative Markdown path')
    assert.ok(!(detail as string).split('/').includes('..'), 'meta.detail must stay inside the package')
    // 声明的文件必须真的存在，否则详情区只会报错。
    assert.doesNotThrow(
      () => readFileSync(new URL(`../${detail as string}`, import.meta.url)),
      `locale/${language}.json declares ${detail as string}, which does not exist`,
    )
    assert.ok(pkg.files?.includes(detail as string), `files must ship ${detail as string} or npm installs lose the detail page`)
    declared.push(detail as string)
  }
  // 中文界面必须拿到中文文档，不能靠英文回退。
  assert.notEqual(declared[0], declared[1], 'the Chinese locale must declare its own document')
  // 内部工程笔记不进发布包：`docs` 目录本身不能被整体列出。
  assert.equal(pkg.files?.includes('docs'), false, 'docs/ holds internal notes; list detail files individually')
})

test('Cordis and Schemastery peers match devDependencies and avoid caret or tilde-prerelease ranges', () => {
  const peers = pkg.peerDependencies ?? {}
  const dev = pkg.devDependencies ?? {}
  const VALID_BRANCH = /^(?:~\d+\.\d+\.\d+|\d+\.\d+\.\d+-[0-9A-Za-z.-]+)$/
  for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/schemastery']) {
    const range = peers[name]
    assert.ok(typeof range === 'string' && range.length > 0, `${name} peer range must be declared`)
    assert.equal(dev[name], range, `${name} devDependency must match peerDependency`)
    assert.doesNotMatch(range, /\^/, `${name} must never use a caret range`)
    assert.doesNotMatch(range, /~\d+\.\d+\.\d+-/, `${name} must never use a tilde on a prerelease`)
    for (const branch of range.split(' || ')) {
      assert.match(branch, VALID_BRANCH, `${name} branch ${JSON.stringify(branch)} must be "~X.Y.Z" or an exact prerelease`)
    }
  }
})

test('published DETAIL documents stay in sync with engines.dsh', () => {
  const branches = (pkg.engines?.dsh ?? '').split(' || ').filter(Boolean)
  assert.ok(branches.length > 0)
  for (const docPath of ['../docs/DETAIL.md', '../docs/DETAIL.zh.md']) {
    const text = readFileSync(new URL(docPath, import.meta.url), 'utf8')
    for (const branch of branches) {
      assert.ok(text.includes(branch), `${docPath} must mention declared engines.dsh branch ${JSON.stringify(branch)}`)
    }
  }
})
