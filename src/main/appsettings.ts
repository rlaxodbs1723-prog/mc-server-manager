// 앱 전체 설정 (서버마다가 아닌 것): userData/app-settings.json
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type { AppSettings } from '../shared-types'
import { langFromLocale } from '../i18n'

const DEFAULTS: AppSettings = {
  launchAtLogin: true,
  startHidden: true,
  closeBehavior: 'always-tray', // 창을 닫아도 앱은 트레이에서 계속 돈다 (서버 자동 시작·공유·알림이 끊기지 않게). 설정에서 바꿀 수 있다
  notifications: true,
  usageStats: true,
  discordPresence: null, // 처음 한 번 물어보고 정한다
  language: 'ko',
  backupFolder: ''
}

const file = (): string => path.join(app.getPath('userData'), 'app-settings.json')
let cache: AppSettings | null = null

export function getAppSettings(): AppSettings {
  if (cache) return cache
  try {
    cache = { ...DEFAULTS, language: langFromLocale(app.getLocale()), ...JSON.parse(fs.readFileSync(file(), 'utf8')) }
  } catch {
    cache = { ...DEFAULTS, language: langFromLocale(app.getLocale()) }
  }
  return cache!
}

export function setAppSettings(patch: Partial<AppSettings>): AppSettings {
  const cur = getAppSettings()
  const next: AppSettings = {
    launchAtLogin: patch.launchAtLogin != null ? !!patch.launchAtLogin : cur.launchAtLogin,
    startHidden: patch.startHidden != null ? !!patch.startHidden : cur.startHidden,
    closeBehavior: patch.closeBehavior === 'always-tray' || patch.closeBehavior === 'tray-if-running' ? patch.closeBehavior : cur.closeBehavior,
    notifications: patch.notifications != null ? !!patch.notifications : cur.notifications,
    usageStats: patch.usageStats != null ? !!patch.usageStats : cur.usageStats,
    discordPresence: typeof patch.discordPresence === 'boolean' || patch.discordPresence === null ? patch.discordPresence : cur.discordPresence,
    language: patch.language === 'ko' || patch.language === 'en' || patch.language === 'zh' ? patch.language : cur.language,
    backupFolder: typeof patch.backupFolder === 'string' ? patch.backupFolder : cur.backupFolder
  }
  fs.writeFileSync(file(), JSON.stringify(next, null, 2))
  cache = next
  applyLoginItem(next)
  return next
}

// 윈도우를 켤 때 앱도 켜기. 설치한 앱에서만 된다 (개발 중에는 등록해도 앱이 아닌 electron이 켜진다)
export function applyLoginItem(s: AppSettings = getAppSettings()): void {
  if (!app.isPackaged) return
  app.setLoginItemSettings({ openAtLogin: s.launchAtLogin, args: s.startHidden ? ['--hidden'] : [] })
}

// 윈도우를 켤 때 자동으로 켜졌고 "숨긴 채로 시작"이면 창 없이 트레이로 시작한다
// 앱이 숨어 있다가 스스로 업데이트하고 다시 켤 때도 창을 띄우지 않는다 (--hidden 없이 다시 켜지므로 표시 파일로 알린다)
const relaunchFlag = (): string => path.join(app.getPath('userData'), 'relaunch-hidden')
let hiddenByUpdate: boolean | null = null
export function markRelaunchHidden(): void {
  try {
    fs.writeFileSync(relaunchFlag(), '1')
  } catch {
    // 못 써도 창이 뜰 뿐이다
  }
}
export function startedHidden(): boolean {
  if (hiddenByUpdate === null) {
    try {
      // 설치가 실패해서 남은 오래된 표시는 버린다 (나중에 직접 켰을 때 창이 안 뜨지 않게)
      hiddenByUpdate = Date.now() - fs.statSync(relaunchFlag()).mtimeMs < 10 * 60_000
      fs.rmSync(relaunchFlag(), { force: true })
    } catch {
      hiddenByUpdate = false // 표시가 없다
    }
  }
  return process.argv.includes('--hidden') || hiddenByUpdate
}
