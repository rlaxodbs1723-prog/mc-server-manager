// 서버 공유: 방장 앱과 친구 앱을 중계 서버의 "방"(share/room.mjs)으로 잇는다.
// - 방장: 공유한 서버마다 방에 붙어 있다가, 친구의 요청 중 허락된 것만 이 앱의 원래 기능으로 실행하고 답한다.
//         서버 로그·상태·접속자 변화는 친구들에게 그대로 알린다
// - 친구: 공유받은 서버를 목록에 "remote:방번호"로 보여 주고, 화면의 요청을 방장에게 보낸다 (remoteipc.ts)
// - 방장 본인의 폰 앱: 모든 서버가 방을 하나씩 갖고, 같은 계정으로 로그인한 폰은 초대 코드 없이 모든 권한으로 들어온다
//   (방이 기기 번호를 "o-..."로 준다). 친구 공유를 켜지 않은 서버는 share.open이 false다
// 서버는 늘 방장 컴퓨터에서 돈다. 방장 앱이 꺼져 있으면 친구 쪽은 "방장 컴퓨터가 꺼져 있어요"가 된다
// 시험용: MCSM_SHARE_RELAY=ws://localhost:8788 (node share/dev-relay.mjs)
import { app, BrowserWindow } from 'electron'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { SHARE_PERMS, type ServerEvent, type ServerListItem, type ServerState, type ShareDevice, type SharePerm, type ShareRole, type Software } from '../shared-types'
import { getAccount, onAccountChange, sessionToken } from './account'
import { localHandler, REMOTE, setRemoteForwarder } from './remoteipc'
import { getPlayers, getState, onServerEvent } from './runner'
import { notify } from './notify'
import { patchServerInfo, readServerInfo } from './servers'

const RELAY = (): string => process.env.MCSM_SHARE_RELAY ?? 'wss://cubepanel.kr'
const roomUrl = (room: string): string => `${RELAY()}/api/share/${room}`
const hash = (text: string): string => crypto.createHash('sha256').update(`cubepanel-share:${text}`).digest('hex')
const hex = (bytes: number): string => crypto.randomBytes(bytes).toString('hex')

// 친구가 부를 수 있는 기능 (권한별). 여기 없는 것은 방장 앱이 거절한다.
// 되돌릴 수 없는 일(리셋·되돌리기·지우기)과 파일·설정 파일·모드는 넣지 않는다
// 보기만: 콘솔·관리·월드·채팅 탭이 정보를 읽는 데 쓰는 것
const VIEW = new Set([
  'getLog', 'getInvite', 'getStats', 'getManageInfo', 'getPlayerHistory', 'getPlayerData', 'getWhitelist',
  'listChatLogs', 'readChatLog', 'getSettings', 'getHardcore', 'listGameRules', 'getGameRuleLang', 'getBedrockManage', 'getBedrockExperiments'
])
// 항목별 권한이 있어야 부를 수 있는 것 (월드 설정은 허락한 칸만, saveSettings 참고)
const NEEDS: Record<string, SharePerm> = {
  startServer: 'start', stopServer: 'stop',
  sendCommand: 'console',
  addWhitelist: 'whitelist', removeWhitelist: 'whitelist', setWhitelistEnabled: 'whitelist',
  setGameRule: 'world', setHardcore: 'world', setBedrockExperiment: 'world', setBedrockHardcore: 'world',
  setLogKeepDays: 'chat',
  listBackups: 'backup', getBackupSettings: 'backup', createBackup: 'backup', restoreBackup: 'backup', deleteBackup: 'backup', setBackupSettings: 'backup'
}
// 관리 탭의 한 가지 일(manage·bedrockAction)마다 필요한 권한
const ACTION_NEEDS: Record<string, SharePerm> = {
  say: 'announce',
  difficulty: 'difficulty',
  gamemodeAll: 'gamemodeAll',
  time: 'timeWeather', weather: 'timeWeather',
  save: 'world',
  op: 'players', deop: 'players', kick: 'players', ban: 'players', pardon: 'players', gamemode: 'players', tp: 'players', give: 'players', heal: 'players', kill: 'players',
  allow: 'whitelist', disallow: 'whitelist', allowOn: 'whitelist'
}
const cleanPerms = (list: unknown): SharePerm[] => SHARE_PERMS.filter((p) => Array.isArray(list) && list.includes(p))
// 방(중계)에는 "보기만/관리자" 표시만 둔다. 실제 권한은 방장 앱이 기기별로 갖고 있다
const roleOf = (perms: SharePerm[]): ShareRole => (perms.length ? 'admin' : 'view')
const presetOf = (role: unknown): SharePerm[] => (role === 'admin' ? [...SHARE_PERMS] : [])
// 방장 본인(같은 계정의 폰): 방이 "o-"로 시작하는 기기 번호를 준다. 친구 기기 번호는 16진수뿐이라 흉내 낼 수 없다
const isOwner = (device: string): boolean => device.startsWith('o-')
function permsOf(folderPath: string, device: string, role: unknown): SharePerm[] {
  if (isOwner(device)) return [...SHARE_PERMS]
  const p = readServerInfo(folderPath).share?.perms?.[device]
  return p ? cleanPerms(p) : presetOf(role)
}
function savePerms(folderPath: string, device: string, perms: SharePerm[] | null): void {
  const share = readServerInfo(folderPath).share
  if (!share) return
  const all = { ...(share.perms ?? {}) }
  if (perms) all[device] = perms
  else delete all[device]
  patchServerInfo(folderPath, { share: { ...share, perms: all } })
}
// 친구가 바꿀 수 없는 server.properties 칸: 포트·주소·원격 관리(RCON)·월드 이름·리소스팩 주소 등
const LOCKED_PROPS = /^(server-port|server-portv6|server-ip|enable-rcon|rcon\.|enable-query|query\.|level-name|resource-pack|require-resource-pack|management-server|enable-jmx|server-udp-ports|transport)/
// 친구가 보낸 설정 저장 요청에서 허락한 것만 남긴다 (메모리·자바 옵션은 방장 컴퓨터에서 프로그램을 실행하는 방식이라 막는다)
// 권한에 따라 칸도 나눈다: 난이도(difficulty) · 나머지 월드 칸(world) · 환영 메시지(welcome) · 켜기 전 백업(backup). 권한 없는 칸은 버린다
function safeSettings(raw: unknown, perms: SharePerm[]): { properties: Record<string, string>; automation?: { welcome?: string; startBackup?: boolean } } | null {
  const s = (raw ?? {}) as { properties?: Record<string, unknown>; automation?: { welcome?: unknown; startBackup?: unknown } }
  const properties: Record<string, string> = {}
  for (const [k, v] of Object.entries(s.properties ?? {})) {
    if (!/^[a-z0-9.-]{1,64}$/.test(k) || LOCKED_PROPS.test(k)) continue
    if (perms.includes(k === 'difficulty' ? 'difficulty' : 'world')) properties[k] = String(v).slice(0, 500)
  }
  const automation: { welcome?: string; startBackup?: boolean } = {}
  if (s.automation?.welcome != null && perms.includes('welcome')) automation.welcome = String(s.automation.welcome).slice(0, 200)
  if (s.automation?.startBackup != null && perms.includes('backup')) automation.startBackup = !!s.automation.startBackup
  const hasAuto = Object.keys(automation).length > 0
  if (!Object.keys(properties).length && !hasAuto) return null // 바꿀 수 있는 칸이 하나도 없다
  return { properties, ...(hasAuto && { automation }) }
}
// 이 요청을 이 권한으로 해도 되나 (saveSettings는 칸별로 따로 거른다)
function allowed(perms: SharePerm[], channel: string, args: unknown[]): boolean {
  if (VIEW.has(channel)) return true
  if (channel === 'manage' || channel === 'bedrockAction') {
    const need = ACTION_NEEDS[String((args[0] as { type?: unknown } | undefined)?.type)]
    return !!need && perms.includes(need)
  }
  if (channel === 'saveSettings') return perms.some((p) => p === 'world' || p === 'difficulty' || p === 'welcome' || p === 'backup')
  return channel in NEEDS && perms.includes(NEEDS[channel])
}
const NEEDS_SOME = new Set([...Object.keys(NEEDS), 'manage', 'bedrockAction', 'saveSettings'])

// 같은 방장 열쇠를 가진 앱이 둘이면(서버 폴더를 다른 컴퓨터에 복사함) 나중에 붙은 쪽이 방을 갖는다.
// 밀려난 쪽이 바로 다시 붙으면 서로 끝없이 끊으므로 오래 쉰다. 서버를 켜거나 공유 창을 열면 바로 다시 가져온다
const YIELD_IDLE_MS = 30 * 60_000
const YIELD_RUNNING_MS = 5 * 60_000

// 웹소켓 하나: 끊기면 점점 늦게 다시 붙는다 (2초 → 최대 1분). stop()을 부르면 다시 붙지 않는다
class Link {
  ws: WebSocket | null = null
  private retry = 2000
  private stopped = false
  yielded = false // 같은 방을 다른 컴퓨터가 가져가서 물러나 있다
  private replaced = new WeakSet<WebSocket>() // restart가 새 연결로 바꾼 옛 연결 (늦게 닫히면서 연결을 하나 더 만들지 않게)
  private timer: ReturnType<typeof setTimeout> | null = null
  constructor(
    private room: string,
    private hello: () => object,
    private onMsg: (m: Record<string, unknown>) => void,
    private onState: (open: boolean, code?: number, reason?: string) => void,
    private yieldMs: () => number = () => YIELD_IDLE_MS
  ) {
    this.open()
  }
  private open(): void {
    if (this.stopped) return
    this.yielded = false
    let ws: WebSocket
    try {
      ws = new WebSocket(roomUrl(this.room))
    } catch {
      return this.later()
    }
    this.ws = ws
    ws.onopen = () => {
      this.retry = 2000
      ws.send(JSON.stringify(this.hello()))
    }
    ws.onmessage = (e) => {
      if (this.replaced.has(ws)) return
      try {
        this.onMsg(JSON.parse(String(e.data)))
      } catch {
        // 알아들을 수 없는 메시지는 버린다
      }
    }
    ws.onclose = (e) => {
      if (this.replaced.has(ws)) return
      if (this.ws === ws) this.ws = null
      this.onState(false, e.code, e.reason)
      // 주인이 아님·끊김·코드 무효·로그인 필요·다른 계정은 다시 붙어도 안 된다 (로그인하면 restart로 다시 붙는다)
      if ([4001, 4003, 4004, 4010, 4011].includes(e.code)) this.stopped = true
      this.yielded = e.code === 4000
      this.later(this.yielded ? this.yieldMs() : undefined)
    }
    ws.onerror = () => undefined // onclose가 따라온다
  }
  private later(wait?: number): void {
    if (this.stopped) return
    if (wait) {
      this.timer = setTimeout(() => this.open(), wait)
      return
    }
    this.timer = setTimeout(() => this.open(), this.retry)
    this.retry = Math.min(60_000, this.retry * 2)
  }
  send(obj: object): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(obj))
    return true
  }
  // 로그인·로그아웃하면 새 세션으로 다시 붙는다
  restart(): void {
    if (this.timer) clearTimeout(this.timer)
    this.stopped = false
    this.retry = 2000
    const old = this.ws
    this.ws = null
    if (old) {
      this.replaced.add(old)
      old.close()
      this.onState(false, 1000)
    }
    this.open()
  }
  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.ws?.close()
    this.ws = null
  }
}

// 방에서 오는 특정 답을 기다린다
function waitFor<T>(waiters: ((m: Record<string, unknown>) => boolean)[], pred: (m: Record<string, unknown>) => T | undefined, ms = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const i = waiters.indexOf(fn)
      if (i >= 0) waiters.splice(i, 1)
      reject(new Error('공유 중계 서버가 응답하지 않아요. 인터넷 연결을 확인해 주세요.'))
    }, ms)
    const fn = (m: Record<string, unknown>): boolean => {
      const v = pred(m)
      if (v === undefined) return false
      clearTimeout(timer)
      resolve(v)
      return true
    }
    waiters.push(fn)
  })
}

const toWindows = (e: ServerEvent): void => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('serverEvent', e))

// ===================== 방장 =====================
interface Hosting {
  link: Link
  online: boolean
  waiters: ((m: Record<string, unknown>) => boolean)[]
  logBuf: string[]
  flush: ReturnType<typeof setTimeout> | null
  fresh?: boolean // 방금 방에 붙었다 (먼저 와 있던 친구·폰에게 서버 정보를 아직 안 보냈다)
  clients?: number // 방에 붙어 있는 친구·폰 수 (0이면 로그·상태를 보내지 않는다. 예전 중계 서버는 안 알려 줘서 모름 = 보낸다)
}
const hosting = new Map<string, Hosting>() // 서버 폴더 → 방 연결

function meta(folderPath: string): object {
  const info = readServerInfo(folderPath)
  return { type: 'meta', name: info.name, software: info.software, mcVersion: info.mcVersion, loaderVersion: info.loaderVersion, appVersion: APP_VERSION() }
}

// 방장과 친구의 앱 버전이 다르면 공유를 쓰지 못하게 한다 (주고받는 내용의 모양이 버전마다 달라질 수 있다).
// 친구는 요청 이름 뒤에 "@버전"을 붙여 보낸다. 중계 서버는 이름을 그대로 넘기므로 중계 서버는 바꾸지 않아도 된다
const APP_VERSION = (): string => app.getVersion()
// 앞 두 자리(1.3)만 같으면 된다. 1.3.2 → 1.3.3 같은 작은 업데이트마다 공유가 막히지 않게
const sameLine = (a: string, b: string): boolean => !!a && !!b && a.split('.').slice(0, 2).join('.') === b.split('.').slice(0, 2).join('.')
const versionError = (host: string, friend: string): string =>
  `방장의 CubePanel(${host || '옛 버전'})과 친구의 CubePanel(${friend || '옛 버전'}) 버전이 달라서 공유 기능을 쓸 수 없어요. 둘 다 최신 버전으로 업데이트해 주세요.`

// 방이 알려 준 친구 목록(원본). 공유 창이 열릴 때 기다리지 않고 바로 보여 주려고 미리 받아 둔다
const deviceCache = new Map<string, unknown>()

function hostLink(folderPath: string): void {
  const share = readServerInfo(folderPath).share
  if (!share || hosting.has(folderPath)) return
  const h: Hosting = { online: false, waiters: [], logBuf: [], flush: null, link: null as unknown as Link }
  h.link = new Link(
    share.room,
    () => ({ t: 'auth', as: 'host', key: share.key, session: sessionToken() }),
    (m) => {
      if (m.t === 'ok') {
        h.online = true // 방장으로 들어갔다
        h.fresh = true
        h.link.send({ t: 'devices' }) // 친구 목록을 미리 받아 둔다
      }
      if (m.t === 'devices') deviceCache.set(folderPath, m.list) // 누가 물었든 최신 목록은 적어 둔다
      if (m.t === 'left' && !isOwner(String(m.device))) h.link.send({ t: 'devices' })
      if (m.t === 'clients') {
        h.clients = Number(m.n) || 0
        // 친구·폰이 먼저 붙어 있고 방장이 나중에 왔으면(컴퓨터를 나중에 켬, 인터넷이 잠깐 끊김) joined가 오지 않는다.
        // 지금 상태를 모두에게 보낸다 (안 보내면 켜져 있는 서버가 꺼짐으로 보인다)
        if (h.fresh && h.clients > 0) {
          h.link.send({ t: 'ev', e: meta(folderPath) })
          h.link.send({ t: 'ev', e: { type: 'status', state: stateOf(folderPath) } })
          h.link.send({ t: 'ev', e: { type: 'players', players: getPlayers(folderPath) } })
        }
        h.fresh = false
      }
      if (h.waiters.some((w, i) => w(m) && (h.waiters.splice(i, 1), true))) return
      if (m.t === 'rpc') void answer(folderPath, h, m)
      // 친구가 들어오면 이 서버가 무엇인지와 지금 상태를 그 친구에게 알린다
      if (m.t === 'joined') {
        if (!m.owner) h.link.send({ t: 'devices' })
        // 처음 들어온 친구: 그 초대 코드에 정해 둔 권한을 준다
        if (m.first) {
          const share = readServerInfo(folderPath).share
          const inv = typeof m.invite === 'string' ? share?.invitePerms?.[m.invite] : undefined
          const perms = inv ? cleanPerms(inv.perms) : presetOf(m.role)
          savePerms(folderPath, String(m.device), perms)
          if (inv && share) {
            const rest = { ...(share.invitePerms ?? {}) }
            delete rest[m.invite as string]
            patchServerInfo(folderPath, { share: { ...readServerInfo(folderPath).share!, invitePerms: rest } })
          }
          if (roleOf(perms) !== m.role) h.link.send({ t: 'role', device: m.device, role: roleOf(perms) })
        }
        h.link.send({ t: 'ev', to: m.device, e: { type: 'perms', perms: permsOf(folderPath, String(m.device), m.role) } })
        h.link.send({ t: 'ev', to: m.device, e: { type: 'notify', on: notifyOf(folderPath, String(m.device)) } })
        h.link.send({ t: 'ev', to: m.device, e: meta(folderPath) })
        h.link.send({ t: 'ev', to: m.device, e: { type: 'status', state: stateOf(folderPath) } })
        // 지금 접속한 사람도 (안 보내면 누가 들어오거나 나갈 때까지 "0명 접속"으로 보인다)
        h.link.send({ t: 'ev', to: m.device, e: { type: 'players', players: getPlayers(folderPath) } })
      }
    },
    (open) => {
      h.online = open
    },
    () => (stateOf(folderPath) === 'stopped' ? YIELD_IDLE_MS : YIELD_RUNNING_MS)
  )
  hosting.set(folderPath, h)
}

// 다른 컴퓨터에 내준 방을 이 앱이 다시 가져온다
const reclaim = (h: Hosting | undefined): void => {
  if (h?.link.yielded) h.link.restart()
}

const stateOf = (folderPath: string): ServerState => getState(folderPath)

// 큰 답을 나눌 크기 (중계 서버 한도 256,000글자보다 넉넉히 작게)
const CHUNK_CHARS = 150_000
const CHUNK_KEY = '__cpChunk'

async function answer(folderPath: string, h: Hosting, m: Record<string, unknown>): Promise<void> {
  const reply = (body: object): boolean => h.link.send({ t: 'res', to: m.from, id: m.id, ...body })
  const [channel, friendVersion = ''] = String(m.m).split('@')
  if (!sameLine(friendVersion, APP_VERSION())) return void reply({ ok: false, error: versionError(APP_VERSION(), friendVersion) })
  const perms = permsOf(folderPath, String(m.from), m.role)
  const args = Array.isArray(m.a) ? m.a : []
  const noPerm = '이 일을 할 권한이 없어요. 방장에게 권한을 받아 주세요.'
  if (!allowed(perms, channel, args)) return void reply({ ok: false, error: NEEDS_SOME.has(channel) ? noPerm : '공유받은 서버에서는 할 수 없는 일이에요.' })
  const fn = localHandler(channel)
  if (!fn) return void reply({ ok: false, error: '없는 기능이에요.' })
  try {
    // 화면(창)이 필요한 기능은 허락 목록에 없다. 서버 경로는 방장 쪽 실제 경로로 바꿔 넣는다
    if (channel === 'saveSettings') {
      const safe = safeSettings(args[0], perms)
      if (!safe) return void reply({ ok: false, error: noPerm })
      args[0] = safe
    }
    if (channel === 'stopServer') args.length = 0 // 강제 종료(저장 없이 끄기)는 방장만
    // 켜기 진행 상황은 방장 화면으로 보내는 것이라 친구 요청에는 버린다
    const event = { sender: { send: () => undefined } } as never
    let value = await fn(event, folderPath, ...args)
    if (channel === 'getSettings') value = hideSecrets(value)
    // 모아 둔 로그를 먼저 보낸다. 이 답에 이미 든 줄이라, 답 뒤에 가면 친구 콘솔에 같은 줄이 두 번 붙는다
    if (channel === 'getLog') flushLogs(h)
    // 중계 서버는 한 번에 256KB가 넘는 메시지를 받으면 연결을 끊는다 (아이템 그림이 든 인벤토리, 긴 채팅 기록).
    // 그래서 큰 답은 조각으로 나눠 보낸다. 중계 서버는 value를 그대로 넘기므로 중계 서버는 바꾸지 않아도 된다
    const text = JSON.stringify(value ?? null)
    if (text.length <= CHUNK_CHARS) return void reply({ ok: true, value })
    const of = Math.ceil(text.length / CHUNK_CHARS)
    for (let i = 0; i < of; i++) reply({ ok: true, value: { [CHUNK_KEY]: i, of, data: text.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS) } })
  } catch (e) {
    reply({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
}

// 친구에게 설정을 보여 줄 때 숨기는 것: 비밀번호·비밀 키(rcon.password, management-server-secret 등),
// 방장 컴퓨터의 다른 서버 이름, 자바 실행 옵션(비밀 값이 들어 있을 수 있다)
const SECRET_KEY = /pass(word)?|secret|token|key$/i
export function hideSecrets(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  const v = value as { properties?: Record<string, string> }
  const properties = Object.fromEntries(Object.entries(v.properties ?? {}).map(([k, val]) => [k, SECRET_KEY.test(k) && val ? '' : val]))
  return { ...v, properties, otherAutoStart: [], javaArgs: '' }
}

function flushLogs(h: Hosting): void {
  if (h.flush) clearTimeout(h.flush)
  h.flush = null
  const lines = h.logBuf.splice(0)
  if (lines.length) h.link.send({ t: 'ev', e: { type: 'logs', lines } })
}

// 서버에 생긴 일을 친구들에게 알린다. 로그는 0.3초씩 모아서 한 번에 (중계 요청 수를 아끼려고)
onServerEvent((e) => {
  const h = hosting.get(e.folderPath)
  if (e.type === 'status' && e.state === 'starting') reclaim(h) // 서버를 켜는 컴퓨터가 방을 갖는다
  if (e.type === 'status') pushState(e.folderPath, h, e.state) // 방에 못 붙어 있어도 상태는 적어 둔다 (다음 변화를 바르게 알리려고)
  if (!h?.online || h.clients === 0) return // 아무도 안 보고 있다
  if (e.type === 'log') {
    h.logBuf.push(e.line)
    h.flush ??= setTimeout(() => flushLogs(h), 300)
    return
  }
  if (e.type === 'status' || e.type === 'players' || e.type === 'invite' || e.type === 'backups') {
    const { folderPath: _f, ...rest } = e
    void _f
    h.link.send({ t: 'ev', e: rest })
  }
})

// 폰 푸시 알림: 서버가 켜지거나(켜는 중 → 켜짐) 꺼지면(켜짐 → 꺼짐) 방에 알리고, 방이 그때 앱을 안 보고 있는 폰에 보낸다.
// 받는 사람: 방장 본인 폰 + 공유 중이면 알림을 끄지 않은 친구 (방이 정한다. 친구 공유를 끈 서버는 친구가 없다)
const lastState = new Map<string, ServerState>()
function pushState(folderPath: string, h: Hosting | undefined, state: ServerState): void {
  const was = lastState.get(folderPath)
  lastState.set(folderPath, state)
  if (!h?.online) return
  const on = state === 'running' && was !== 'running'
  const off = state === 'stopped' && (was === 'running' || was === 'stopping') // 켜다가 실패한 것(starting → stopped)은 빼고
  if (!on && !off) return
  const share = readServerInfo(folderPath).share
  const name = readServerInfo(folderPath).name
  const skip = Object.entries(share?.notify ?? {})
    .filter(([, v]) => v === false)
    .map(([d]) => d)
  h.link.send({ t: 'push', title: on ? '서버가 켜졌어요' : '서버가 꺼졌어요', body: on ? `${name}에 들어갈 수 있어요.` : name, skip })
}

// 서버 이름·버전이 바뀌면 붙어 있는 친구들에게 바로 알린다 (안 그러면 다시 연결될 때까지 예전 이름이 보인다)
export function shareMetaChanged(folderPath: string): void {
  const h = hosting.get(folderPath)
  if (h?.online) h.link.send({ t: 'ev', e: meta(folderPath) })
}

// 앱을 켤 때: 모든 서버를 방에 붙인다 (친구 공유를 안 켠 서버도: 방장 본인 폰 앱이 쓴다)
export function initShareHost(folders: string[]): void {
  const born = (f: string): number => {
    try {
      return fs.statSync(f).birthtimeMs
    } catch {
      return Infinity
    }
  }
  // 먼저 만든 폴더부터: 폴더를 손으로 복사해서 방이 같으면 나중 것(복사본)이 새 방을 받는다
  for (const f of [...folders].sort((a, b) => born(a) - born(b))) ensureShareRoom(f)
}

// 이 컴퓨터의 다른 서버가 이미 같은 방을 쓰고 있나
function roomTaken(folderPath: string, room: string): boolean {
  return [...hosting.keys()].some((f) => {
    if (f === folderPath) return false
    try {
      return readServerInfo(f).share?.room === room
    } catch {
      return false // 지웠거나 옮긴 폴더
    }
  })
}

// 서버에 방이 없으면 만들고(친구 공유는 꺼진 채로) 붙인다. 새로 만들거나 복제한 서버도 부른다
export function ensureShareRoom(folderPath: string): void {
  try {
    const share = readServerInfo(folderPath).share
    if (!share || (!hosting.has(folderPath) && roomTaken(folderPath, share.room))) patchServerInfo(folderPath, { share: { room: hex(16), key: hex(32), open: false } })
    hostLink(folderPath)
  } catch {
    // 정보 파일이 없는 폴더
  }
}
const sharingOpen = (folderPath: string): boolean => {
  const share = readServerInfo(folderPath).share
  return !!share && share.open !== false
}

const needLogin = (): void => {
  if (!getAccount()) throw new Error('서버 공유는 로그인이 필요해요.')
}

// 로그인·로그아웃하면 모든 공유 연결을 새 세션으로 다시 붙인다
export function reconnectShares(): void {
  for (const h of hosting.values()) h.link.restart()
  for (const r of remotes.values()) r.link.restart()
}
onAccountChange(reconnectShares)

export function startSharing(folderPath: string): void {
  needLogin()
  const share = readServerInfo(folderPath).share
  patchServerInfo(folderPath, { share: share ? { ...share, open: true } : { room: hex(16), key: hex(32), open: true } })
  hostLink(folderPath)
}

async function hostRequest<T>(folderPath: string, msg: object, pred: (m: Record<string, unknown>) => T | undefined): Promise<T> {
  const h = hosting.get(folderPath)
  if (!h) throw new Error('공유하고 있지 않은 서버예요.')
  if (!getAccount()) throw new Error('서버 공유는 로그인이 필요해요.')
  reclaim(h)
  // 아직 중계 서버에 붙는 중이면 붙을 때까지 기다린다 (버튼을 일찍 눌러도 되게)
  if (!h.online) await waitFor(h.waiters, (m) => (m.t === 'ok' ? true : undefined), 12_000)
  const wait = waitFor(h.waiters, pred)
  h.link.send(msg)
  return wait
}

// 초대 코드: "방번호-코드". 코드는 한 번만 쓸 수 있고 기본 하루 동안 유효하다
export async function createShareInvite(folderPath: string, raw: SharePerm[]): Promise<string> {
  const share = readServerInfo(folderPath).share
  if (!share || !sharingOpen(folderPath)) throw new Error('공유하고 있지 않은 서버예요.')
  const perms = cleanPerms(raw)
  const code = crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x')
  const codeHash = hash(code)
  // 이 코드로 들어오는 친구에게 줄 권한 (지난 것은 치운다)
  const now = Date.now()
  const invitePerms = Object.fromEntries(Object.entries(share.invitePerms ?? {}).filter(([, v]) => v.exp > now))
  invitePerms[codeHash] = { perms, exp: now + 86400_000 }
  patchServerInfo(folderPath, { share: { ...share, invitePerms } })
  const done = await hostRequest(folderPath, { t: 'invite', codeHash, role: roleOf(perms) }, (m) =>
    m.t === 'invited' && m.codeHash === codeHash ? 'ok' : m.t === 'error' && m.of === 'invite' ? 'too-many' : undefined
  )
  if (done === 'too-many') throw new Error('아직 안 쓴 초대 코드가 너무 많아요. 잠시 뒤에 다시 만들어 주세요.')
  return `${share.room}-${code}`
}

// 방이 주는 친구 목록에 방장 앱이 가진 권한을 붙인다
const withPerms = (folderPath: string, list: unknown): ShareDevice[] | undefined =>
  Array.isArray(list) ? list.map((d: ShareDevice) => ({ ...d, pc: d.pc ?? '', perms: permsOf(folderPath, d.id, d.role), notify: notifyOf(folderPath, d.id) })) : undefined
// 서버가 켜지면 이 친구에게 알림을 보낼지 (기본: 보냄)
const notifyOf = (folderPath: string, device: string): boolean => readServerInfo(folderPath).share?.notify?.[device] !== false
export function setShareNotify(folderPath: string, device: string, on: boolean): void {
  const share = readServerInfo(folderPath).share
  if (!share) throw new Error('공유하고 있지 않은 서버예요.')
  patchServerInfo(folderPath, { share: { ...share, notify: { ...(share.notify ?? {}), [device]: on } } })
  hosting.get(folderPath)?.link.send({ t: 'ev', to: device, e: { type: 'notify', on } })
}
export async function shareDevices(folderPath: string): Promise<ShareDevice[]> {
  reclaim(hosting.get(folderPath))
  const cached = deviceCache.get(folderPath)
  if (cached) {
    hosting.get(folderPath)?.link.send({ t: 'devices' }) // 새 목록은 뒤에서 받아 둔다 (다음에 열면 최신)
    return withPerms(folderPath, cached) ?? []
  }
  const list = await hostRequest(folderPath, { t: 'devices' }, (m) => (m.t === 'devices' ? m.list : undefined))
  return withPerms(folderPath, list) ?? []
}
export async function revokeShareDevice(folderPath: string, device: string): Promise<ShareDevice[]> {
  const list = await hostRequest(folderPath, { t: 'revoke', device }, (m) => (m.t === 'devices' ? m.list : undefined))
  savePerms(folderPath, device, null)
  return withPerms(folderPath, list) ?? []
}
// 친구 권한 바꾸기: 저장하고, 붙어 있는 친구 화면에도 바로 알린다
export async function setSharePerms(folderPath: string, device: string, raw: SharePerm[]): Promise<ShareDevice[]> {
  const perms = cleanPerms(raw)
  savePerms(folderPath, device, perms)
  const h = hosting.get(folderPath)
  if (!h?.online) throw new Error('공유 중계 서버에 연결하는 중이에요. 잠시 뒤에 다시 해 주세요.')
  h.link.send({ t: 'ev', to: device, e: { type: 'perms', perms } })
  h.link.send({ t: 'role', device, role: roleOf(perms) }) // 답(친구 목록)은 기다리지 않는다
  return []
}

// 공유 끄기: 친구를 모두 끊고 이 서버의 공유 정보를 지운다 (다시 공유하면 새 방·새 코드)
// why: 'off'(공유 끄기) · 'deleted'(서버를 지움). 친구 앱이 이유를 보여 준다
// 공유만 끄면(off) 방은 남겨 둔다: 방장 본인 폰 앱은 계속 쓴다. 친구 권한·초대는 지운다
export async function stopSharing(folderPath: string, why: 'off' | 'deleted' = 'off'): Promise<void> {
  const h = hosting.get(folderPath)
  if (h?.online) await hostRequest(folderPath, { t: 'close-room', why }, (m) => (m.t === 'closed' ? true : undefined)).catch(() => undefined)
  if (why === 'off') {
    const share = readServerInfo(folderPath).share
    deviceCache.delete(folderPath)
    if (share) patchServerInfo(folderPath, { share: { room: share.room, key: share.key, open: false } })
    return
  }
  h?.link.stop()
  hosting.delete(folderPath)
  deviceCache.delete(folderPath)
  patchServerInfo(folderPath, { share: undefined })
}

export const shareStatus = (folderPath: string): { sharing: boolean; online: boolean } => ({
  sharing: sharingOpen(folderPath),
  online: !!hosting.get(folderPath)?.online
})

// ===================== 친구 =====================
interface Joined {
  room: string
  token: string
  device: string
  role: ShareRole
  perms?: SharePerm[] // 방장이 알려 준 내 권한 (모르면 role로 짐작)
  notify?: boolean // 방장이 정한 "서버가 켜지면 알림" (false면 알리지 않음)
  gone?: 'revoked' | 'off' | 'deleted' // 더는 쓸 수 없는 이유: 방장이 나를 뺌 · 공유를 껐음 · 서버를 지웠음 (눌러 보면 알려 주고 목록에서 뺀다)
  name: string
  software: Software
  mcVersion: string
  loaderVersion?: string
  addedAt: string
}
interface Remote {
  joined: Joined
  link: Link
  hostOnline: boolean
  state: ServerState
  players: string[]
  log: string[]
  waiters: ((m: Record<string, unknown>) => boolean)[]
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; bump: () => void; parts?: string[] }>
  hostVersion?: string // 방장 앱 버전 (방장이 알려 주기 전에는 모른다)
  nextId: number
  seen?: boolean // 첫 상태를 받았는지 (앱을 켤 때 이미 켜져 있던 서버는 알리지 않는다)
}
const LOG_KEEP = 2000
const remotes = new Map<string, Remote>() // 방번호 → 연결

// 답을 기다리는 시간. 큰 월드를 백업·복원하거나, 켜기 전에 자동 백업하거나, 저장하고 끄는 일은 몇 분씩 걸린다
// (연결이 끊기면 dropPending이 바로 알리므로 길게 기다려도 멈춰 있지 않는다)
const SLOW = new Set(['startServer', 'stopServer', 'createBackup', 'restoreBackup', 'deleteBackup'])
export const answerWaitMs = (channel: string): number => (SLOW.has(channel) ? 60 * 60_000 : 20_000)
function dropPending(r: Remote): void {
  for (const p of r.pending.values()) {
    clearTimeout(p.timer)
    p.reject(new Error('방장 컴퓨터와 연결이 끊겨서 결과를 받지 못했어요. 하던 일은 끝났을 수 있으니 다시 연결되면 확인해 주세요.'))
  }
  r.pending.clear()
}
const sharesFile = (): string => path.join(app.getPath('userData'), 'shares.json')

function readJoined(): Joined[] {
  try {
    const list = JSON.parse(fs.readFileSync(sharesFile(), 'utf8'))
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}
function writeJoined(): void {
  fs.writeFileSync(sharesFile(), JSON.stringify([...remotes.values()].map((r) => r.joined), null, 2))
}

const emit = (room: string, e: Record<string, unknown>): void => toWindows({ ...e, folderPath: REMOTE + room } as ServerEvent)

function connectRemote(joined: Joined, hello: object = {}): Remote {
  const r: Remote = { joined, hostOnline: false, state: 'stopped', players: [], log: [], waiters: [], pending: new Map(), nextId: 1, link: null as unknown as Link }
  r.link = new Link(
    joined.room,
    () => ({ ...(joined.token ? { t: 'auth', as: 'client', token: joined.token } : hello), session: sessionToken() }),
    (m) => {
      if (r.waiters.some((w, i) => w(m) && (r.waiters.splice(i, 1), true))) return
      if (m.t === 'host') {
        r.hostOnline = !!m.online
        if (!r.hostOnline) {
          r.state = 'stopped'
          r.seen = false // 방장이 다시 오면 첫 상태는 알림 없이
          dropPending(r)
        }
        emit(joined.room, { type: 'status', state: r.state })
        toWindows({ type: 'shares', folderPath: '' })
      } else if (m.t === 'role') {
        r.joined.role = m.role === 'admin' ? 'admin' : 'view'
        // 방장이 권한 목록도 따로 보낸다 (perms 이벤트). 그 전까지는 짐작
        if (!r.joined.perms || (r.joined.role === 'view') !== (r.joined.perms.length === 0)) r.joined.perms = presetOf(r.joined.role)
        writeJoined()
        toWindows({ type: 'shares', folderPath: '' })
      } else if (m.t === 'res') {
        const p = r.pending.get(Number(m.id))
        if (!p) return
        // 큰 답은 조각으로 온다: 다 모이면 합친다. 조각이 오는 동안은 기다리는 시간을 다시 잰다
        const v = m.value as Record<string, unknown> | null
        if (m.ok && v && typeof v === 'object' && typeof v[CHUNK_KEY] === 'number') {
          const of = Math.min(200, Number(v.of) || 0)
          const i = Number(v[CHUNK_KEY])
          p.parts ??= []
          if (i >= 0 && i < of) p.parts[i] = String(v.data ?? '')
          if (p.parts.filter((x) => x !== undefined).length < of) return void p.bump()
          r.pending.delete(Number(m.id))
          clearTimeout(p.timer)
          try {
            return void p.resolve(JSON.parse(p.parts.join('')))
          } catch {
            return void p.reject(new Error('방장 컴퓨터에서 받은 내용이 깨졌어요. 다시 해 주세요.'))
          }
        }
        r.pending.delete(Number(m.id))
        clearTimeout(p.timer)
        if (m.ok) p.resolve(m.value)
        else p.reject(new Error(m.error === 'host-offline' ? '방장 컴퓨터가 꺼져 있어요. 방장이 CubePanel을 켜면 다시 연결돼요.' : String(m.error ?? '오류가 났어요.')))
      } else if (m.t === 'ev') onHostEvent(r, (m.e ?? {}) as Record<string, unknown>)
    },
    (open, code, reason) => {
      if (!open) {
        // 들어가다 막혔으면(코드 무효·인원 꽉 참 등) 기다리던 쪽에 바로 알린다
        for (const w of r.waiters.splice(0)) w({ t: 'closed', code })
        r.hostOnline = false
        dropPending(r)
        if (code === 4003 && joined.token) {
          // 방장이 끊었다: 이유를 적어 두고 (앱을 껐다 켜도 남는다) 눌러 보면 알려 준 뒤 목록에서 뺀다
          if (!joined.gone) {
            joined.gone = reason === 'deleted' ? 'deleted' : reason === 'off' || reason === 'closed' ? 'off' : 'revoked'
            writeJoined()
          }
          toWindows({ type: 'shares', folderPath: '' })
        }
        emit(joined.room, { type: 'status', state: 'stopped' })
      }
    }
  )
  return r
}

function onHostEvent(r: Remote, e: Record<string, unknown>): void {
  const room = r.joined.room
  if (e.type === 'meta') {
    r.hostVersion = String(e.appVersion ?? '')
    Object.assign(r.joined, { name: String(e.name ?? r.joined.name), software: e.software ?? r.joined.software, mcVersion: String(e.mcVersion ?? ''), loaderVersion: e.loaderVersion as string | undefined })
    writeJoined()
    toWindows({ type: 'shares', folderPath: '' })
  } else if (e.type === 'logs' && Array.isArray(e.lines)) {
    for (const line of e.lines) {
      r.log.push(String(line))
      emit(room, { type: 'log', line: String(line) })
    }
    if (r.log.length > LOG_KEEP) r.log.splice(0, r.log.length - LOG_KEEP)
  } else if (e.type === 'status') {
    const was = r.state
    r.state = e.state as ServerState
    if (r.seen && r.state === 'running' && was !== 'running' && r.joined.notify !== false) notify('공유받은 서버가 켜졌어요', r.joined.name || '서버')
    r.seen = true
    emit(room, { type: 'status', state: r.state })
  } else if (e.type === 'players') {
    r.players = Array.isArray(e.players) ? e.players.map(String) : []
    emit(room, { type: 'players', players: r.players })
  } else if (e.type === 'invite') emit(room, { type: 'invite', invite: e.invite })
  else if (e.type === 'backups') emit(room, { type: 'backups' })
  else if (e.type === 'notify') {
    r.joined.notify = e.on !== false
    writeJoined()
  } else if (e.type === 'perms') {
    r.joined.perms = cleanPerms(e.perms)
    r.joined.role = roleOf(r.joined.perms)
    writeJoined()
    toWindows({ type: 'shares', folderPath: '' })
  }
}

// 화면의 요청을 방장에게 보낸다 (remoteipc가 부른다)
setRemoteForwarder(async (room, channel, args) => {
  const r = remotes.get(room)
  if (!r) throw new Error('목록에 없는 공유 서버예요.')
  // 로그는 방장이 꺼져 있어도 받아 둔 것을 보여 준다
  if (channel === 'getLog' && !r.hostOnline) return r.log
  if (r.hostVersion !== undefined && !sameLine(r.hostVersion, APP_VERSION())) throw new Error(versionError(r.hostVersion, APP_VERSION()))
  const id = r.nextId++
  return new Promise((resolve, reject) => {
    const expire = (): void => {
      r.pending.delete(id)
      reject(new Error('방장 컴퓨터가 응답하지 않아요.'))
    }
    const ms = answerWaitMs(channel)
    const entry = { resolve, reject, timer: setTimeout(expire, ms), bump: () => {
      clearTimeout(entry.timer)
      entry.timer = setTimeout(expire, ms)
    } }
    const timer = entry.timer
    r.pending.set(id, entry)
    if (!r.link.send({ t: 'rpc', id, m: `${channel}@${APP_VERSION()}`, a: args })) {
      r.pending.delete(id)
      clearTimeout(timer)
      reject(new Error('공유 중계 서버에 연결하는 중이에요. 잠시 뒤에 다시 해 주세요.'))
    }
  }).then((v) => {
    if (channel === 'getLog' && Array.isArray(v)) r.log = v.map(String).slice(-LOG_KEEP)
    return v
  })
})

export function initShareClient(): void {
  for (const j of readJoined()) if (j.room && j.token && !remotes.has(j.room)) remotes.set(j.room, connectRemote(j))
}

// 공유 코드("방번호-코드")로 친구 서버를 목록에 넣는다. 넣은 서버의 경로(remote:방번호)를 돌려준다
export async function joinShare(input: string): Promise<string> {
  const m = /^\s*([0-9a-f]{32})-([A-Za-z0-9]{6,16})\s*$/.exec(String(input))
  if (!m) throw new Error('공유 코드가 맞지 않아요. 방장에게 받은 코드를 그대로 붙여 넣어 주세요.')
  const [, room, code] = m
  needLogin()
  // 이 컴퓨터에서 공유하고 있는 서버의 코드면 받지 않는다 (내 서버는 이미 목록에 있다). 개발용 앱과 시험용 중계에서는 한 컴퓨터로 방장·친구를 같이 시험할 수 있게 허용
  if (app.isPackaged && !process.env.MCSM_SHARE_RELAY && [...hosting.keys()].some((f) => readServerInfo(f).share?.room === room)) throw new Error('이 컴퓨터에서 공유하고 있는 내 서버의 코드예요. 이 코드는 친구에게 보내 주세요.')
  if (remotes.has(room)) return REMOTE + room
  const joined: Joined = { room, token: '', device: '', role: 'view', name: '공유받은 서버', software: 'vanilla', mcVersion: '', addedAt: new Date().toISOString() }
  const r = connectRemote(joined, { t: 'auth', as: 'join', code, name: os.hostname() })
  const ok = await waitFor(r.waiters, (msg) => (msg.t === 'ok' || msg.t === 'closed' ? msg : undefined), 15_000).catch((e) => {
    r.link.stop()
    throw e
  })
  if (ok.t !== 'ok' || !ok.token) {
    r.link.stop()
    throw new Error(ok.code === 4010 ? '서버 공유는 로그인이 필요해요.' : ok.code === 4005 ? '이 서버를 공유받은 기기가 너무 많아요. 방장에게 말해 주세요.' : '공유 코드가 맞지 않거나, 이미 썼거나, 기한이 지났어요. 방장에게 새 코드를 받아 주세요.')
  }
  Object.assign(joined, { token: String(ok.token), device: String(ok.device), role: ok.role === 'admin' ? 'admin' : 'view' })
  remotes.set(room, r)
  writeJoined()
  toWindows({ type: 'shares', folderPath: '' })
  return REMOTE + room
}

export function leaveShare(room: string): void {
  const r = remotes.get(room)
  if (r && !r.joined.gone) r.link.send({ t: 'leave' }) // 방장 친구 목록에서도 빠지게 알린다
  r?.link.stop()
  remotes.delete(room)
  writeJoined()
  toWindows({ type: 'shares', folderPath: '' })
}

// 서버 목록에 같이 보여 줄 공유받은 서버들
export function remoteServers(): ServerListItem[] {
  return [...remotes.values()].map((r) => ({
    name: r.joined.name,
    software: r.joined.software,
    mcVersion: r.joined.mcVersion,
    loaderVersion: r.joined.loaderVersion,
    folderPath: REMOTE + r.joined.room,
    createdAt: r.joined.addedAt,
    state: r.state,
    eulaAccepted: true,
    icon: null,
    startedAt: null,
    playerCount: r.players.length,
    modCount: null,
    lastBackupAt: null,
    remote: { role: r.joined.role, hostOnline: r.hostOnline, gone: r.joined.gone, ...(r.hostVersion !== undefined && !sameLine(r.hostVersion, APP_VERSION()) && { versionError: versionError(r.hostVersion, APP_VERSION()) }), perms: r.joined.perms ? cleanPerms(r.joined.perms) : presetOf(r.joined.role) }
  }))
}
