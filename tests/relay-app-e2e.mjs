// 앱 코드(src/main/relay.ts)를 진짜 frp 스택에 붙여 돌린다. FRP_DIR=<frps.exe, frpc.exe 폴더> node tests/relay-app-e2e.mjs (없으면 건너뜀. npm test에는 안 들어 있다)
import { build } from 'esbuild'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
if (!process.env.FRP_DIR || !fs.existsSync(path.join(process.env.FRP_DIR, 'frps.exe'))) {
  console.log('앱 중계 통합 시험: FRP_DIR이 없어서 건너뛰어요')
  process.exit(0)
}
const out = path.join(os.tmpdir(), 'mcsm-relay-app-build', 'relay-app.cjs')
await build({
  entryPoints: [path.join(root, 'tests', 'relay-app-e2e.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: out,
  alias: { electron: path.join(root, 'tests', 'electron-stub', 'index.js') },
  external: ['node:sqlite'],
  logLevel: 'warning'
})
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-app-home-'))
const r = spawnSync(process.execPath, [out], { stdio: 'inherit', env: { ...process.env, TEST_HOME: home, REPO_ROOT: root } })
fs.rmSync(home, { recursive: true, force: true })
process.exit(r.status ?? 1)
