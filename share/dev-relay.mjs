// 내 컴퓨터에서 서버 공유를 시험하는 중계 (Cloudflare 대신). 규칙은 room.mjs·auth.mjs와 같다.
// 실행: node share/dev-relay.mjs  → 앱은 MCSM_SHARE_RELAY=ws://localhost:8788 로 켠다
// 로그인은 "dev" 방식만 있다: 누르면 Discord·Google 없이 바로 시험 계정으로 로그인된다
import http from 'http'
import { WebSocketServer } from 'ws'
import { createSession, guestRoom, handleAuth, ownRoom, verify } from './auth.mjs'
import { forgetAccount, onClose, onMessage } from './room.mjs'

const PORT = Number(process.env.PORT) || 8788
const rooms = new Map() // 방 번호 → { data: Map, sockets: Set }
export const sentPush = [] // 시험용: 보낸 폰 푸시 알림
const accounts = new Map() // 로그인 저장소

const authStore = {
  get: async (k) => structuredClone(accounts.get(k)),
  put: async (k, v) => void accounts.set(k, structuredClone(v)),
  delete: async (k) => void accounts.delete(k),
  list: async (prefix) => new Map([...accounts].filter(([k]) => k.startsWith(prefix)))
}

// 시험 계정 로그인: 로그인 화면 없이 바로 callback으로 돌아간다
const providers = {
  dev: {
    authorize: (redirect, state) => `${redirect}?${new URLSearchParams({ state, code: 'dev' })}`,
    profile: async () => ({ id: 'tester', name: '시험 계정', email: '' })
  }
}

// 시험에서 쓰는 세션 바로 만들기
export const devSession = (name) => createSession(authStore, { provider: 'dev', id: name, name })

// 방 하나의 환경 (worker.mjs의 ShareRoom.room()과 같은 일)
function roomEnv(id) {
  const room = rooms.get(id)
  return {
    store: { get: async (k) => room.data.get(k), put: async (k, v) => void room.data.set(k, structuredClone(v)), delete: async (k) => void room.data.delete(k) },
    sockets: () => [...room.sockets],
    now: () => Date.now(),
    verify: async (session) => {
      const a = await verify(authStore, session)
      return a ? { id: a.id, name: a.name } : null
    },
    own: (acctId, on) => ownRoom(authStore, acctId, id, on),
    guest: (acctId) => guestRoom(authStore, acctId, id),
    // 시험용: 보낸 푸시를 모아 둔다 (sentPush). 토큰에 "Gone"이 들어 있으면 지운 폰처럼 답한다
    push: async (messages) => {
      sentPush.push(...messages)
      return messages.map((x) => (x.to.includes('Gone') ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok' }))
    }
  }
}
// 시험용: 방에 저장된 것 전부 (남은 기록이 없는지 보려고)
export const roomData = (id) => Object.fromEntries(rooms.get(id)?.data ?? [])

export function startDevRelay(port = PORT) {
  const server = http.createServer(async (req, res) => {
    if (!req.url?.startsWith('/api/auth/')) {
      res.writeHead(404).end('not found')
      return
    }
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = chunks.length ? Buffer.concat(chunks) : undefined
    const base = `http://localhost:${port}`
    const out = await handleAuth(new Request(base + req.url, { method: req.method, headers: req.headers, body }), { store: authStore, providers, base, adminKey: 'dev-admin-key', forget: async (id, acctId) => rooms.get(id) && forgetAccount(roomEnv(id), acctId) })
    res.writeHead(out.status, Object.fromEntries(out.headers))
    res.end(Buffer.from(await out.arrayBuffer()))
  })
  const wss = new WebSocketServer({ server })
  wss.on('connection', (raw, req) => {
    const m = /^\/api\/share\/([0-9a-f]{32})$/.exec(req.url ?? '')
    if (!m) return raw.close(1008, 'not found')
    let room = rooms.get(m[1])
    if (!room) rooms.set(m[1], (room = { data: new Map(), sockets: new Set() }))
    let attach = null
    const ws = {
      send: (obj) => raw.readyState === 1 && raw.send(JSON.stringify(obj)),
      close: (code, reason) => raw.close(code, reason),
      get attach() {
        return attach
      },
      setAttach: (obj) => (attach = obj)
    }
    room.sockets.add(ws)
    const env = roomEnv(m[1])
    raw.on('message', (data) => {
      const text = data.toString()
      if (text.length > 256_000) return raw.close(1009, 'too big') // 실제 중계 서버(worker.mjs)와 같은 한도
      onMessage(env, ws, text)
    })
    raw.on('close', () => {
      room.sockets.delete(ws)
      onClose(env, ws)
    })
  })
  server.listen(port)
  // 시험이 끝나면 닫을 수 있게 (예전처럼 wss.close()로 다 닫힌다)
  const close = wss.close.bind(wss)
  wss.close = (cb) => {
    for (const c of wss.clients) c.terminate()
    close()
    server.close(cb)
  }
  return wss
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/').replace(/^\//, '')}`) {
  startDevRelay()
  console.log(`서버 공유 시험용 중계: ws://localhost:${PORT} (로그인: dev 방식)`)
}
