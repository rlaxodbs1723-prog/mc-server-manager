// 중계 통합 시험: 실제 frps·frpc + 서울 서버 에이전트(relay-vps/agent.mjs) + Worker 로직(relay/relay.mjs)을 이 컴퓨터에서 묶어 돌린다
// frp 실행 파일이 있어야 한다: FRP_DIR=<frps.exe, frpc.exe가 있는 폴더> node tests/relay-e2e.mjs  (없으면 건너뛴다. npm test에는 안 들어 있다)
import { spawn } from 'child_process'
import dgram from 'dgram'
import fs from 'fs'
import http from 'http'
import net from 'net'
import os from 'os'
import path from 'path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'url'
import { d1RelayStore, handleRelay } from '../relay/relay.mjs'

const BIN = process.env.FRP_DIR
if (!BIN || !fs.existsSync(path.join(BIN, 'frps.exe'))) {
  console.log('중계 통합 시험: FRP_DIR이 없어서 건너뛰어요')
  process.exit(0)
}
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-e2e-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const ok = (c, m) => {
  c ? pass++ : fail++
  console.log((c ? '  ✓ ' : '  ✗ ') + m)
}
const kids = []
const logs = []
const run = (cmd, args, env = {}) => {
  const p = spawn(cmd, args, { windowsHide: true, env: { ...process.env, ...env } })
  kids.push(p)
  const f = (d) => logs.push(`[${path.basename(cmd)}] ${d}`)
  p.stdout.on('data', f)
  p.stderr.on('data', f)
  return p
}

// Worker 로직을 진짜 HTTP로 (SQLite 저장소)
const sqlite = new DatabaseSync(':memory:')
const d1 = {
  prepare(sql) {
    let params = []
    const st = {
      bind(...p) { params = p; return st },
      first: async () => sqlite.prepare(sql).get(...params) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } })
    }
    return st
  },
  batch: async (l) => Promise.all(l.map((s) => s.run()))
}
const SECRET = 'e2e-secret-' + Math.random().toString(16).slice(2)
const env = { DB: d1, RELAY_SECRET: SECRET, RELAY_HOST: '127.0.0.1' }
const api = http.createServer(async (req, res) => {
  const body = await new Promise((r) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => r(b)) })
  const out = await handleRelay(new Request('http://x/api/relay', { method: req.method, headers: { 'cf-connecting-ip': '127.0.0.1' }, body: req.method === 'POST' ? body : undefined }), env)
  res.writeHead(out.status, { 'Content-Type': 'application/json' })
  res.end(await out.text())
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))
const API = `http://127.0.0.1:${api.address().port}/api/relay`

// 가짜 마크 서버: TCP 에코, UDP 에코, 큰 데이터
const tcpEcho = net.createServer((s) => s.on('data', (d) => s.write(d)))
const bulk = net.createServer((s) => { s.write(Buffer.alloc(2 * 1024 * 1024, 1)); s.end() })
const udpEcho = dgram.createSocket('udp4')
udpEcho.on('message', (m, ri) => udpEcho.send(m, ri.port, ri.address))
await Promise.all([new Promise((r) => tcpEcho.listen(25580, '127.0.0.1', r)), new Promise((r) => bulk.listen(25581, '127.0.0.1', r)), new Promise((r) => udpEcho.bind(19150, '127.0.0.1', r))])

// 서울 서버 흉내: 에이전트 + frps (경로·포트만 시험용)
const PASS = 'dash-pass'
fs.writeFileSync(path.join(TMP, 'frps.toml'), `bindAddr = "127.0.0.1"
bindPort = 7010
allowPorts = [{ start = 30000, end = 39999 }]
webServer.addr = "127.0.0.1"
webServer.port = 7510
webServer.user = "admin"
webServer.password = "{{ .Envs.FRPS_DASH_PASS }}"
[[httpPlugins]]
name = "ticket"
addr = "127.0.0.1:7110"
path = "/h"
ops = ["Login", "NewProxy"]
`)
run(process.execPath, [path.join(ROOT, 'relay-vps', 'agent.mjs')], { RELAY_SECRET: SECRET, RELAY_API: API, RELAY_DASH: 'http://127.0.0.1:7510', FRPS_DASH_PASS: PASS, RELAY_PLUGIN_PORT: '7110', RELAY_STATE: path.join(TMP, 'state.json'), RELAY_POLL_MS: '700', RELAY_SEND_MS: '1500', RELAY_BW: '500KB' })
await sleep(600)
run(path.join(BIN, 'frps.exe'), ['-c', path.join(TMP, 'frps.toml')], { FRPS_DASH_PASS: PASS })
await sleep(1500)

const lease = async (key, kinds) => (await fetch(API, { method: 'POST', body: JSON.stringify({ action: 'lease', key, kinds }) })).json()
const frpc = (name, ticket, proxies) => {
  const f = path.join(TMP, name + '.toml')
  fs.writeFileSync(f, `serverAddr = "127.0.0.1"
serverPort = 7010
metadatas.ticket = "${ticket}"
${proxies.map((p) => `[[proxies]]\nname = "${p.name}"\ntype = "${p.type}"\nlocalIP = "127.0.0.1"\nlocalPort = ${p.local}\nremotePort = ${p.remote}\n`).join('')}`)
  return run(path.join(BIN, 'frpc.exe'), ['-c', f])
}
const tcp = (port, msg = 'hello') => new Promise((resolve) => { const s = net.connect(port, '127.0.0.1'); let got = ''; const t = setTimeout(() => { s.destroy(); resolve(null) }, 2500); s.on('connect', () => s.write(msg)); s.on('data', (d) => { got += d; if (got.length >= msg.length) { clearTimeout(t); s.destroy(); resolve(got) } }); s.on('error', () => { clearTimeout(t); resolve(null) }) })
const udp = (port) => new Promise((resolve) => { const s = dgram.createSocket('udp4'); const t = setTimeout(() => { s.close(); resolve(null) }, 2500); s.on('message', (m) => { clearTimeout(t); s.close(); resolve(m.toString()) }); s.send('ping', port, '127.0.0.1') })
const download = (port) => new Promise((resolve) => { const t0 = Date.now(); let n = 0; const s = net.connect(port, '127.0.0.1'); const to = setTimeout(() => { s.destroy(); resolve({ n, ms: Date.now() - t0 }) }, 20000); s.on('data', (d) => (n += d.length)); s.on('close', () => { clearTimeout(to); resolve({ n, ms: Date.now() - t0 }) }); s.on('error', () => {}) })

try {
  // 앱이 하는 대로: 열쇠로 lease → 티켓 → frpc (이름은 <소유자>-<종류>)
  const key = 'ab'.repeat(16)
  const l = await lease(key, ['java', 'bedrock', 'voice'])
  ok(l.ok, 'lease 성공 (Worker 로직)')
  const c1 = frpc('c1', l.ticket, [
    { name: `${l.owner}-java`, type: 'tcp', local: 25580, remote: l.ports.java },
    { name: `${l.owner}-bedrock`, type: 'udp', local: 19150, remote: l.ports.bedrock },
    { name: `${l.owner}-voice`, type: 'udp', local: 19150, remote: l.ports.voice }
  ])
  await sleep(2500)
  ok((await tcp(l.ports.java)) === 'hello', '자바(TCP)가 중계를 거쳐 접속됨')
  ok((await udp(l.ports.bedrock)) === 'ping', '배드락(UDP)이 중계를 거쳐 접속됨')
  ok((await udp(l.ports.voice)) === 'ping', '보이스챗(UDP)이 중계를 거쳐 접속됨')

  // 사용량이 Worker까지 올라가는지
  await sleep(4500)
  const sum = await d1RelayStore(d1).usageSummary('2000-01-01')
  const mine = sum.top.find((t) => t.owner === l.owner)
  ok(!!mine && mine.bytes > 0, `사용량이 Worker에 보고됨 (${mine?.bytes ?? 0}바이트)`)
  c1.kill()
  await sleep(500)

  // 속도 상한(에이전트가 덮어씀, 500KB/s): 2MB 받는 데 몇 초 걸려야 한다
  const l2 = await lease('cd'.repeat(16), ['java'])
  const c2 = frpc('c2', l2.ticket, [{ name: `${l2.owner}-java`, type: 'tcp', local: 25581, remote: l2.ports.java }])
  await sleep(2500)
  const r = await download(l2.ports.java)
  ok(r.n >= 2 * 1024 * 1024 && r.ms > 2500, `속도 상한이 걸림: 2MB를 ${(r.ms / 1000).toFixed(1)}초에 받음 (상한 500KB/s)`)
  c2.kill()
  await sleep(500)

  // 거절 경우들
  const l3 = await lease('ef'.repeat(16), ['java'])
  const bad = frpc('bad1', '', [{ name: `${l3.owner}-java`, type: 'tcp', local: 25580, remote: l3.ports.java }])
  await sleep(2000)
  ok((await tcp(l3.ports.java)) === null, '티켓 없이는 접속 안 됨')
  bad.kill()
  await sleep(400)
  const bad2 = frpc('bad2', l3.ticket, [{ name: `${l3.owner}-java`, type: 'tcp', local: 25580, remote: l3.ports.java + (l3.ports.java < 39999 ? 1 : -1) }])
  await sleep(2000)
  ok((await tcp(l3.ports.java + 1)) === null, '티켓에 없는 포트는 거절됨')
  bad2.kill()
  await sleep(400)
  const bad3 = frpc('bad3', l3.ticket, [{ name: 'someone-else-java', type: 'tcp', local: 25580, remote: l3.ports.java }])
  await sleep(2000)
  ok((await tcp(l3.ports.java)) === null, '소유자 표시가 아닌 이름의 프록시는 거절됨 (사용량 위조 방지)')
  bad3.kill()
} catch (e) {
  fail++
  console.log('  ✗ 예외: ' + (e?.stack ?? e))
}
for (const k of kids) k.kill()
api.close(); tcpEcho.close(); bulk.close(); udpEcho.close()
console.log(`\n중계 통합: ${pass} 통과, ${fail} 실패`)
if (fail) console.log(logs.slice(-30).join(''))
fs.rmSync(TMP, { recursive: true, force: true })
process.exit(fail ? 1 : 0)
