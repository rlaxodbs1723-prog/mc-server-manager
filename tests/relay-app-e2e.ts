// 앱의 relay.ts를 진짜 frpc·frps·에이전트·Worker 로직에 붙여서 돌린다 (tests/relay-app-e2e.mjs가 번들해서 실행한다. frp 실행 파일 필요)
import { spawn, type ChildProcess } from 'child_process'
import dgram from 'dgram'
import fs from 'fs'
import http from 'http'
import net from 'net'
import os from 'os'
import path from 'path'
import { DatabaseSync } from 'node:sqlite'
import { handleRelay } from '../relay/relay.mjs'
import { closeAllRelays, closeRelay, onRelayHealth, openRelay, relayOpen, RelayError } from '../src/main/relay'

const BIN = process.env.FRP_DIR as string
const ROOT = process.env.REPO_ROOT as string
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const ok = (c: boolean, m: string): void => {
  c ? pass++ : fail++
  console.log((c ? '  ✓ ' : '  ✗ ') + m)
}
const kids: ChildProcess[] = []
const run = (cmd: string, args: string[], env: Record<string, string> = {}): ChildProcess => {
  const p = spawn(cmd, args, { windowsHide: true, env: { ...process.env, ...env }, stdio: 'ignore' })
  kids.push(p)
  return p
}

async function main(): Promise<void> {
  const sqlite = new DatabaseSync(':memory:')
  const d1 = {
    prepare(sql: string) {
      let params: (string | number | null)[] = []
      const st = {
        bind(...p: (string | number | null)[]) { params = p; return st },
        first: async () => sqlite.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
        run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } })
      }
      return st
    },
    batch: async (l: { run: () => Promise<unknown> }[]) => Promise.all(l.map((s) => s.run()))
  }
  const SECRET = 'app-e2e-' + Math.random().toString(16).slice(2)
  let disabled = false
  const api = http.createServer(async (req, res) => {
    const body = await new Promise<string>((r) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => r(b)) })
    const out = await handleRelay(new Request('http://x/api/relay', { method: req.method, headers: { 'cf-connecting-ip': '127.0.0.1' }, body: req.method === 'POST' ? body : undefined }), { DB: d1, RELAY_SECRET: SECRET, RELAY_HOST: '127.0.0.1', ...(disabled && { RELAY_ENABLED: '0' }) })
    res.writeHead(out.status, { 'Content-Type': 'application/json' })
    res.end(await out.text())
  })
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
  process.env.MCSM_RELAY_API = `http://127.0.0.1:${(api.address() as net.AddressInfo).port}/api/relay`
  process.env.MCSM_RELAY_PORT = '7040'
  process.env.MCSM_FRPC = path.join(BIN, 'frpc.exe')

  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-app-'))
  fs.writeFileSync(path.join(TMP, 'frps.toml'), `bindAddr = "127.0.0.1"\nbindPort = 7040\nallowPorts = [{ start = 30000, end = 39999 }]\nwebServer.addr = "127.0.0.1"\nwebServer.port = 7540\nwebServer.user = "admin"\nwebServer.password = "p"\n[[httpPlugins]]\nname = "t"\naddr = "127.0.0.1:7140"\npath = "/h"\nops = ["Login", "NewProxy"]\n`)
  const agent = run(process.execPath, [path.join(ROOT, 'relay-vps', 'agent.mjs')], { RELAY_SECRET: SECRET, RELAY_API: process.env.MCSM_RELAY_API as string, RELAY_DASH: 'http://127.0.0.1:7540', FRPS_DASH_PASS: 'p', RELAY_PLUGIN_PORT: '7140', RELAY_STATE: path.join(TMP, 'st.json') })
  await sleep(600)
  let frps = run(path.join(BIN, 'frps.exe'), ['-c', path.join(TMP, 'frps.toml')])
  await sleep(1500)

  const tcpEcho = net.createServer((s) => s.on('data', (d) => s.write(d)))
  const udpEcho = dgram.createSocket('udp4')
  udpEcho.on('message', (m, ri) => udpEcho.send(m, ri.port, ri.address))
  await Promise.all([new Promise<void>((r) => tcpEcho.listen(25600, '127.0.0.1', r)), new Promise<void>((r) => udpEcho.bind(24454, '127.0.0.1', r))])
  const tcp = (port: number): Promise<string | null> => new Promise((resolve) => { const s = net.connect(port, '127.0.0.1'); let got = ''; const t = setTimeout(() => { s.destroy(); resolve(null) }, 2500); s.on('connect', () => s.write('hi')); s.on('data', (d) => { got += d; if (got.length >= 2) { clearTimeout(t); s.destroy(); resolve(got) } }); s.on('error', () => { clearTimeout(t); resolve(null) }) })
  const udp = (port: number): Promise<string | null> => new Promise((resolve) => { const s = dgram.createSocket('udp4'); const t = setTimeout(() => { s.close(); resolve(null) }, 2500); s.on('message', (m) => { clearTimeout(t); s.close(); resolve(m.toString()) }); s.send('ping', port, '127.0.0.1') })

  const folder = path.join(TMP, 'server1')
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder, 'server-manager.json'), JSON.stringify({ name: 's', software: 'vanilla', mcVersion: '1.21' }))

  try {
    const r = await openRelay(folder, { java: 25600, voice: 24454 })
    ok(r.host === '127.0.0.1' && !!r.ports.java && !!r.ports.voice, `openRelay가 주소와 포트를 줌: ${JSON.stringify(r)}`)
    ok((await tcp(r.ports.java as number)) === 'hi', '앱 코드가 연 중계로 자바(TCP) 접속됨')
    ok((await udp(r.ports.voice as number)) === 'ping', '앱 코드가 연 중계로 보이스챗(UDP) 접속됨')
    ok(relayOpen(folder), 'relayOpen이 true')
    const key = JSON.parse(fs.readFileSync(path.join(folder, 'server-manager.json'), 'utf8')).relayKey
    ok(/^[0-9a-f]{32}$/.test(key), '서버 정보에 무작위 열쇠가 저장됨')
    closeRelay(folder)
    await sleep(500)
    ok((await tcp(r.ports.java as number)) === null && !relayOpen(folder), '닫으면 접속이 끊김')
    const r2 = await openRelay(folder, { java: 25600 })
    ok(r2.ports.java === r.ports.java, '다시 열어도 같은 포트 (이름 주소가 안 바뀜)')
    ok(fs.readdirSync(path.join(process.env.TEST_HOME as string, 'relay')).filter((f) => f.endsWith('.toml')).length === 1, '티켓이 든 설정 파일이 서버당 하나만 있음')
    closeRelay(folder)
    ok(fs.readdirSync(path.join(process.env.TEST_HOME as string, 'relay')).filter((f) => f.endsWith('.toml') || f.endsWith('.pid')).length === 0, '닫으면 티켓이 든 설정 파일이 지워짐')

    // 끊김 감지와 복구: frps를 끄면 20초 뒤 down, 다시 켜면 up
    const events: string[] = []
    onRelayHealth((s) => events.push(s))
    await openRelay(folder, { java: 25600 })
    frps.kill()
    await sleep(26000)
    ok(events.includes('down'), `서버가 죽으면 끊김으로 알림 (${events.join(',')})`)
    frps = run(path.join(BIN, 'frps.exe'), ['-c', path.join(TMP, 'frps.toml')])
    // frpc는 끊긴 뒤 점점 늦게 다시 시도해서(10초 넘게 걸리기도 한다) 정해진 시간 대신 최대 60초까지 기다린다
    for (let i = 0; i < 30 && !events.includes('up'); i++) await sleep(2000)
    ok(events.includes('up'), `서버가 돌아오면 다시 연결됨으로 알림 (${events.join(',')})`)
    ok((await tcp(r2.ports.java as number)) === 'hi', '돌아온 뒤 접속이 다시 됨')
    closeAllRelays()

    // 실패 경우: 끄기 스위치, 중계 서버 없음
    disabled = true
    const e1 = await openRelay(folder, { java: 25600 }).catch((e) => e)
    ok(e1 instanceof RelayError && e1.code === 'disabled', `끄기 스위치: ${e1?.code}`)
    disabled = false
    frps.kill()
    await sleep(600)
    const t0 = Date.now()
    const e2 = await openRelay(folder, { java: 25600 }).catch((e) => e)
    ok(e2 instanceof RelayError && e2.code === 'unreachable' && !relayOpen(folder), `중계 서버가 없으면 unreachable (${((Date.now() - t0) / 1000).toFixed(1)}초)`)
    process.env.MCSM_RELAY_API = 'http://127.0.0.1:1/api/relay'
    const e3 = await openRelay(folder, { java: 25600 }).catch((e) => e)
    ok(e3 instanceof RelayError && e3.code === 'api', `API에 못 닿으면 api: ${e3?.code}`)
  } catch (e) {
    fail++
    console.log('  ✗ 예외: ' + ((e as Error)?.stack ?? e))
  }
  closeAllRelays()
  for (const k of kids) k.kill()
  agent.kill()
  api.close(); tcpEcho.close(); udpEcho.close()
  console.log(`\n앱 중계 통합: ${pass} 통과, ${fail} 실패`)
  fs.rmSync(TMP, { recursive: true, force: true })
  process.exit(fail ? 1 : 0)

}
main().catch((e) => {
  console.log(e)
  process.exit(1)
})
