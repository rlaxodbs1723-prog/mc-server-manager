// 자바+배드락 같이 접속: Paper·Purpur 서버에 Geyser(번역기)·Floodgate(배드락 로그인)·ViaVersion(버전 차이)을 넣어 준다.
// 폰·콘솔 친구는 같은 서버 주소에 배드락 포트(UDP)로 들어온다.
import fs from 'fs'
import path from 'path'
import type { CrossplayInfo, Progress } from '../shared-types'
import { downloadFile, fetchJson } from './download'
import { readServerInfo } from './servers'
import { readYamlValue } from './yamlvalue'

export const GEYSER_PORT = 19132
const FILES = { geyser: 'Geyser-Spigot.jar', floodgate: 'floodgate-spigot.jar', via: 'ViaVersion.jar' }
const GEYSER_URL = 'https://download.geysermc.org/v2/projects/geyser/versions/latest/builds/latest/downloads/spigot'
const FLOODGATE_URL = 'https://download.geysermc.org/v2/projects/floodgate/versions/latest/builds/latest/downloads/spigot'

const pluginsDir = (folderPath: string): string => path.join(folderPath, 'plugins')
const configFile = (folderPath: string): string => path.join(pluginsDir(folderPath), 'Geyser-Spigot', 'config.yml')

// Geyser·Floodgate가 아직 맞지 않는 새 버전에서는 쓸 수 없다 (시험 결과: 1.x와 26.3까지 되고 26.4는 안 켜짐)
export function crossplayVersionOk(v: string): boolean {
  const m = /^26\.(\d+)/.exec(v)
  return m ? Number(m[1]) <= 3 : /^1\./.test(v)
}

export function crossplaySupported(folderPath: string): boolean {
  const info = readServerInfo(folderPath)
  return (info.software === 'paper' || info.software === 'purpur') && crossplayVersionOk(info.mcVersion)
}

export const crossplayOn = (folderPath: string): boolean => fs.existsSync(path.join(pluginsDir(folderPath), FILES.geyser))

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

export function crossplayInfo(folderPath: string): CrossplayInfo {
  return { supported: crossplaySupported(folderPath), on: crossplayOn(folderPath), port: crossplayPort(folderPath) }
}

async function viaVersionUrl(): Promise<string> {
  const list = await fetchJson<{ files: { url: string; primary?: boolean }[] }[]>('https://api.modrinth.com/v2/project/viaversion/version?loaders=%5B%22paper%22%5D')
  const file = list[0]?.files.find((f) => f.primary) ?? list[0]?.files[0]
  if (!file) throw new Error('ViaVersion을 찾지 못했어요.')
  return file.url
}

export async function setCrossplay(folderPath: string, on: boolean, report: (p: Progress) => void): Promise<void> {
  const dir = pluginsDir(folderPath)
  if (!on) {
    for (const f of Object.values(FILES)) fs.rmSync(path.join(dir, f), { force: true })
    return
  }
  if (!crossplaySupported(folderPath)) throw new Error('이 서버 버전에서는 아직 쓸 수 없어요. (Paper·Purpur 1.x~26.3 버전만 돼요)')
  fs.mkdirSync(dir, { recursive: true })
  const items: [string, () => Promise<string>, string][] = [
    ['Geyser', async () => GEYSER_URL, FILES.geyser],
    ['Floodgate', async () => FLOODGATE_URL, FILES.floodgate],
    ['ViaVersion', viaVersionUrl, FILES.via]
  ]
  for (const [i, [name, url, file]] of items.entries()) {
    const dest = path.join(dir, file)
    if (fs.existsSync(dest)) continue
    report({ message: `${name} 받는 중`, done: i, total: items.length, unit: 'files' })
    await downloadFile({
      url: await url(),
      dest,
      onBytes: (done, total) => report({ message: `${name} 받는 중`, done, total, unit: 'bytes' })
    })
  }
  // 배드락 접속은 NetherNet 방식(같은 번호의 TCP+UDP)이다. 이미 설정이 있으면 건드리지 않는다
  const cfg = configFile(folderPath)
  if (!fs.existsSync(cfg)) {
    fs.mkdirSync(path.dirname(cfg), { recursive: true })
    fs.writeFileSync(cfg, `bedrock:\n  port: ${GEYSER_PORT}\njava:\n  auth-type: floodgate\n`)
  }
}
