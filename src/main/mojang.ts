import type { McVersion } from '../shared-types'
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { fetchJson } from './download'

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const CACHE_TTL_MS = 10 * 60 * 1000

interface Manifest {
  latest: { release: string; snapshot: string }
  versions: (McVersion & { sha1: string })[]
}

// 버전별 상세 정보 (필요한 부분만)
export interface VersionMeta {
  id: string
  javaVersion?: { component: string; majorVersion: number }
  downloads: { server?: { url: string; sha1: string; size: number } }
}

let cache: { at: number; data: Manifest } | null = null
let refreshing: Promise<Manifest> | null = null

// 버전 목록은 디스크에도 남겨 둔다. 앱을 켤 때마다 인터넷에서 새로 받아 오느라 "새 서버 만들기"가 한참 걸리지 않게,
// 낡았어도 일단 남아 있는 것을 바로 보여 주고 뒤에서 새로 받는다 (새 버전이 나와도 10분 안에 반영된다)
const diskFile = (): string | null => {
  try {
    return path.join(app.getPath('userData'), 'mojang-manifest.json')
  } catch {
    return null
  }
}
function readDisk(): { at: number; data: Manifest } | null {
  try {
    const f = diskFile()
    if (!f) return null
    const j = JSON.parse(fs.readFileSync(f, 'utf8')) as { at?: number; data?: Manifest }
    return j.at && Array.isArray(j.data?.versions) ? { at: j.at, data: j.data as Manifest } : null
  } catch {
    return null
  }
}
function refresh(): Promise<Manifest> {
  refreshing ??= fetchJson<Manifest>(MANIFEST_URL)
    .then((data) => {
      cache = { at: Date.now(), data }
      try {
        const f = diskFile()
        if (f) fs.writeFileSync(f, JSON.stringify(cache))
      } catch {
        // 못 남겨도 괜찮다
      }
      return data
    })
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

async function fetchManifest(): Promise<Manifest> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data
  cache ??= readDisk()
  if (cache) {
    // 낡았으면 뒤에서 새로 받고, 지금은 갖고 있는 것을 쓴다
    if (Date.now() - cache.at >= CACHE_TTL_MS) void refresh().catch(() => undefined)
    return cache.data
  }
  return refresh()
}

// 앱을 켠 뒤 미리 받아 둔다 (새 서버 만들기를 열 때 바로 뜨게)
export function prewarmVersions(): void {
  void fetchManifest().catch(() => undefined)
}

export async function getVersions(includeSnapshots: boolean): Promise<McVersion[]> {
  const manifest = await fetchManifest()
  return manifest.versions
    .filter((v) => v.type === 'release' || (includeSnapshots && v.type === 'snapshot'))
    .map(({ id, type, url, releaseTime }) => ({ id, type, url, releaseTime }))
}

export async function getVersionMeta(mcVersion: string): Promise<VersionMeta> {
  const entry = (await fetchManifest()).versions.find((v) => v.id === mcVersion)
  if (!entry) throw new Error(`알 수 없는 마인크래프트 버전: ${mcVersion}`)
  return fetchJson<VersionMeta>(entry.url)
}
