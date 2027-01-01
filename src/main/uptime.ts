// 서버를 얼마 동안 켜 놓는지: 서버가 꺼질 때 켜져 있던 시간을 구간으로만 센다 (app-up-<구간>. 서버 이름·정확한 시각은 보내지 않는다).
// 서버를 켠 채 컴퓨터를 끄거나 앱과 같이 끄면 그때는 보낼 틈이 없어서, 이 컴퓨터의 uptime.json에 적어 두고 다음에 앱을 켤 때 보낸다
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { onServerEvent } from './runner'
import { track } from './usage'

const TICK_MS = 60_000
const SAVE_EVERY = 5 // 5분마다 적는다

// 켜져 있던 시간(분) → 구간
export function upBucket(min: number): string {
  if (min < 10) return 'lt10m'
  if (min < 30) return '10-30m'
  if (min < 60) return '30-60m'
  if (min < 180) return '1-3h'
  if (min < 360) return '3-6h'
  if (min < 720) return '6-12h'
  if (min < 1440) return '12-24h'
  return '24hp'
}

// on: 지금 켜진 서버들의 켜진 시간(ms), done: 아직 못 보낸 구간
const on = new Map<string, number>()
let done: string[] = []
let last = 0
let ticks = 0
let timer: ReturnType<typeof setInterval> | null = null
const file = (): string => path.join(app.getPath('userData'), 'uptime.json')

function save(): void {
  try {
    fs.writeFileSync(file(), JSON.stringify({ on: [...on.values()], done }))
  } catch {
    // 못 남겨도 앱에는 지장 없다
  }
}

// 지난번 확인부터 흐른 시간을 더한다. 확인 간격보다 훨씬 길면 컴퓨터가 절전이었던 것이라 그만큼은 빼고 한 번치만 더한다
export function addTime(now = Date.now()): void {
  const gap = now - last
  const add = gap > TICK_MS * 3 ? TICK_MS : Math.max(0, gap)
  last = now
  for (const [k, ms] of on) on.set(k, ms + add)
}

export function uptimeStarted(folderPath: string, now = Date.now()): void {
  if (on.has(folderPath)) return
  addTime(now)
  on.set(folderPath, 0)
  timer ??= setInterval(() => {
    addTime()
    if (++ticks % SAVE_EVERY === 0) save()
  }, TICK_MS)
  timer.unref?.()
  save()
}

export function uptimeStopped(folderPath: string, now = Date.now(), send = track): void {
  if (!on.has(folderPath)) return // 다 켜지기 전에 꺼진 것은 세지 않는다
  addTime(now)
  done.push(upBucket(on.get(folderPath)! / 60_000))
  on.delete(folderPath)
  if (!on.size && timer) {
    clearInterval(timer)
    timer = null
  }
  save()
  flush(send)
}

// 보낸 다음에 지운다 (보내는 중에 앱이 꺼지면 다음에 다시 보낸다)
function flush(send: typeof track): void {
  for (const b of [...done])
    if (!sending.has(b)) {
      sending.add(b)
      const n = done.filter((x) => x === b).length
      void Promise.all(Array.from({ length: n }, () => send(`up-${b}`))).then(() => {
        sending.delete(b)
        for (let i = 0; i < n; i++) done.splice(done.indexOf(b), 1)
        save()
        if (done.includes(b)) flush(send) // 보내는 사이에 같은 구간이 또 생겼다
      })
    }
}
const sending = new Set<string>()

// 앱을 켤 때: 지난번에 못 보낸 것과, 켜진 채로 앱이 꺼진 서버의 시간을 보낸다
export function initUptime(send = track): void {
  try {
    const old = JSON.parse(fs.readFileSync(file(), 'utf8')) as { on?: unknown; done?: unknown }
    const left = Array.isArray(old.on) ? old.on.filter((x): x is number => Number.isFinite(x)).map((ms) => upBucket(ms / 60_000)) : []
    const wait = Array.isArray(old.done) ? old.done.filter((x): x is string => typeof x === 'string' && /^[\w-]{1,10}$/.test(x)) : []
    done = [...wait, ...left].slice(-50)
  } catch {
    done = []
  }
  save()
  flush(send)
}

onServerEvent((e) => {
  if (e.type !== 'status') return
  if (e.state === 'running') uptimeStarted(e.folderPath)
  if (e.state === 'stopped') uptimeStopped(e.folderPath)
})
