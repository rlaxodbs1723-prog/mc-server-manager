// 자바+배드락 같이 접속: Paper·Purpur 서버에 Geyser(번역기)·Floodgate(배드락 로그인)·ViaVersion(버전 차이)을 넣어 준다.
// 폰·콘솔 친구는 같은 서버 주소에 배드락 포트(UDP)로 들어온다.
import fs from 'fs'
import path from 'path'
import type { CrossplayInfo, Progress } from '../shared-types'
import { downloadFile, fetchJson, renameWhenFree } from './download'
import { listServers, readServerInfo } from './servers'
import { readYamlValue } from './yamlvalue'

export const GEYSER_PORT = 19132
const FILES = {
  geyser: 'Geyser-Spigot.jar',
  floodgate: 'floodgate-spigot.jar',
  via: 'ViaVersion.jar'
}
const GEYSER_URL = 'https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest/downloads/spigot'
const FLOODGATE_URL = 'https://download.geysermc.org/v2/projects/floodgate/versions/latest/builds/latest/downloads/spigot'

const pluginsDir = (folderPath: string): string => path.join(folderPath, 'plugins')
const configFile = (folderPath: string): string => path.join(pluginsDir(folderPath), 'Geyser-Spigot', 'config.yml')

// 중계로 열 때 배드락 친구에게 알릴 주소(NetherNet은 접속자에게 "이 주소로 데이터를 보내라"고 알려 준다). null이면 우리가 넣었던 중계 주소만 지운다 (사용자가 직접 넣은 값은 둔다)
// Geyser는 켤 때 이 설정을 읽어서, 서버를 켜기 전에 불러야 한다
export function setGeyserAdvertise(folderPath: string, address: string | null, relayHost = 'relay.cubepanel.kr'): void {
  try {
    const f = configFile(folderPath)
    const text = fs.readFileSync(f, 'utf8')
    // Geyser가 다시 저장하면 목록을 여러 줄(- 주소)로 쓴다. 그 줄들까지 한 덩어리로 바꿔야 설정이 안 깨진다
    const re = /^(\s*advertise-addresses:)([^\r\n]*)((?:\r?\n[ \t]*-[^\r\n]*)*)/m
    const cur = re.exec(text)
    if (!cur) {
      // 앱이 처음 만든 짧은 설정에는 이 줄이 없다. bedrock: 아래에 넣는다 (Geyser가 켜질 때 나머지 기본값을 채운다)
      if (!address || /^\s+signaling:/m.test(text) || !/^bedrock:[ \t]*$/m.test(text)) return
      fs.writeFileSync(f, text.replace(/^bedrock:[ \t]*\r?\n/m, (m) => `${m}  signaling:\n    advertise-addresses: ['${address}']\n`))
      return
    }
    const value = (cur[2] + cur[3]).trim()
    const ours = value.includes(relayHost)
    const next = address ? `['${address}']` : ours ? '[]' : value
    if (next === value) return
    fs.writeFileSync(f, text.replace(re, (_m, key: string) => `${key} ${next}`))
  } catch {
    // Geyser 설정이 아직 없다 (처음 켤 때 만들어진다)
  }
}

// 1.4.2가 깨뜨린 설정 고치기: "advertise-addresses: ['주소']" 바로 아래에 "- 주소" 줄이 남아 있으면 YAML이 깨져서
// Geyser가 안 켜진다 (배드락으로 못 들어옴). 남은 "- " 줄만 지운다. 고쳤으면 true
export function repairGeyserConfig(folderPath: string): boolean {
  try {
    const f = configFile(folderPath)
    const text = fs.readFileSync(f, 'utf8')
    const fixed = text.replace(/^([ \t]*advertise-addresses:[ \t]*\[[^\r\n]*\][ \t]*)(?:\r?\n[ \t]*-[^\r\n]*)+/gm, '$1')
    if (fixed === text) return false
    fs.writeFileSync(f, fixed)
    return true
  } catch {
    return false
  }
}

// Geyser·Floodgate가 아직 맞지 않는 새 버전에서는 쓸 수 없다 (시험 결과: 1.14~26.3은 되고 1.12.2·26.4는 안 켜짐)
export function crossplayVersionOk(v: string): boolean {
  const m = /^26\.(\d+)/.exec(v)
  if (m) return Number(m[1]) <= 3
  const o = /^1\.(\d+)/.exec(v)
  return !!o && Number(o[1]) >= 14 // Geyser는 1.13.2 이상 서버만 켜진다 (1.12.2는 시험해서 안 켜짐)
}

export function crossplaySupported(folderPath: string): boolean {
  const info = readServerInfo(folderPath)
  return (info.software === 'paper' || info.software === 'purpur') && crossplayVersionOk(info.mcVersion)
}

// 직접 받아 넣은 Geyser는 이름이 다를 수 있다 (Geyser-Spigot-2.5.jar, Geyser (1).jar 등). Geyser로 시작하는 jar면 켜진 것으로 본다
export function geyserJar(folderPath: string): string | null {
  try {
    if (fs.existsSync(path.join(pluginsDir(folderPath), FILES.geyser))) return FILES.geyser
    return fs.readdirSync(pluginsDir(folderPath)).find((f) => /^geyser.*\.jar$/i.test(f)) ?? null
  } catch {
    return null
  }
}
export const crossplayOn = (folderPath: string): boolean => geyserJar(folderPath) !== null

// 배드락 접속자가 쓰는 UDP 포트 (Geyser 설정에서 읽는다)
export function crossplayPort(folderPath: string): number {
  try {
    const p = Number(readYamlValue(fs.readFileSync(configFile(folderPath), 'utf8'), ['bedrock', 'port']))
    if (p > 0 && p < 65536) return p
  } catch {
    // 아직 설정이 없으면 기본 포트
  }
  return GEYSER_PORT
}

// 다른 서버가 이미 쓰는 배드락 포트(Geyser 설정)와 겹치면 다음 번호를 쓴다
function freeGeyserPort(folderPath: string): number {
  const used = new Set<number>()
  for (const s of listServers(true)) if (s.folderPath !== folderPath && crossplayOn(s.folderPath)) used.add(crossplayPort(s.folderPath))
  let p = GEYSER_PORT
  while (used.has(p)) p++
  return p
}

export function crossplayInfo(folderPath: string): CrossplayInfo {
  return {
    supported: crossplaySupported(folderPath),
    on: crossplayOn(folderPath),
    port: crossplayPort(folderPath)
  }
}

async function viaVersionUrl(): Promise<string> {
  const list = await fetchJson<{ files: { url: string; primary?: boolean }[] }[]>(
    'https://api.modrinth.com/v2/project/viaversion/version?loaders=%5B%22paper%22%5D'
  )
  const file = list[0]?.files.find((f) => f.primary) ?? list[0]?.files[0]
  if (!file) throw new Error('ViaVersion을 찾지 못했어요.')
  return file.url
}

export async function setCrossplay(folderPath: string, on: boolean, report: (p: Progress) => void): Promise<void> {
  const dir = pluginsDir(folderPath)
  if (!on) {
    const own = geyserJar(folderPath) // 이름이 다른 Geyser도 끈다 (안 그러면 스위치가 다시 켜진 것으로 보인다)
    for (const f of [...Object.values(FILES), BUILD_FILE, ...(own ? [own] : [])]) fs.rmSync(path.join(dir, f), { force: true })
    return
  }
  if (!crossplaySupported(folderPath)) throw new Error('이 서버 버전에서는 아직 쓸 수 없어요. (Paper·Purpur 1.14~26.3 버전만 돼요)')
  fs.mkdirSync(dir, { recursive: true })
  const items: [string, () => Promise<string>, string][] = [
    ['Geyser', async () => GEYSER_URL, FILES.geyser],
    ['Floodgate', async () => FLOODGATE_URL, FILES.floodgate],
    ['ViaVersion', viaVersionUrl, FILES.via]
  ]
  try {
    for (const [i, [name, url, file]] of items.entries()) {
      const dest = path.join(dir, file)
      if (fs.existsSync(dest)) continue
      report({
        message: `${name} 받는 중`,
        done: i,
        total: items.length,
        unit: 'files'
      })
      await downloadFile({
        url: await url(),
        dest,
        onBytes: (done, total) => report({ message: `${name} 받는 중`, done, total, unit: 'bytes' })
      })
    }
    // 방금 받은 빌드 번호를 적어 둔다 (서버를 처음 켤 때 또 받지 않게)
    const latest = await fetchJson<{ build: number }>('https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest').catch(() => null)
    if (latest?.build) fs.writeFileSync(path.join(dir, BUILD_FILE), String(latest.build))
  } catch (e) {
    for (const f of Object.values(FILES)) fs.rmSync(path.join(dir, f), { force: true })
    throw e
  }
  // 배드락 접속은 NetherNet 방식(같은 번호의 TCP+UDP)이다. 이미 설정이 있으면 건드리지 않는다
  const cfg = configFile(folderPath)
  if (!fs.existsSync(cfg)) {
    fs.mkdirSync(path.dirname(cfg), { recursive: true })
    fs.writeFileSync(cfg, `bedrock:\n  port: ${freeGeyserPort(folderPath)}\njava:\n  auth-type: floodgate\n`)
  }
}

// 배드락은 늘 최신 버전이라 Geyser도 따라가야 한다. 서버를 켤 때 새 빌드가 있으면 바꿔 둔다 (못 받으면 있는 것으로 켠다)
const BUILD_FILE = '.cubepanel-geyser-build'
export async function updateCrossplay(folderPath: string): Promise<void> {
  try {
    // 직접 넣은(이름이 다른) Geyser는 사용자가 관리한다. 새로 받으면 Geyser가 두 개가 되어 서버가 안 켜진다
    if (geyserJar(folderPath) !== FILES.geyser) return
    const dir = pluginsDir(folderPath)
    const marker = path.join(dir, BUILD_FILE)
    const latest = await Promise.race([
      fetchJson<{ build: number }>('https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest'),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000))
    ])
    if (!latest?.build) return
    const had = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : ''
    if (had === String(latest.build)) return
    const items: [string, string][] = [
      [GEYSER_URL, FILES.geyser],
      [FLOODGATE_URL, FILES.floodgate],
      [await viaVersionUrl(), FILES.via]
    ]
    for (const [url, file] of items) {
      const dest = path.join(dir, file)
      const tmp = dest + '.new'
      fs.rmSync(tmp, { force: true })
      try {
        await downloadFile({ url, dest: tmp })
        await renameWhenFree(tmp, dest)
      } finally {
        fs.rmSync(tmp, { force: true })
      }
    }
    fs.writeFileSync(marker, String(latest.build))
  } catch {
    // 받지 못해도 지금 있는 것으로 켠다
  }
}
