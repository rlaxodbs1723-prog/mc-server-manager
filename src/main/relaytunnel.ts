// 자체 중계 연결 (frp 없이). 서울 서버의 relay-vps/tunnel.mjs와 짝이다. 프레임 형식은 그 파일 맨 위 설명 참고.
// frpc.exe를 따로 받아 실행하지 않으니 백신이 지울 파일이 없고, 맥에서도 된다.
// 연결이 끊기면 스스로 다시 붙는다 (티켓이 살아 있는 동안). 끊김·다시 연결은 onHealth로 알린다.
import dgram from 'dgram'
import net from 'net'
import tls from 'tls'

const T = { HELLO: 1, READY: 2, OPEN: 3, JOIN: 4, UDP: 5, PING: 6, PONG: 7, REFUSE: 8 } as const
const MAX_FRAME = 70_000
const PING_MS = 15_000
const DEAD_MS = 45_000
const UDP_IDLE_MS = 120_000
const CONNECT_MS = 10_000

export interface TunnelOpen {
  port: number // 중계 서버에서 열 포트
  local: number // 이 컴퓨터의 서버 포트
  tcp: boolean
  udp: boolean
}

export class TunnelRefused extends Error {
  constructor(readonly code: string) {
    super(`중계 서버가 거절했어요 (${code})`)
  }
}

function frame(type: number, payload: Buffer | object = Buffer.alloc(0)): Buffer {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload))
  const head = Buffer.alloc(5)
  head[0] = type
  head.writeUInt32BE(body.length, 1)
  return Buffer.concat([head, body])
}

function reader(onFrame: (type: number, body: Buffer) => void, onBad: () => void): (chunk: Buffer) => void {
  let buf: Buffer = Buffer.alloc(0)
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(1)
      if (len > MAX_FRAME) return onBad()
      if (buf.length < 5 + len) break
      const type = buf[0]
      const body = buf.subarray(5, 5 + len)
      buf = buf.subarray(5 + len)
      onFrame(type, body)
    }
  }
}

const json = (b: Buffer): Record<string, unknown> | null => {
  try {
    return JSON.parse(b.toString()) as Record<string, unknown>
  } catch {
    return null
  }
}

export interface TunnelOptions {
  host: string
  port: number
  ticket: string
  open: TunnelOpen[]
  plain?: boolean // 시험용: TLS 없이
  onHealth?: (state: 'down' | 'up') => void
  log?: (m: string) => void
}

// 한 서버(폴더)의 중계 연결. start()가 처음 연결에 성공하면 돌아오고, 그 뒤로는 끊겨도 알아서 다시 붙는다
export class Tunnel {
  private ctl: net.Socket | null = null
  private sid = ''
  private stopped = false
  private down = false
  private retry: ReturnType<typeof setTimeout> | null = null
  private ping: ReturnType<typeof setInterval> | null = null
  private last = 0
  private readonly conns = new Set<net.Socket>()
  private readonly udps = new Map<string, { sock: dgram.Socket; at: number }>()
  private sweep: ReturnType<typeof setInterval> | null = null

  constructor(private readonly o: TunnelOptions) {}

  private dial(): net.Socket {
    const { host, port } = this.o
    return this.o.plain ? net.connect({ host, port }) : tls.connect({ host, port, servername: host, rejectUnauthorized: false }) // 티켓은 짧게 쓰는 입장권이라 엿보기만 막으면 된다 (frp도 같다)
  }

  start(): Promise<void> {
    this.sweep ??= setInterval(() => {
      const now = Date.now()
      for (const [k, u] of this.udps) if (now - u.at > UDP_IDLE_MS) (u.sock.close(), this.udps.delete(k))
    }, 30_000)
    this.sweep.unref?.()
    return this.connect()
  }

  private connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false
      const fail = (e: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        sock.destroy()
        reject(e)
      }
      const sock = this.dial()
      sock.setNoDelay(true)
      const timer = setTimeout(() => fail(new Error('중계 서버 연결 시간 초과')), CONNECT_MS)
      sock.once('error', (e) => fail(e))
      sock.once(this.o.plain ? 'connect' : 'secureConnect', () => {
        sock.write(frame(T.HELLO, { v: 1, ticket: this.o.ticket, open: this.o.open.map(({ port, tcp, udp }) => ({ port, tcp, udp })) }))
      })
      sock.on(
        'data',
        reader(
          (type, body) => {
            this.last = Date.now()
            if (type === T.READY) {
              const r = json(body)
              if (!r?.ok) return fail(new TunnelRefused(String(r?.code ?? 'error')))
              settled = true
              clearTimeout(timer)
              this.adopt(sock, String(r.sid))
              resolve()
            } else if (type === T.OPEN) this.onOpen(json(body))
            else if (type === T.UDP) this.onUdp(body)
            else if (type === T.PING) sock.write(frame(T.PONG))
          },
          () => sock.destroy()
        )
      )
      sock.once('close', () => {
        if (!settled) return fail(new Error('중계 서버가 연결을 끊었어요'))
        if (this.ctl === sock) this.lost()
      })
    })
  }

  // 연결 성공: 이제부터 이 제어 연결을 쓴다
  private adopt(sock: net.Socket, sid: string): void {
    this.ctl = sock
    this.sid = sid
    this.last = Date.now()
    sock.removeAllListeners('error')
    sock.on('error', () => undefined)
    if (this.ping) clearInterval(this.ping)
    this.ping = setInterval(() => {
      if (Date.now() - this.last > DEAD_MS) return sock.destroy()
      sock.write(frame(T.PING))
    }, PING_MS)
    this.ping.unref?.()
    if (this.down) {
      this.down = false
      this.o.onHealth?.('up')
    }
  }

  // 제어 연결이 끊겼다: 다시 붙는다 (2초, 5초, 10초, 이후 20초마다)
  private lost(attempt = 0): void {
    this.ctl = null
    if (this.ping) clearInterval(this.ping)
    if (this.stopped) return
    if (!this.down) {
      this.down = true
      this.o.onHealth?.('down')
    }
    const wait = [2000, 5000, 10_000][attempt] ?? 20_000
    this.retry = setTimeout(() => {
      if (this.stopped) return
      this.connect().catch((e: Error) => {
        this.o.log?.(`[relay] 다시 연결 실패: ${e.message}`)
        if (!this.stopped) this.lost(attempt + 1)
      })
    }, wait)
  }

  // 플레이어가 TCP로 들어왔다: 서버로 새 연결을 열어 JOIN하고, 이 컴퓨터의 마인크래프트 서버와 잇는다
  private onOpen(m: Record<string, unknown> | null): void {
    const id = Number(m?.id)
    const o = this.o.open.find((x) => x.port === Number(m?.port) && x.tcp)
    if (!id || !o) return
    const refuse = (): void => void this.ctl?.write(frame(T.REFUSE, { id }))
    const local = net.connect({ host: '127.0.0.1', port: o.local })
    local.setNoDelay(true)
    local.once('error', () => {
      refuse()
      remote?.destroy()
    })
    let remote: net.Socket | null = null
    local.once('connect', () => {
      const r = this.dial()
      remote = r
      r.setNoDelay(true)
      r.once(this.o.plain ? 'connect' : 'secureConnect', () => {
        r.write(frame(T.JOIN, { sid: this.sid, id }))
        local.pipe(r)
        r.pipe(local)
      })
      const end = (): void => {
        local.destroy()
        r.destroy()
        this.conns.delete(local)
        this.conns.delete(r)
      }
      r.on('error', end).on('close', end)
      local.on('error', end).on('close', end)
      this.conns.add(local)
      this.conns.add(r)
    })
  }

  // 밖의 플레이어가 보낸 UDP: 플레이어마다 이 컴퓨터에 UDP 소켓을 하나 두고 서버와 주고받는다
  private onUdp(body: Buffer): void {
    if (body.length < 3) return
    const port = body.readUInt16BE(0)
    const n = body[2]
    const peer = body.subarray(3, 3 + n).toString()
    const data = body.subarray(3 + n)
    const o = this.o.open.find((x) => x.port === port && x.udp)
    if (!o) return
    const key = `${port}|${peer}`
    let u = this.udps.get(key)
    if (!u) {
      const sock = dgram.createSocket('udp4')
      sock.on('error', () => undefined)
      const head = Buffer.alloc(3)
      head.writeUInt16BE(port, 0)
      const p = Buffer.from(peer)
      head[2] = p.length
      sock.on('message', (msg) => {
        const cur = this.udps.get(key)
        if (cur) cur.at = Date.now()
        this.ctl?.write(frame(T.UDP, Buffer.concat([head, p, msg])))
      })
      u = { sock, at: Date.now() }
      this.udps.set(key, u)
    }
    u.at = Date.now()
    u.sock.send(data, o.local, '127.0.0.1')
  }

  get isDown(): boolean {
    return this.down
  }

  close(): void {
    this.stopped = true
    if (this.retry) clearTimeout(this.retry)
    if (this.ping) clearInterval(this.ping)
    if (this.sweep) clearInterval(this.sweep)
    this.ctl?.destroy()
    this.ctl = null
    for (const c of this.conns) c.destroy()
    this.conns.clear()
    for (const u of this.udps.values()) u.sock.close()
    this.udps.clear()
  }
}
