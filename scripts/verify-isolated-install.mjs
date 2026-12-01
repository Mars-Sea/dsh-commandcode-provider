/** Isolated pnpm installation regression for marketplace-style generations. */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packedEntry } from './npm-pack-json.mjs'

const PNPM_VERSION = '10.34.5'
const DESKTOP_PNPM_VERSION = '11.28.5'
const repositoryDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const npmCache = join(repositoryDir, '.npm-cache')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
/** This checkout's own manifest: the peer assertion below is read from it, never hardcoded. */
const manifest = JSON.parse(readFileSync(join(repositoryDir, 'package.json'), 'utf8'))

/**
 * 需要逐版本验证的 Harness 包：peer 声明里所有**必需**的 `@deepseek-ai/dsh-*`。
 *
 * 可选 peer（客户端预置的 `react`、`dsh-client-ui-primitives`、`dsh-client-ui-slots`）
 * 不参与：npm 与 pnpm 都不会为可选 peer 自动安装，宿主 Web 前端自带这些模块，
 * 把它们写进隔离安装的依赖只会引入无关的解析失败。
 */
const requiredHarnessPeers = Object.keys(manifest.peerDependencies ?? {})
  .filter((name) => name.startsWith('@deepseek-ai/dsh-')
    && manifest.peerDependenciesMeta?.[name]?.optional !== true)

/**
 * 已验证引擎版本集合：取自 `dsh.compatibility.dshReleases`。
 *
 * 准入范围（`engines.dsh`）是「同通道区间」，会自动放行未来的同通道版本；但隔离安装矩阵
 * 必须逐版本真实装一遍，所以这里的矩阵来源是记录。两个并列分支是 `0.2.2` 的 RC
 * 与 `0.2.3` 的 alpha.2 起，解析见下方 `CHANNEL_BRANCH`。
 * 断言锚点选 `@deepseek-ai/dsh-llm`：它是适配器的宿主底座，任何 fresh generation 都必须
 * 解析到它。`dsh-invariants` 曾承担这个角色，但上游在 0.2.1-alpha.1 删除了整个包
 * （npm 上从未发布该版本），因此插件不再声明它。
 * 声明与兼容记录的相容性由 `tests/package.test.ts` 守；这里再做一次轻量自检，
 * 避免插件清单改了一处、隔离安装却在验证另一处。
 */
const declaredEngineRange = manifest.engines?.dsh
if (typeof declaredEngineRange !== 'string') throw new Error('manifest declares no engines.dsh')
if (manifest.dsh?.compatibility?.dsh !== declaredEngineRange) {
  throw new Error('dsh.compatibility.dsh must match engines.dsh')
}
const declaredPeerRange = manifest.peerDependencies['@deepseek-ai/dsh-llm']
if (typeof declaredPeerRange !== 'string') throw new Error('manifest declares no @deepseek-ai/dsh-llm peer')
const declaredVersions = Object.keys(manifest.dsh?.compatibility?.dshReleases ?? {}).sort()
if (declaredVersions.length === 0) throw new Error('package.json declares no dsh.compatibility.dshReleases')
const expectedPeerRange = declaredVersions.join(' || ')
if (declaredPeerRange !== expectedPeerRange) {
  throw new Error(
    `@deepseek-ai/dsh-llm peer range must be exact disjunction ${JSON.stringify(expectedPeerRange)}, got ${JSON.stringify(declaredPeerRange)}`,
  )
}

/** 一个通道分支：">=<下界预发布> <<同一 major.minor 的下一个 patch>-0"。 */
const CHANNEL_BRANCH = /^>=(\d+\.\d+\.\d+)-([0-9A-Za-z.-]+) <(\d+\.\d+\.\d+)-0$/
/** 预发布类型的 semver 优先级：alpha < beta < rc。 */
const PRERELEASE_ORDER = { alpha: 0, beta: 1, rc: 2 }

/** 一条记录在某个通道内的等级；不属于该通道时返回 undefined。正式版高于任何预发布。 */
function releaseRank(version, channel) {
  const dash = version.indexOf('-')
  const bare = dash === -1 ? version : version.slice(0, dash)
  if (bare !== channel) return undefined
  if (dash === -1) return Number.MAX_SAFE_INTEGER
  const [kind, serial] = version.slice(dash + 1).split('.')
  const order = PRERELEASE_ORDER[kind]
  if (order === undefined) throw new Error(`${version} uses an unsupported prerelease kind ${String(kind)}`)
  return order * 1000 + Number(serial)
}

// 每条记录须落在某个分支的版本线内，且不早于该分支已验证的下界。
const branches = declaredEngineRange.split(' || ').map((branch) => {
  const admitted = CHANNEL_BRANCH.exec(branch)
  if (admitted === null) {
    throw new Error(
      'each engines.dsh range branch must be a same-channel range '
      + `">=<newest verified prerelease> <next patch>-0", got ${JSON.stringify(branch)} `
      + `in ${JSON.stringify(declaredEngineRange)}`,
    )
  }
  const [, channel, prerelease] = admitted
  const lowerRank = releaseRank(`${channel}-${prerelease}`, channel)
  if (lowerRank === undefined) throw new Error(`branch ${JSON.stringify(branch)} lower bound must be a prerelease`)
  return { channel, lowerRank }
})
if (branches.length < 1 || branches.length > 2) {
  throw new Error(`expected one or two channel branches, got ${branches.length}`)
}
for (const version of declaredVersions) {
  const owners = branches
    .map((branch) => ({ branch, rank: releaseRank(version, branch.channel) }))
    .filter((entry) => entry.rank !== undefined)
  if (owners.length === 0) {
    throw new Error(
      `dsh.compatibility.dshReleases lists ${version}, which ${JSON.stringify(declaredEngineRange)} does not admit`,
    )
  }
  if (!owners.some(({ branch, rank }) => rank >= branch.lowerRank)) {
    throw new Error(
      `dsh.compatibility.dshReleases lists ${version}, which is older than the verified lower bound `
      + `of its channel in ${JSON.stringify(declaredEngineRange)}`,
    )
  }
}

/** Run a child command and return its captured streams or throw with diagnostics. */
function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: npmCache },
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit ${result.status}\n${output}`)
  }
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/**
 * Pack this checkout ONCE and install the tarball into a fresh pnpm generation per declared
 * engine version.
 *
 * 为什么每个版本各装一次：pnpm 只会为 peer 范围解析出**一个**满足条件的版本（通常是范围里
 * 最新的那个分支），所以单次 `pnpm add` 全绿只证明那一个引擎能装。这里把该版本的必需 Harness
 * 同伴依赖一起钉死，逐版本重装，再断言锁文件解析出的 `@deepseek-ai/dsh-llm` 恰好是目标版本。
 */
function packOnce() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-commandcode-install-'))
  const packDir = join(root, 'pack')
  mkdirSync(packDir)
  try {
    const packOutput = run(npm, [
      'pack',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      packDir,
    ], repositoryDir).stdout
    // npm 10 runs this project's `prepare` (tsdown) even with
    // --ignore-scripts, and its banners land on STDOUT ahead of the JSON —
    // `packedEntry` skips them. See ./npm-pack-json.mjs.
    const entry = packedEntry(packOutput)
    const filename = entry?.filename
    if (typeof filename !== 'string') throw new Error('npm pack did not report a tarball filename')
    return { root, tarball: join(packDir, filename) }
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
}

/** Install the tarball with every required Harness peer pinned to one exact engine version. */
function verifyIsolatedInstall(tarball, version) {
  const consumerDir = mkdtempSync(join(tmpdir(), `dsh-commandcode-install-${version}-`))
  try {
    writeFileSync(join(consumerDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-commandcode-install-smoke',
      private: true,
      version: '0.0.0',
    }, null, 2)}\n`)
    writeFileSync(join(consumerDir, '.npmrc'), 'node-linker=hoisted\nside-effects-cache=false\n')

    const installResult = run(npx, [
      '--yes',
      `pnpm@${PNPM_VERSION}`,
      'add',
      tarball,
      ...requiredHarnessPeers.map((name) => `${name}@${version}`),
    ], consumerDir)
    const lock = readFileSync(join(consumerDir, 'pnpm-lock.yaml'), 'utf8')
    // 断言锁文件解析出的 @deepseek-ai/dsh-llm 恰好是本次目标版本：安装成功但解析到别的分支，
    // 说明钉版本没有生效，这一轮不能算这个引擎通过。
    const resolvedVersions = [...new Set(
      [...lock.matchAll(/@deepseek-ai\/dsh-llm@([^'"\s:()]+)/g)].map((match) => match[1]),
    )]
    if (resolvedVersions.length !== 1 || resolvedVersions[0] !== version) {
      throw new Error(
        `isolated install for dsh ${version} resolved ${resolvedVersions.join(', ') || 'no'} `
        + '@deepseek-ai/dsh-llm instead of the pinned version\n'
        + installResult.stdout
        + installResult.stderr,
      )
    }
    process.stdout.write(`isolated install passed with pnpm ${PNPM_VERSION} (dsh ${version})\n`)
  } finally {
    rmSync(consumerDir, { recursive: true, force: true })
  }
}

/**
 * Non-empty profile regression with DSH Desktop's bundled pnpm 11.28.5 (#138).
 *
 * When a profile already contains other plugins declaring overlapping
 * `@deepseek-ai/dsh-*` peers (for example `dsh-claude-style@0.19.9` and
 * `@jiesou/dsh-commandcode-go-provider@0.1.15`), pnpm 11.28.5 intersects the peer
 * ranges during auto-install-peers and strips prerelease tags from inequality
 * bounds (`>=0.2.2-rc.1 <0.2.3-0` -> `>=0.2.2 <0.2.3`), causing
 * `ERR_PNPM_NO_MATCHING_VERSION`. Exact-version disjunctions avoid that rewrite.
 */
function verifyNonEmptyDesktopProfileInstall(tarball) {
  const consumerDir = mkdtempSync(join(tmpdir(), 'dsh-commandcode-desktop-pnpm11-'))
  try {
    writeFileSync(join(consumerDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-commandcode-desktop-profile-smoke',
      private: true,
      version: '0.0.0',
      dependencies: {
        'dsh-claude-style': '0.19.9',
        '@jiesou/dsh-commandcode-go-provider': '0.1.15',
        [manifest.name]: `file:${tarball}`,
      },
    }, null, 2)}\n`)
    writeFileSync(join(consumerDir, '.npmrc'), 'node-linker=hoisted\nside-effects-cache=false\n')
    run(npx, [
      '--yes',
      `pnpm@${DESKTOP_PNPM_VERSION}`,
      'install',
      '--lockfile-only',
      '--ignore-scripts',
    ], consumerDir)
    process.stdout.write(
      `non-empty Desktop profile resolution passed with pnpm ${DESKTOP_PNPM_VERSION}\n`,
    )
  } finally {
    rmSync(consumerDir, { recursive: true, force: true })
  }
}

const packed = packOnce()
try {
  for (const version of declaredVersions) verifyIsolatedInstall(packed.tarball, version)
  verifyNonEmptyDesktopProfileInstall(packed.tarball)
  process.stdout.write(`engine matrix verified: ${declaredVersions.join(', ')}\n`)
} finally {
  rmSync(packed.root, { recursive: true, force: true })
}
