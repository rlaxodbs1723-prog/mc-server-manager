// 서울 서버의 중계 에이전트 (frps 옆에서 같이 돈다). 하는 일:
//  1) frps 플러그인: 티켓이 맞는지·요청한 포트가 티켓에 있는지 검사하고, 프록시마다 속도 상한을 덮어쓴다 (127.0.0.1에서만 받는다)
//  2) 사용량: 1분마다 frps 대시보드에서 프록시별 트래픽을 읽어 서버(소유자)별 증가량을 모았다가 5분마다 Worker에 보낸다
// 비밀 값은 환경변수 RELAY_SECRET(Worker와 같은 값)뿐이다. 설정: relay-vps/README.md
// ticket.mjs는 relay/ticket.mjs의 복사본이다 (npm run relay:sync로 맞춘다)
import fs from 'fs'
import http from 'http'
import { signReport, verifyTicket } from './ticket.mjs'

const SECRET = process.env.RELAY_SECRET ?? ''
const API = process.env.RELAY_API || 'https://cubepanel.kr/api/relay'
const DASH = process.env.RELAY_DASH || 'http://127.0.0.1:7500'
const DASH_AUTH = 'Basic ' + Buffer.from(`${process.env.FRPS_DASH_USER || 'admin'}:${process.env.FRPS_DASH_PASS || ''}`).toString('base64')
const BW = process.env.RELAY_BW || '2MB'
const PLUGIN_PORT = Number(process.env.RELAY_PLUGIN_PORT) || 7100
const STATE = process.env.RELAY_STATE || './agent-state.json'
const POLL_MS = Number(process.env.RELAY_POLL_MS) || 60_000
const SEND_MS = Number(process.env.RELAY_SEND_MS) || 5 * 60_000
const NAME_RE = /^([0-9a-f]{24})-(java|bedrock|voice|geyser|geysertcp)$/ // geysertcp: Geyser 신호용 TCP (geyser와 같은 포트)

if (!SECRET) {
  console.error('RELAY_SECRET이 없어요')
  process.exit(1)
}

// ---------- 1) 플러그인 ----------
const decide = async (op, c) => {
  if (op === 'Login') return (await verifyTicket(SECRET, c?.metas?.ticket)) ? { reject: false, unchange: true } : { reject: true, reject_reason: 'ticket' }
  if (op === 'NewProxy') {
    const t = await verifyTicket(SECRET, c?.user?.metas?.ticket)
    if (!t) return { reject: true, reject_reason: 'ticket' }
    if (c.proxy_type !== 'tcp' && c.proxy_type !== 'udp') return { reject: true, reject_reason: 'type' }
    if (!t.p.includes(c.remote_port)) return { reject: true, reject_reason: 'port' }
    const m = NAME_RE.exec(String(c.proxy_name ?? ''))
    if (!m || m[1] !== t.o) return { reject: true, reject_reason: 'name' } // 이름이 소유자 표시로 시작해야 사용량이 누구 것인지 알 수 있다
    return { reject: false, unchange: false, content: { ...c, bandwidth_limit: BW, bandwidth_limit_mode: 'server' } }
  }
  return { reject: false, unchange: true }
}

http
  .createServer((req, res) => {
    let body = ''
    req.on('data', (d) => {
      if ((body += d).length > 20_000) req.destroy()
    })
    req.on('end', async () => {
      let out
      try {
        const j = JSON.parse(body)
        out = await decide(j.op, j.content)
      } catch {
        out = { reject: true, reject_reason: 'bad request' }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(out))
    })
  })
  .listen(PLUGIN_PORT, '127.0.0.1', () => console.log(`플러그인: 127.0.0.1:${PLUGIN_PORT}`))

// ---------- 2) 사용량 ----------
let state = { last: {}, pending: {} } // last: 프록시별로 마지막으로 본 누적값, pending: 아직 못 보낸 소유자별 증가량
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }
} catch {
  // 처음 시작
}
const save = () => fs.writeFileSync(STATE, JSON.stringify(state))

async function poll() {
  for (const type of ['tcp', 'udp']) {
    const res = await fetch(`${DASH}/api/proxy/${type}`, { headers: { Authorization: DASH_AUTH }, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`dashboard ${res.status}`)
    for (const p of (await res.json()).proxies ?? []) {
      const m = NAME_RE.exec(String(p.name))
      if (!m) continue
      const cur = { i: Number(p.todayTrafficIn) || 0, o: Number(p.todayTrafficOut) || 0 }
      const last = state.last[p.name]
      // 누적값이 줄었으면 frps가 다시 시작했거나 날이 바뀐 것이라 지금 값 전체가 새로 늘어난 양이다
      const d = last && cur.i >= last.i && cur.o >= last.o ? { i: cur.i - last.i, o: cur.o - last.o } : cur
      state.last[p.name] = cur
      if (d.i || d.o) {
        const row = (state.pending[m[1]] ??= { up: 0, down: 0 })
        row.up += d.i
        row.down += d.o
      }
    }
  }
  save()
}

async function send() {
  const rows = Object.entries(state.pending).map(([o, v]) => ({ o, up: v.up, down: v.down }))
  if (!rows.length) return
  const payload = JSON.stringify({ at: Date.now(), rows })
  const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'usage', payload, sig: await signReport(SECRET, payload) }), signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`report ${res.status}`)
  state.pending = {}
  save()
  console.log(`사용량 보고: ${rows.length}개 서버`)
}

const guard = (name, fn) => () => fn().catch((e) => console.log(`${name} 실패: ${e.message}`))
setInterval(guard('측정', poll), POLL_MS).unref?.()
setInterval(guard('보고', send), SEND_MS).unref?.()
process.on('SIGTERM', () => process.exit(0))
export { decide, poll, send, state }
