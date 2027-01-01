// 자체 중계: 공유기로 포트를 못 열 때, 우리 서울 서버(relay.cubepanel.kr)를 거쳐 밖에서 접속하게 한다.
// playit과 달리 사용자가 로그인할 게 없다: 앱이 서버마다 무작위 열쇠를 만들어 중계 API(/api/relay)에 "포트 주세요"라고 하면, 포트와 티켓(짧은 시간 쓰는 입장권)을 받는다.
// 1.4.4부터는 그 티켓으로 우리 중계 서버(relay-vps/tunnel.mjs, 포트 7001)에 앱이 직접 붙는다 (relaytunnel.ts). frpc.exe를 받아 실행하지 않아 백신에 안 걸리고 맥에서도 된다.
// 새 중계 서버에 못 붙으면(아직 안 켜졌거나 막힘) 예전처럼 frpc로 한 번 더 시도한다 (Windows만). 비밀 값은 앱에 없다. 서버 쪽은 relay/relay.mjs, relay-vps/ 참고.
// 자바(TCP)·배드락(UDP)·보이스챗(UDP)·Geyser(UDP)를 한 번에 연다.
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { readEntries } from './clientjar'
import { downloadFile, HEADERS } from './download'
import { patchServerInfo, readServerInfo } from './servers'
import { Tunnel, TunnelRefused, type TunnelOpen } from './relaytunnel'

const FRP_VERSION = '0.72.1'
const FRP_ZIP_URL = `https://github.com/fatedier/frp/releases/download/v${FRP_VERSION}/frp_${FRP_VERSION}_windows_amd64.zip`
const FRP_ZIP_SHA256 = 'a84999c49c57a6a984b294b569b4432529a526d3772e213da21eb8a2802f4e25'
const CONNECT_TIMEOUT_MS = 25_000
const DOWN_AFTER_MS = 20_000 // 연결 실패가 이만큼 이어지면 "끊김"
const RENEW_BEFORE_MS = 24 * 3600_000 // 티켓이 이만큼 남으면 새로 받아 다시 연결한다
const RENEW_CHECK_MS = 60 * 60_000

// 시험용: MCSM_RELAY_API / MCSM_RELAY_PORT / MCSM_FRPC 로 시험 서버·내려받지 않은 frpc를 쓴다
const API = (): string => process.env.MCSM_RELAY_API ?? 'https://cubepanel.kr/api/relay'
const SERVER_PORT = (): number => Number(process.env.MCSM_RELAY_PORT) || 7000
const TUNNEL_PORT = (): number => Number(process.env.MCSM_TUNNEL_PORT) || 7001

export type RelayKind = 'java' | 'bedrock' | 'voice' | 'geyser'
export type RelayCode = 'disabled' | 'full' | 'limit' | 'unsupported' | 'blocked' | 'unreachable' | 'api' | 'not-configured'
export class RelayError extends Error {
  constructor(
    readonly code: RelayCode,
    message: string
  ) {
    super(message)
  }
}

const MESSAGES: Record<string, string> = {
  disabled: '자체 중계가 잠시 꺼져 있어요.',
  full: '자체 중계가 지금 꽉 찼어요.',
  limit: '이 인터넷 주소로 쓸 수 있는 중계 수를 넘었어요.',
  'not-configured': '자체 중계가 아직 준비되지 않았어요.'
}

// 늘 쓴다 (앱 설정은 없앴다). 전체를 끄려면 사이트의 RELAY_ENABLED=0: 그러면 lease가 disabled로 거절되고 playit으로 넘어간다
export const relayEnabled = (): boolean => true

const dir = (): string => path.join(app.getPath('userData'), 'relay')
const frpcExe = (): string => process.env.MCSM_FRPC ?? path.join(dir(), `frpc-${FRP_VERSION}.exe`)
const idOf = (folderPath: string): string => crypto.createHash('sha1').update(folderPath).digest('hex').slice(0, 10)
const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// 서버마다 무작위 열쇠 (이름 주소의 열쇠와 같은 방식). 중계 서버에는 해시만 쓰인다
function relayKeyOf(folderPath: string): string {
  const info = readServerInfo(folderPath)
  if (info.relayKey && /^[0-9a-f]{32}$/.test(info.relayKey)) return info.relayKey
  const key = crypto.randomBytes(16).toString('hex')
  patchServerInfo(folderPath, { relayKey: key })
  return key
}

interface Lease {
  host: string
  owner: string
  ports: Partial<Record<RelayKind, number>>
  ticket: string
  exp: number
}

async function lease(folderPath: string, kinds: RelayKind[]): Promise<Lease> {
  let res: Response
  try {
    res = await fetch(API(), { method: 'POST', headers: { 'Content-Type': 'application/json', ...HEADERS }, body: JSON.stringify({ action: 'lease', key: relayKeyOf(folderPath), kinds }), signal: AbortSignal.timeout(15_000) })
  } catch {
    throw new RelayError('api', '자체 중계 서버에 연결하지 못했어요.')
  }
  const out = (await res.json().catch(() => null)) as (Partial<Lease> & { ok?: boolean; error?: string }) | null
  if (!out?.ok) {
    const code = String(out?.error ?? 'api')
    throw new RelayError((code in MESSAGES ? code : 'api') as RelayCode, MESSAGES[code] ?? '자체 중계 서버가 응답하지 않아요.')
  }
  return out as Lease
}

// frpc: 고정한 버전의 공식 릴리스를 내려받아 해시를 확인하고 frpc.exe만 꺼내 둔다
let preparing: Promise<void> | null = null
function ensureFrpc(): Promise<void> {
  if (fs.existsSync(frpcExe())) return Promise.resolve()
  return (preparing ??= (async () => {
    fs.mkdirSync(dir(), { recursive: true })
    const zip = path.join(dir(), `frp-${FRP_VERSION}.zip`)
    await downloadFile({ url: FRP_ZIP_URL, dest: zip, sha256: FRP_ZIP_SHA256 })
    const files = await readEntries(zip, (n) => n.endsWith('/frpc.exe'), 64_000_000)
    const exe = [...files.values()][0]
    if (!exe) throw new RelayError('unsupported', '중계 프로그램을 풀지 못했어요.')
    fs.writeFileSync(frpcExe(), exe)
    fs.rmSync(zip, { force: true })
  })().finally(() => (preparing = null)))
}

interface Running {
  proc: ChildProcess
  host: string
  ports: Partial<Record<RelayKind, number>>
  cfg: string
  locals: Partial<Record<RelayKind, number>>
  exp: number
  badSince: number | null
  down: boolean
  timers: ReturnType<typeof setInterval>[]
}
const running = new Map<string, Running>()

let healthCb: ((state: 'down' | 'up', folderPath: string) => void) | null = null
export const onRelayHealth = (fn: (state: 'down' | 'up', folderPath: string) => void): void => {
  healthCb = fn
}

const pidFile = (folderPath: string): string => path.join(dir(), `${idOf(folderPath)}.pid`)

// 새 방식(앱이 직접 붙음)으로 열린 중계
interface TunnelRun {
  tunnel: Tunnel
  host: string
  ports: Partial<Record<RelayKind, number>>
  locals: Partial<Record<RelayKind, number>>
  exp: number
  timer: ReturnType<typeof setInterval>
}
const tunnels = new Map<string, TunnelRun>()

function closeTunnelRun(folderPath: string): void {
  const t = tunnels.get(folderPath)
  if (!t) return
  tunnels.delete(folderPath)
  clearInterval(t.timer)
  t.tunnel.close()
}

function killProc(folderPath: string): void {
  closeTunnelRun(folderPath)
  const r = running.get(folderPath)
  if (!r) return
  running.delete(folderPath)
  r.timers.forEach(clearInterval)
  r.proc.removeAllListeners('exit')
  r.proc.kill()
  fs.rmSync(r.cfg, { force: true })
  fs.rmSync(pidFile(folderPath), { force: true })
}

// 앱이 비정상으로 꺼지면 frpc가 남는다. 다음에 켤 때 남은 것을 끈다 (frpc 파일 이름일 때만)
export function killLeftoverRelays(): void {
  try {
    for (const f of fs.readdirSync(dir()))
      if (f.endsWith('.pid')) {
        const pid = Number(fs.readFileSync(path.join(dir(), f), 'utf8'))
        if (pid) {
          try {
            execFileSync('taskkill', ['/F', '/PID', String(pid), '/FI', `IMAGENAME eq ${path.basename(frpcExe())}`], { windowsHide: true, stdio: 'ignore' })
          } catch {
            // 이미 꺼짐
          }
        }
        fs.rmSync(path.join(dir(), f), { force: true })
      }
    for (const f of fs.readdirSync(dir())) if (f.endsWith('.toml')) fs.rmSync(path.join(dir(), f), { force: true }) // 티켓이 든 설정 파일이 남지 않게
  } catch {
    // 폴더가 없다
  }
}

// 서버마다 "지난번에 중계로 열었는지" 기억한다 (터널과 같은 이유: 보이스챗을 중계로 미리 열려고)
const usedFile = (): string => path.join(dir(), 'relay-used.json')
function readUsed(): Record<string, boolean> {
  try {
    return JSON.parse(fs.readFileSync(usedFile(), 'utf8')) as Record<string, boolean>
  } catch {
    return {}
  }
}
export const wasRelayUsed = (folderPath: string): boolean => readUsed()[path.basename(folderPath)] === true
export function markRelayUsed(folderPath: string, used: boolean): void {
  try {
    const all = readUsed()
    if ((all[path.basename(folderPath)] === true) === used) return
    if (used) all[path.basename(folderPath)] = true
    else delete all[path.basename(folderPath)]
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(usedFile(), JSON.stringify(all))
  } catch {
    // 못 남겨도 괜찮다
  }
}

// 서버마다 "공유기가 보이스챗 음성 포트(UDP)를 거절했는지" 기억한다. 거절한 서버는 다음에 켤 때부터 음성만 중계로 연다
// (모드는 켤 때 음성 주소를 읽어서, 거절을 알게 된 그 판에는 바꿀 수 없다)
const voiceFile = (): string => path.join(dir(), 'voice-refused.json')
function readVoice(): Record<string, boolean> {
  try {
    return JSON.parse(fs.readFileSync(voiceFile(), 'utf8')) as Record<string, boolean>
  } catch {
    return {}
  }
}
export const wasVoiceRefused = (folderPath: string): boolean => readVoice()[path.basename(folderPath)] === true
export function markVoiceRefused(folderPath: string, refused: boolean): void {
  try {
    const all = readVoice()
    if ((all[path.basename(folderPath)] === true) === refused) return
    if (refused) all[path.basename(folderPath)] = true
    else delete all[path.basename(folderPath)]
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(voiceFile(), JSON.stringify(all))
  } catch {
    // 못 남겨도 괜찮다
  }
}

// 이 서버의 포트들을 중계로 연다. locals: 종류 -> 이 컴퓨터에서 서버가 쓰는 포트. 돌려주는 값: 접속 주소(host)와 종류별 중계 포트
export async function openRelay(folderPath: string, locals: Partial<Record<RelayKind, number>>): Promise<{ host: string; ports: Partial<Record<RelayKind, number>> }> {
  const kinds = (Object.keys(locals) as RelayKind[]).filter((k) => locals[k] != null)
  if (!kinds.length) throw new RelayError('unsupported', '열 포트가 없어요.')
  const l = await lease(folderPath, kinds)
  try {
    return await startTunnel(folderPath, locals, l)
  } catch (e) {
    // 티켓·포트를 거절당한 건 frp로 가도 똑같다
    if (e instanceof TunnelRefused) throw new RelayError(e.code === 'full' ? 'full' : 'blocked', '중계 서버가 이 연결을 받지 않았어요.')
    console.log(`[relay] 새 중계 서버에 못 붙어서 frp로 시도: ${(e as Error).message}`)
    lastWay = 'frp'
  }
  if (process.platform !== 'win32' && !process.env.MCSM_FRPC) throw new RelayError('unreachable', '자체 중계 서버에 연결하지 못했어요.')
  await ensureFrpc().catch((e) => {
    throw e instanceof RelayError ? e : new RelayError('unsupported', `중계 프로그램을 준비하지 못했어요: ${(e as Error).message}`)
  })
  return start(folderPath, locals, l)
}

// 어느 방식으로 열었는지 (통계용: tunnel = 새 방식, frp = 예전 방식으로 넘어감)
let lastWay: 'tunnel' | 'frp' = 'tunnel'
export const lastRelayWay = (): 'tunnel' | 'frp' => lastWay

// 종류별로 열 포트: 자바는 TCP, 배드락·보이스챗은 UDP, Geyser는 같은 번호의 TCP(신호)+UDP(게임)
function tunnelOpens(locals: Partial<Record<RelayKind, number>>, l: Lease): TunnelOpen[] {
  return (Object.keys(locals) as RelayKind[])
    .filter((k) => locals[k] != null && l.ports[k] != null)
    .map((k) => ({ port: l.ports[k] as number, local: locals[k] as number, tcp: k === 'java' || k === 'geyser', udp: k !== 'java' }))
}

async function startTunnel(folderPath: string, locals: Partial<Record<RelayKind, number>>, l: Lease): Promise<{ host: string; ports: Partial<Record<RelayKind, number>> }> {
  killProc(folderPath)
  const tunnel = new Tunnel({
    host: l.host,
    port: TUNNEL_PORT(),
    ticket: l.ticket,
    open: tunnelOpens(locals, l),
    plain: process.env.MCSM_TUNNEL_PLAIN === '1',
    onHealth: (state) => {
      if (tunnels.get(folderPath)?.tunnel === tunnel) healthCb?.(state, folderPath)
    },
    log: (m) => console.log(m)
  })
  await tunnel.start()
  lastWay = 'tunnel'
  // 티켓은 7일 유효하다. 오래 켜 둔 서버는 만료 전에 새 티켓으로 다시 연결한다 (잠깐 끊긴다)
  const t: TunnelRun = {
    tunnel,
    host: l.host,
    ports: l.ports,
    locals,
    exp: l.exp,
    timer: setInterval(() => {
      if (t.exp - Date.now() > RENEW_BEFORE_MS || tunnels.get(folderPath) !== t) return
      lease(folderPath, Object.keys(locals) as RelayKind[])
        .then(async (nl) => {
          if (tunnels.get(folderPath) === t) await startTunnel(folderPath, locals, nl)
        })
        .catch(() => undefined)
    }, RENEW_CHECK_MS)
  }
  t.timer.unref?.()
  tunnels.set(folderPath, t)
  return { host: l.host, ports: l.ports }
}

async function start(folderPath: string, locals: Partial<Record<RelayKind, number>>, l: Lease): Promise<{ host: string; ports: Partial<Record<RelayKind, number>> }> {
  killProc(folderPath)
  fs.mkdirSync(dir(), { recursive: true })
  const cfg = path.join(dir(), `${idOf(folderPath)}.toml`)
  const proxy = (name: string, type: string, local: number, remote: number): string => `[[proxies]]\nname = "${l.owner}-${name}"\ntype = "${type}"\nlocalIP = "127.0.0.1"\nlocalPort = ${local}\nremotePort = ${remote}\n`
  // Geyser(새 배드락 방식 NetherNet)는 같은 포트의 TCP로 먼저 인사(신호)하고 UDP로 게임 데이터를 주고받는다. 그래서 두 가지를 같은 번호로 연다
  const proxies = (Object.keys(locals) as RelayKind[]).flatMap((k) => [
    proxy(k, k === 'java' ? 'tcp' : 'udp', locals[k] as number, l.ports[k] as number),
    ...(k === 'geyser' ? [proxy('geysertcp', 'tcp', locals[k] as number, l.ports[k] as number)] : [])
  ])
  fs.writeFileSync(cfg, `serverAddr = "${l.host}"\nserverPort = ${SERVER_PORT()}\nloginFailExit = true\nmetadatas.ticket = "${l.ticket}"\nlog.level = "info"\n\n${proxies.join('\n')}`, { mode: 0o600 })
  const proc = spawn(frpcExe(), ['-c', cfg], { windowsHide: true })
  const r: Running = { proc, host: l.host, ports: l.ports, cfg, locals, exp: l.exp, badSince: null, down: false, timers: [] }
  running.set(folderPath, r)
  if (proc.pid) fs.writeFileSync(pidFile(folderPath), String(proc.pid))
  const want = Object.keys(locals).length
  let ready = 0
  let early: ((e: RelayError | null) => void) | null = null
  const onLine = (line: string): void => {
    if (/start proxy success/.test(line) && ++ready >= want) early?.(null)
    if (/login to server success/.test(line)) {
      r.badSince = null
      if (r.down) {
        r.down = false
        healthCb?.('up', folderPath)
      }
    } else if (/connect to server error|login to the server failed|login to server failed/.test(line)) r.badSince ??= Date.now()
    if (/start error: .*(port already used|port not allowed|ticket)/i.test(line)) early?.(new RelayError('blocked', '중계 서버가 이 연결을 받지 않았어요.'))
  }
  const feed = (d: Buffer): void => strip(String(d)).split('\n').forEach((x) => x && onLine(x))
  proc.stdout?.on('data', feed)
  proc.stderr?.on('data', feed)
  // 연결될 때까지 기다린다: 모든 프록시가 열렸으면 성공, 프로세스가 꺼지거나(첫 로그인 실패) 시간이 지나면 실패
  const connected = new Promise<RelayError | null>((resolve) => {
    early = resolve
    proc.once('exit', () => resolve(new RelayError('unreachable', '자체 중계 서버에 연결하지 못했어요.')))
    setTimeout(() => resolve(new RelayError('unreachable', '자체 중계 연결이 늦어서 그만뒀어요.')), CONNECT_TIMEOUT_MS)
  })
  const err = await connected
  if (err) {
    if (running.get(folderPath) === r) killProc(folderPath)
    throw err
  }
  // 연결된 뒤 꺼지면(프로그램이 죽음) 끊김으로 알린다. 연결이 끊긴 것은 frpc가 스스로 다시 시도한다
  proc.on('exit', () => {
    if (running.get(folderPath) !== r) return
    r.down = true
    healthCb?.('down', folderPath)
  })
  r.timers.push(
    setInterval(() => {
      if (r.badSince != null && !r.down && Date.now() - r.badSince >= DOWN_AFTER_MS) {
        r.down = true
        healthCb?.('down', folderPath)
      }
    }, 5000),
    // 티켓은 7일 유효하다. 오래 켜 둔 서버는 만료 전에 새 티켓으로 다시 연결한다 (잠깐 끊긴다)
    setInterval(() => {
      if (r.exp - Date.now() > RENEW_BEFORE_MS || running.get(folderPath) !== r) return
      lease(folderPath, Object.keys(r.locals) as RelayKind[])
        .then(async (nl) => {
          if (running.get(folderPath) === r) await start(folderPath, r.locals, nl)
        })
        .catch(() => undefined)
    }, RENEW_CHECK_MS)
  )
  r.timers.forEach((t) => t.unref?.())
  await sleep(0)
  return { host: l.host, ports: l.ports }
}

export const relayOpen = (folderPath: string): boolean => running.has(folderPath) || tunnels.has(folderPath)
export const relayDown = (folderPath: string): boolean => running.get(folderPath)?.down === true || tunnels.get(folderPath)?.tunnel.isDown === true

export function closeRelay(folderPath: string): void {
  killProc(folderPath)
}

export function closeAllRelays(): void {
  for (const f of new Set([...running.keys(), ...tunnels.keys()])) killProc(f)
}

// 서버를 지울 때·열쇠를 버릴 때: 중계 서버의 배정을 돌려준다 (못 해도 괜찮다. 14일 지나면 저절로 풀린다)
export async function releaseRelay(folderPath: string): Promise<void> {
  if (!readServerInfo(folderPath).relayKey) return // 중계를 쓴 적이 없다
  try {
    await fetch(API(), { method: 'POST', headers: { 'Content-Type': 'application/json', ...HEADERS }, body: JSON.stringify({ action: 'release', key: relayKeyOf(folderPath) }), signal: AbortSignal.timeout(8000) })
  } catch {
    // 인터넷이 없다
  }
}
