// 터널(playit.gg): 공유기 포트를 열 수 없을 때, playit 중계 서버를 거쳐 밖에서 접속하게 한다.
// 처음 한 번은 플레이어가 브라우저에서 playit 계정으로 이 앱을 승인해야 한다. 그 뒤로는 저장한 키로 알아서 연결한다.
import { execFileSync, spawn, type ChildProcess } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { app, shell } from 'electron'
import { downloadFile } from './download'

const API = 'https://api.playit.gg'
const AGENT_URL = 'https://github.com/playit-cloud/playit-agent/releases/download/v2.1.1/playitd-windows-x86_64-signed.exe'
const AGENT_SHA256 = '7b39d362b045b929e93c52a389172bfc0f323c4e0578255854391a9478d0b636'
const LINK_TIMEOUT_MS = 10 * 60 * 1000
const ADDRESS_TIMEOUT_MS = 60 * 1000

const dir = (): string => path.join(app.getPath('userData'), 'playit')
const secretFile = (): string => path.join(dir(), 'secret.txt')
const agentExe = (): string => path.join(dir(), 'playitd-2.1.1.exe')
const pidFile = (): string => path.join(dir(), 'agent.pid')

let agent: ChildProcess | null = null
const users = new Map<string, number[]>() // 터널을 쓰는 서버 폴더 -> 포트들(게임, 보이스챗). 다 꺼지면 에이전트도 끈다

const readSecret = (): string | null => {
  try {
    return fs.readFileSync(secretFile(), 'utf8').trim() || null
  } catch {
    return null
  }
}

// 시험용: MCSM_FAKE_LINK=1 로 켜면 playit이 연결 안 된 것처럼 굴고, 승인 대기 화면(링크)만 보여 준다 (화면 확인용, 실제 연결은 건드리지 않는다)
const FAKE_LINK = process.env.MCSM_FAKE_LINK === '1'
export const tunnelLinked = (): boolean => !FAKE_LINK && readSecret() != null

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// playit API는 {status: 'success' | 'fail' | 'error', data} 모양으로 답한다
async function call<T>(route: string, body: unknown, secret?: string | null): Promise<T> {
  const res = await fetch(API + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Agent-Key ${secret}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000)
  })
  const json = (await res.json().catch(() => null)) as { status?: string; data?: unknown } | null
  if (json?.status === 'success') return json.data as T
  throw new Error(`playit ${route} 실패 (${JSON.stringify(json?.data ?? res.status)})`)
}

// 승인 페이지 주소 (브라우저가 안 열려도 화면에서 눌러 열 수 있게)
let claimUrl: string | null = null
let pendingCode: string | null = null // 미리 만들어 둔 승인 코드. 안내 창이 열릴 때 만들고, 터널로 열기를 누르면 그대로 쓴다
const FAKE_URL = 'https://playit.gg/claim/0123456789'
export const getClaimUrl = (): string | null => claimUrl
export function openClaimPage(): Promise<void> {
  return claimUrl ? shell.openExternal(claimUrl) : Promise.resolve()
}

const claimSetup = (code: string): Promise<string> => call<string>('/claim/setup', { code, agent_type: 'self-managed', version: 'playit 2.1.1' })

// 승인 코드를 만들어 승인 페이지 주소를 돌려준다 (이미 연결돼 있으면 null). 같은 코드를 다시 쓰고, 안 되면 새로 만든다
export async function prepareClaim(): Promise<string | null> {
  if (tunnelLinked()) return null
  if (FAKE_LINK) return FAKE_URL
  if (pendingCode) {
    try {
      await claimSetup(pendingCode)
      return (claimUrl = `https://playit.gg/claim/${pendingCode}`)
    } catch {
      pendingCode = null
    }
  }
  const code = crypto.randomBytes(5).toString('hex')
  await claimSetup(code)
  pendingCode = code
  return (claimUrl = `https://playit.gg/claim/${code}`)
}

// playit 쪽이 고장 났거나 연결이 안 될 때 (사용자가 승인을 안 한 것과 구별한다: 이때만 자체 중계로 연다)
export class PlayitDown extends Error {}
const DOWN_MS = 60_000 // 승인을 기다리는 동안 playit이 이만큼 계속 답하지 않으면 고장으로 본다

// 브라우저에서 승인 받기: 코드를 만들고 승인 페이지를 연 뒤, 승인될 때까지 기다렸다가 키를 받아 저장한다
// 서버 여러 개에서 같이 눌러도 승인은 한 번만 받는다 (같은 코드로 키를 두 번 받으려다 실패하지 않게)
let linking: Promise<void> | null = null
export function linkTunnel(): Promise<void> {
  if (linking) {
    void openClaimPage().catch(() => undefined) // 브라우저 창을 닫고 다시 누른 경우
    return linking
  }
  return (linking = link().finally(() => (linking = null)))
}
async function link(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('터널 기능은 아직 Windows에서만 지원해요.')
  if (tunnelLinked()) return
  if (FAKE_LINK) {
    claimUrl = FAKE_URL
    try {
      await sleep(10 * 60 * 1000)
    } finally {
      claimUrl = null
    }
    throw new Error('시험용 승인 대기가 끝났어요.')
  }
  await prepareClaim().catch((e) => {
    throw new PlayitDown(String((e as Error)?.message ?? e))
  })
  const code = pendingCode as string
  await shell.openExternal(`https://playit.gg/claim/${code}`).catch(() => undefined) // 브라우저가 안 열려도 화면의 주소로 승인할 수 있다
  const end = Date.now() + LINK_TIMEOUT_MS
  let lastAnswer = Date.now()
  try {
    for (;;) {
      if (Date.now() > end) throw new Error('playit 승인을 기다리다 시간이 지났어요. 다시 해 주세요.')
      const state = await claimSetup(code).catch(() => null)
      if (state != null) lastAnswer = Date.now()
      else if (Date.now() - lastAnswer > DOWN_MS) throw new PlayitDown('playit이 답하지 않아요.')
      if (state === 'UserAccepted') break
      if (state === 'UserRejected') throw new Error('playit 승인을 거절했어요.')
      await sleep(2000)
    }
  } catch (e) {
    pendingCode = null
    throw e
  } finally {
    claimUrl = null
  }
  pendingCode = null
  const { secret_key } = await call<{ secret_key: string }>('/claim/exchange', { code }).catch((e) => {
    throw new PlayitDown(String((e as Error)?.message ?? e))
  })
  fs.mkdirSync(dir(), { recursive: true })
  fs.writeFileSync(secretFile(), secret_key)
}

export function unlinkTunnel(): void {
  users.clear() // 켜진 서버의 터널 주소는 서버를 다시 켜면 사라진다
  stopAgent()
  fs.rmSync(secretFile(), { force: true })
}

// 서버마다 "지난번에 터널로 열었는지" 기억한다. 공유기 포트가 잘 열리는 서버는 보이스챗도 직접 연결이 더 빠르므로, 터널을 쓴 서버만 보이스챗 터널을 만든다
const usedFile = (): string => path.join(dir(), 'tunnel-used.json')
function readUsed(): Record<string, boolean> {
  try {
    return JSON.parse(fs.readFileSync(usedFile(), 'utf8')) as Record<string, boolean>
  } catch {
    return {}
  }
}
export const wasTunnelUsed = (folderPath: string): boolean => readUsed()[path.basename(folderPath)] === true
// 서버마다 "공유기에서 직접 열어 둔 포트로 밖에서 접속됐는지" 기억한다. 그런 서버는 다음부터 playit 승인을 권하지 않고 직접 연 포트부터 확인한다
const manualFile = (): string => path.join(dir(), 'manual-used.json')
function readManual(): Record<string, boolean> {
  try {
    return JSON.parse(fs.readFileSync(manualFile(), 'utf8')) as Record<string, boolean>
  } catch {
    return {}
  }
}
export const wasManualUsed = (folderPath: string): boolean => readManual()[path.basename(folderPath)] === true
export function markManualUsed(folderPath: string, used: boolean): void {
  try {
    const all = readManual()
    if ((all[path.basename(folderPath)] === true) === used) return
    if (used) all[path.basename(folderPath)] = true
    else delete all[path.basename(folderPath)]
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(manualFile(), JSON.stringify(all))
  } catch {
    // 못 남겨도 괜찮다
  }
}

export function markTunnelUsed(folderPath: string, used: boolean): void {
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

// ---------- 터널 연결 상태 ----------
// 터널이 끊기면 친구들이 한꺼번에 튕겨 나간다. 에이전트가 남기는 기록(agent.log)에서 연결 실패 줄이 20초 넘게 이어지면 "끊김"으로 알린다.
// (켤 때 잠깐 나는 실패는 곧 "connected"가 뒤따르고, 실패 줄이 한 번만 찍히고 조용하면 끊김으로 치지 않는다.
//  실패 줄이 45초 동안 더 안 나오면 다시 이어진 것으로 본다)
const DOWN_SPAN_MS = 20_000
const QUIET_OK_MS = 45_000
let healthCb: ((state: 'down' | 'up', folders: string[]) => void) | null = null
export const onTunnelHealth = (fn: (state: 'down' | 'up', folders: string[]) => void): void => {
  healthCb = fn
}
let logOffset = 0
let badSince: number | null = null // 연결 실패 줄이 처음 나온 때
let lastBadAt = 0 // 가장 최근 실패 줄이 나온 때
let forcedDown = false // 에이전트 프로그램이 꺼진 경우 (다시 연결됐다는 줄이 나올 때까지)
let isDown = false
let monitor: ReturnType<typeof setInterval> | null = null
const logFile = (): string => path.join(dir(), 'agent.log')
const logSize = (): number => {
  try {
    return fs.statSync(logFile()).size
  } catch {
    return 0
  }
}
function judge(): void {
  const now = Date.now()
  if (badSince != null && now - lastBadAt >= QUIET_OK_MS) badSince = null // 실패 줄이 한동안 없다
  const failing = forcedDown || (badSince != null && lastBadAt - badSince >= DOWN_SPAN_MS)
  if (!isDown && failing) {
    isDown = true
    healthCb?.('down', [...users.keys()])
  } else if (isDown && !failing) {
    isDown = false
    healthCb?.('up', [...users.keys()])
  }
}
function readAgentLog(): void {
  try {
    const size = logSize()
    if (size < logOffset) logOffset = 0 // 기록이 새로 시작됐다
    if (size > logOffset) {
      const fd = fs.openSync(logFile(), 'r')
      try {
        const buf = Buffer.alloc(size - logOffset)
        fs.readSync(fd, buf, 0, buf.length, logOffset)
        logOffset = size
        for (const line of buf.toString('utf8').split('\n')) {
          if (/playit connected|tunnel state updated/.test(line)) {
            badSince = null
            forcedDown = false
          } else if (/ ERROR /.test(line)) {
            badSince ??= Date.now()
            lastBadAt = Date.now()
          }
        }
      } finally {
        fs.closeSync(fd)
      }
    }
  } catch {
    // 기록을 못 읽으면 상태를 바꾸지 않는다
  }
  judge()
}
function startMonitor(): void {
  logOffset = logSize() // 예전 기록은 보지 않는다
  badSince = null
  if (!monitor) {
    monitor = setInterval(readAgentLog, 10_000)
    monitor.unref()
  }
}
function stopMonitor(): void {
  if (monitor) clearInterval(monitor)
  monitor = null
  badSince = null
  forcedDown = false
  isDown = false
}

// 키는 명령줄에 쓰지 않고 파일 경로로 넘긴다 (명령줄은 다른 프로그램도 볼 수 있다)
function startAgent(): void {
  if (agent && agent.exitCode == null) return
  killLeftover()
  startMonitor()
  const child = spawn(agentExe(), ['--secret-path', secretFile(), '--socket-path', '\\\\.\\pipe\\mc-cubepanel-playit', '-l', path.join(dir(), 'agent.log')], {
    windowsHide: true,
    stdio: 'ignore'
  })
  agent = child
  if (child.pid) fs.writeFileSync(pidFile(), String(child.pid))
  child.on('exit', () => {
    if (agent !== child) return
    agent = null
    if (users.size) {
      forcedDown = true // 에이전트가 꺼졌다: 바로 끊김으로 본다
      judge()
    }
    // 쓰는 서버가 남아 있는데 꺼졌으면 잠시 뒤 다시 켠다
    if (users.size) setTimeout(() => users.size && startAgent(), 5000)
  })
}

// 앱이 비정상으로 꺼지면 에이전트가 남는다. 다음에 켤 때 남은 것을 끈다
function killLeftover(): void {
  try {
    const pid = Number(fs.readFileSync(pidFile(), 'utf8'))
    // 번호가 다른 프로그램에 다시 쓰였을 수 있어서, playit 파일 이름일 때만 끈다
    // 1.4.4까지 쓰던 playit 1.0.10이 남아 있을 수도 있다 (같은 연결 통로를 써서 새 것이 못 켜짐)
    if (pid)
      for (const name of [path.basename(agentExe()), 'playit-1.0.10.exe'])
        try {
          execFileSync('taskkill', ['/F', '/PID', String(pid), '/FI', `IMAGENAME eq ${name}`], { windowsHide: true, stdio: 'ignore' })
        } catch {
          // 이 이름이 아님
        }
  } catch {
    // 없거나 이미 꺼짐
  }
  fs.rmSync(path.join(dir(), 'playit-1.0.10.exe'), { force: true }) // 옛 프로그램 파일 정리
  fs.rmSync(pidFile(), { force: true })
}

function stopAgent(): void {
  stopMonitor()
  const child = agent
  agent = null
  child?.kill()
  fs.rmSync(pidFile(), { force: true })
}

interface RunData {
  agent_id: string
  tunnels: { id: string; name: string; display_address: string; tunnel_type: string | null; agent_config: { fields: { name: string; value: string }[] } }[]
  pending?: { id: string; name: string | null; status_msg?: string }[] // playit이 아직 주소를 못 준 터널 (계정 포트 한도를 넘었을 때 등)
}
const LIMIT_MSG = 'playit 계정에 터널(포트)이 너무 많아요. playit.gg에서 안 쓰는 터널을 지워 주세요.'

const localPortOf = (t: RunData['tunnels'][number]): number => Number(t.agent_config.fields.find((f) => f.name === 'local_port')?.value)

// 이 서버 포트로 이어지는 터널을 찾거나 만들고, 에이전트를 켜서 접속 주소를 돌려준다
// kind: java(TCP) / bedrock(UDP) / voice(보이스챗 모드의 UDP 포트)
type Kind = 'java' | 'bedrock' | 'voice'
export async function openTunnel(folderPath: string, port: number, kind: Kind = 'java'): Promise<string> {
  if (process.platform !== 'win32') throw new Error('터널 기능은 아직 Windows에서만 지원해요.')
  try {
    return await openTunnelWith(folderPath, port, kind)
  } catch (e) {
    // 저장해 둔 키가 playit에서 무효가 됐다(계정·에이전트를 지웠거나 승인을 취소함). 그대로 두면 승인 화면이 안 열리고 같은 오류만 나서 키를 지운다
    // playit 무료 계정은 연결할 수 있는 컴퓨터(에이전트) 수가 정해져 있다. 넘으면 playit이 이 에이전트를 끈다.
    // 이때 키를 지우면 다음에 또 승인을 받아 에이전트가 하나 더 생겨서 더 넘치므로, 키는 두고 사이트에서 정리하라고 알린다
    if (overAgentLimit(e)) throw new Error('playit 계정에 연결된 컴퓨터가 너무 많아요. playit.gg에서 안 쓰는 에이전트를 지워 주세요.')
    if (/InvalidAgentKey/.test(String(e))) {
      unlinkTunnel()
      throw new Error('playit 연결이 풀렸어요. 다시 연결해야 해요.')
    }
    throw e
  }
}

// 오류 글에 바로 나오거나, 에이전트 기록 끝부분에 남는다 (API는 키가 무효라고만 답할 때가 있다)
function overAgentLimit(e: unknown): boolean {
  if (/AgentDisabledOverLimit/.test(String(e))) return true
  try {
    const fd = fs.openSync(logFile(), 'r')
    try {
      const size = fs.fstatSync(fd).size
      const buf = Buffer.alloc(Math.min(size, 8192))
      fs.readSync(fd, buf, 0, buf.length, size - buf.length)
      const tail = buf.toString('utf8')
      return /AgentDisabledOverLimit/.test(tail.slice(tail.lastIndexOf('Starting playitd')))
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

async function openTunnelWith(folderPath: string, port: number, kind: Kind): Promise<string> {
  const udp = kind !== 'java'
  // UDP 터널은 이름으로 구분한다. 자바 터널과 같은 포트 번호를 쓸 수 있다
  const name = kind === 'voice' ? `cubepanel-voice-${port}` : udp ? `cubepanel-udp-${port}` : `cubepanel-${port}`
  const isMine = (t: RunData['tunnels'][number]): boolean => localPortOf(t) === port && (kind === 'java' ? !/^cubepanel-(udp|voice)-/.test(t.name) : t.name === name)
  const secret = readSecret()
  if (!secret) throw new Error('playit 연결이 안 되어 있어요.')
  await downloadFile({ url: AGENT_URL, dest: agentExe(), sha256: AGENT_SHA256 })
  // 에이전트가 먼저 켜져 있어야 playit이 이 컴퓨터로 터널을 이어 준다
  users.set(folderPath, [...new Set([...(users.get(folderPath) ?? []), port])])
  startAgent()
  let run = await call<RunData>('/v1/agents/rundata', {}, secret)
  // 포트를 바꾸면 예전 포트의 터널이 남는다. 지금 켜진 서버들이 쓰지 않는, 이 앱이 만든 터널은 지운다
  const inUse = new Set([...users.values()].flat())
  for (const t of run.tunnels)
    if (t.name.startsWith('cubepanel-') && !inUse.has(localPortOf(t))) await call('/tunnels/delete', { tunnel_id: t.id }, secret).catch(() => {})
  // 막 켠 에이전트가 playit에 버전을 알리기 전에는 AgentVersionTooOld로 거절되므로, 잠깐 기다리며 다시 시도한다
  const createEnd = Date.now() + ADDRESS_TIMEOUT_MS
  const myPending = (r: RunData): RunData['pending'] => (r.pending ?? []).filter((t) => t.name === name)
  // 만들어 뒀는데 주소를 못 받은 터널이 있으면 또 만들지 않는다 (같은 터널이 여러 개 쌓인다)
  while (!run.tunnels.some(isMine) && !myPending(run)?.length) {
    try {
      await call(
        '/tunnels/create',
        {
          name,
          tunnel_type: udp ? 'minecraft-bedrock' : 'minecraft-java', // 보이스챗도 그냥 UDP라 배드락 종류로 만든다 (종류 없이 만들면 playit이 거절한다)
          port_type: udp ? 'udp' : 'tcp',
          port_count: 1,
          origin: { type: 'agent', data: { agent_id: run.agent_id, local_ip: '127.0.0.1', local_port: port } },
          enabled: true,
          alloc: null,
          firewall_id: null,
          proxy_protocol: null
        },
        secret
      )
      break
    } catch (e) {
      if (!/AgentVersionTooOld|AgentNotFound/.test(String(e)) || Date.now() > createEnd) throw e
      await sleep(3000)
      run = await call<RunData>('/v1/agents/rundata', {}, secret)
    }
  }
  // 새 터널은 주소가 정해지기까지 잠깐 걸린다
  const end = Date.now() + ADDRESS_TIMEOUT_MS
  for (;;) {
    run = await call<RunData>('/v1/agents/rundata', {}, secret)
    const t = run.tunnels.find(isMine)
    if (t?.display_address) return t.display_address
    // 계정 한도(무료는 포트 수가 정해져 있음)를 넘으면 playit이 주소를 영영 안 준다. 기다리지 말고 만든 것을 치우고 알린다
    const stuck = myPending(run)?.find((x) => /limit/i.test(x.status_msg ?? ''))
    if (stuck) {
      for (const x of myPending(run) ?? []) await call('/tunnels/delete', { tunnel_id: x.id }, secret).catch(() => {})
      throw new Error(LIMIT_MSG)
    }
    if (Date.now() > end) throw new Error('터널 주소를 받지 못했어요.')
    await sleep(2000)
  }
}

export function closeTunnel(folderPath: string): void {
  users.delete(folderPath)
  if (users.size === 0) stopAgent()
}

export function closeAllTunnels(): void {
  users.clear()
  stopAgent()
}
