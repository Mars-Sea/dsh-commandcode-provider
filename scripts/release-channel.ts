/** 发布矩阵只支持同一补丁版本的预发布下界，及下一个补丁的排他上界。 */
const CHANNEL_BRANCH = /^>=(\d+)\.(\d+)\.(\d+)-([0-9A-Za-z.-]+) <(\d+)\.(\d+)\.(\d+)-0$/
const PRERELEASE_ORDER = ['alpha', 'beta', 'rc']

function parseRelease(version: string) {
  const match = /^(\d+\.\d+\.\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(version)
  if (!match) throw new Error('不支持的版本 ' + version)
  const kind = match[2] === undefined ? PRERELEASE_ORDER.length : PRERELEASE_ORDER.indexOf(match[2])
  return { channel: match[1]!, kind, serial: BigInt(match[3] ?? 0) }
}

/** 分开比较阶段和序号，避免大序号跨越下一个发布阶段。 */
export function admitsRelease(branch: ReturnType<typeof parseReleaseChannel>, version: string): boolean {
  const candidate = parseRelease(version)
  return candidate.channel === branch.channel && (candidate.kind > branch.kind
    || (candidate.kind === branch.kind && candidate.serial >= branch.serial))
}

export function parseReleaseChannel(branch: string) {
  const match = CHANNEL_BRANCH.exec(branch)
  if (!match || match[1] !== match[5] || match[2] !== match[6] || Number(match[7]) !== Number(match[3]) + 1) {
    throw new Error('版本上界必须为下一补丁版本的 -0，实际为 ' + branch)
  }
  const channel = match.slice(1, 4).join('.')
  return parseRelease(channel + '-' + match[4])
}
