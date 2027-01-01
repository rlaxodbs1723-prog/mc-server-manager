import { crossplayOn, repairGeyserConfig, setCrossplay, updateCrossplay } from './crossplay'
import { crashSlug, memBucket, mcBucket, modBucket, track, trackHealth } from './usage'
import { app, shell } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  automationWithDefaults,
  DEFAULT_AUTOMATION,
  PAPER_FIELDS,
  SOFTWARE_INFO,
  type ServerAutomation,
  type CreateServerOptions,
  type ModpackOrigin,
  type Progress,
  type ServerInfo,
  type ServerListItem,
  type SaveSettings,
  type ServerSettings,
  type Software
} from '../shared-types'
import { downloadFile, renameWhenFree } from './download'
import { ensureJava } from './java'
import { installLoader, launchTarget, needsVanillaJar } from './loaders'
import { readProperties, writeProperties } from './properties'
import { getVersionMeta, type VersionMeta } from './mojang'
import { dropBedrockRelay, prepareBedrockRelay, prepareVoiceTunnel, startInvite } from './invite'
import { autoBackupBeforeStart, backupRoot, createBackup, listBackups } from './backup'
import { assertFree } from './lock'
import { assertWorldFits, importWorld } from './worldimport'
import { BEDROCK_EXE, BEDROCK_PORT, bedrockProps, bedrockWorldDir, installBedrock, isBedrockFolder, latestBedrock, nethernetUdpPorts } from './bedrock'
import { importBedrockWorld } from './bedrockops'
import { installModpack } from './modpack'
import { checkImportFolder, copyServerFolder } from './importserver'
import { getServerIcon, setServerIconFrom } from './icon'
import { notify } from './notify'
import { analyzeCrash, analyzeJoinFailure, missingWorldMods } from './crash'
import { applyOffSuggestions, offSuggestions, suggestFromCrash } from './mods'
import { attachNeededBy } from './preflight'
import { applyTempPort, originalPort, restorePort, setOriginalPort, TEMP_PORT_FILE } from './tempport'
import { discordAutoFix } from './discord'
import { readYamlValue, writeYamlValue } from './yamlvalue'
import { appLog, emitEvent, forgetLastLog, getPlayers, getStartedAt, getState, serverPort, isEulaAccepted, onCrash, onJoinError, onMissingMods, onServerEvent, onWorldError, portFree, startServer } from './runner'

const INFO_FILE = 'server-manager.json' // 서버 폴더마다 앱이 쓰는 정보 파일
const CREATING_FILE = '.creating' // 만드는 중 표시. 다 만들면 지운다 (앱이 도중에 꺼지면 남는다)

export const serversRoot = (): string => path.join(app.getPath('userData'), 'servers')
const runtimeRoot = (): string => path.join(app.getPath('userData'), 'runtime')

// 아주 옛날 버전은 javaVersion 정보가 없다. 공식 런처도 이때 Java 8(jre-legacy)을 쓴다.
const javaComponentOf = (meta: VersionMeta): string => meta.javaVersion?.component ?? 'jre-legacy'

// 앱이 정하는 server.properties 기본값. 나중에 추가한 기본값도 기존 서버에 한 번씩 적용되도록 차례대로 쌓는다.
// (한 번 적용한 뒤에 사용자가 바꾼 값은 다시 건드리지 않는다)
const DEFAULTS_BY_VERSION: Record<string, string>[] = [
  // 1: 최신 바닐라는 화이트리스트가 켜진 채로 만들어져 플레이어가 못 들어온다
  { 'white-list': 'false', 'enforce-whitelist': 'false' },
  // 2: 앱(콘솔)에서 보낸 명령 결과가 OP의 게임 채팅에 뜨지 않게
  { 'broadcast-console-to-ops': 'false' },
  // 3: 스폰 보호는 끈다 (켜져 있으면 처음 온 사람이 스폰 근처에서 블록을 못 부숴서 서버가 고장난 줄 안다)
  { 'spawn-protection': '0' },
  // 4: 보이는 거리는 16 (바닐라 기본 10은 멀리 안 보여서 답답하다. 직접 바꿔 둔 값은 그대로 둔다)
  { 'view-distance': '16' },
  // 5: 명령 블록은 켜 둔다 (꺼져 있으면 "명령 블록이 안 돼요"로 헤매는 사람이 많다. 쓰려면 OP 권한이 있어야 해서 안전하다)
  { 'enable-command-block': 'true' }
]

export function applyDefaultsOnce(info: ServerInfo): void {
  const done = info.defaultsVersion ?? (info.defaultsApplied ? 1 : 0)
  if (done >= DEFAULTS_BY_VERSION.length) return
  const next: Record<string, string> = Object.assign({}, ...DEFAULTS_BY_VERSION.slice(done))
  try {
    const have = readProperties(info.folderPath)['view-distance']
    if (have && have !== '10') delete next['view-distance'] // 직접 정해 둔 값(10이 아닌 값)은 건드리지 않는다
  } catch {
    // server.properties가 아직 없으면 그냥 쓴다
  }
  writeProperties(info.folderPath, next)
  info.defaultsVersion = DEFAULTS_BY_VERSION.length
  fs.writeFileSync(path.join(info.folderPath, INFO_FILE), JSON.stringify(info, null, 2))
}

// Windows 폴더 이름에 못 쓰는 글자를 걸러 낸다.
function safeFolderName(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/[. ]+$/, '')
    .trim()
  if (!cleaned) throw new Error('서버 이름을 입력해 주세요.')
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned)) throw new Error('이 이름은 Windows에서 폴더 이름으로 쓸 수 없어요.')
  return cleaned.slice(0, 60)
}

// 서버 폴더 이름: 겹치면 "이름 (2)"처럼 번호를 붙인다
// (이름 바꾸기는 폴더를 그대로 두므로, 목록에 없는 이름인데 폴더는 있을 수 있다)
function freeFolder(name: string): string {
  const base = safeFolderName(name)
  for (let n = 1; ; n++) {
    const folder = path.join(serversRoot(), n === 1 ? base : `${base} (${n})`)
    if (!fs.existsSync(folder)) {
      forgetLastLog(folder) // 같은 이름으로 만들었다 지운 서버의 마지막 콘솔 로그가 새 서버에 보이지 않게
      return folder
    }
  }
}

// 컴퓨터 메모리가 8GB 이상이면 4GB, 아니면 윈도우가 쓸 자리를 남기려고 2GB로 시작한다.
function defaultMemoryMb(): number {
  return os.totalmem() >= 8 * 1024 ** 3 ? 4096 : 2048
}

// 서버 만들기 창의 메모리 슬라이더 범위. 윈도우가 쓸 2GB는 남겨 둔다 (설정 화면과 같은 기준)
export function memoryRange(): { minMb: number; maxMb: number; totalMb: number; defaultMb: number } {
  const totalMb = Math.floor(os.totalmem() / 1024 / 1024)
  const maxMb = Math.max(MIN_MEMORY_MB, totalMb - 2048)
  return { minMb: MIN_MEMORY_MB, maxMb, totalMb, defaultMb: Math.min(maxMb, defaultMemoryMb()) }
}

// ---------- 서버 포트 ----------
// 새 서버도 기본 포트(자바 25565, 배드락 19132)를 쓴다. 공유기에서 25565만 직접 열어 둔 사람이 서버를 더 만들어도 밖에서 들어올 수 있게.
// 같은 포트의 서버는 동시에 하나만 켜질 수 있어서, 켤 때 같은 포트로 이미 켜진 다른 서버가 있으면 이번에만 빈 포트로 켠다 (tempport.ts)

// 같은 포트로 이미 켜져 있는(켜지는 중·꺼지는 중 포함) 다른 서버의 이름
function runningOnSamePort(folderPath: string): { port: number; names: string[] } {
  const port = serverPort(folderPath)
  const names = listServers(true)
    .filter((s) => s.folderPath !== folderPath && s.state !== 'stopped' && serverPort(s.folderPath) === port)
    .map((s) => s.name)
  return { port, names }
}

// 이번에 쓸 빈 포트: 지금 포트 다음부터, 이 앱의 다른 서버가 쓰는 포트와 이 컴퓨터에서 이미 쓰이는 포트를 피한다
async function nextFreePort(folderPath: string, from: number, bedrock: boolean): Promise<number> {
  const taken = new Set(listServers(true).filter((s) => s.folderPath !== folderPath).map((s) => serverPort(s.folderPath)))
  for (let port = from + 1; port <= 65535; port++) {
    if (taken.has(port)) continue
    if ((await portFree(port)) && (!bedrock || (await portFree(port, true)))) return port
  }
  throw new Error(`${from}번 포트를 다른 서버가 쓰고 있는데, 대신 쓸 빈 포트를 찾지 못했어요.`)
}

// 배드락 전용 서버 만들기: 공식 서버를 받아 풀고, 설정(이름·인원·난이도 등)을 server.properties에 적는다
async function createBedrock(options: CreateServerOptions, report: (p: Progress) => void): Promise<ServerInfo> {
  const { name, properties, iconFrom } = options
  report({ message: '버전 정보를 확인하고 있어요', phase: 'meta' })
  const { version, url } = await latestBedrock()
  const port = BEDROCK_PORT // 다른 서버와 같아도 기본 포트를 쓴다 (같이 켜려고 할 때 켜기 전에 알려 준다)
  const folderPath = freeFolder(name)
  const oldBackups = backupRoot(folderPath)
  if (fs.existsSync(oldBackups)) await shell.trashItem(oldBackups).catch(() => undefined)
  fs.mkdirSync(folderPath, { recursive: true })
  fs.writeFileSync(path.join(folderPath, CREATING_FILE), new Date().toISOString())
  try {
    await installBedrock(folderPath, url, report)
  } catch (e) {
    try {
      fs.rmSync(folderPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch {
      // .creating 표시가 남아 있어서 다음 실행 때 지워진다
    }
    throw e
  }
  const info: ServerInfo = { name: name.trim(), software: 'bedrock', mcVersion: version, defaultsVersion: DEFAULTS_BY_VERSION.length, folderPath, createdAt: new Date().toISOString() }
  fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(info, null, 2))
  writeProperties(folderPath, bedrockProps(properties ?? {}, name.trim(), port))
  if (options.importWorldFrom) {
    report({ message: '월드를 가져오고 있어요' })
    try {
      await importBedrockWorld(folderPath, options.importWorldFrom)
    } catch (e) {
      try {
        fs.rmSync(folderPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
      } catch {
        // .creating 표시가 남아 있어서 다음 실행 때 지워진다
      }
      throw e
    }
  }
  if (iconFrom) {
    try {
      setServerIconFrom(folderPath, iconFrom)
    } catch {
      // 그림을 못 읽어도 서버는 만든다
    }
  }
  fs.rmSync(path.join(folderPath, CREATING_FILE), { force: true })
  report({ message: '완료' })
  return info
}

// 가져온 서버가 앱에서 켜지는 파일 모양인지 확인하고, 모자란 것만 채운다
async function prepareImportedLaunch(dir: string, software: Software, mcVersion: string, loaderVersion: string | undefined, report: (p: Progress) => void): Promise<void> {
  const jar = path.join(dir, 'server.jar')
  if (software === 'vanilla' || software === 'paper' || software === 'purpur') {
    if (fs.existsSync(jar)) return
    // 앱은 server.jar를 실행한다. 이름이 다른 서버 jar(paper-1.21-100.jar 등)를 server.jar로도 복사해 둔다
    const found = fs.readdirSync(dir).find((f) => /\.jar$/i.test(f) && /^(paper|purpur|spigot|craftbukkit|minecraft_server|server)/i.test(f) && !/installer|launch/i.test(f))
    if (!found) throw new Error('서버 jar 파일을 폴더에서 찾지 못했어요.')
    fs.copyFileSync(path.join(dir, found), jar)
    return
  }
  const meta = await getVersionMeta(mcVersion).catch(() => null)
  if (needsVanillaJar(software) && !fs.existsSync(jar)) {
    const dl = meta?.downloads.server
    if (!dl) throw new Error(`${mcVersion} 버전의 마인크래프트 서버 파일을 받을 수 없어요. 버전을 확인해 주세요.`)
    await downloadFile({
      url: dl.url,
      dest: jar,
      sha1: dl.sha1,
      onBytes: (done) => report({ message: '마인크래프트 서버 파일을 받고 있어요', done, total: dl.size, unit: 'bytes', phase: 'vanilla' })
    })
  }
  const ready =
    software === 'fabric'
      ? fs.existsSync(path.join(dir, 'fabric-server-launch.jar'))
      : software === 'quilt'
        ? fs.existsSync(path.join(dir, 'quilt-server-launch.jar'))
        : (() => {
            try {
              launchTarget(software, dir, mcVersion, loaderVersion)
              return true
            } catch {
              return false
            }
          })()
  if (ready) return
  if (!loaderVersion || !meta) throw new Error(`${SOFTWARE_INFO[software].label} 서버 실행 파일이 없어서 설치가 필요해요. 로더 버전을 골라 주세요.`)
  const java = await ensureJava(runtimeRoot(), javaComponentOf(meta), (message, done, total) => report({ message, done, total, unit: 'files', phase: 'java' }))
  await installLoader(software, mcVersion, loaderVersion, dir, java, (message, phase, done, total) => report({ message, phase, done, total, unit: done != null ? 'bytes' : undefined }))
}

// 기존 서버 폴더를 앱의 서버 폴더로 복사해 앱 서버로 만든다 (원본은 그대로 둔다)
async function importExisting(options: CreateServerOptions, report: (p: Progress) => void): Promise<ServerInfo> {
  const { name, software, mcVersion, loaderVersion, memoryMb } = options
  if (!SOFTWARE_INFO[software]) throw new Error('지원하지 않는 서버 종류예요.')
  if (!mcVersion) throw new Error('마인크래프트 버전을 골라 주세요.')
  const src = checkImportFolder(options.importFrom as string, serversRoot())
  const folderPath = freeFolder(name)
  const oldBackups = backupRoot(folderPath)
  if (fs.existsSync(oldBackups)) await shell.trashItem(oldBackups).catch(() => undefined)
  fs.mkdirSync(folderPath, { recursive: true })
  fs.writeFileSync(path.join(folderPath, CREATING_FILE), new Date().toISOString())
  try {
    report({ message: '서버 파일을 복사하고 있어요', phase: 'install' })
    await copyServerFolder(src, folderPath, (done, total) => report({ message: '서버 파일을 복사하고 있어요', done, total, unit: 'bytes', phase: 'install' }))
    await prepareImportedLaunch(folderPath, software, mcVersion, loaderVersion, report)
  } catch (e) {
    try {
      fs.rmSync(folderPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch {
      // .creating 표시가 남아 있어서 다음 실행 때 지워진다
    }
    throw e
  }
  const info: ServerInfo = {
    name: name.trim(),
    software,
    mcVersion,
    ...(software !== 'vanilla' && loaderVersion && { loaderVersion }),
    memoryMb: memoryMb ? Math.round(Math.min(memoryRange().maxMb, Math.max(MIN_MEMORY_MB, Number(memoryMb) || 0))) || defaultMemoryMb() : defaultMemoryMb(),
    defaultsVersion: DEFAULTS_BY_VERSION.length, // 가져온 서버의 설정은 앱 기본값으로 덮어쓰지 않는다
    automation: { autoSaveMin: DEFAULT_AUTOMATION.autoSaveMin }, // 앱에 새로 생긴 서버라 자동 저장 기본값(1분)을 적어 둔다
    folderPath,
    createdAt: new Date().toISOString()
  }
  fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(info, null, 2))
  // 원래 쓰던 포트를 그대로 둔다 (공유기에서 그 포트로 열어 뒀을 수 있다). 같은 포트의 다른 서버와 같이 켜려고 하면 켜기 전에 알려 준다
  fs.rmSync(path.join(folderPath, CREATING_FILE), { force: true })
  report({ message: '완료' })
  return info
}

export async function createServer(
  options: CreateServerOptions,
  report: (p: Progress) => void
): Promise<ServerInfo> {
  if (options.importFrom) return importExisting(options, report)
  if (options.software === 'bedrock') {
    if (process.platform !== 'win32') throw new Error('배드락 서버는 Windows에서만 만들 수 있어요.')
    return createBedrock(options, report)
  }
  const { name, software, mcVersion, loaderVersion, properties, importWorldFrom, modpackId, iconFrom, memoryMb } = options
  if (!SOFTWARE_INFO[software]) throw new Error('지원하지 않는 서버 종류예요.')
  if (software !== 'vanilla' && !loaderVersion) throw new Error(`${SOFTWARE_INFO[software].label} 버전을 골라 주세요.`)
  if (importWorldFrom) await assertWorldFits(importWorldFrom, mcVersion) // 폴더를 만들기 전에 막는다
  const folderPath = freeFolder(name)

  report({ message: '버전 정보를 확인하고 있어요', phase: 'meta' })
  const meta = await getVersionMeta(mcVersion)
  const dl = meta.downloads.server
  if (needsVanillaJar(software) && !dl) throw new Error(`${mcVersion} 버전은 공식 서버 파일이 없어요.`)

  const oldBackups = backupRoot(folderPath) // 예전에 같은 이름으로 만들었다 지운 서버의 백업
  if (fs.existsSync(oldBackups)) await shell.trashItem(oldBackups).catch(() => undefined)
  fs.mkdirSync(folderPath, { recursive: true })
  fs.writeFileSync(path.join(folderPath, CREATING_FILE), new Date().toISOString())
  let modpackOrigin: ModpackOrigin | undefined
  try {
    if (needsVanillaJar(software) && dl) {
      await downloadFile({
        url: dl.url,
        dest: path.join(folderPath, 'server.jar'),
        sha1: dl.sha1,
        onBytes: (done) => report({ message: '마인크래프트 서버 파일을 받고 있어요', done, total: dl.size, unit: 'bytes', phase: 'vanilla' })
      })
    }
    // 로더 설치 프로그램(Forge 등)도 Java가 있어야 돌아가므로 먼저 준비한다
    const java = await ensureJava(runtimeRoot(), javaComponentOf(meta), (message, done, total) =>
      report({ message, done, total, unit: 'files', phase: 'java' })
    )
    if (software !== 'vanilla') {
      await installLoader(software, mcVersion, loaderVersion!, folderPath, java, (message, phase, done, total) =>
        report({ message, phase, done, total, unit: done != null ? 'bytes' : undefined })
      )
    }
    if (modpackId) modpackOrigin = await installModpack(folderPath, modpackId, report)
  } catch (e) {
    // 반쯤 만든 폴더를 남기지 않는다. 방금 끈 설치 프로그램이 파일을 잡고 있을 수 있어서 몇 번 다시 시도하고, 그래도 안 되면 다음에 앱을 켤 때 정리된다
    try {
      fs.rmSync(folderPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch {
      // .creating 표시가 남아 있어서 다음 실행 때 지워진다
    }
    throw e
  }

  const info: ServerInfo = {
    name: name.trim(),
    software,
    mcVersion,
    ...(software !== 'vanilla' && { loaderVersion }),
    javaComponent: javaComponentOf(meta),
    memoryMb: memoryMb ? Math.round(Math.min(memoryRange().maxMb, Math.max(MIN_MEMORY_MB, Number(memoryMb) || 0))) || defaultMemoryMb() : defaultMemoryMb(),
    ...(modpackOrigin && { modpack: modpackOrigin }),
    automation: { autoSaveMin: DEFAULT_AUTOMATION.autoSaveMin }, // 새 서버는 자동 저장 1분 (값이 없는 예전 서버는 꺼진 것으로 본다)
    folderPath,
    createdAt: new Date().toISOString()
  }
  fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(info, null, 2))
  applyDefaultsOnce(info)
  // 초기 설정 창에서 고른 값 (앱 기본값보다 우선). 처음 켤 때 이 값으로 월드가 만들어진다
  const chosen: Record<string, string> = {}
  for (const [key, value] of Object.entries(properties ?? {})) {
    if (/^[a-z0-9.-]{1,64}$/.test(key)) chosen[key] = String(value).replace(/[\r\n]+/g, ' ').slice(0, 500)
  }
  // 포트는 기본(25565) 그대로 둔다. 다른 서버와 같아도 되고, 같은 포트의 서버가 이미 켜져 있으면 켜기 전에 알려 준다
  if (Object.keys(chosen).length) writeProperties(folderPath, chosen)
  if (importWorldFrom) {
    report({ message: '싱글플레이 월드를 복사하고 있어요' })
    await importWorld(folderPath, importWorldFrom, mcVersion)
  }
  if (iconFrom) {
    try {
      setServerIconFrom(folderPath, iconFrom)
    } catch {
      // 그림을 못 읽어도 서버는 만든다 (나중에 설정에서 바꿀 수 있다)
    }
  }
  if (options.crossplay && (software === 'paper' || software === 'purpur')) {
    // 못 받아도 서버는 만든다 (나중에 서버 설정 > 접속에서 켤 수 있다)
    await setCrossplay(folderPath, true, report).catch(() => undefined)
  }
  fs.rmSync(path.join(folderPath, CREATING_FILE), { force: true })
  report({ message: '완료' })
  return info
}

// 정보 파일의 일부만 바꾼다
export function patchServerInfo(folderPath: string, patch: Partial<ServerInfo>): void {
  const info = { ...readServerInfo(folderPath), ...patch }
  fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(info, null, 2))
}

export function readServerInfo(folderPath: string): ServerInfo {
  const info = JSON.parse(fs.readFileSync(path.join(folderPath, INFO_FILE), 'utf8')) as ServerInfo
  return { ...info, folderPath }
}

// 서버에 맞는 Java를 준비하고 java.exe 경로를 돌려준다.
// (2단계 때 만든 서버는 javaComponent가 없어서 버전 정보에서 찾아 적어 둔다)
async function javaFor(folderPath: string, report: (p: Progress) => void): Promise<{ info: ServerInfo; java: string }> {
  const info = readServerInfo(folderPath)
  if (!info.javaComponent) {
    info.javaComponent = javaComponentOf(await getVersionMeta(info.mcVersion))
    fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(info, null, 2))
  }
  const java = await ensureJava(runtimeRoot(), info.javaComponent, (message, done, total) =>
    report({ message, done, total, unit: 'files' })
  )
  return { info, java }
}

// 서버 버전 바꾸기: 같은 서버 종류 안에서 마인크래프트 버전과 로더(빌드) 버전을 바꾼다.
// 월드가 있으면 먼저 백업한다 (버전을 낮추면 월드가 망가질 수 있고, 올려도 되돌릴 수 없다).
// 새 파일을 다 받은 다음에 바꿔 끼워서, 중간에 실패하면 원래 버전이 그대로 남는다.
export async function changeVersion(folderPath: string, mcVersion: string, loaderVersion: string | undefined, report: (p: Progress) => void): Promise<ServerInfo> {
  if (getState(folderPath) !== 'stopped') throw new Error('서버를 끈 다음에 버전을 바꿀 수 있어요.')
  const info = readServerInfo(folderPath)
  const software = info.software
  if (software === 'bedrock') throw new Error('배드락 서버는 버전을 바꿀 수 없어요. 새 서버를 만들어 주세요.')
  if (software !== 'vanilla' && !loaderVersion) throw new Error(`${SOFTWARE_INFO[software].label} 버전을 골라 주세요.`)
  if (mcVersion === info.mcVersion && (software === 'vanilla' || loaderVersion === info.loaderVersion)) throw new Error('지금과 같은 버전이에요.')

  report({ message: '버전 정보를 확인하고 있어요' })
  const meta = await getVersionMeta(mcVersion)
  const dl = meta.downloads.server
  if (needsVanillaJar(software) && !dl) throw new Error(`${mcVersion} 버전은 공식 서버 파일이 없어요.`)

  const level = readProperties(folderPath)['level-name'] || 'world'
  if (fs.existsSync(path.join(folderPath, level, 'level.dat'))) {
    report({ message: '바꾸기 전에 월드를 백업하고 있어요' })
    await createBackup(folderPath, true, `${info.mcVersion} → ${mcVersion} 바꾸기 전`)
  }

  const java = await ensureJava(runtimeRoot(), javaComponentOf(meta), (message, done, total) => report({ message, done, total, unit: 'files' }))
  const newJar = path.join(folderPath, 'server.jar.new')
  try {
    if (needsVanillaJar(software) && dl && mcVersion !== info.mcVersion) {
      await downloadFile({
        url: dl.url,
        dest: newJar,
        sha1: dl.sha1,
        onBytes: (done) => report({ message: '마인크래프트 서버 파일을 받고 있어요', done, total: dl.size, unit: 'bytes' })
      })
    }
    if (software !== 'vanilla') {
      // Forge·NeoForge는 버전마다 libraries 안에 폴더가 따로 생긴다. 새로 설치한 뒤 예전 것을 지워야 새 버전으로 켜진다
      const libRoot = path.join(folderPath, 'libraries', software === 'forge' ? 'net/minecraftforge/forge' : 'net/neoforged/neoforge')
      const before = fs.existsSync(libRoot) ? fs.readdirSync(libRoot) : []
      const keep = software === 'forge' ? `${mcVersion}-${loaderVersion}` : loaderVersion!
      const forgeLike = software === 'forge' || software === 'neoforge'
      try {
        await installLoader(software, mcVersion, loaderVersion!, folderPath, java, (message, _phase, done, total) =>
          report({ message, done, total, unit: done != null ? 'bytes' : undefined })
        )
        if (forgeLike) launchTarget(software, folderPath, mcVersion, loaderVersion) // 새 버전으로 켤 수 있는지 (없으면 오류)
      } catch (e) {
        // 반쯤 설치된 새 버전 폴더는 지운다 (예전 버전은 그대로 남아 있다)
        if (forgeLike && !before.includes(keep)) fs.rmSync(path.join(libRoot, keep), { recursive: true, force: true })
        throw e
      }
      if (forgeLike) {
        for (const d of before) if (d !== keep) fs.rmSync(path.join(libRoot, d), { recursive: true, force: true })
        // 1.17 전 Forge는 폴더에 서버 jar가 생긴다. 예전 버전 jar는 지운다
        for (const f of fs.readdirSync(folderPath))
          if (/^(forge|minecraftforge).*\.jar$/i.test(f) && !/installer/i.test(f) && !f.includes(`${mcVersion}-${loaderVersion}`)) fs.rmSync(path.join(folderPath, f), { force: true })
      }
    }
    if (fs.existsSync(newJar)) await renameWhenFree(newJar, path.join(folderPath, 'server.jar'))
  } finally {
    fs.rmSync(newJar, { force: true })
  }

  const next: ServerInfo = { ...readServerInfo(folderPath), mcVersion, javaComponent: javaComponentOf(meta) }
  if (software !== 'vanilla') next.loaderVersion = loaderVersion
  fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(next, null, 2))
  report({ message: '완료' })
  return next
}

// 앱을 켤 때: 만드는 도중에 앱이 꺼져 "만드는 중" 표시가 남은 폴더를 지운다.
// (목록에는 안 보이는데 같은 이름으로 다시 만들 수 없게 막는 원인이었다)
// 폴더 하나를 못 지워도(다른 프로그램이 쓰는 중) 나머지는 계속 정리하고, 결과를 화면에 알릴 수 있게 남겨 둔다
let cleanupReport: { removed: string[]; failed: string[] } = { removed: [], failed: [] }
export const getCleanupReport = (): { removed: string[]; failed: string[] } => cleanupReport
export function cleanupUnfinished(): void {
  const report = { removed: [] as string[], failed: [] as string[] }
  cleanupReport = report
  const root = serversRoot()
  if (!fs.existsSync(root)) return
  for (const dir of fs.readdirSync(root)) {
    const folder = path.join(root, dir)
    // 임시 포트로 켜져 있다가 앱이나 컴퓨터가 갑자기 꺼진 서버는 원래 포트로 되돌린다 (앱을 켤 때는 아무 서버도 켜져 있지 않다)
    if (fs.existsSync(path.join(folder, TEMP_PORT_FILE))) restorePort(folder)
    if (!fs.existsSync(path.join(folder, CREATING_FILE))) continue
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      report.removed.push(dir)
    } catch {
      report.failed.push(dir)
    }
  }
}

// Aikar's flags (https://docs.papermc.io/paper/aikars-flags): 마인크래프트 서버에 맞춘 G1 GC 설정. 12GB가 넘으면 큰 메모리용 값을 쓴다
function aikarFlags(memMb: number): string[] {
  const big = memMb > 12 * 1024
  return [
    '-XX:+UseG1GC',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=200',
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:+DisableExplicitGC',
    '-XX:+AlwaysPreTouch',
    `-XX:G1NewSizePercent=${big ? 40 : 30}`,
    `-XX:G1MaxNewSizePercent=${big ? 50 : 40}`,
    `-XX:G1HeapRegionSize=${big ? 16 : 8}M`,
    `-XX:G1ReservePercent=${big ? 15 : 20}`,
    '-XX:G1HeapWastePercent=5',
    '-XX:G1MixedGCCountTarget=4',
    `-XX:InitiatingHeapOccupancyPercent=${big ? 20 : 15}`,
    '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32',
    '-XX:+PerfDisableSharedMem',
    '-XX:MaxTenuringThreshold=1',
    '-Dusing.aikars.flags=https://mcflags.emc.gs',
    '-Daikars.new.flags=true'
  ]
}

// 사용자가 더 넣은 자바 옵션을 나눈다 ("따옴표"로 묶은 것은 하나로). "-"로 시작하는 옵션만 받는다.
// 실행할 파일을 바꾸는 옵션(-jar, -cp, @파일)은 서버가 엉뚱한 것을 실행하게 되므로 막는다
export function parseJavaArgs(text: string): string[] {
  const out: string[] = []
  for (const m of String(text ?? '').matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2])
  for (const a of out) {
    if (!a.startsWith('-')) throw new Error(`자바 옵션은 "-"로 시작해야 해요: ${a}`)
    if (/^-(jar|cp|classpath|-class-path)$/i.test(a)) throw new Error(`이 옵션은 쓸 수 없어요: ${a}`)
    // 메모리는 슬라이더와 따로 정하면 어느 쪽이 적용되는지 헷갈린다
    if (/^-Xm[sx]/i.test(a) || /^-XX:(Max|Initial)HeapSize=/i.test(a)) throw new Error(`메모리(${a})는 위의 "서버가 쓸 메모리"로 정해 주세요.`)
  }
  return out
}

// 사용자 옵션이 메모리 정리 방식(GC)을 고르는지 (예: -XX:+UseZGC). 그러면 G1용인 자바 최적화 옵션과 같이 쓸 수 없다
export const picksGc = (args: string[]): boolean => args.some((a) => /^-XX:\+Use\w*GC$/i.test(a))

export async function startServerAt(folderPath: string, report: (p: Progress) => void): Promise<void> {
  if (!isEulaAccepted(folderPath)) throw new Error('EULA에 동의해야 서버를 켤 수 있어요.')
  assertFree(folderPath) // 버전 바꾸기 등을 하는 중에는 켜지 않는다
  // 배드락이 공유기·중계를 보는 동안 또 켜면, 나중 것이 실패하면서 먼저 연 중계를 닫아 버린다 (PC와 폰에서 같이 누른 경우)
  if (bedrockStarting.has(folderPath) || getState(folderPath) !== 'stopped') throw new Error('이미 실행 중이에요.')
  restorePort(folderPath) // 지난번 임시 포트가 남아 있으면 원래 포트로 되돌리고 시작한다
  // 같은 포트로 이미 켜진 다른 서버가 있으면 이번에만 빈 포트로 켠다 (끄면 원래 포트로 돌아간다)
  const same = runningOnSamePort(folderPath)
  if (same.names.length) {
    const temp = await nextFreePort(folderPath, same.port, readServerInfo(folderPath).software === 'bedrock')
    applyTempPort(folderPath, same.port, temp)
    appLog(folderPath, `[앱] ${same.names.join(', ')} 서버가 이미 ${same.port}번 포트를 쓰고 있어서, 이번에는 ${temp}번 포트로 켜요. 서버를 끄면 원래 포트(${same.port})로 돌아가요. 다른 집 친구는 바뀐 주소로 들어와야 해요.`)
  }
  try {
    await startOnPort(folderPath, report)
  } catch (e) {
    if (getState(folderPath) === 'stopped') restorePort(folderPath) // 켜지 못했으면 바로 되돌린다
    throw e
  }
}

async function startBedrock(folderPath: string): Promise<void> {
  // 이미 만든 서버도 켤 때 접속 방식을 맞춘다 (위 createBedrock의 transport 설명 참고)
  const props = readProperties(folderPath)
  // 접속자용 UDP 포트는 server-port와 같은 번호 하나. 공인 IP는 붙이지 않는다 (붙이면 같은 PC·같은 집에서 localhost로 들어갈 때도 그 공인 IP로 연결하려 해서 막힐 수 있다)
  // 공유기로 못 여는 서버는 중계를 먼저 열고 그 주소를 적는다 (서버가 접속자에게 알려 주는 주소라서 켜기 전에 적어야 한다)
  const port = Number(props['server-port']) || BEDROCK_PORT
  if (props['transport'] !== 'nethernet') writeProperties(folderPath, { transport: 'nethernet' })
  if (props['server-portv6'] !== (props['server-port'] ?? '19132')) writeProperties(folderPath, { 'server-portv6': props['server-port'] ?? '19132' }) // IPv6 포트도 같은 번호로 (localhost는 IPv6로 먼저 접속한다)
  if (readServerInfo(folderPath).automation?.startBackup !== false) await autoBackupBeforeStart(folderPath) // 설정에서 끌 수 있다
  const relay = await prepareBedrockRelay(folderPath, readServerInfo(folderPath).name, port)
  writeProperties(folderPath, { 'server-udp-ports': nethernetUdpPorts(port, relay?.ip, relay?.port) }, true)
  try {
    await startServer(folderPath, { java: path.join(folderPath, BEDROCK_EXE), args: [], bedrock: true })
  } catch (e) {
    dropBedrockRelay(folderPath)
    throw e
  }
  startInvite(folderPath, readServerInfo(folderPath).name)
}

const bedrockStarting = new Set<string>()
async function startOnPort(folderPath: string, report: (p: Progress) => void): Promise<void> {
  if (readServerInfo(folderPath).software === 'bedrock') {
    bedrockStarting.add(folderPath)
    try {
      await startBedrock(folderPath)
    } finally {
      bedrockStarting.delete(folderPath)
    }
    return
  }
  const { info, java } = await javaFor(folderPath, report) // 보통은 이미 받아 둬서 바로 끝난다
  if (info.automation?.startBackup !== false) await autoBackupBeforeStart(folderPath) // 켜기 전에 월드를 자동으로 백업해 둔다 (설정에서 끌 수 있다)
  applyDefaultsOnce(info) // 기본값이 생기기 전에 만든 서버도 한 번 맞춰 준다
  const mem = info.memoryMb ?? 2048
  // 최적화를 켜면 처음부터 메모리를 다 잡고(Xms=Xmx) Aikar's flags로 멈춤(렉)을 줄인다
  const userArgs = parseJavaArgs(info.javaArgs ?? '')
  // 자바 최적화(Aikar's flags)는 G1 전용이라, 사용자가 다른 GC를 고르면 같이 넣지 않는다 (둘 다 넣으면 자바가 켜지지 않는다)
  const aikar = info.optimizeFlags && !picksGc(userArgs)
  if (repairGeyserConfig(folderPath)) appLog(folderPath, '[앱] 배드락 접속(Geyser) 설정 파일이 깨져 있어서 고쳤어요. 이제 배드락으로 들어올 수 있어요.')
  await updateCrossplay(folderPath) // 같이 접속(Geyser)을 켜 둔 서버는 새 빌드가 있으면 바꾼다
  await prepareVoiceTunnel(folderPath) // 보이스챗 모드가 있고 터널을 쓰면, 음성용 터널을 먼저 만든다 (설정은 켤 때 읽힌다)
  const memArgs = info.optimizeFlags ? [`-Xms${mem}M`, `-Xmx${mem}M`, ...(aikar ? aikarFlags(mem) : [])] : [`-Xmx${mem}M`, `-Xms${Math.min(1024, mem)}M`]
  await startServer(folderPath, {
    java,
    args: [...memArgs, ...userArgs, ...launchTarget(info.software ?? 'vanilla', folderPath, info.mcVersion, info.loaderVersion), 'nogui']
  })
  startInvite(folderPath, info.name) // 공유기 포트 열기는 기다리지 않고 뒤에서 진행한다
}

// ---------- 목록 순서 ----------
const orderFile = (): string => path.join(app.getPath('userData'), 'server-order.json')
function readOrder(): string[] {
  try {
    const list = JSON.parse(fs.readFileSync(orderFile(), 'utf8'))
    return Array.isArray(list) ? list.map(String) : []
  } catch {
    return []
  }
}

export function setServerOrder(folderPaths: string[]): void {
  fs.writeFileSync(orderFile(), JSON.stringify(folderPaths.map((p) => path.basename(String(p)))))
}

// 마지막 백업 시각. 백업 폴더가 바뀌지 않았으면(백업을 만들거나 지우면 폴더 시각이 바뀐다) 전에 읽은 값을 쓴다.
// 백업이 수백 개여도 목록을 새로 읽을 때마다 전부 열어 보지 않는다
function lastBackupAtOf(folderPath: string): number | null {
  let stamp = -1
  try {
    stamp = fs.statSync(backupRoot(folderPath)).mtimeMs
  } catch {
    // 백업 폴더가 없다
  }
  const hit = lastBackupCache.get(folderPath)
  if (hit && hit.stamp === stamp) return hit.at
  const all = listBackups(folderPath)
  const at = all[0]?.createdAt ?? null
  // 만드는 중인 백업(정보 파일이 아직 없다)이 있으면 곧 달라지니 기억해 두지 않는다
  let dirs = 0
  try {
    dirs = fs.readdirSync(backupRoot(folderPath)).length
  } catch {
    // 없다
  }
  if (all.length >= dirs) lastBackupCache.set(folderPath, { stamp, at })
  return at
}

// 모드·플러그인 수 (모드를 못 쓰는 서버면 null)
function countMods(folderPath: string, software: Software): number | null {
  // 하이브리드(Arclight)는 모드 수를 센다 (목록 줄이 짧아서 하나만 보여 준다)
  const folder = ['fabric', 'quilt', 'forge', 'neoforge', 'arclight'].includes(software) ? 'mods' : ['paper', 'purpur'].includes(software) ? 'plugins' : null
  if (!folder) return null
  try {
    // 모드 탭 숫자와 같게: 꺼 둔 것도 세고, 앱이 알아서 까는 기본 모드(Fabric API 등)는 뺀다
    return fs.readdirSync(path.join(folderPath, folder)).filter((f) => /\.jar(\.disabled)?$/i.test(f) && !/^(fabric-api|qsl|quilted-fabric-api)[-_+]/i.test(f)).length
  } catch {
    return 0
  }
}

// 가볍게(light): 아이콘·모드 수·마지막 백업(폴더를 읽어야 해서 느리다)은 빼고 돌려준다.
// 앱 안에서 주기적으로 돌거나 포트·자동 시작만 볼 때 쓴다. 화면에 보이는 목록만 전부 채운다
const lastBackupCache = new Map<string, { stamp: number; at: number | null }>()
// 서버를 켤 때 설정 분포를 구간으로만 센다 (메모리·마크 버전·모드 수·모드팩 여부·포트가 기본인지·같이 접속). 앱을 켜 둔 동안 서버마다 한 번
const configSent = new Set<string>()
export function trackServerConfig(folderPath: string): void {
  if (configSent.has(folderPath)) return
  configSent.add(folderPath)
  try {
    const info = readServerInfo(folderPath)
    const bedrock = info.software === 'bedrock'
    if (!bedrock) track(`cfg-mem-${memBucket(info.memoryMb ?? 2048)}`)
    track(`cfg-mc-${bedrock ? 'bedrock' : mcBucket(info.mcVersion)}`)
    const mods = bedrock ? null : countMods(folderPath, info.software ?? 'vanilla')
    if (mods != null) track(`cfg-mods-${modBucket(mods)}`)
    track(`cfg-pack-${info.modpack ? 'pack' : 'plain'}`)
    if (!bedrock && crossplayOn(folderPath)) track('cfg-xplay-on')
  } catch {
    // 통계 때문에 서버 켜기가 막히면 안 된다
  }
}

export function listServers(light = false): ServerListItem[] {
  const root = serversRoot()
  if (!fs.existsSync(root)) return []
  const list: ServerListItem[] = []
  for (const dir of fs.readdirSync(root)) {
    const folderPath = path.join(root, dir)
    try {
      const info = readServerInfo(folderPath)
      list.push({
        ...info,
        state: getState(folderPath),
        eulaAccepted: isEulaAccepted(folderPath),
        icon: light ? null : getServerIcon(folderPath),
        startedAt: getStartedAt(folderPath),
        playerCount: getPlayers(folderPath).length,
        modCount: light ? null : countMods(folderPath, info.software ?? 'vanilla'),
        lastBackupAt: light ? null : lastBackupAtOf(folderPath)
      })
    } catch {
      // 정보 파일이 없거나 깨진 폴더는 건너뛴다
    }
  }
  // 사용자가 끌어서 정한 순서가 먼저, 순서에 없는 서버(새로 만든 것)는 맨 위에 최신순
  const order = readOrder()
  const rank = (s: ServerListItem): number => {
    const i = order.indexOf(path.basename(s.folderPath))
    return i === -1 ? -1 : i
  }
  return list.sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt))
}

// ---------- 설정 화면 ----------
const MIN_MEMORY_MB = 1024

export function getSettings(folderPath: string): ServerSettings {
  const info = readServerInfo(folderPath)
  const totalMb = Math.floor(os.totalmem() / 1024 / 1024)
  const properties = readProperties(folderPath)
  const original = originalPort(folderPath)
  if (original != null) properties['server-port'] = String(original) // 임시 포트로 켜져 있어도 설정 창에는 원래 포트를 보여 준다
  return {
    properties,
    memoryMb: info.memoryMb ?? 2048,
    autoRestart: info.autoRestart !== false,
    optimizeFlags: !!info.optimizeFlags,
    minMemoryMb: MIN_MEMORY_MB,
    maxMemoryMb: Math.max(MIN_MEMORY_MB, totalMb - 2048), // 윈도우가 쓸 2GB는 남겨 둔다
    totalMemoryMb: totalMb,
    worldExists: worldExists(folderPath),
    javaArgs: info.javaArgs ?? '',
    automation: automationWithDefaults(info.automation),
    otherAutoStart: listServers(true)
      .filter((s) => s.folderPath !== folderPath && s.automation?.autoStart)
      .map((s) => ({ name: s.name, port: serverPort(s.folderPath) })),
    paper: info.software === 'paper' || info.software === 'purpur' ? readPaper(folderPath) : null
  }
}

// ---------- Paper·Purpur 전용 설정 ----------
function readPaper(folderPath: string): Record<string, string> {
  const out: Record<string, string> = {}
  const cache = new Map<string, string | null>()
  for (const f of PAPER_FIELDS) {
    if (!cache.has(f.file)) {
      try {
        cache.set(f.file, fs.readFileSync(path.join(folderPath, f.file), 'utf8'))
      } catch {
        cache.set(f.file, null) // 아직 한 번도 안 켜서 파일이 없다
      }
    }
    const text = cache.get(f.file)
    const v = text == null ? null : readYamlValue(text, f.path)
    if (v != null) out[f.id] = v
  }
  return out
}

function savePaper(folderPath: string, changes: Record<string, string>): void {
  const byFile = new Map<string, string>()
  for (const [id, raw] of Object.entries(changes)) {
    const f = PAPER_FIELDS.find((x) => x.id === id)
    if (!f) throw new Error(`알 수 없는 설정이에요: ${id}`)
    let value: string
    if (f.type === 'bool') {
      if (raw !== 'true' && raw !== 'false') throw new Error(`${f.label}: 켜기·끄기만 고를 수 있어요.`)
      value = raw
    } else {
      const n = Number(raw)
      if (!Number.isFinite(n) || (f.min != null && n < f.min * (f.scale ?? 1)) || (f.max != null && n > f.max * (f.scale ?? 1))) throw new Error(`${f.label}: 범위를 벗어난 값이에요.`)
      value = String(n)
    }
    const file = path.join(folderPath, f.file)
    const text = byFile.get(f.file) ?? fs.readFileSync(file, 'utf8')
    const next = writeYamlValue(text, f.path, value)
    if (next == null) throw new Error(`${f.label}: 설정 파일에서 이 항목을 찾지 못했어요.`)
    byFile.set(f.file, next)
  }
  for (const [rel, text] of byFile) fs.writeFileSync(path.join(folderPath, rel), text)
}

export function saveSettings(folderPath: string, { properties, memoryMb, autoRestart, optimizeFlags, javaArgs, automation, paper }: SaveSettings): void {
  if (javaArgs != null) parseJavaArgs(javaArgs) // 잘못된 옵션이면 아무것도 저장하기 전에 알린다
  if (automation?.dailyRestart && !/^([01]\d|2[0-3]):[0-5]\d$/.test(automation.dailyRestart)) throw new Error('재시작 시각을 다시 골라 주세요.')
  if (paper && Object.keys(paper).length) savePaper(folderPath, paper)
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(properties ?? {})) {
    if (!/^[a-z0-9.-]{1,64}$/.test(key)) throw new Error(`잘못된 설정 이름이에요: ${key}`)
    clean[key] = String(value).replace(/[\r\n]+/g, ' ').slice(0, 500)
  }
  // 임시 포트로 켜져 있는 동안 서버 포트를 바꾸면, 지금 쓰는 포트는 그대로 두고 끌 때 그 포트로 바뀌게 한다
  if (clean['server-port'] && originalPort(folderPath) != null) {
    const p = Number(clean['server-port'])
    if (Number.isInteger(p) && p > 0 && p < 65536) setOriginalPort(folderPath, p)
    delete clean['server-port']
  }
  if (Object.keys(clean).length) writeProperties(folderPath, clean)

  if (memoryMb != null) {
    const { minMemoryMb, maxMemoryMb } = getSettings(folderPath)
    const info = readServerInfo(folderPath)
    info.memoryMb = Math.round(Math.min(maxMemoryMb, Math.max(minMemoryMb, Number(memoryMb) || 2048)))
    fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(info, null, 2))
  }
  if (autoRestart != null || optimizeFlags != null || javaArgs != null || automation) {
    const info = readServerInfo(folderPath)
    if (autoRestart != null) info.autoRestart = !!autoRestart
    if (optimizeFlags != null) info.optimizeFlags = !!optimizeFlags
    if (javaArgs != null) info.javaArgs = String(javaArgs).replace(/[\r\n]+/g, ' ').trim().slice(0, 1000)
    if (automation) info.automation = cleanAutomation({ ...automationWithDefaults(info.automation), ...automation })
    fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(info, null, 2))
  }
}

function cleanAutomation(a: ServerAutomation): ServerAutomation {
  return {
    autoStart: !!a.autoStart,
    dailyRestart: /^([01]\d|2[0-3]):[0-5]\d$/.test(a.dailyRestart) ? a.dailyRestart : '',
    emptyStopMin: Math.max(0, Math.min(24 * 60, Math.round(Number(a.emptyStopMin) || 0))),
    welcome: String(a.welcome ?? '').replace(/[\r\n]+/g, ' ').slice(0, 200),
    autoSaveMin: Math.max(0, Math.min(60, Math.round(Number(a.autoSaveMin) || 0))),
    startBackup: a.startBackup !== false // 예전 서버(값 없음)는 켜 둔 것으로 본다
  }
}

// ---------- 월드 새로 만들기 ----------
// 월드 폴더들(Paper/Purpur는 네더·엔드가 따로 있다)을 휴지통으로 보낸다. 다음에 켤 때 지금 설정으로 새 월드가 만들어진다.
function worldFolders(folderPath: string): string[] {
  if (isBedrockFolder(folderPath)) return fs.existsSync(bedrockWorldDir(folderPath)) ? [bedrockWorldDir(folderPath)] : []
  const name = readProperties(folderPath)['level-name'] || 'world'
  return [name, `${name}_nether`, `${name}_the_end`]
    .map((n) => path.join(folderPath, n))
    .filter((p) => p.startsWith(folderPath + path.sep) && fs.existsSync(p))
}

// level.dat가 있어야 월드가 있는 것이다 (리셋 뒤에는 데이터팩·애드온 연결만 든 빈 월드 폴더가 남는다)
export const worldExists = (folderPath: string): boolean => worldFolders(folderPath).some((p) => fs.existsSync(path.join(p, 'level.dat')))

export async function resetWorld(folderPath: string, keepPacks = true): Promise<void> {
  if (getState(folderPath) !== 'stopped') throw new Error('서버를 끈 다음에 월드를 새로 만들 수 있어요.')
  // 휴지통만 믿지 않고 먼저 백업해 둔다 (큰 폴더는 휴지통에 안 들어갈 수 있다)
  if (worldExists(folderPath)) await createBackup(folderPath, false, '월드 리셋 전')
  // 데이터팩(자바: world/datapacks)과 애드온 연결(배드락: 월드 안 world_behavior_packs.json 등)은 월드 폴더 안에 있어서 월드와 같이 지워진다.
  // 잠깐 빼 두었다가 새 월드 자리에 다시 넣는다 (다음에 켤 때 새 월드가 이것들을 넣은 채로 만들어진다. 지형 데이터팩도 처음부터 적용된다)
  const bedrock = isBedrockFolder(folderPath)
  const world = !keepPacks ? null : bedrock ? bedrockWorldDir(folderPath) : path.join(folderPath, readProperties(folderPath)['level-name'] || 'world')
  const keep = path.join(folderPath, '.reset-keep-packs')
  const packDirs = bedrock ? ['world_behavior_packs.json', 'world_resource_packs.json'] : ['datapacks', 'datapacks-disabled']
  fs.rmSync(keep, { recursive: true, force: true })
  if (world) {
    for (const sub of packDirs) {
      const from = path.join(world, sub)
      if (!fs.existsSync(from) || (fs.statSync(from).isDirectory() && !fs.readdirSync(from).length)) continue
      fs.mkdirSync(keep, { recursive: true })
      await fs.promises.cp(from, path.join(keep, sub), { recursive: true })
    }
  }
  for (const dir of worldFolders(folderPath)) await shell.trashItem(dir)
  if (world && fs.existsSync(keep)) {
    for (const sub of packDirs) {
      const saved = path.join(keep, sub)
      if (!fs.existsSync(saved)) continue
      fs.mkdirSync(world, { recursive: true })
      fs.renameSync(saved, path.join(world, sub))
    }
    fs.rmSync(keep, { recursive: true, force: true })
  }
}

const serverName = (folderPath: string): string => {
  try {
    return readServerInfo(folderPath).name
  } catch {
    return path.basename(folderPath)
  }
}

// 서버가 다 켜지면 알려 준다 (켜는 데 오래 걸리는 모드 서버용). 창을 보고 있으면 알리지 않는다
onServerEvent((e) => {
  // 임시 포트로 켰던 서버가 꺼지면(튕긴 것 포함) 원래 포트로 되돌린다
  if (e.type === 'status' && e.state === 'stopped') {
    const back = restorePort(e.folderPath)
    if (back != null) appLog(e.folderPath, `[앱] 서버 포트를 원래 포트(${back})로 되돌렸어요.`)
  }
  if (e.type === 'status' && e.state === 'running') {
    trackHealth('ok') // 서버가 다 켜졌다 (앱 버전별 켜기 성공률)
    const chain = chainOf(e.folderPath)
    autoFix.delete(e.folderPath)
    if (chain?.fixed.length) {
      appLog(e.folderPath, `[앱] 서버에 안 맞는 모드 ${chain.fixed.length}개를 끄고 다시 켜서, 서버가 켜졌어요: ${chain.fixed.join(', ')}`)
      notify(`${serverName(e.folderPath)} 서버가 켜졌어요`, `안 맞는 모드 ${chain.fixed.length}개(${chain.fixed.join(', ')})를 끄고 켰어요. 모드 탭에서 다시 켤 수 있어요.`)
    } else notify(`${serverName(e.folderPath)} 서버가 켜졌어요`, '이제 플레이어들이 들어올 수 있어요.')
  }
})

// ---------- 켜다가 멈추면 안 맞는 모드를 끄고 이어서 다시 켜기 ----------
// 포지는 처음 실패한 모드에서 멈춰서 한 번에 오류가 하나만 나온다. 사용자가 "끄기"를 한 번 누르면, 같은 종류의 문제가 또 나와도 알아서 끄고 다시 켠다 (최대 5번).
// 다른 모드가 필요로 하는 모드는 자동으로 끄지 않는다 (평소처럼 창으로 물어본다)
const AUTOFIX_MAX = 5
const AUTOFIX_TTL_MS = 30 * 60_000
const autoFix = new Map<string, { left: number; fixed: string[]; at: number }>()
const chainOf = (folderPath: string): { left: number; fixed: string[]; at: number } | undefined => {
  const c = autoFix.get(folderPath)
  if (c && Date.now() - c.at > AUTOFIX_TTL_MS) {
    autoFix.delete(folderPath)
    return undefined
  }
  return c
}

export async function startWithAutoFix(folderPath: string, report: (p: Progress) => void = () => undefined): Promise<void> {
  autoFix.set(folderPath, { left: AUTOFIX_MAX, fixed: [], at: Date.now() })
  appLog(folderPath, `[앱] 서버에 안 맞는 모드를 끄고 켜 봐요. 같은 문제가 또 나오면 알아서 이어서 고쳐요. (최대 ${AUTOFIX_MAX}번)`)
  await startServerAt(folderPath, report)
}

// 켜다가 튕겼을 때 한 번 고치고 다시 켠다. 고쳤으면 true (튕김 알림은 건너뛴다)
async function autoFixRound(folderPath: string, chain: { left: number; fixed: string[]; at: number }): Promise<boolean> {
  if (chain.left <= 0) return false
  const list = (await attachNeededBy(folderPath, offSuggestions(folderPath))).filter((x) => x.reason === 'startFail' && !x.neededBy?.length)
  if (!list.length) return false
  await applyOffSuggestions(folderPath, list.map((x) => x.fileName))
  chain.left--
  chain.fixed.push(...list.map((x) => x.title))
  discordAutoFix(folderPath, list.map((x) => x.title))
  appLog(folderPath, `[앱] 서버에서 안 맞는 모드를 껐어요: ${list.map((x) => x.title).join(', ')} → 다시 켜 봐요 (${AUTOFIX_MAX - chain.left}/${AUTOFIX_MAX})`)
  const timer = setTimeout(() => {
    pendingRestarts.delete(timer)
    if (getState(folderPath) !== 'stopped') return
    startServerAt(folderPath, () => undefined).catch((e) => {
      autoFix.delete(folderPath)
      appLog(folderPath, `다시 켜지 못했어요: ${e instanceof Error ? e.message : e}`)
    })
  }, 3000)
  pendingRestarts.add(timer)
  return true
}

// ---------- 튕기면 자동으로 다시 켜기 ----------
// 다 켜진 뒤에 튕겼을 때만 5초 뒤 다시 켠다. 10분 안에 3번 넘게 튕기면 계속 튕기는 것이라 멈춘다.
const RESTART_DELAY_MS = 5000
const RESTART_WINDOW_MS = 10 * 60_000
const RESTART_MAX = 3
const recentCrashes = new Map<string, number[]>()
const pendingRestarts = new Set<ReturnType<typeof setTimeout>>()
// 앱을 끌 때 기다리던 재시작을 모두 취소한다
export function cancelAutoRestarts(): void {
  pendingRestarts.forEach(clearTimeout)
  pendingRestarts.clear()
}

// 서버는 켜져 있는데 모드 오류로 플레이어가 못 들어오는 경우: 콘솔에 원인 모드를 적어 주고 알린다
onJoinError((folderPath, log) => {
  const f = analyzeJoinFailure(folderPath, log)
  if (!f) return
  appLog(folderPath, `[앱] 접속 실패 원인: ${f.title}`)
  f.cause.split('\n').forEach((l) => appLog(folderPath, `[앱]   ${l}`))
  appLog(folderPath, `[앱]   해결: ${f.fix ?? '모드 탭에서 위 모드를 끄고 서버를 다시 켜 보세요. 모드 업데이트 확인도 해 보세요.'}`)
  notify(`${serverName(folderPath)}: 플레이어가 들어오지 못했어요`, f.suspects.length ? `${f.suspects.map((s) => s.title).join(', ')} 모드가 오류를 내요.` : f.title)
})

// 켜진 채로 월드 파일을 못 읽는 오류 (땅이 안 불러와져 끝없이 떨어지는 등): 콘솔과 알림으로 백업 되돌리기를 안내한다
onWorldError((folderPath) => {
  appLog(folderPath, '[앱] 월드 파일이 손상됐을 수 있어요. 일부 땅을 불러오지 못하고 있어요.')
  appLog(folderPath, '[앱]   해결: 서버를 끄고 백업 탭에서 최근 백업으로 되돌려 주세요. (켤 때마다 자동으로 백업해 둬요)')
  notify(`${serverName(folderPath)}: 월드 파일이 손상됐을 수 있어요`, '땅이 안 불러와지거나 끝없이 떨어지면 서버를 끄고 백업 탭에서 최근 백업으로 되돌려 주세요.')
})

// 월드에 쓰던 모드가 없어져서 포지가 답을 기다리는 경우: 멈춘 게 아니라는 것과 고르는 방법을 알려 준다.
// 대신 답하지 않는다 (계속하면 그 모드의 블록·아이템이 월드에서 지워진다)
onMissingMods((folderPath, log) => {
  const { ids, off } = missingWorldMods(folderPath, log)
  appLog(folderPath, `[앱] 서버가 느린 게 아니라 답을 기다리고 있어요. 이 월드에서 쓰던 모드가 지금 없어요: ${ids.join(', ') || '?'}`)
  if (off.length) appLog(folderPath, `[앱]   모드 탭에 꺼져 있는 모드: ${off.join(', ')}`)
  appLog(folderPath, '[앱]   모드를 계속 쓰려면: 서버를 끄고, 모드 탭에서 그 모드를 다시 넣거나 켠 다음 서버를 켜 주세요. (추천)')
  appLog(folderPath, '[앱]   모드 없이 하려면: 콘솔에 fml confirm 을 입력해 주세요. 그 모드의 블록과 아이템이 월드에서 지워지니 백업부터 확인해 주세요.')
  notify(`${serverName(folderPath)} 서버가 답을 기다려요`, '월드에서 쓰던 모드가 없어요. 콘솔에서 방법을 확인해 주세요.')
})

const softwareOf = (folderPath: string): string => {
  try {
    return readServerInfo(folderPath).software ?? 'vanilla'
  } catch {
    return 'unknown'
  }
}
onCrash(async (folderPath, { log, startedAt, wasRunning, code }) => {
  // 게임 화면용 모드 때문에 켜다가 멈췄으면 끌지 물어볼 목록에 넣는다 (창은 튕김 알림 뒤에 화면에서 띄운다)
  await suggestFromCrash(folderPath, log).catch(() => 0)
  // "끄기"를 눌러 이어서 고치는 중이면, 켜다가 튕긴 이번 문제도 알아서 고치고 다시 켠다
  const chain = chainOf(folderPath)
  if (chain) {
    if (!wasRunning && (await autoFixRound(folderPath, chain).catch(() => false))) return
    autoFix.delete(folderPath) // 더 고칠 것이 없거나 한도까지 갔다: 평소처럼 알린다
  }
  const analysis = analyzeCrash(folderPath, log, startedAt, wasRunning, code)
  const reason = analysis.title
  trackHealth(wasRunning ? 'crash' : 'fail') // 켜다가 꺼짐 / 켜진 뒤 튕김 (앱 버전별)
  track(`err-${crashSlug(analysis.title)}`) // 어떤 원인이 많은지 (원인 종류만, 내용은 보내지 않는다)
  // 원인을 모르는 것과 멈춤은 단서를 하나 더 보낸다: 서버 종류·켜는 중인지·정해 둔 오류 이름 (모드 이름·로그는 보내지 않는다)
  if (analysis.clue) track(`errx-${analysis.unknown ? 'other' : 'hang'}-${analysis.clue}-${softwareOf(folderPath)}-${wasRunning ? 'run' : 'boot'}`)
  notify(`${serverName(folderPath)} 서버가 튕겼어요`, reason + (wasRunning ? '' : ' (켜지는 중에 꺼졌어요)'))
  const lines = [`[앱] 튕긴 원인: ${analysis.title}`, ...analysis.cause.split('\n').map((l) => `[앱]   ${l}`)]
  if (analysis.suspects.length) lines.push(`[앱]   의심 모드: ${analysis.suspects.map((s) => s.title).join(', ')}`)
  lines.forEach((line) => appLog(folderPath, line))
  let enabled = true
  try {
    enabled = readServerInfo(folderPath).autoRestart !== false
  } catch {
    enabled = false // 서버가 지워졌다
  }
  const now = Date.now()
  const times = (recentCrashes.get(folderPath) ?? []).filter((t) => now - t < RESTART_WINDOW_MS)
  times.push(now)
  recentCrashes.set(folderPath, times)
  const restarting = enabled && wasRunning && times.length <= RESTART_MAX
  const tooMany = enabled && wasRunning && !restarting
  emitEvent({
    type: 'crashed',
    folderPath,
    reason: tooMany ? `${reason} (10분 안에 여러 번 튕겨서 자동으로 다시 켜지 않았어요)` : reason,
    restarting,
    analysis
  })
  if (!restarting) return
  appLog(folderPath, `${RESTART_DELAY_MS / 1000}초 뒤에 서버를 다시 켜요…`)
  const timer = setTimeout(() => {
    pendingRestarts.delete(timer)
    if (getState(folderPath) !== 'stopped') return // 그사이 사용자가 직접 켰다
    startServerAt(folderPath, () => undefined).catch((e) => {
      if (getState(folderPath) !== 'stopped') return // 켜기 전 백업을 하는 사이에 사용자가 직접 켰다: 켜졌으니 실패가 아니다
      appLog(folderPath, `다시 켜지 못했어요: ${e instanceof Error ? e.message : e}`)
    })
  }, RESTART_DELAY_MS)
  pendingRestarts.add(timer)
})

// ---------- 삭제 ----------
// 휴지통으로 보낸다 (되살릴 수 있게). 백업도 같이 (안 그러면 같은 이름으로 새로 만든 서버에 예전 백업이 보인다)
export async function deleteServer(folderPath: string): Promise<void> {
  if (getState(folderPath) !== 'stopped') throw new Error('서버를 끈 다음에 삭제할 수 있어요.')
  await shell.trashItem(folderPath)
  forgetLastLog(folderPath)
  const backups = backupRoot(folderPath)
  if (fs.existsSync(backups)) await shell.trashItem(backups).catch(() => undefined)
}

// ---------- 이름 바꾸기 · 복제 ----------
// 이름만 바꾸고 폴더는 그대로 둔다 (백업·실행 중인 서버가 폴더 경로로 묶여 있다)
export function renameServer(folderPath: string, name: string): void {
  const clean = String(name).replace(/[\r\n]+/g, ' ').trim().slice(0, 60)
  if (!clean) throw new Error('서버 이름을 입력해 주세요.')
  const info = readServerInfo(folderPath)
  info.name = clean
  fs.writeFileSync(path.join(folderPath, INFO_FILE), JSON.stringify(info, null, 2))
}

// '.server-manager-discord.json'은 디스코드 웹후크 주소(비밀 값)라서 복제본에 넣지 않는다 (복제본이 같은 채널에 알림을 보내지 않게)
const SKIP_ON_COPY = new Set(['logs', 'crash-reports', CREATING_FILE, 'session.lock', '.server-manager-running', '.server-manager-discord.json', TEMP_PORT_FILE])

export async function duplicateServer(folderPath: string, name: string): Promise<ServerInfo> {
  if (getState(folderPath) !== 'stopped') throw new Error('서버를 끈 다음에 복제할 수 있어요.')
  const target = freeFolder(name)
  const oldBackups = backupRoot(target)
  if (fs.existsSync(oldBackups)) await shell.trashItem(oldBackups).catch(() => undefined)
  fs.mkdirSync(target)
  fs.writeFileSync(path.join(target, CREATING_FILE), '') // 복사하다 앱이 꺼지면 다음에 정리된다
  try {
    await fs.promises.cp(folderPath, target, {
      recursive: true,
      // 맨 위의 로그 폴더 등과, 월드 안의 session.lock(켜진 서버 표시)은 복사하지 않는다
      filter: (src) => !(path.dirname(src) === folderPath && SKIP_ON_COPY.has(path.basename(src))) && path.basename(src) !== 'session.lock'
    })
    const info = readServerInfo(target)
    info.name = String(name).trim().slice(0, 60)
    info.createdAt = new Date().toISOString()
    delete info.domainPending
    delete info.relayKey // 중계 열쇠도 원본 서버의 것이다 (복제본이 같은 포트를 같이 쓰지 않게)
    delete info.share // 공유 방도 원본 서버의 것이다 (같은 방에 방장이 둘이면 서로 끊는다)
    delete info.domain // 이름 주소는 원본 서버의 것이다 (복제본이 같은 주인 열쇠를 갖지 않게)
    fs.writeFileSync(path.join(target, INFO_FILE), JSON.stringify(info, null, 2))
    fs.rmSync(path.join(target, CREATING_FILE), { force: true })
    return { ...info, folderPath: target }
  } catch (e) {
    fs.rmSync(target, { recursive: true, force: true })
    throw e
  }
}
