// 자동 업데이트: 깃허브 Releases에 새 버전이 올라오면 뒤에서 받아 두고, 준비되면 화면에 알린다.
// 설치는 사용자가 "업데이트"를 누르거나 앱을 끌 때 한다 (서버가 돌고 있는데 갑자기 다시 시작하지 않는다).
// 다만 앱을 켤 때 이미 새 버전이 있으면, 화면을 띄우기 전에 받아서 바로 설치한다 (updateAtLaunch).
// 설치 파일로 설치한 앱에서만 동작한다 (개발 중에는 하지 않는다)
// 테스트용 (환경 변수, 평소에는 없음):
//   MCSM_UPDATE_URL: 깃허브 대신 이 주소에서 새 버전을 찾는다 (내 컴퓨터에 띄운 업데이트 서버 등)
//   MCSM_UPDATE_AUTOINSTALL=1: 받으면 버튼을 누르지 않아도 바로 설치하고 다시 켠다
import { app, BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import fs from 'fs'
import path from 'path'
import type { UpdateState } from '../shared-types'
import { markRelaunchHidden } from './appsettings'
import { tr } from './i18n'
import { notify } from './notify'

// 켤 때 업데이트(작은 안내 창)를 하는 동안은 화면 알림·버튼 상태를 바꾸지 않는다
let launching = false

let state: UpdateState = { state: 'none' }
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000 // 6시간마다 다시 확인 (앱을 며칠씩 켜 두는 사람이 많다)

// 무슨 일이 있었는지 남긴다 (업데이트가 안 될 때 원인을 찾으려고). 최근 200줄만
function log(line: string): void {
  try {
    const file = path.join(app.getPath('userData'), 'update-log.txt')
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(-199) : []
    fs.writeFileSync(file, [...old, `${new Date().toISOString()} [${app.getVersion()}] ${line}`].join('\n'))
  } catch (e) {
    // 기록 못 해도 업데이트는 계속. 왜 못 썼는지는 임시 폴더에 따로 남겨 둔다 (기록 파일이 안 써지는 원인 찾기용)
    try {
      fs.appendFileSync(path.join(app.getPath('temp'), 'mc-cubepanel-update-log-error.txt'), `${new Date().toISOString()} [${app.getVersion()}] ${String(e)}\n`)
    } catch {
      // 여기도 안 되면 포기
    }
  }
}

// 켤 때 바로 설치를 했는데 다시 켜 보니 버전이 그대로면(관리자 권한 창에서 막혔거나 설치가 실패) 또 바로 설치하지 않는다.
// 안 그러면 켤 때마다 설치 창이 뜨고 → 실패 → 다시 켜짐이 끝없이 반복된다. 그때는 "업데이트" 버튼으로 둔다
const attemptFile = (): string => path.join(app.getPath('userData'), 'update-attempt.json')
function lastAttemptFailed(target: string): boolean {
  try {
    const a = JSON.parse(fs.readFileSync(attemptFile(), 'utf8'))
    return a.from === app.getVersion() && a.to === target && Date.now() - a.at < 3 * 86400_000
  } catch {
    return false
  }
}
function rememberAttempt(target: string): void {
  try {
    fs.writeFileSync(attemptFile(), JSON.stringify({ from: app.getVersion(), to: target, at: Date.now() }))
  } catch {
    // 못 남기면 예전처럼 동작
  }
}

function set(next: UpdateState): void {
  state = next
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('update', state)
}

export const getUpdateState = (): UpdateState => state

// 맥: 서명이 없어 자동 설치를 못 한다. 대신 새 버전이 나왔는지만 확인해서 알려 주고, 받는 건 사용자가 직접 한다
const isNewer = (latest: string, current: string): boolean => {
  const a = latest.split('.').map((n) => parseInt(n, 10) || 0)
  const b = current.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}

function initManualUpdateCheck(): void {
  const check = async (): Promise<void> => {
    try {
      const res = await fetch('https://api.github.com/repos/rlaxodbs1723-prog/mc-server-manager/releases/latest', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MC-CubePanel' },
        signal: AbortSignal.timeout(15_000)
      })
      if (!res.ok) return
      const tag = String(((await res.json()) as { tag_name?: string }).tag_name ?? '').replace(/^v/, '')
      if (/^\d+\.\d+\.\d+$/.test(tag) && isNewer(tag, app.getVersion()) && !(state.state === 'manual' && state.version === tag)) {
        log(`새 버전 ${tag} 있음 (맥: 직접 받기)`)
        set({ state: 'manual', version: tag })
        notify('새 버전이 나왔어요', `새 버전 ${tag}이 나왔어요. 앱 오른쪽 위 "새 버전 받기"를 눌러 받아 주세요.`)
      }
    } catch {
      // 인터넷이 안 되면 다음에 다시 확인한다
    }
  }
  setTimeout(() => void check(), 10_000)
  setInterval(() => void check(), CHECK_EVERY_MS).unref()
}

let configured = false
function configure(): void {
  if (configured) return
  configured = true
  log(`앱 시작 (${process.execPath})`) // 어디에 깔렸는지 (Program Files면 설치할 때 관리자 권한 창이 뜬다)
  // 업데이트 라이브러리가 남기는 기록도 같은 파일에 (오류 원인 찾기용)
  autoUpdater.logger = { info: (m: unknown) => log(`· ${m}`), warn: (m: unknown) => log(`경고: ${m}`), error: (m: unknown) => log(`오류: ${m}`), debug: () => undefined }
  const testUrl = process.env.MCSM_UPDATE_URL
  log(testUrl ? `테스트 주소: ${testUrl}` : '깃허브에서 확인')
  if (testUrl) autoUpdater.setFeedURL({ provider: 'generic', url: testUrl })
  autoUpdater.autoDownload = true // 새 버전이 있으면 뒤에서 받아 둔다
  autoUpdater.autoInstallOnAppQuit = true // 받아 둔 채로 앱을 끄면 그때 설치된다
  autoUpdater.on('update-not-available', () => log('새 버전 없음'))
  // 6시간마다 다시 확인하면 이미 받아 둔 버전도 "있음 → 받음"이 다시 온다. 그때 버튼이 깜빡이거나 알림이 또 뜨지 않게 한다
  const alreadyReady = (version: string): boolean => state.state === 'ready' && state.version === version
  autoUpdater.on('update-available', (info) => {
    if (launching || alreadyReady(info.version)) return
    log(`새 버전 ${info.version} 받는 중`)
    set({ state: 'downloading', version: info.version, percent: 0 })
  })
  autoUpdater.on('download-progress', (p) => {
    if (!launching && state.state === 'downloading') set({ ...state, percent: Math.round(p.percent) })
  })
  autoUpdater.on('update-downloaded', (info) => {
    if (launching || alreadyReady(info.version)) return
    log(`새 버전 ${info.version} 준비됨`)
    set({ state: 'ready', version: info.version })
    notify('업데이트가 준비됐어요', `새 버전 ${info.version}이 준비됐어요. 앱에서 "업데이트"를 누르거나, 앱을 끄면 설치돼요.`)
    if (process.env.MCSM_UPDATE_AUTOINSTALL === '1') {
      log('테스트: 바로 설치')
      autoUpdater.quitAndInstall(true, true)
    }
  })
  // 인터넷이 안 되는 등: 조용히 넘어가고 다음에 다시 확인한다 (앱 쓰는 데는 지장 없다)
  autoUpdater.on('error', (e) => {
    log(`오류: ${e?.message ?? e}`)
    if (state.state === 'downloading') set({ state: 'none' })
  })
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))])

const esc = (t: string): string => t.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!)

// 작은 안내 창: "새 버전을 받는 중이에요 (n%)"
function splash(version: string, visible: boolean): { progress: (n: number) => void; close: () => void } {
  const w = new BrowserWindow({ width: 360, height: 130, frame: false, resizable: false, center: true, show: false, backgroundColor: '#1e1f22', title: 'MC CubePanel' })
  const html = `<meta charset="utf-8"><body style="margin:0;font-family:'Malgun Gothic',sans-serif;color:#eee;background:#1e1f22;display:flex;flex-direction:column;justify-content:center;height:100vh;padding:0 24px;box-sizing:border-box;user-select:none">
<div style="font-size:15px;font-weight:bold">${esc(tr('MC CubePanel 업데이트 중'))}</div>
<div style="font-size:12px;color:#aaa;margin:8px 0">${esc(tr(`새 버전 ${version}을 받고 있어요. 끝나면 앱이 다시 켜져요.`))}</div>
<div style="height:6px;background:#333;border-radius:3px"><div id="b" style="height:6px;width:0;background:#4caf50;border-radius:3px"></div></div></body>`
  void w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).then(() => visible && !w.isDestroyed() && w.show())
  return {
    progress: (n) => {
      if (!w.isDestroyed()) w.webContents.executeJavaScript(`document.getElementById('b').style.width='${Math.round(n)}%'`).catch(() => {})
    },
    close: () => {
      if (!w.isDestroyed()) w.destroy()
    }
  }
}

// 앱을 켤 때: 새 버전이 있으면 화면을 띄우기 전에 받아서 바로 설치하고 다시 켠다 (켜졌다가 갑자기 꺼지지 않게).
// 설치하러 가면 true (앱을 계속 켜지 말 것). 새 버전이 없거나, 확인·받기가 안 되면 false (평소처럼 켠다)
// hidden: 윈도우를 켤 때 "숨긴 채로 시작"으로 켜진 경우. 안내 창 없이 조용히 받아서 설치한다
export async function updateAtLaunch(hidden = false): Promise<boolean> {
  if (!app.isPackaged || process.platform === 'darwin') return false
  configure()
  launching = true
  try {
    log('켤 때 새 버전 확인')
    const r = await withTimeout(autoUpdater.checkForUpdates().catch(() => null), 8_000) // 인터넷이 느리면 기다리지 않고 그냥 켠다
    if (!r?.isUpdateAvailable || !r.downloadPromise) return false
    const version = r.updateInfo.version
    // 지난번에 바로 설치가 안 됐으면(관리자 권한 창에서 막혔거나 실패) 또 하지 않는다. 안 그러면 켤 때마다 끝없이 반복된다
    if (lastAttemptFailed(version)) {
      log(`지난번에 ${version} 설치가 안 됐어요. 이번엔 바로 설치하지 않고 버튼으로 둠`)
      return false
    }
    const ui = splash(version, !hidden)
    const onProgress = (p: { percent: number }): void => ui.progress(p.percent)
    autoUpdater.on('download-progress', onProgress)
    const done = await withTimeout(r.downloadPromise.then(() => true).catch(() => false), 5 * 60_000)
    autoUpdater.off('download-progress', onProgress)
    if (!done) {
      setTimeout(ui.close, 1000) // 바로 닫으면 창이 하나도 없어서 앱이 꺼진다. 앱 화면이 뜬 뒤에 닫는다
      log('켤 때 받기 실패 또는 너무 오래 걸림. 평소처럼 켬')
      return false
    }
    log(`앱을 켤 때 있던 새 버전 ${version}이라 바로 설치하고 다시 켜기`)
    rememberAttempt(version)
    // 숨긴 채로 시작한 것이면 설치한 뒤에도 숨긴 채로 켠다 (설치 프로그램은 --hidden 없이 다시 켠다)
    if (hidden) markRelaunchHidden()
    autoUpdater.quitAndInstall(true, true)
    return true
  } finally {
    launching = false
  }
}

export function initUpdater(): void {
  if (!app.isPackaged) return
  if (process.platform === 'darwin') return initManualUpdateCheck()
  configure()
  const check = (): void => {
    log('새 버전 확인')
    Promise.resolve(autoUpdater.checkForUpdates()).catch((e) => log(`확인 실패: ${e?.message ?? e}`))
  }
  setTimeout(check, 60_000) // 켤 때는 updateAtLaunch가 이미 확인했다. 받다 만 게 있으면 1분 뒤 다시
  setInterval(check, CHECK_EVERY_MS).unref()
}

// 받아 둔 새 버전을 설치하고 다시 켠다 (서버는 부르는 쪽에서 먼저 끈다)
export function installUpdateNow(): void {
  if (state.state !== 'ready') throw new Error('설치할 업데이트가 없어요.')
  log('설치하고 다시 켜기')
  autoUpdater.quitAndInstall(true, true) // 설치 창 없이 설치하고, 끝나면 앱을 다시 켠다
}
