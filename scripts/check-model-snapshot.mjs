/** 离线校验提取器看到的本地快照与宿主运行时导出一致，不加载上游脚本。 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { extract } from './commandcode-upstream/scripts/extract-cli.mjs'
import * as catalog from '../src/capabilities.ts'

const root = join(import.meta.dirname, '..')
const snapshot = extract(join(root, 'src/model-snapshot.ts'), root, true)
for (const [name, value] of Object.entries(snapshot)) {
  const actual = catalog[name]
  assert.deepEqual(value, actual instanceof Set ? [...actual] : actual, name)
}
console.log(`已核对 ${Object.keys(snapshot).length} 份模型快照`)
