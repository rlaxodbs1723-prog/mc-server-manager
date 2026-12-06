// 서버 자동 동작 (서버 설정 > 자동)
// - 매일 정한 시각에 다시 켜기 (1분 전에 게임 안에 알린다)
// - 아무도 없이 정한 시간이 지나면 끄기
// - 앱을 켜면 서버도 켜기
// - 들어온 사람에게 환영 메시지
import { DEFAULT_AUTOMATION, type ServerAutomation } from '../shared-types'
import { bedrockTellraw, isBedrockFolder } from './bedrock'
import { notify } from './notify'
import os from 'os'
import { appLog, getPlayers, getState, onServerEvent, quietQuery, sendQuiet, serverPort, stopServer } from './runner'
import { listServers, readServerInfo } from './servers'

const PLAYER_NAME = /^[A-Za-z0-9_]{3,16}$/

function automationOf(folderPath: string): ServerAutomation {
  try {
    return { ...DEFAULT_AUTOMATION, ...readServerInfo(folderPath).automation }
  } catch {
    return DEFAULT_AUTOMATION // 서버가 지워졌다
  }
}


// 서버를 켜는 방법은 index.ts가 넘겨준다 (기본 모드 확인 등 사용자가 켤 때와 똑같이 켜려고)
let starter: ((folderPath: string) => Promise<void>) | null = null
export function setStarter(fn: (folderPath: string) => Promise<void>): void {
  starter = fn
}

// ---------- 환영 메시지 · 빈 서버 ----------
const lastPlayers = new Map<string, Set<string>>()
const emptySince = new Map<string, number>() // 서버 폴더 → 아무도 없게 된 시각

onServerEvent((e) => {
  if (e.type === 'status') {
    if (e.state === 'running') emptySince.set(e.folderPath, Date.now()) // 막 켜졌을 때는 아무도 없다
    if (e.state === 'stopped') {
      emptySince.delete(e.folderPath)
      lastPlayers.delete(e.folderPath)
    }
  }
  if (e.type !== 'players') return
  const before = lastPlayers.get(e.folderPath) ?? new Set<string>()
  const now = new Set(e.players)
  lastPlayers.set(e.folderPath, now)
  if (now.size) emptySince.delete(e.folderPath)
  else if (!emptySince.has(e.folderPath) && getState(e.folderPath) === 'running') emptySince.set(e.folderPath, Date.now())

  const { welcome } = automationOf(e.folderPath)
  if (!welcome.trim()) return
  for (const name of now) {
    const bedrock = isBedrockFolder(e.folderPath)
    // 배드락 게이머태그에는 공백이 있을 수 있다 (따옴표·역슬래시가 없는 이름만 받는다)
    if (before.has(name) || !(bedrock ? /^[A-Za-z0-9 _#.-]{1,32}$/ : PLAYER_NAME).test(name)) continue
    const text = welcome.replace(/\{name\}/g, name)
    // tellraw: 그 사람에게만, 앱이 보낸 티 없이 보인다. 콘솔에는 안 찍는다
    const cmd = bedrock ? bedrockTellraw(`"${name}"`, `§e${text}`) : `tellraw ${name} ${JSON.stringify({ text, color: 'yellow' })}`
    if (bedrock) void welcomeWhenSpawned(e.folderPath, cmd)
    else setTimeout(() => sendQuiet(e.folderPath, cmd), 1500)
  }
})

// 배드락은 접속하고 몇 초 뒤에야 월드에 나타나서, 그 전에 보내면 "No targets matched selector"가 난다. 그 답이 오면(콘솔에는 안 보인다) 2초 뒤에 다시 보낸다
async function welcomeWhenSpawned(folderPath: string, cmd: string): Promise<void> {
  await new Promise((r) => setTimeout(r, 1500))
  for (let i = 0; i < 6; i++) {
    const miss = await quietQuery(folderPath, [cmd], (l) => /No targets matched/i.test(l), { firstMs: 1200, maxMs: 3000 }).catch(() => null)
    if (!miss || !miss.length) return // 보냈거나(답 없음) 서버가 꺼졌다
    await new Promise((r) => setTimeout(r, 2000))
  }
}

// ---------- 매일 다시 켜기 ----------
const restartedOn = new Map<string, string>() // 서버 폴더 → 이미 다시 켠 날짜 (하루에 한 번만)
const restarting = new Set<string>()

const today = (d: Date): string => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
const hhmm = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

async function dailyRestart(folderPath: string): Promise<void> {
  restarting.add(folderPath)
  try {
    const notice = '서버가 1분 뒤에 다시 시작돼요. 잠시 뒤에 다시 들어와 주세요.'
    sendQuiet(folderPath, isBedrockFolder(folderPath) ? bedrockTellraw('@a', `§e${notice}`) : `say ${notice}`)
    appLog(folderPath, '매일 다시 켜기: 1분 뒤에 서버를 다시 켜요.')
    await new Promise((r) => setTimeout(r, 60_000))
    if (getState(folderPath) !== 'running') return // 그사이 사용자가 껐다
    stopServer(folderPath)
    // 다 꺼질 때까지 기다린다 (최대 3분 + 여유)
    const deadline = Date.now() + 200_000
    while (getState(folderPath) !== 'stopped' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1000))
    if (getState(folderPath) !== 'stopped' || !starter) return
    await starter(folderPath)
  } catch (e) {
    appLog(folderPath, `다시 켜지 못했어요: ${e instanceof Error ? e.message : e}`)
  } finally {
    restarting.delete(folderPath)
  }
}

// 30초마다 확인한다
setInterval(() => {
  const now = new Date()
  let servers: ReturnType<typeof listServers> = []
  try {
    servers = listServers(true)
  } catch {
    return
  }
  for (const s of servers) {
    if (s.state !== 'running') continue
    const a = automationOf(s.folderPath)
    // 빈 서버 끄기
    const since = emptySince.get(s.folderPath)
    if (a.emptyStopMin > 0 && since != null && getPlayers(s.folderPath).length === 0 && Date.now() - since >= a.emptyStopMin * 60_000 && !restarting.has(s.folderPath)) {
      emptySince.delete(s.folderPath)
      appLog(s.folderPath, `${a.emptyStopMin}분 동안 아무도 없어서 서버를 꺼요.`)
      notify(`${s.name} 서버를 껐어요`, `${a.emptyStopMin}분 동안 아무도 없었어요.`)
      stopServer(s.folderPath)
      continue
    }
    // 매일 다시 켜기
    if (a.dailyRestart && hhmm(now) === a.dailyRestart && restartedOn.get(s.folderPath) !== today(now) && !restarting.has(s.folderPath)) {
      restartedOn.set(s.folderPath, today(now))
      void dailyRestart(s.folderPath)
    }
  }
}, 30_000).unref()

// ---------- 서버가 멈췄는지 확인 ----------
// 튕기지는 않았는데 먹통이 된 서버(무한 반복, 렉 폭발 등)는 앱이 모르고 지나간다. 사람이 있는 서버에 30초마다 list를 보내 보고,
// 답이 3번 연달아 없으면 알린다 (사람이 없으면 마인크래프트가 일부러 멈춰 있을 수 있어서 보지 않는다)
const missedReplies = new Map<string, number>()
const frozenNotified = new Set<string>()
const probing = new Set<string>()
// 어떤 답이든 오면 살아 있는 것이다 (플러그인이 list 답을 바꿨거나 명령이 없다는 답도 포함. 답의 모양을 몰라서 멀쩡한 서버를 멈췄다고 하지 않게)
const ALIVE_REPLY = /players? online|online players?|There are \d|unknown (or incomplete )?command|incomplete command|Unknown command/i
onServerEvent((e) => {
  if (e.type === 'status' && e.state !== 'running') {
    missedReplies.delete(e.folderPath)
    frozenNotified.delete(e.folderPath)
  }
})
setInterval(() => {
  let servers: ReturnType<typeof listServers> = []
  try {
    servers = listServers(true)
  } catch {
    return
  }
  for (const s of servers) {
    if (s.state !== 'running' || restarting.has(s.folderPath) || probing.has(s.folderPath) || getPlayers(s.folderPath).length === 0) continue
    probing.add(s.folderPath)
    quietQuery(s.folderPath, ['list'], (l) => ALIVE_REPLY.test(l), { idleMs: 300, firstMs: 20_000, maxMs: 20_000 })
      .then((lines) => {
        if (lines.length) {
          missedReplies.delete(s.folderPath)
          if (frozenNotified.delete(s.folderPath)) appLog(s.folderPath, '[앱] 서버가 다시 응답해요.')
          return
        }
        const n = (missedReplies.get(s.folderPath) ?? 0) + 1
        missedReplies.set(s.folderPath, n)
        if (n >= 3 && !frozenNotified.has(s.folderPath)) {
          frozenNotified.add(s.folderPath)
          appLog(s.folderPath, '[앱] 서버가 1분 넘게 명령어에 답하지 않아요. 멈췄을 수 있어요. 잠시 기다려도 그대로면 서버를 껐다 켜 주세요.')
          notify(`${s.name} 서버가 멈춘 것 같아요`, '1분 넘게 응답이 없어요. 그대로면 서버를 껐다 켜 주세요.')
        }
      })
      .catch(() => undefined)
      .finally(() => probing.delete(s.folderPath))
  }
}, 30_000).unref()

// ---------- 자동 저장 ----------
// 사람이 있는 동안 정한 분마다 save-all을 보낸다. 튕겨도 마지막 저장 이후만 되돌아가므로 주기가 짧을수록 덜 잃는다.
// 저장할 때 서버 로그에 찍히는 줄은 콘솔에 안 보이게 가로챈다. 배드락은 알아서 계속 저장하니 건드리지 않는다
const lastSave = new Map<string, number>()
const SAVE_LINE = /Saving the game|Saved the game|Automatic saving|Saving is already turned|Saving chunks|ThreadedAnvilChunkStorage|ChunkHolderManager/i

onServerEvent((e) => {
  if (e.type === 'status' && e.state !== 'running') lastSave.delete(e.folderPath)
})

setInterval(() => {
  let servers: ReturnType<typeof listServers> = []
  try {
    servers = listServers(true)
  } catch {
    return
  }
  for (const s of servers) {
    if (s.state !== 'running' || isBedrockFolder(s.folderPath) || restarting.has(s.folderPath)) continue
    const min = automationOf(s.folderPath).autoSaveMin
    if (min <= 0 || getPlayers(s.folderPath).length === 0) continue
    const last = lastSave.get(s.folderPath)
    if (last == null) lastSave.set(s.folderPath, Date.now()) // 막 켜졌거나 설정을 켠 때부터 센다
    else if (Date.now() - last >= min * 60_000) {
      lastSave.set(s.folderPath, Date.now())
      quietQuery(s.folderPath, ['save-all'], (l) => SAVE_LINE.test(l), { idleMs: 600, maxMs: 30_000 }).catch(() => undefined)
    }
  }
}, 10_000).unref()

// ---------- 앱을 켤 때 ----------
// 여러 개면 한꺼번에 켜지 않고 목록 순서대로 하나씩 켠다 (다 켜진 뒤 다음 것).
// 다른 서버와 포트가 겹치거나, 켜면 메모리가 모자란 서버는 건너뛰고 알린다
const START_WAIT_MS = 10 * 60_000 // 한 서버가 다 켜지기를 기다리는 최대 시간 (모드 서버는 오래 걸린다)

async function waitStarted(folderPath: string): Promise<void> {
  const deadline = Date.now() + START_WAIT_MS
  while (getState(folderPath) === 'starting' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1000))
}

export async function autoStartServers(): Promise<void> {
  if (!starter) return
  const list = listServers(true).filter((s) => automationOf(s.folderPath).autoStart && s.state === 'stopped' && s.eulaAccepted)
  if (!list.length) return
  const totalMb = Math.floor(os.totalmem() / 1048576)
  let usedMb = 0 // 앱이 켠 서버들이 쓸 메모리
  const usedPorts = new Set(listServers(true).filter((s) => s.state !== 'stopped').map((s) => serverPort(s.folderPath)))
  const skipped: string[] = []
  for (const s of list) {
    const port = serverPort(s.folderPath)
    const mem = s.memoryMb ?? 2048
    if (usedPorts.has(port)) {
      appLog(s.folderPath, `다른 서버가 같은 포트(${port})를 쓰고 있어서 자동으로 켜지 않았어요. 설정 → 접속에서 포트를 바꿔 주세요.`)
      skipped.push(`${s.name} (포트 겹침)`)
      continue
    }
    // 윈도우가 쓸 2GB는 남긴다
    if (usedMb + mem > totalMb - 2048) {
      appLog(s.folderPath, '먼저 켠 서버들 때문에 메모리가 모자라서 자동으로 켜지 않았어요.')
      skipped.push(`${s.name} (메모리 부족)`)
      continue
    }
    try {
      await starter(s.folderPath)
      usedPorts.add(port)
      usedMb += mem
      await waitStarted(s.folderPath) // 다 켜질 때까지 기다렸다가 다음 서버
    } catch (e) {
      appLog(s.folderPath, `자동으로 켜지 못했어요: ${e instanceof Error ? e.message : e}`)
      skipped.push(`${s.name} (켜지 못함)`)
    }
  }
  if (skipped.length) notify('자동으로 켜지 못한 서버가 있어요', skipped.join(', '))
}
