// 디스코드 프로필에 "MC CubePanel 하는 중" 띄우기 (Rich Presence).
// 이 컴퓨터에 켜져 있는 디스코드 앱에 파이프로 직접 말한다 (인터넷으로 보내지 않고, 로그인·토큰도 필요 없다).
// 서버 이름·주소·플레이어 이름은 보내지 않는다. 서버 종류·버전, 접속 인원 수, 켠 시간만 보낸다
import net from 'net'
import path from 'path'
import { randomUUID } from 'crypto'
import { getPlayers, getStartedAt, onServerEvent } from './runner'
import { readServerInfo } from './servers'
import { getAppSettings } from './appsettings'
import { tr } from './i18n'
import { SOFTWARE_INFO } from '../shared-types'

const CLIENT_ID = '1570415572871811215' // 디스코드 앱 번호 (공개 값). 이 앱의 이름과 아이콘이 프로필에 뜬다
const SITE = 'https://cubepanel.kr'
const RETRY_MS = 30_000 // 디스코드가 꺼져 있으면 이만큼 뒤에 다시 붙어 본다
// 시험용: MCSM_PRESENCE_WAIT_MS로 줄인다. 디스코드는 20초에 5번까지만 받아서 모아 보낸다
const GAP_MS = (): number => Number(process.env.MCSM_PRESENCE_WAIT_MS) || 5000

export interface Activity {
  details: string
  state?: string
  timestamps?: { start: number }
  assets: { large_image: string; large_text: string }
  buttons: { label: string; url: string }[]
}

const pipePath = (n: number): string =>
  process.env.MCSM_DISCORD_IPC || // 시험용 가짜 디스코드
  (process.platform === 'win32' ? `\\\\?\\pipe\\discord-ipc-${n}` : path.join(process.env.TMPDIR || '/tmp', `discord-ipc-${n}`))

function connectTo(n: number): Promise<net.Socket | null> {
  return new Promise((resolve) => {
    const s = net.connect(pipePath(n))
    s.once('connect', () => resolve(s))
    s.once('error', () => resolve(null))
  })
}
async function openPipe(): Promise<net.Socket | null> {
  for (let n = 0; n < 10; n++) {
    const s = await connectTo(n)
    if (s) return s
  }
  return null
}

// 주고받는 모양: [종류 4바이트][길이 4바이트][JSON]
const OP = { hello: 0, frame: 1, close: 2, ping: 3, pong: 4 }
const pack = (op: number, data: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(data))
  const head = Buffer.alloc(8)
  head.writeUInt32LE(op, 0)
  head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body])
}

const up = new Map<string, number>() // 켜져 있는 서버 → 켠 시각
let windowOpen = false
let sock: net.Socket | null = null
let ready = false
let connecting = false
let retry: ReturnType<typeof setTimeout> | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let lastSentAt = 0
let lastSent = ''

// 지금 보여 줄 것. 서버가 켜져 있거나 창을 보고 있을 때만 (트레이에만 있을 때 하루 종일 떠 있지 않게)
export function currentActivity(): Activity | null {
  if (getAppSettings().discordPresence !== true) return null
  const servers = [...up.keys()]
  const base = { assets: { large_image: `${SITE}/icon.png`, large_text: 'MC CubePanel' }, buttons: [{ label: tr('MC CubePanel 받기'), url: SITE }] }
  if (!servers.length) return windowOpen ? { details: tr('서버 관리 중'), ...base } : null
  let what = tr('서버 {0}개 운영 중').replace('{0}', String(servers.length))
  if (servers.length === 1) {
    what = tr('서버 운영 중')
    try {
      const info = readServerInfo(servers[0])
      const label = SOFTWARE_INFO[info.software]?.label
      if (label) what += ` · ${tr(label)} ${info.mcVersion}`
    } catch {
      // 서버 정보를 못 읽으면 종류 없이
    }
  }
  const online = servers.reduce((n, f) => n + getPlayers(f).length, 0)
  const start = Math.min(...up.values())
  return { details: what, state: tr('{0}명 접속 중').replace('{0}', String(online)), timestamps: { start }, ...base }
}

function drop(): void {
  sock?.destroy()
  sock = null
  ready = false
  lastSent = ''
}

function onFrame(s: net.Socket, op: number, data: { evt?: string }): void {
  if (op === OP.ping) s.write(pack(OP.pong, data))
  else if (op === OP.close) drop()
  else if (op === OP.frame && data.evt === 'READY') {
    ready = true
    refreshPresence()
  }
}

async function connect(): Promise<void> {
  if (sock || connecting) return
  connecting = true
  const s = await openPipe()
  connecting = false
  if (!s) return retryLater()
  if (!currentActivity()) return void s.destroy() // 붙는 사이에 끄거나 서버가 꺼졌다
  sock = s
  let buf = Buffer.alloc(0)
  s.on('data', (d: Buffer) => {
    buf = Buffer.concat([buf, d])
    while (buf.length >= 8) {
      const len = buf.readUInt32LE(4)
      if (len > 1_000_000) return drop() // 디스코드가 아닌 것과 말하고 있다
      if (buf.length < 8 + len) return
      const op = buf.readUInt32LE(0)
      const body = buf.subarray(8, 8 + len).toString('utf8')
      buf = buf.subarray(8 + len)
      try {
        onFrame(s, op, JSON.parse(body))
      } catch {
        // 못 알아듣는 말은 넘긴다
      }
    }
  })
  s.on('error', () => undefined) // 끊기면 close가 이어서 온다
  s.on('close', () => {
    if (sock === s) drop()
    if (!sock) retryLater()
  })
  s.write(pack(OP.hello, { v: 1, client_id: CLIENT_ID }))
}

function retryLater(): void {
  if (retry || !currentActivity()) return
  retry = setTimeout(() => {
    retry = null
    refreshPresence()
  }, RETRY_MS)
  retry.unref?.()
}

// 바뀐 것이 있으면 알린다. 자주 바뀌어도 모아서 보낸다
export function refreshPresence(): void {
  if (timer) return
  timer = setTimeout(
    () => {
      timer = null
      const a = currentActivity()
      if (!a) return drop() // 연결을 끊으면 디스코드가 바로 지운다
      if (!sock) return void (retry ? undefined : connect())
      const text = JSON.stringify(a)
      if (!ready || text === lastSent) return
      lastSent = text
      lastSentAt = Date.now()
      sock.write(pack(OP.frame, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: a }, nonce: randomUUID() }))
    },
    Math.max(50, lastSentAt + GAP_MS() - Date.now())
  )
  timer.unref?.()
}

export function setPresenceWindow(open: boolean): void {
  if (windowOpen === open) return
  windowOpen = open
  refreshPresence()
}

// 아직 물어본 적이 없고 디스코드가 켜져 있으면 true (한 번만 물어본다)
export async function shouldAskPresence(): Promise<boolean> {
  if (getAppSettings().discordPresence !== null) return false
  const s = await openPipe()
  s?.destroy()
  return !!s
}

export function startPresence(): void {
  onServerEvent((e) => {
    if (e.type === 'status') {
      if (e.state === 'running') up.set(e.folderPath, getStartedAt(e.folderPath) ?? Date.now())
      else up.delete(e.folderPath)
    } else if (e.type !== 'players') return
    refreshPresence()
  })
}
