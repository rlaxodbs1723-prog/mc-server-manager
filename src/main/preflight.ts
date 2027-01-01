// 서버를 켜기 전 점검: 켜 보고 튕긴 다음에 아는 것보다 미리 알려 준다
// - 켜진 모드가 필요로 하는데 없는 모드 (jar 안의 정보 파일로 본다)
// - 다른 마인크래프트·로더 버전용 모드, 필요한 모드가 있는데 버전이 안 맞는 것 (확실할 때만)
// - 서버에 준 메모리가 지금 컴퓨터에 남은 메모리보다 많은지
// - 서버에 맞지 않아 보이는 모드가 새로 생겼는지 (있으면 끌지 묻는다)
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { OffSuggestion, PreflightResult } from '../shared-types'
import { parseLenient, readEntries } from './clientjar'
import { checkAddons } from './bedrock'
import { scanForOff } from './mods'
import { compareVersions, inFabricRange, inMavenRange, pureVersion } from './modversion'
import { readServerInfo } from './servers'

const MODDED = ['fabric', 'quilt', 'forge', 'neoforge']
// 로더·게임이 직접 주는 것이라 모드 파일로는 없는 ID
const BUILT_IN = new Set(['minecraft', 'java', 'fabricloader', 'fabric-loader', 'quilt_loader', 'quilt_base', 'mixinextras', 'forge', 'neoforge', 'fml', 'javafml'])

interface ModMeta {
  name: string
  provides: string[] // 이 jar가 주는 모드 ID (안에 든 jar 포함)
  bare?: boolean // 자기 정보 파일은 없고 안에 든 jar만 모드인 jar (Kotlin for Forge 등)
  needs: string[] // 꼭 있어야 하는 모드 ID
  version?: string
  ranges?: Record<string, string | string[]> // 필요한 것의 버전 범위
  maven?: boolean // 범위가 Forge 방식([1.2,2.0))인지
  versions?: Record<string, (string | undefined)[]> // 이 jar가 주는 모드 ID의 버전 (안에 든 jar 포함)
}

function fromFabric(text: string): Omit<ModMeta, 'name'> & { name?: string } {
  const j = parseLenient(text)
  const q = j.quilt_loader
  if (q) {
    const deps = (Array.isArray(q.depends) ? q.depends : []).flatMap((d: unknown) =>
      typeof d === 'string' ? [d] : d && typeof d === 'object' && !(d as { optional?: boolean }).optional && typeof (d as { id?: string }).id === 'string' ? [(d as { id: string }).id] : []
    )
    const provides = (Array.isArray(q.provides) ? q.provides : []).map((p: unknown) => (typeof p === 'string' ? p : (p as { id?: string })?.id)).filter(Boolean)
    return { name: q.metadata?.name, provides: [q.id, ...provides].filter(Boolean), needs: deps.map((d: string) => d.split(':').pop()!) }
  }
  // 게임 화면용 모드는 서버에서 로더가 아예 읽지 않는다: 필요한 모드나 버전을 따지지 않는다
  const client = j.environment === 'client'
  return { name: j.name, provides: [j.id, ...(Array.isArray(j.provides) ? j.provides : [])].filter(Boolean), needs: client ? [] : Object.keys(j.depends ?? {}), version: typeof j.version === 'string' ? j.version : undefined, ranges: client ? {} : (j.depends ?? {}) }
}

function fromToml(raw: string): Omit<ModMeta, 'name'> & { name?: string } {
  // 주석 처리된 줄(# ...)은 빼고 읽는다: Shrines처럼 필요한 모드를 주석으로 꺼 둔 모드가 "없다"고 잘못 뜨던 문제
  const text = raw.replace(/^[ 	]*#.*$/gm, '')
  const provides = [...text.matchAll(/\[\[mods\]\][^[]*?modId\s*=\s*"([^"]+)"/g)].map((m) => m[1])
  const name = text.match(/\[\[mods\]\][^[]*?displayName\s*=\s*"([^"]+)"/)?.[1]
  const needs: string[] = []
  const ranges: Record<string, string> = {}
  const version = text.match(/\[\[mods\]\][^[]*?\n\s*version\s*=\s*"([^"]+)"/)?.[1]
  // [[dependencies.xxx]] 블록마다: mandatory=true(옛 방식) 또는 type="required"(새 방식)
  for (const block of text.split(/\[\[dependencies\.[^\]]+\]\]/).slice(1)) {
    const body = block.split(/\n\s*\[/)[0]
    const id = body.match(/modId\s*=\s*"([^"]+)"/)?.[1]
    const required = /mandatory\s*=\s*true/.test(body) || /type\s*=\s*"required"/i.test(body)
    const clientOnly = /side\s*=\s*"CLIENT"/i.test(body)
    if (id && required && !clientOnly) {
      needs.push(id)
      ranges[id] = body.match(/versionRange\s*=\s*"([^"]*)"/)?.[1] ?? ''
    }
  }
  return { name, provides, needs, version, ranges, maven: true }
}

// 옛 Forge(1.12 이하) 모드의 정보 파일 mcmod.info: 모드 ID만 쓴다 (필요한 모드 목록은 틀린 경우가 많아서 보지 않는다).
// JSON 모양이 제각각이라(주석·끝 쉼표 등) 글자에서 바로 찾는다
function fromMcmod(text: string): Omit<ModMeta, 'name'> & { name?: string } {
  return { name: /"name"\s*:\s*"([^"]+)"/.exec(text)?.[1], provides: [...text.matchAll(/"modid"\s*:\s*"([^"]+)"/gi)].map((m) => m[1].toLowerCase()), needs: [] }
}

// 안에 든 jar를 메모리로 읽을 때의 최대 크기 (이보다 크면 정보 파일만 빠지고 건너뛴다)
const NESTED_JAR_MAX = 64 * 1024 * 1024

// jar 하나(와 안에 든 jar들)의 정보
async function readMod(jar: string | Buffer, forge: boolean, depth = 0): Promise<ModMeta | null> {
  // 안에 든 jar는 수십 MB인 것도 있다 (arcade-replay 약 10MB): 2MB 기본 제한이면 건너뛰어져 "필요한 모드가 없다"고 잘못 뜬다
  const files = await readEntries(
    jar,
    (n) => ['fabric.mod.json', 'quilt.mod.json', 'META-INF/mods.toml', 'META-INF/neoforge.mods.toml', 'mcmod.info', 'META-INF/MANIFEST.MF'].includes(n) || (depth < 2 && /^META-INF\/(jars|jarjar)\/[^/]+\.jar$/i.test(n)),
    NESTED_JAR_MAX
  )
  let meta: (Omit<ModMeta, 'name'> & { name?: string }) | null = null
  try {
    const q = files.get('quilt.mod.json')
    const f = files.get('fabric.mod.json')
    const t = files.get('META-INF/neoforge.mods.toml') ?? files.get('META-INF/mods.toml')
    // 여러 로더용으로 같이 만든 jar는 정보 파일이 둘 다 든다: 서버 로더 쪽 것만 본다 (Forge 서버에서 fabric-api가 없다고 뜨는 것을 막는다)
    if (forge && t) meta = fromToml(t.toString('utf8'))
    else if (q) meta = fromFabric(q.toString('utf8'))
    else if (f) meta = fromFabric(f.toString('utf8'))
    else if (t) meta = fromToml(t.toString('utf8'))
  } catch {
    meta = null // 주석이 들어 있는 등 읽을 수 없는 정보 파일
  }
  // mcmod.info가 있으면 그 ID도 이 jar가 주는 것으로 본다 (새 정보 파일과 같이 든 jar도 있다)
  const mc = files.get('mcmod.info')
  if (mc) {
    const old = fromMcmod(mc.toString('utf8'))
    meta = meta ? { ...meta, name: meta.name ?? old.name, provides: [...meta.provides, ...old.provides] } : old
  }
  const bare = !meta
  const own: Omit<ModMeta, 'name'> & { name?: string } = meta ?? { provides: [], needs: [] }
  const provides = [...own.provides]
  // "${file.jarVersion}"은 jar의 MANIFEST에 적힌 버전이라는 뜻
  const version = own.version?.includes('${') ? /^Implementation-Version:\s*(\S+)/m.exec(files.get('META-INF/MANIFEST.MF')?.toString('utf8') ?? '')?.[1] : own.version
  const versions: Record<string, (string | undefined)[]> = {}
  own.provides.forEach((id, i) => (versions[id] = [i === 0 ? version : undefined])) // 대신 주는 ID(provides)의 버전은 모른다
  for (const [name, buf] of files) {
    if (!/\.jar$/i.test(name)) continue
    const inner = await readMod(buf, forge, depth + 1).catch(() => null)
    if (inner) {
      provides.push(...inner.provides)
      for (const [id, v] of Object.entries(inner.versions ?? {})) versions[id] = [...(versions[id] ?? []), ...v]
    }
  }
  if (bare && !provides.length) return null
  return { name: own.name || (typeof jar === 'string' ? path.basename(jar) : '?'), provides, needs: own.needs, version, versions, ranges: own.ranges, maven: own.maven, ...(bare ? { bare } : {}) }
}

// 파일 크기·수정 시각이 같으면 다시 열지 않는다 (서버를 켤 때마다 모드 수십 개를 여는 게 느려서)
const metaCache = new Map<string, { key: string; meta: ModMeta | null }>()
async function readModCached(file: string, forge: boolean): Promise<ModMeta | null> {
  const st = fs.statSync(file)
  const key = `${st.size}:${st.mtimeMs}:${forge}`
  const hit = metaCache.get(file.replace(/\.disabled$/i, ''))
  if (hit?.key === key) return hit.meta
  const meta = await readMod(file, forge).catch(() => null)
  metaCache.set(file.replace(/\.disabled$/i, ''), { key, meta })
  return meta
}

async function checkMods(folderPath: string, forge: boolean): Promise<Pick<PreflightResult, 'missing' | 'duplicates' | 'wrong' | 'offFiles'>> {
  const dir = path.join(folderPath, 'mods')
  if (!fs.existsSync(dir)) return { missing: [], duplicates: [] }
  const files = fs.readdirSync(dir).filter((f) => /\.jar(\.disabled)?$/i.test(f))
  const on: (ModMeta & { file: string })[] = []
  const offFiles: Record<string, string> = {} // 꺼 둔 모드 ID → 파일 (켜기 버튼)
  const have = new Set<string>()
  const off = new Set<string>() // 꺼 둔 모드가 주는 ID
  const owners = new Map<string, { name: string; files: string[] }>() // 모드 ID → 그 ID를 직접 주는 켜진 파일들
  for (const f of files) {
    const m = await readModCached(path.join(dir, f), forge).catch(() => null)
    if (!m) continue
    if (/\.disabled$/i.test(f)) m.provides.forEach((id) => (off.add(id), (offFiles[id] ??= f.replace(/\.disabled$/i, ''))))
    else {
      on.push({ ...m, file: f })
      m.provides.forEach((id) => have.add(id))
      // 첫 ID(그 jar의 본래 모드)만 본다. 안에 든 jar가 주는 ID는 여러 모드가 같이 넣어 두는 게 정상이다
      const own = m.bare ? undefined : m.provides[0]
      if (own) owners.set(own, { name: owners.get(own)?.name ?? m.name, files: [...(owners.get(own)?.files ?? []), f] })
    }
  }
  const duplicates = [...owners].filter(([id, o]) => o.files.length > 1 && !BUILT_IN.has(id)).map(([, o]) => ({ mod: o.name, files: o.files }))
  // Sinytra Connector가 있으면 Forge 서버에서 Fabric 모드가 돈다: Fabric 쪽 이름(cloth-config2, fabric 등)은 Forge 쪽 같은 모드(cloth_config, fabric_api)로 보고 같은 것으로 친다
  const norm = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/\d+$/, '')
  const connector = have.has('connectormod') || have.has('connector')
  const haveNorm = new Set([...have].map(norm))
  if (connector && haveNorm.has('fabricapi')) haveNorm.add('fabric')
  const covered = (id: string): boolean => have.has(id) || (connector && haveNorm.has(norm(id)))
  const out: PreflightResult['missing'] = []
  for (const m of on) {
    const needs = [...new Set(m.needs)].filter((id) => !BUILT_IN.has(id) && !covered(id)).map((id) => (off.has(id) ? `${id} (꺼져 있음)` : id))
    if (needs.length) out.push({ mod: m.name, needs })
  }
  const wanted = new Set(out.flatMap((m) => m.needs).map((n) => n.replace(' (꺼져 있음)', '')))
  return { missing: out, duplicates, wrong: connector ? [] : wrongVersions(folderPath, on), offFiles: Object.fromEntries(Object.entries(offFiles).filter(([id]) => wanted.has(id))) }
}

// 있기는 한데 버전이 안 맞는 것. 로더가 켜자마자 거절하는 것만, 확실할 때만 알린다
function wrongVersions(folderPath: string, on: (ModMeta & { file: string })[]): NonNullable<PreflightResult['wrong']> {
  if (fs.existsSync(path.join(folderPath, 'config', 'fabric_loader_dependencies.json'))) return [] // 모드팩이 버전 조건을 일부러 바꿔 둔 것
  const info = readServerInfo(folderPath)
  const loader = info.loaderVersion?.split('-').find((x, i, a) => /^\d+(\.\d+)+$/.test(x) && !(i === 0 && a.length > 1 && x === info.mcVersion))
  const loaderId = ({ fabric: 'fabricloader', forge: 'forge', neoforge: 'neoforge' } as Record<string, string>)[info.software ?? '']
  const have = new Map<string, { versions: (string | undefined)[]; file?: string }>()
  for (const m of on) for (const [id, v] of Object.entries(m.versions ?? {})) have.set(id, { versions: [...(have.get(id)?.versions ?? []), ...v], file: m.provides[0] === id ? m.file : have.get(id)?.file })
  have.set('minecraft', { versions: [info.mcVersion] })
  if (loaderId) have.set(loaderId, { versions: [loader] })
  const out: NonNullable<PreflightResult['wrong']> = []
  for (const m of on)
    for (const [id, range] of Object.entries(m.ranges ?? {})) {
      const h = have.get(id)
      if (!h || (BUILT_IN.has(id) && id !== 'minecraft' && id !== loaderId)) continue
      // 같은 모드가 여러 번 들어 있으면 로더가 맞는 것을 고른다: 하나라도 맞거나 모르면 넘어간다
      const bad = h.versions.every((v) => v != null && (m.maven ? inMavenRange(v, String(range)) : inFabricRange(v, range)) === false)
      if (!bad) continue
      // 바꿀 파일: 필요한 모드가 너무 낮으면 그 모드, 이미 더 높으면 그것을 쓰는 쪽
      const now = pureVersion(h.versions[0]) ?? '0'
      const tooNew = (String(range).match(/\d+(?:\.\d+)*/g) ?? []).every((x) => compareVersions(now, x) >= 0)
      out.push({ mod: m.name, id, range: Array.isArray(range) ? range.join(', ') : range, have: String(h.versions[0]), file: id === 'minecraft' ? m.file : id === loaderId ? undefined : tooNew ? m.file : h.file })
    }
  return out
}

// "끄세요" 목록의 모드를 다른 켜진 모드가 필요로 하는지 붙인다.
// 라이브러리 모드(Framework 등)는 튕긴 모드 대신 실패해서 지목되는 일이 있는데, 끄면 그걸 쓰는 모드가 못 켜진다
export async function attachNeededBy(folderPath: string, list: OffSuggestion[]): Promise<OffSuggestion[]> {
  if (!list.length) return list
  const info = readServerInfo(folderPath)
  if (!MODDED.includes(info.software ?? 'vanilla')) return list
  const forge = info.software === 'forge' || info.software === 'neoforge'
  const dir = path.join(folderPath, 'mods')
  if (!fs.existsSync(dir)) return list
  const metas = new Map<string, ModMeta>()
  for (const f of fs.readdirSync(dir).filter((x) => /\.jar$/i.test(x))) {
    const m = await readModCached(path.join(dir, f), forge).catch(() => null)
    if (m) metas.set(f, m)
  }
  return list.map((item) => {
    const me = metas.get(item.fileName)
    const own = me && !me.bare ? me.provides[0] : undefined
    if (!own || BUILT_IN.has(own)) return item
    const by = [...metas].filter(([f, m]) => f !== item.fileName && m.needs.includes(own)).map(([, m]) => m.name)
    return by.length ? { ...item, neededBy: [...new Set(by)] } : item
  })
}

// 자바는 준 메모리를 처음부터 다 쓰지 않아서, 정말 모자랄 때만 알린다
function memoryWarning(memoryMb: number | undefined): string | null {
  const gb = (mb: number): string => (mb / 1024).toFixed(1)
  const totalMb = Math.floor(os.totalmem() / 1024 / 1024)
  const freeMb = Math.floor(os.freemem() / 1024 / 1024)
  if (memoryMb && memoryMb > totalMb - 1536)
    return `서버에 ${gb(memoryMb)}GB를 주도록 돼 있는데, 컴퓨터 전체 메모리가 ${gb(totalMb)}GB라 윈도우가 쓸 자리가 모자라요. 설정에서 메모리를 줄여 주세요.`
  if (freeMb < 1024) return `지금 컴퓨터에 남은 메모리가 ${gb(freeMb)}GB뿐이에요. 다른 프로그램(게임, 브라우저 등)을 닫으면 서버가 더 잘 돌아가요.`
  return null
}

export async function runPreflight(folderPath: string): Promise<PreflightResult> {
  const info = readServerInfo(folderPath)
  // 배드락: 자바 메모리·모드 점검은 해당 없고, 애드온의 빠진 의존·중복만 본다
  if (info.software === 'bedrock') return { ...checkAddons(folderPath), memory: null, askOff: false, kind: '애드온' }
  const modded = MODDED.includes(info.software ?? 'vanilla')
  return {
    ...(modded ? await checkMods(folderPath, info.software === 'forge' || info.software === 'neoforge').catch(() => ({ missing: [], duplicates: [] })) : { missing: [], duplicates: [] }),
    memory: memoryWarning(info.memoryMb),
    askOff: modded ? await scanForOff(folderPath).catch(() => false) : false
  }
}
