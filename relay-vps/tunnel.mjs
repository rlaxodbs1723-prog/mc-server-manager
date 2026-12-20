// 자체 중계 서버 (frp 없이). 서울 VPS에서 frps 옆에 같이 돈다. 앱 1.4.4부터 이쪽으로 붙고, 옛 앱은 계속 frps를 쓴다.
// 하는 일:
//  1) 앱이 제어 포트(기본 7001, TLS)로 붙어 티켓을 내면, 티켓에 적힌 포트만 이 서버에서 연다 (자바 TCP, 배드락·보이스챗 UDP, Geyser TCP+UDP)
//  2) 플레이어가 TCP로 들어오면 앱에 "손님 왔어(OPEN)"를 보내고, 앱이 새 연결로 JOIN하면 둘을 그대로 잇는다
//  3) UDP는 패킷마다 보낸 사람(ip:port)을 붙여 제어 연결로 주고받는다
//  4) 포트마다 속도 상한을 걸고, 서버(소유자)별 사용량을 5분마다 사이트(/api/relay)에 서명해서 보낸다 (frp 에이전트와 같은 형식)
// 티켓 검사는 ticket.mjs(사이트와 같은 코드). 비밀 값은 환경변수 RELAY_SECRET뿐이다. 설치: README.md
//
// 프레임: [종류 1바이트][길이 4바이트][내용]
//  1 HELLO  앱→서버  {v, ticket, open:[{port, tcp, udp}]}
//  2 READY  서버→앱  {ok:true, sid} | {ok:false, code}
//  3 OPEN   서버→앱  {id, port}            (앱은 새 연결을 열어 첫 프레임으로 JOIN을 보내고, 그 뒤는 날 데이터)
//  4 JOIN   앱→서버  {sid, id}
//  5 UDP    양쪽     [포트 2바이트][보낸 사람 길이 1바이트][보낸 사람 "ip:port"][데이터]
//  6 PING / 7 PONG
//  8 REFUSE 앱→서버  {id}                   (앱 쪽 마인크래프트 서버에 못 붙었다)
import fs from 'fs'
import net from 'net'
import tls from 'tls'
import dgram from 'dgram'
import crypto from 'crypto'
import { pathToFileURL } from 'url'
import { signReport, verifyTicket } from './ticket.mjs'

export const T = { HELLO: 1, READY: 2, OPEN: 3, JOIN: 4, UDP: 5, PING: 6, PONG: 7, REFUSE: 8 }
const MAX_FRAME = 70_000 // UDP 한 덩어리(최대 65535)와 머리말이 들어갈 만큼
const PING_MS = 15_000
const DEAD_MS = 45_000
const JOIN_WAIT_MS = 10_000
const MAX_SESSIONS = 300
const MAX_TCP_PER_SESSION = 100
const MAX_PENDING = 50
const MAX_UDP_PEERS = 500 // 포트 하나에 동시에 기억할 UDP 상대 수
const UDP_PEER_TTL_MS = 5 * 60_000 // 이만큼 아무것도 안 보낸 상대에게는 더 보내지 않는다
const CONTROL_HIGH_WATER = 4 * 1024 * 1024 // 제어 연결에 이만큼 쌓이면 UDP는 버린다 (게임 UDP는 늦게 가느니 버리는 게 낫다)

export function frame(type, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload))
  const head = Buffer.alloc(5)
  head[0] = type
  head.writeUInt32BE(body.length, 1)
  return Buffer.concat([head, body])
}

// 들어오는 바이트를 프레임으로 자른다. 너무 크면 연결을 끊는다
export function reader(onFrame, onBad) {
  let buf = Buffer.alloc(0)
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(1)
      if (len > MAX_FRAME) return onBad()
      if (buf.length < 5 + len) break
      const type = buf[0]
      const body = buf.subarray(5, 5 + len)
      buf = buf.subarray(5 + len)
      if (onFrame(type, body) === false) return buf // 멈춤: 남은 바이트를 돌려준다 (JOIN 다음은 날 데이터)
    }
    return null
  }
}

export function udpFrame(port, peer, data) {
  const p = Buffer.from(peer)
  const head = Buffer.alloc(3)
  head.writeUInt16BE(port, 0)
  head[2] = p.length
  return frame(T.UDP, Buffer.concat([head, p, data]))
}
export function parseUdp(body) {
  if (body.length < 3) return null
  const port = body.readUInt16BE(0)
  const n = body[2]
  if (body.length < 3 + n) return null
  return { port, peer: body.subarray(3, 3 + n).toString(), data: body.subarray(3 + n) }
}

const json = (b) => {
  try {
    return JSON.parse(b.toString())
  } catch {
    return null
  }
}

// 속도 상한 (초당 바이트). take가 false면 지금은 넘쳤다: TCP는 잠깐 멈추고, UDP는 버린다
function bucket(rate) {
  let tokens = rate
  let at = Date.now()
  const fill = () => {
    const now = Date.now()
    tokens = Math.min(rate, tokens + ((now - at) / 1000) * rate)
    at = now
  }
  return {
    take(n) {
      fill()
      tokens -= n
      return tokens >= 0
    },
    waitMs() {
      fill()
      return tokens >= 0 ? 0 : Math.ceil((-tokens / rate) * 1000)
    }
  }
}

export function parseBw(s) {
  const m = /^(\d+(?:\.\d+)?)\s*(KB|MB)?$/i.exec(String(s ?? '').trim())
  if (!m) return 2 * 1024 * 1024
  return Math.round(Number(m[1]) * (m[2]?.toUpperCase() === 'KB' ? 1024 : 1024 * 1024))
}

export function createTunnelServer(opts) {
  const { secret, bw = 2 * 1024 * 1024, bindHost = '0.0.0.0', log = () => {} } = opts
  const sessions = new Map() // sid -> session
  const byOwner = new Map() // owner -> session
  const usage = new Map() // owner -> {up, down}
  const add = (owner, up, down) => {
    const u = usage.get(owner) ?? { up: 0, down: 0 }
    u.up += up
    u.down += down
    usage.set(owner, u)
  }

  function closeSession(s, why) {
    if (s.closed) return
    s.closed = true
    sessions.delete(s.sid)
    if (byOwner.get(s.owner) === s) byOwner.delete(s.owner)
    clearInterval(s.timer)
    for (const srv of s.tcpServers) srv.close()
    for (const u of s.udps.values()) u.close()
    for (const c of s.conns) c.destroy()
    for (const p of s.pending.values()) {
      clearTimeout(p.timer)
      p.player.destroy()
    }
    s.ctl.destroy()
    log(`닫음 ${s.owner} (${why})`)
  }

  // 양쪽을 잇는다. 속도 상한은 포트마다 (frp와 같다)
  function pipe(s, player, app, lim) {
    s.conns.add(player)
    s.conns.add(app)
    // 멈춘 이유가 둘(받는 쪽이 밀림, 속도 상한)이라 둘 다 풀렸을 때만 다시 흐르게 한다
    const flow = (from, to, isDown) => {
      let draining = false
      let slowed = false
      const go = () => !draining && !slowed && from.resume()
      from.on('data', (d) => {
        isDown ? add(s.owner, 0, d.length) : add(s.owner, d.length, 0)
        if (!to.write(d) && !draining) {
          draining = true
          from.pause()
          to.once('drain', () => ((draining = false), go()))
        }
        if (!lim.take(d.length) && !slowed) {
          slowed = true
          from.pause()
          setTimeout(() => ((slowed = false), go()), lim.waitMs())
        }
      })
    }
    flow(player, app, false)
    flow(app, player, true)
    const end = () => {
      player.destroy()
      app.destroy()
      s.conns.delete(player)
      s.conns.delete(app)
    }
    player.on('close', end).on('error', end)
    app.on('close', end).on('error', end)
  }

  async function hello(ctl, body) {
    const h = json(body)
    const t = await verifyTicket(secret, h?.ticket)
    if (!t) return ctl.end(frame(T.READY, { ok: false, code: 'ticket' }))
    const open = Array.isArray(h.open) ? h.open.slice(0, 8) : []
    if (!open.length || open.some((o) => !t.p.includes(o?.port) || (!o.tcp && !o.udp))) return ctl.end(frame(T.READY, { ok: false, code: 'port' }))
    if (sessions.size >= MAX_SESSIONS && !byOwner.has(t.o)) return ctl.end(frame(T.READY, { ok: false, code: 'full' }))
    // 같은 서버가 다시 붙으면(앱이 다시 연결) 예전 연결을 닫고 포트를 넘겨받는다
    const old = byOwner.get(t.o)
    if (old) closeSession(old, '다시 연결')
    const s = { sid: crypto.randomBytes(16).toString('hex'), owner: t.o, ctl, tcpServers: [], udps: new Map(), conns: new Set(), pending: new Map(), seq: 0, closed: false, last: Date.now(), timer: null }
    sessions.set(s.sid, s)
    byOwner.set(t.o, s)
    try {
      for (const o of open) {
        if (o.tcp) {
          const lim = bucket(bw)
          const srv = net.createServer((player) => {
            if (s.pending.size >= MAX_PENDING || s.conns.size >= MAX_TCP_PER_SESSION * 2) return player.destroy()
            player.setNoDelay(true)
            player.pause()
            player.on('error', () => undefined)
            const id = ++s.seq
            const timer = setTimeout(() => {
              s.pending.delete(id)
              player.destroy()
            }, JOIN_WAIT_MS)
            s.pending.set(id, { player, lim, timer })
            ctl.write(frame(T.OPEN, { id, port: o.port }))
          })
          await new Promise((res, rej) => srv.once('error', rej).listen(o.port, bindHost, res))
          srv.on('error', () => undefined)
          s.tcpServers.push(srv)
        }
        if (o.udp) {
          const lim = bucket(bw)
          const u = dgram.createSocket('udp4')
          await new Promise((res, rej) => {
            u.once('error', rej)
            u.bind(o.port, bindHost, res)
          })
          u.on('error', () => undefined)
          // 먼저 보내 온 상대에게만 답을 보낸다 (앱이 아무 주소나 적어 이 서버를 남을 공격하는 데 쓰지 못하게)
          const peers = new Map()
          u.on('message', (msg, r) => {
            const peer = `${r.address}:${r.port}`
            if (!peers.has(peer) && peers.size >= MAX_UDP_PEERS) return
            peers.set(peer, Date.now())
            if (ctl.writableLength > CONTROL_HIGH_WATER || !lim.take(msg.length)) return
            add(s.owner, msg.length, 0)
            ctl.write(udpFrame(o.port, peer, msg))
          })
          s.udps.set(o.port, Object.assign(u, { lim, peers }))
        }
      }
    } catch (e) {
      ctl.write(frame(T.READY, { ok: false, code: 'busy' }))
      closeSession(s, `포트 못 엶: ${e.message}`)
      return
    }
    ctl.write(frame(T.READY, { ok: true, sid: s.sid }))
    log(`열림 ${s.owner} ${open.map((o) => o.port).join(',')}`)
    s.timer = setInterval(() => {
      if (Date.now() - s.last > DEAD_MS) return closeSession(s, '응답 없음')
      const old = Date.now() - UDP_PEER_TTL_MS
      for (const u of s.udps.values()) for (const [p, t] of u.peers) if (t < old) u.peers.delete(p)
      ctl.write(frame(T.PING))
    }, PING_MS)
    s.timer.unref?.()
    return s
  }

  function onSocket(sock) {
    sock.setNoDelay(true)
    sock.on('error', () => undefined)
    let s = null
    let first = true
    const kill = setTimeout(() => !s && sock.destroy(), JOIN_WAIT_MS)
    let busy = Promise.resolve()
    const feed = reader(
      (type, body) => {
        if (first) {
          first = false
          if (type === T.JOIN) {
            clearTimeout(kill)
            const j = json(body)
            const owner = sessions.get(String(j?.sid ?? ''))
            const p = owner?.pending.get(Number(j?.id))
            if (!p) {
              sock.destroy()
              return false
            }
            owner.pending.delete(Number(j.id))
            clearTimeout(p.timer)
            pipe(owner, p.player, sock, p.lim)
            p.player.resume()
            return false
          }
          if (type !== T.HELLO) {
            sock.destroy()
            return false
          }
          busy = hello(sock, body).then((x) => {
            clearTimeout(kill)
            s = x ?? null
            if (s) sock.on('close', () => closeSession(s, '앱 연결 끊김'))
          })
          return
        }
        // 제어 연결의 나머지 프레임 (HELLO 처리가 끝난 뒤에 처리한다)
        busy = busy.then(() => {
          if (!s || s.closed) return
          s.last = Date.now()
          if (type === T.PING) sock.write(frame(T.PONG))
          else if (type === T.UDP) {
            const m = parseUdp(body)
            const u = m && s.udps.get(m.port)
            const seen = u?.peers.get(m.peer)
            if (!u || !seen || Date.now() - seen > UDP_PEER_TTL_MS) return
            const [host, port] = [m.peer.slice(0, m.peer.lastIndexOf(':')), Number(m.peer.slice(m.peer.lastIndexOf(':') + 1))]
            if (port && u.lim.take(m.data.length)) {
              add(s.owner, 0, m.data.length)
              u.send(m.data, port, host)
            }
          } else if (type === T.REFUSE) {
            const p = s.pending.get(Number(json(body)?.id))
            if (p) {
              s.pending.delete(Number(json(body).id))
              clearTimeout(p.timer)
              p.player.destroy()
            }
          }
        })
      },
      () => sock.destroy()
    )
    const onData = (d) => {
      const rest = feed(d)
      if (rest) {
        // JOIN 다음 바이트는 플레이어에게 가는 날 데이터다
        sock.removeListener('data', onData)
        if (rest.length) sock.unshift(rest)
      }
    }
    sock.on('data', onData)
  }

  const server = opts.tls ? tls.createServer({ key: opts.tls.key, cert: opts.tls.cert }, onSocket) : net.createServer(onSocket)
  return {
    server,
    listen: (port) => new Promise((res) => server.listen(port, bindHost, res)),
    close: () => {
      for (const s of [...sessions.values()]) closeSession(s, '서버 끔')
      server.close()
    },
    sessions,
    // 보고할 사용량을 꺼내고 비운다
    takeUsage() {
      const rows = [...usage.entries()].map(([o, v]) => ({ o, up: v.up, down: v.down })).filter((r) => r.up || r.down)
      usage.clear()
      return rows
    },
    putBack(rows) {
      for (const r of rows) add(r.o, r.up, r.down)
    }
  }
}

// ---------- 직접 실행 ----------
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const SECRET = process.env.RELAY_SECRET ?? ''
  if (!SECRET) {
    console.error('RELAY_SECRET이 없어요')
    process.exit(1)
  }
  const API = process.env.RELAY_API || 'https://cubepanel.kr/api/relay'
  const PORT = Number(process.env.TUNNEL_PORT) || 7001
  const SEND_MS = Number(process.env.RELAY_SEND_MS) || 5 * 60_000
  const keyFile = process.env.TUNNEL_KEY || '/opt/cubepanel-relay/tunnel-key.pem'
  const certFile = process.env.TUNNEL_CERT || '/opt/cubepanel-relay/tunnel-cert.pem'
  const t = createTunnelServer({ secret: SECRET, bw: parseBw(process.env.RELAY_BW), tls: { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, log: (m) => console.log(m) })
  await t.listen(PORT)
  console.log(`중계 서버: ${PORT} (TLS)`)
  setInterval(async () => {
    const rows = t.takeUsage()
    if (!rows.length) return
    try {
      const payload = JSON.stringify({ at: Date.now(), rows })
      const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'usage', payload, sig: await signReport(SECRET, payload) }), signal: AbortSignal.timeout(15_000) })
      if (!res.ok) throw new Error(`report ${res.status}`)
      console.log(`사용량 보고: ${rows.length}개 서버`)
    } catch (e) {
      t.putBack(rows)
      console.log(`보고 실패: ${e.message}`)
    }
  }, SEND_MS).unref?.()
  process.on('SIGTERM', () => {
    t.close()
    process.exit(0)
  })
}
