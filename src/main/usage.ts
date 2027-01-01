// 익명 사용 통계: 앱을 켰을 때, 서버를 만들거나 켰을 때 GoatCounter에 "있었다"는 신호만 보낸다.
// 이름·서버 이름·파일 같은 개인 정보는 보내지 않는다. 앱 설정에서 끌 수 있다.
//
// 설치마다 붙는 번호(ID)는 만들지 않는다. 대신 아래 두 가지로 "처음 쓰는 사람인지"와 "어디까지 해 봤는지"를 근사한다.
//  - 설치 후 며칠째인지를 구간(오늘 / 1~7일 / 8~30일 / 31일 이상 / 예전부터 쓰던 사람)으로만 보낸다 (app-age-*)
//  - 첫 서버 만들기·첫 켜기·첫 접속 확인 같은 "처음 한 번"을 설치마다 한 번만 보낸다 (app-fun-*)
// 이 기록(처음 켠 날, 보낸 단계)은 이 컴퓨터의 userData/usage-state.json에만 있고, 서버에는 날짜도 번호도 가지 않는다.
// 서버 설정(메모리·버전·모드 수)도 숫자 그대로가 아니라 구간으로만 보낸다 (cfg-*).
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { getAppSettings } from './appsettings'

const COUNT_URL = 'https://cubepanel.goatcounter.com/count'

// 돌려주는 약속은 보내기가 끝나면 풀린다 (기다리지 않아도 된다)
export function track(event: string): Promise<void> {
  if (!app.isPackaged || process.env.MCSM_NO_USAGE) return Promise.resolve() // 개발·테스트 중에는 세지 않는다
  if (!getAppSettings().usageStats) return Promise.resolve()
  return sendSlowly(event)
}

// 서버를 켤 때처럼 한꺼번에 여러 개를 보내면 GoatCounter가 일부를 거절한다(429, 1초에 4개까지). 줄을 세워 조금씩 보내고, 거절되면 쉬었다 다시 보낸다
const GAP_MS = 350
const QUEUE_MAX = 100
const queue: string[] = []
let sending: Promise<void> | null = null
export function sendSlowly(event: string, gap = GAP_MS): Promise<void> {
  if (queue.length < QUEUE_MAX) queue.push(event)
  return (sending ??= drain(gap).finally(() => (sending = null)))
}
async function drain(gap: number): Promise<void> {
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  while (queue.length) {
    const event = queue.shift() as string
    for (let i = 0; i < 3; i++) {
      const q = new URLSearchParams({ e: 'true', p: `app-${event}`, t: `v${app.getVersion()}`, rnd: String(Math.random()) })
      const res = await fetch(`${COUNT_URL}?${q}`, {
        headers: { 'User-Agent': `MC-CubePanel/${app.getVersion()} (Windows)` },
        signal: AbortSignal.timeout(10000)
      }).catch(() => null) // 못 보내도 앱에는 지장 없다
      if (res?.status !== 429) break
      await wait(gap * 4 * (i + 1))
    }
    await wait(gap)
  }
}

// ---------- 구간으로 바꾸기 (순수 함수: 시험용으로 밖에 내보낸다) ----------
const DAY = 86400_000

// 설치 후 며칠째인지. 이 통계를 넣기 전부터 쓰던 사람(legacy)은 며칠째인지 모르니 따로 센다
export function ageBucket(firstRun: number, legacy: boolean, now = Date.now()): string {
  if (legacy) return 'old'
  const days = Math.max(0, Math.floor((now - firstRun) / DAY))
  if (days < 1) return 'd0'
  if (days <= 7) return 'd1-7'
  if (days <= 30) return 'd8-30'
  return 'd31p'
}

export function memBucket(mb: number): string {
  if (!(mb > 0)) return 'unknown'
  if (mb <= 2048) return 'le2'
  if (mb <= 4096) return '3-4'
  if (mb <= 6144) return '5-6'
  if (mb <= 8192) return '7-8'
  return '9p'
}

export function modBucket(n: number): string {
  if (!(n > 0)) return '0'
  if (n <= 10) return '1-10'
  if (n <= 50) return '11-50'
  if (n <= 150) return '51-150'
  return '151p'
}

// 마인크래프트 버전은 앞 두 자리만 (1.21.4 → 1.21, 26.3 → 26.3). 스냅샷 같은 것은 other
export function mcBucket(version: string): string {
  const m = /^(\d{1,3})\.(\d{1,3})(?:\.\d+)?$/.exec(String(version ?? ''))
  return m ? `${m[1]}.${m[2]}` : 'other'
}

// 튕김 분석 제목(한국어)을 센 수 있는 짧은 이름으로. 모르는 것은 other
export function crashSlug(title: string): string {
  const t = String(title ?? '')
  const rules: [RegExp, string][] = [
    [/컴퓨터 메모리/, 'pc-memory'],
    [/절전에서/, 'sleep'],
    [/컴퓨터가 꺼지거나/, 'shutdown'],
    [/저장 공간/, 'disk'],
    [/실행 옵션/, 'java-args'],
    [/서버 파일이/, 'server-file'],
    [/월드를 다른 프로그램/, 'world-lock'],
    [/설정 파일이 깨졌/, 'config'],
    [/자바가 오류로/, 'jvm-crash'],
    [/이유를 남기지 않고/, 'silent'],
    [/메모리/, 'memory'],
    [/포트/, 'port'],
    [/자바 버전/, 'java'],
    [/필요한 (?:플러그인|모드)|없거나 버전이/, 'missing-dep'],
    [/같은 모드가 두 번/, 'duplicate'],
    [/화면 코드|컴퓨터용 모드/, 'client-mod'],
    [/이 버전과 맞지 않/, 'version-mismatch'],
    [/데이터팩/, 'datapack'],
    [/월드|플레이어 파일/, 'world'],
    [/오래 멈춰/, 'hang'],
    [/무한 반복/, 'loop'],
    [/플러그인 오류/, 'plugin']
  ]
  return rules.find(([re]) => re.test(t))?.[1] ?? 'other'
}

// 서버 만들기가 실패한 원인을 셀 수 있는 짧은 이름으로 (파일 이름·주소·오류 내용은 보내지 않는다). 모르는 것은 other
export function createFailSlug(e: unknown): string {
  const err = e as { message?: unknown; code?: unknown; cause?: { code?: unknown; message?: unknown } } | null | undefined
  const t = [err?.code, err?.message ?? e, err?.cause?.code, err?.cause?.message].filter(Boolean).join(' ')
  const rules: [RegExp, string][] = [
    [/EBUSY|EPERM|EACCES/, 'lock'], // 백신이 검사 중이거나 다른 프로그램이 파일을 잡고 있음
    [/ENOSPC/, 'space'],
    [/체크섬|다 받지 못했/, 'damaged'],
    [/\(404\)/, 'missing'],
    [/\((?:429|5\d\d)\)/, 'site'],
    [/ETIMEDOUT|TIMEOUT|timed? ?out|aborted|다운로드가 멈췄/i, 'timeout'],
    [/fetch failed|terminated|ENOTFOUND|EAI_AGAIN|ECONN|ENETUNREACH|socket hang up|network/i, 'net']
  ]
  return rules.find(([re]) => re.test(t))?.[1] ?? 'other'
}

// ---------- 이 컴퓨터에만 남기는 기록 ----------
interface UsageState {
  firstRun: number // 이 통계를 처음 켠 때 (ms)
  legacy: boolean // 이 통계가 생기기 전부터 쓰던 사람
  once: string[] // 이미 보낸 "처음 한 번" 단계
}
let state: UsageState | null = null
const stateFile = (): string => path.join(app.getPath('userData'), 'usage-state.json')

// 이 통계를 넣기 전부터 앱을 쓰던 사람인지: 앱 데이터에 서버나 설정 파일이 이미 있으면 그렇다고 본다
// (update-log.txt는 새로 설치해도 켜자마자 생겨서 기준으로 쓰지 않는다)
function existingInstall(): boolean {
  const ud = app.getPath('userData')
  try {
    if (fs.readdirSync(path.join(ud, 'servers')).length) return true
  } catch {
    // 서버 폴더가 아직 없다
  }
  return ['app-settings.json', 'window.json', 'account.json', 'server-order.json', 'shares.json'].some((f) => fs.existsSync(path.join(ud, f)))
}

// 앱을 켜자마자 한 번 불러서 "처음 켠 날"을 정한다 (다른 파일이 생기기 전에 해야 새로 설치한 사람이 예전 사람으로 잘못 잡히지 않는다)
export function initUsageState(): void {
  try {
    state = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as UsageState
    if (!Number.isFinite(state.firstRun) || !Array.isArray(state.once)) throw new Error('bad')
    return
  } catch {
    state = { firstRun: Date.now(), legacy: existingInstall(), once: [] }
  }
  save()
}

function save(): void {
  try {
    fs.writeFileSync(stateFile(), JSON.stringify(state))
  } catch {
    // 못 남겨도 앱에는 지장 없다 (다음에 처음으로 다시 센다)
  }
}

const current = (): UsageState => {
  if (!state) initUsageState()
  return state!
}

// 앱을 켤 때 보내는 것: 켠 횟수 + 앱 버전 + 설치 후 며칠째인지(구간)
export function trackOpen(): void {
  const s = current()
  track('open')
  track(`ver-${app.getVersion()}`)
  track(`age-${ageBucket(s.firstRun, s.legacy)}`)
  trackOnce('open')
}

// 설치마다 딱 한 번만 보낸다 (처음 쓰는 사람의 "어디까지 해 봤는지" 단계). 예전부터 쓰던 사람은 보내지 않는다
export function trackOnce(step: 'open' | 'create' | 'start' | 'reach'): void {
  const s = current()
  if (s.legacy || s.once.includes(step)) return
  s.once.push(step)
  save()
  track(`fun-${step}`)
}

// 서버가 다 켜졌는지·켜다가 튕겼는지·켜진 뒤 튕겼는지를 앱 버전별로 센다 (새 버전이 뭔가 깨뜨렸는지 보려고)
export const trackHealth = (kind: 'ok' | 'fail' | 'crash'): void => void track(`${kind}-${app.getVersion()}`)
