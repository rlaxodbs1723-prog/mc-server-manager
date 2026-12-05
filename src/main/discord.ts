// 디스코드 알림: 서버가 켜지고 꺼질 때, 튕길 때, 플레이어가 들어오고 나갈 때 내 디스코드 채널에 알려 준다.
// 채널의 "웹후크 주소"를 서버마다 하나 붙여 넣으면 된다. 주소는 이 컴퓨터의 서버 폴더에만 저장하고(서버 정보 파일과 따로),
// 친구에게 공유하는 서버 정보나 복제본으로는 가지 않는다. 화면에도 끝 네 글자만 보여 준다
import fs from 'fs'
import path from 'path'
import { appLog, getPlayers, getState, onServerEvent } from './runner'
import { readServerInfo } from './servers'
import { tr } from './i18n'
import { DISCORD_KINDS, type DiscordHookView, type DiscordKind } from '../shared-types'
import { liveChatParser } from './chatlog'

const FILE = '.server-manager-discord.json'
export const DISCORD_FILE = FILE
// 디스코드 웹후크 주소 모양만 받는다 (다른 곳으로 보내는 데 쓰이지 않게)
const HOOK_RE = /^https:\/\/(?:discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\/\d{5,25}\/[\w-]{20,200}$/

// stop: 꺼짐·튕김 / restart: 튕긴 뒤 자동 재시작·켜다 멈춘 모드 자동으로 끄고 다시 켜기 / admin: OP·밴·화이트리스트 같은 관리자 명령
type Stored = { url: string } & Record<DiscordKind, boolean>
const kindsOf = (src: Partial<Record<DiscordKind, unknown>> | undefined | null): Record<DiscordKind, boolean> =>
  Object.fromEntries(DISCORD_KINDS.map((k) => [k, src?.[k] !== false])) as Record<DiscordKind, boolean> // 처음엔 모두 켜짐

// 서버 이벤트(로그 한 줄마다 포함)마다 파일을 읽지 않게 잠깐 기억해 둔다. 앱에서 바꾸면 바로 지운다
const cache = new Map<string, { at: number; value: Stored | null }>()
const CACHE_MS = 30_000
function read(folderPath: string): Stored | null {
  const c = cache.get(folderPath)
  if (c && Date.now() - c.at < CACHE_MS) return c.value
  const value = readFile(folderPath)
  cache.set(folderPath, { at: Date.now(), value })
  return value
}
function readFile(folderPath: string): Stored | null {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folderPath, FILE), 'utf8')) as Partial<Stored>
    if (typeof j.url !== 'string' || !HOOK_RE.test(j.url)) return null
    return { url: j.url, ...kindsOf(j) }
  } catch {
    return null
  }
}

export function getDiscordHook(folderPath: string): DiscordHookView {
  const h = read(folderPath)
  return { configured: !!h, tail: h ? h.url.slice(-4) : '', ...kindsOf(h) }
}

// url이 없으면 주소는 그대로 두고 알림 종류만 바꾼다. url이 빈 글자면 지운다
export function setDiscordHook(folderPath: string, patch: { url?: string } & Partial<Record<DiscordKind, boolean>>): DiscordHookView {
  readServerInfo(folderPath) // 서버 폴더인지 확인
  cache.delete(folderPath)
  const cur = read(folderPath)
  if (patch.url !== undefined && !patch.url.trim()) {
    fs.rmSync(path.join(folderPath, FILE), { force: true })
    cache.delete(folderPath)
    return getDiscordHook(folderPath)
  }
  const url = patch.url !== undefined ? patch.url.trim() : cur?.url
  if (!url) throw new Error('먼저 디스코드 웹후크 주소를 붙여 넣어 주세요.')
  if (!HOOK_RE.test(url)) throw new Error('디스코드 웹후크 주소가 아니에요. 채널 설정 → 연동 → 웹후크에서 "웹후크 URL 복사"를 눌러 붙여 넣어 주세요.')
  const next: Stored = { url, ...kindsOf(cur) }
  for (const k of DISCORD_KINDS) if (typeof patch[k] === 'boolean') next[k] = patch[k] as boolean
  fs.writeFileSync(path.join(folderPath, FILE), JSON.stringify(next))
  cache.delete(folderPath)
  syncRunning(folderPath)
  return getDiscordHook(folderPath)
}

// 보낸다. 실패해도 서버에는 영향이 없다. 성공하면 null, 실패하면 이유
async function post(url: string, embed: Record<string, unknown>): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'MC CubePanel', allowed_mentions: { parse: [] }, embeds: [{ timestamp: new Date().toISOString(), ...embed }] }),
        signal: AbortSignal.timeout(8000)
      })
      if (res.status === 429 && attempt === 0) {
        const wait = Math.min(5, Number(res.headers.get('retry-after')) || 1)
        await new Promise((r) => setTimeout(r, wait * 1000))
        continue
      }
      if (res.status === 404 || res.status === 401) return tr('이 웹후크가 지워졌거나 맞지 않아요. 디스코드에서 새로 만들어 주세요.')
      if (!res.ok) return fill(tr('디스코드가 받아 주지 않았어요. ({0})'), res.status)
      return null
    } catch {
      return tr('디스코드에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.')
    }
  }
  return tr('디스코드가 너무 바빠요. 잠시 뒤에 다시 해 주세요.')
}

const GREEN = 0x35d07f
const RED = 0xff5555
const GRAY = 0x8b92a0
const BLUE = 0x3182f6
const nameOf = (folderPath: string): string => {
  try {
    return readServerInfo(folderPath).name
  } catch {
    return path.basename(folderPath)
  }
}
const fill = (s: string, ...v: (string | number)[]): string => v.reduce<string>((t, x, i) => t.split(`{${i}}`).join(String(x)), s)

export async function testDiscordHook(folderPath: string): Promise<void> {
  const h = read(folderPath)
  if (!h) throw new Error('먼저 디스코드 웹후크 주소를 붙여 넣어 주세요.')
  const err = await post(h.url, { title: nameOf(folderPath), description: tr('디스코드 알림이 잘 연결됐어요.'), color: BLUE })
  if (err) throw new Error(err)
}

// ---------- 서버 이벤트 → 디스코드 ----------
const autoRestarting = new Set<string>() // 튕겨서 자동으로 다시 켜는 중인 서버 (다시 켜지면 "자동으로 다시 켜졌어요")
const wasRunning = new Set<string>() // 켜진 적이 있는 서버 (꺼지면 꺼짐 알림을 보낸다)
const up = new Set<string>() // 지금 완전히 켜져 있는 서버 (켜지는 중·끄는 중에 사람 목록이 비는 것은 알리지 않는다)
const players = new Map<string, Set<string>>()
const pendingJoin = new Map<string, { joined: Set<string>; left: Set<string>; timer: ReturnType<typeof setTimeout> }>()
const stopTimers = new Map<string, ReturnType<typeof setTimeout>>()
// 시험용: MCSM_DISCORD_WAIT_MS로 기다리는 시간을 줄인다
const BATCH_MS = (): number => Number(process.env.MCSM_DISCORD_WAIT_MS) || 3000 // 들어오고 나가는 것을 모아서 한 번에 (도배 방지)
const CRASH_WAIT_MS = (): number => Number(process.env.MCSM_DISCORD_WAIT_MS) || 4000 // 꺼짐 알림은 튕김 알림이 따로 올지 잠깐 기다린다

// 서버가 켜져 있는 동안 알림을 처음 설정하면, 지금 상태를 바로 기억한다.
// 안 그러면 다시 켜기 전까지 들어옴·나감·꺼짐 알림이 가지 않는다 (켜짐 알림은 이미 켜져 있으니 보내지 않는다)
function syncRunning(folderPath: string): void {
  if (getState(folderPath) !== 'running' || up.has(folderPath)) return
  wasRunning.add(folderPath)
  up.add(folderPath)
  players.set(folderPath, new Set(getPlayers(folderPath)))
}

async function send(folderPath: string, kind: DiscordKind, embed: Record<string, unknown>): Promise<void> {
  const h = read(folderPath)
  if (!h || !h[kind]) return
  const err = await post(h.url, { title: nameOf(folderPath), ...embed })
  if (err) appLog(folderPath, fill(tr('[앱] 디스코드 알림을 보내지 못했어요: {0}'), err))
}

function flushPlayers(folderPath: string): void {
  const p = pendingJoin.get(folderPath)
  if (!p) return
  pendingJoin.delete(folderPath)
  const now = players.get(folderPath)?.size ?? 0
  const list = (s: Set<string>): string => [...s].slice(0, 20).join(', ') + (s.size > 20 ? ` +${s.size - 20}` : '')
  if (p.joined.size) void send(folderPath, 'join', { description: fill(tr('{0}님이 들어왔어요 (지금 {1}명)'), list(p.joined), now), color: BLUE })
  if (p.left.size) void send(folderPath, 'leave', { description: fill(tr('{0}님이 나갔어요 (지금 {1}명)'), list(p.left), now), color: GRAY })
}

// 켜다가 멈춰서 앱이 안 맞는 모드를 끄고 다시 켤 때 (servers.ts가 부른다). 꺼짐 알림 대신 이것만 보낸다
export function discordAutoFix(folderPath: string, mods: string[]): void {
  const t = stopTimers.get(folderPath)
  if (t) {
    clearTimeout(t)
    stopTimers.delete(folderPath)
  }
  wasRunning.delete(folderPath)
  void send(folderPath, 'restart', { description: fill(tr('켜다가 멈춰서 서버에 안 맞는 모드를 끄고 다시 켜요: {0}'), mods.join(', ')), color: GRAY })
}

// 관리자 명령의 결과 줄 (서버가 영어로 남긴다). 플레이어가 했으면 "[Steve: Made Bob a server operator]"처럼 감싸서 찍힌다
const ADMIN_RE = /^(?:Made \S+ (?:a server operator|no longer a server operator)|Banned .+|Unbanned .+|Banned IP .+|Unbanned IP .+|Added \S+ to the whitelist|Removed \S+ from the whitelist|Whitelist is now turned (?:on|off)|Kicked \S+: .+|Set \S+'s game mode to .+|Teleported .+|Gave .+ to .+)$/
const LOG_MSG = /^\[\d\d:\d\d:\d\d[^\]]*\](?: \[[^\]]*\])*: (.*)$/
const parsers = new Map<string, (line: string) => Promise<{ kind: string; name: string; text: string } | null>>()
const lineBatch = new Map<string, { death: string[]; admin: string[]; timer: ReturnType<typeof setTimeout> }>()

function queueLine(folderPath: string, kind: 'death' | 'admin', text: string): void {
  const b = lineBatch.get(folderPath) ?? { death: [], admin: [], timer: setTimeout(() => flushLines(folderPath), BATCH_MS()) }
  if (b[kind].length < 15) b[kind].push(text.slice(0, 200))
  lineBatch.set(folderPath, b)
}
function flushLines(folderPath: string): void {
  const b = lineBatch.get(folderPath)
  if (!b) return
  lineBatch.delete(folderPath)
  if (b.death.length) void send(folderPath, 'death', { description: b.death.map((t) => `💀 ${t}`).join('\n'), color: GRAY })
  if (b.admin.length) void send(folderPath, 'admin', { description: b.admin.map((t) => `🛠️ ${t}`).join('\n'), color: BLUE })
}

async function onLogLine(folderPath: string, raw: string): Promise<void> {
  const line = raw.replace(/\x1b\[[0-9;]*m/g, '').replace(/§./g, '').trimEnd()
  const msg = LOG_MSG.exec(line)?.[1]
  if (!msg || !/INFO/.test(line.slice(0, line.length - msg.length))) return
  const h = read(folderPath)
  if (!h) return
  if (h.admin) {
    const wrapped = /^\[([^:\]]+): (.+)\]$/.exec(msg)
    const body = wrapped ? wrapped[2] : msg
    if (ADMIN_RE.test(body)) return queueLine(folderPath, 'admin', wrapped ? `${wrapped[1]}: ${body}` : body)
  }
  if (h.death) {
    let parse = parsers.get(folderPath)
    if (!parse) parsers.set(folderPath, (parse = liveChatParser(folderPath, () => getPlayers(folderPath))))
    const ev = await parse(line).catch(() => null)
    if (ev?.kind === 'death') queueLine(folderPath, 'death', ev.text)
  }
}

export function startDiscordNotifications(): void {
  onServerEvent((e) => {
    const folderPath = e.folderPath
    if (!read(folderPath)) {
      // 알림을 안 쓰는 서버는 기억해 둔 것도 정리한다
      wasRunning.delete(folderPath)
      up.delete(folderPath)
      players.delete(folderPath)
      return
    }
    if (e.type === 'status') {
      if (e.state === 'running') up.add(folderPath)
      else up.delete(folderPath)
      if (e.state === 'running' && !wasRunning.has(folderPath)) {
        wasRunning.add(folderPath)
        const t = stopTimers.get(folderPath)
        if (t) clearTimeout(t)
        if (autoRestarting.delete(folderPath)) void send(folderPath, 'restart', { description: tr('자동으로 다시 켜졌어요. 이제 들어올 수 있어요.'), color: GREEN })
        else void send(folderPath, 'start', { description: tr('서버가 켜졌어요. 이제 들어올 수 있어요.'), color: GREEN })
      }
      if (e.state === 'stopped') parsers.delete(folderPath) // 다음에 켤 때 버전이 바뀌었을 수 있다
      if (e.state === 'stopped' && wasRunning.has(folderPath)) {
        wasRunning.delete(folderPath)
        players.delete(folderPath)
        // 튕겨서 꺼진 거면 곧 'crashed'가 와서 그 알림을 보낸다. 안 오면 평범하게 꺼진 것이다
        stopTimers.set(
          folderPath,
          setTimeout(() => {
            stopTimers.delete(folderPath)
            void send(folderPath, 'stop', { description: tr('서버가 꺼졌어요.'), color: GRAY })
          }, CRASH_WAIT_MS())
        )
      }
    }
    if (e.type === 'crashed') {
      const t = stopTimers.get(folderPath)
      if (t) {
        clearTimeout(t)
        stopTimers.delete(folderPath)
      }
      if (e.restarting) autoRestarting.add(folderPath)
      void send(folderPath, 'stop', { description: `${tr('서버가 튕겼어요.')}\n${e.reason}${e.restarting ? `\n${tr('잠시 뒤 자동으로 다시 켜요.')}` : ''}`, color: RED })
    }
    if (e.type === 'log' && up.has(folderPath)) void onLogLine(folderPath, e.line)
    if (e.type === 'players') {
      const before = players.get(folderPath) ?? new Set<string>()
      const after = new Set(e.players)
      players.set(folderPath, after)
      if (!up.has(folderPath)) return // 켜지는 중이거나 끄는 중에 사람 목록이 비는 것은 알리지 않는다
      const joined = [...after].filter((n) => !before.has(n))
      const left = [...before].filter((n) => !after.has(n))
      if (!joined.length && !left.length) return
      const cur = pendingJoin.get(folderPath) ?? { joined: new Set<string>(), left: new Set<string>(), timer: setTimeout(() => flushPlayers(folderPath), BATCH_MS()) }
      for (const n of joined) {
        cur.left.delete(n) // 나갔다가 바로 다시 들어오면 들어온 것만
        cur.joined.add(n)
      }
      for (const n of left) {
        if (cur.joined.has(n)) cur.joined.delete(n) // 들어왔다가 바로 나가면 둘 다 알리지 않는다
        else cur.left.add(n)
      }
      pendingJoin.set(folderPath, cur)
    }
  })
}
