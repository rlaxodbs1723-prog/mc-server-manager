// 튕김 분석: 마지막 로그와 crash-reports의 새 보고서를 읽어서 원인·해결 방법·의심 모드를 알려 준다.
import fs from 'fs'
import path from 'path'
import type { CrashAnalysis, CrashDep, CrashSuspect } from '../shared-types'
import * as mods from './mods'
import { readProperties } from './properties'
import { getState, JOIN_ERROR } from './runner'

interface Ctx {
  text: string // 로그 끝부분 + 크래시 보고서
  report: string | null
}

type Rule = (c: Ctx) => Omit<CrashAnalysis, 'suspects' | 'datapacks' | 'deps' | 'reportPath' | 'excerpt'> | null

const has = (c: Ctx, re: RegExp): RegExpMatchArray | null => c.text.match(re)

// fabric-resource-loader-v1 같은 Fabric API 부품은 Fabric API 하나로 묶는다
const toProject = (id: string): string => (/^fabric-(?!api$|language)/.test(id) ? 'fabric-api' : id)

// 빠졌거나 버전이 안 맞는 모드들 (언어와 상관없는 줄만 읽는다)
const LOADERS: Record<string, string> = { forge: 'Forge', neoforge: 'NeoForge', fabricloader: 'Fabric Loader', quilt_loader: 'Quilt Loader' }
const depsOf = (c: Ctx): Omit<CrashDep, 'installedFile'>[] => allDeps(c).filter((d) => !LOADERS[d.id] && !/^(minecraft|java)$/.test(d.id)).slice(0, 8)
// 서버의 로더(NeoForge 등) 자체가 모드가 원하는 버전이 아닌 것
const loaderDepsOf = (c: Ctx): Omit<CrashDep, 'installedFile'>[] => allDeps(c).filter((d) => LOADERS[d.id] && !d.breaks)

function allDeps(c: Ctx): Omit<CrashDep, 'installedFile'>[] {
  const out = new Map<string, Omit<CrashDep, 'installedFile'>>()
  const add = (d: Omit<CrashDep, 'installedFile'>): void => {
    if (!out.has(d.id + '|' + d.breaks)) out.set(d.id + '|' + d.breaks, d)
  }
  // Fabric: "HARD_DEP_NO_CANDIDATE xaerominimap 26.5.3 {depends fabric-api @ [>=0.43.1]}" (NO_CANDIDATE = 없음)
  const fixAdd = c.text.match(/Fix: add (.*?), remove/)?.[1] ?? ''
  const addIds = new Set([...fixAdd.matchAll(/add:([\w-]+)/g)].map((m) => m[1]))
  for (const m of c.text.matchAll(/(HARD_DEP\w*|BREAKS?\w*) ([\w-]+) \S+ \{(depends|breaks) ([\w-]+) @ \[([^\]]*)\]\}/g)) {
    const breaks = m[3] === 'breaks'
    add({
      id: breaks ? m[4] : toProject(m[4]),
      requiredBy: titleOf(c, m[2]),
      missing: !breaks && (m[1].endsWith('NO_CANDIDATE') || addIds.has(m[4])),
      range: m[5] && m[5] !== '*' ? m[5] : undefined,
      breaks
    })
  }
  // Forge/NeoForge: "Mod ID: 'terrablender', Requested by: 'biomesoplenty', Expected range: '[26.3.0.0.0,)', Actual version: '[MISSING]'"
  for (const m of c.text.matchAll(/Mod ID: '([\w-]+)', Requested by: '([\w-]+)'(?:, Expected range: '([^']*)')?(?:, Actual version: '([^']*)')?/g))
    add({ id: m[1], requiredBy: titleOf(c, m[2]), missing: !m[4] || m[4] === '[MISSING]', range: m[3] || undefined, breaks: false })
  // 옛 Forge(1.12 이하): "MissingModsException: Mod projectred-core (ProjectRed Core) requires [codechickenlib@[3.2.2,), mrtjpcore@[2.1.4,)]"
  //   없는 것과 버전이 안 맞는 것을 같은 줄로 찍는다. 버전 범위 안에도 쉼표와 괄호가 있어서 "이름@범위"를 하나씩 읽는다
  for (const m of c.text.matchAll(/MissingModsException: Mod ([\w.-]+) \(([^\n]*?)\) requires \[([^\n]*)\]/g))
    for (const d of m[3].matchAll(/([\w.-]+)(?:@([[(][^\])]*[\])]|[\w.+-]+))?(?:, |$)/g)) add({ id: d[1], requiredBy: m[2] || m[1], missing: true, range: d[2], breaks: false })
  // 옛 Fabric·Quilt (영어 문장): "Mod 'A' (a) 1.0 requires version 2.0 or later of mod 'B' (b), which is missing!"
  //   "requires any version of fabric-api, which is missing!" / "…but only the wrong version is present"
  for (const m of c.text.matchAll(/Mod '([^\n]+?)' \(([\w-]+)\)[^\n]*? requires [^\n]*?(?:of mod '[^\n]+?' \(([\w-]+)\)|of ([\w-]+))[^\n]*?(missing|wrong version)/g))
    add({ id: toProject(m[3] ?? m[4]), requiredBy: m[1], missing: m[5] === 'missing', breaks: false })
  // Quilt: "- Install 'qsl', version 1.0 or later." 같은 줄은 요구하는 쪽을 몰라서 위 문장에서만 읽는다
  // Paper·Purpur 플러그인: "Could not load plugin 'Shop.jar' ... Unknown/missing dependency plugins: [Vault, LuckPerms]"
  //   옛 버전: "Could not load 'plugins/Shop.jar' in folder 'plugins'" + "UnknownDependencyException: Vault"
  for (const m of c.text.matchAll(/Could not load (?:plugin )?'(?:plugins[\\/])?([^'\n]+?)(?:\.jar)?'[\s\S]{0,600}?(?:Unknown\/missing dependency plugins: \[([^\]]+)\]|UnknownDependencyException:? (?!Unknown\/)(?:Unknown dependency )?([\w -]+))/g))
    for (const dep of (m[2] ?? m[3] ?? '').split(/,\s*/).map((x) => x.trim()).filter(Boolean))
      add({ id: dep, requiredBy: m[1], missing: true, breaks: false })
  return [...out.values()]
}

// 모드 ID로 로그에 적힌 이름을 찾는다: "Mod 'Xaero's Minimap' (xaerominimap)" / "모드 'Xaero's Minimap' (xaerominimap)"
const titleOf = (c: Ctx, id: string): string =>
  c.text.match(new RegExp(`(?:Mod|모드) '([^\\n]+?)' \\(${id.replace(/[-]/g, '\\-')}\\)`))?.[1] ?? id

// 로그의 버전 범위를 읽기 쉽게: "[3.2.2,)"·">=0.43.1" → "3.2.2 이상". 모르는 모양은 적힌 그대로
function rangeText(id: string, range: string | undefined): string {
  if (!range || /^[[(],[\])]$/.test(range)) return id
  const m = range.match(/^([[(])([^,\])]*)(,?)([^,\])]*)([\])])$/)
  if (m && m[2] && m[3] && !m[4]) return m[1] === '[' ? `${id} (${m[2]} 이상)` : `${id} (${m[2]} 초과)`
  if (m && m[2] && !m[3]) return `${id} (${m[2]})`
  if (m && !m[2] && m[4]) return m[5] === ']' ? `${id} (${m[4]} 이하)` : `${id} (${m[4]} 미만)`
  const ge = range.match(/^>=([\w.+-]+)$/)
  return ge ? `${id} (${ge[1]} 이상)` : `${id} (${range})`
}

// 위에서부터 먼저 맞는 것을 쓴다. 구체적인 원인일수록 위에 둔다.
// 월드·플레이어 파일(NBT)을 읽다가 깨진 걸 만났을 때의 오류. 컴퓨터가 갑자기 꺼지면서 저장 중이던 파일이 깨지면 생긴다
const NBT_BROKEN = /net\.minecraft\.nbt\.\w+(?:\$\d+)?\.read(?:String|Compound|List|Tag|Entry)\b|Not in GZIP format|Unexpected end of ZLIB input stream|Premature end of GZIP/i

// 멈춤 감지(워치독)가 서버를 끈 것. "Watchdog"이라는 낱말만으로는 안 된다: Paper는 10초만 느려도 "Paper Watchdog Thread"로 경고를 찍는다
const HANG = /A single server tick took [\d.]+ seconds|java\.lang\.Error: (?:Server)?Watchdog|ServerHangWatchdog|server has stopped responding/i

// 멈춘 동안 무엇을 하고 있었는지: 서버 스레드의 스택 윗부분에서 본다
type HangKind = 'sleep' | 'worldgen' | 'entity' | 'save' | 'command' | 'other'
const HANG_HEAD = '한 번의 처리(틱)가 너무 오래 걸려서 서버가 스스로 멈췄어요.'
const HANG_TITLE = '서버가 너무 오래 멈춰 있어서 꺼졌어요'
const HANG_TEXT: Record<HangKind, string> = {
  sleep: '컴퓨터가 절전 모드에 들어갔다 깨어나면서 생긴 일이에요. 서버는 괜찮아요. 윈도우 설정 → 전원에서 절전을 끄면 안 생겨요.',
  worldgen: '멈춘 동안 새 땅을 만들고 있었어요. 여러 사람이 새로운 곳을 한꺼번에 돌아다니거나 처음 켤 때 생겨요. 설정에서 보이는 거리를 줄이면 나아져요.',
  entity: '멈춘 동안 몹이나 물건을 처리하고 있었어요. 한곳에 몹이나 떨어진 물건이 너무 많으면 생겨요.',
  save: '멈춘 동안 월드를 저장하거나 읽고 있었어요. 디스크가 느리거나 백신이 파일을 검사할 때 생겨요.',
  command: '멈춘 동안 명령이나 데이터팩을 처리하고 있었어요. 너무 넓은 곳을 채우는 명령이나 끝없이 도는 명령이 있는지 확인해 주세요.',
  other: '무거운 모드나 큰 기계, 느린 컴퓨터 때문에 생길 수 있어요. 설정에서 "멈춤 감지 시간"을 늘리면 덜 꺼져요.'
}
function hangKind(c: Ctx): HangKind {
  const at = c.text.search(/java\.lang\.Error: (?:Server)?Watchdog|ServerHangWatchdog|Current Thread: Server thread/)
  const stack = at === -1 ? '' : c.text.slice(at, at + 9000).split(/\r?\n/).filter((l) => /\bat\s|^\s+\S+\.\w+\(/.test(l)).slice(0, 40).join('\n')
  const first = ([
    ['worldgen', /levelgen|ChunkGenerator|ChunkStatus|worldgen|StructureStart|findNearestMapStructure|locateStructure/],
    ['save', /RegionFile|ChunkStorage|FileChannelImpl|saveAllChunks|IOWorker/],
    ['command', /commands?\.[\w$.]+|CommandDispatcher|ServerFunctionManager|FillCommand/],
    ['entity', /world\.entity\.|EntityTickList|EntityLookup/]
  ] as [HangKind, RegExp][])
    .map(([k, re]) => ({ k, i: stack.search(re) }))
    .filter((x) => x.i !== -1)
    .sort((x, y) => x.i - y.i)[0]
  return first?.k ?? 'other' // 스택에서 가장 위(마지막으로 하던 일)에 있는 것
}

// 서버를 멈춘 오류 부분. 'Exception in thread "main"'은 뺀다: 서버 파일이 빠졌을 때도 나와서 모드 탓으로 잘못 말하게 된다
const fatalPart = (c: Ctx): string => {
  if (c.report) return c.report.slice(0, 6000)
  const at = c.text.search(/Exception in server tick loop|Encountered an unexpected exception|Failed to start the minecraft server/)
  return at === -1 ? '' : c.text.slice(at, at + 6000)
}

const RULES: Rule[] = [
  // 자바가 윈도우에서 메모리를 더 받지 못한 경우. 서버 메모리(-Xmx)가 모자란 것과 반대라서, 서버 메모리를 늘리면 더 심해진다
  (c) =>
    // "Could not reserve…"도 서버에 줄 메모리를 윈도우가 내주지 못한 것이다 (서버 메모리를 늘리면 더 안 된다)
    has(c, /There is insufficient memory for the Java Runtime Environment to continue|Could not reserve enough space|paging file is too small/i) && {
      title: '컴퓨터 메모리가 부족해요',
      cause: '컴퓨터에 남은 메모리가 없어서 자바가 꺼졌어요. 서버에 준 메모리가 모자란 게 아니라, 게임·브라우저 같은 다른 프로그램까지 합쳐서 컴퓨터 메모리를 다 쓴 거예요.',
      fixes: ['안 쓰는 프로그램을 끄고 다시 켜 보세요.', '설정 → 성능에서 서버 메모리를 1~2GB 줄여 보세요. (늘리면 더 자주 튕길 수 있어요)'],
      action: 'memory'
    },
  // 자바 프로그램 자체가 튕긴 경우 (서버 폴더에 hs_err_pid….log가 생긴다)
  (c) =>
    has(c, /A fatal error has been detected by the Java Runtime Environment/) && {
      title: '자바가 오류로 꺼졌어요',
      cause: '마인크래프트 서버가 아니라 서버를 돌리는 자바 프로그램이 튕겼어요. 서버 폴더의 hs_err_pid로 시작하는 파일에 자세한 내용이 있어요.',
      fixes: ['최근에 넣은 모드·플러그인을 꺼 보세요.', '자꾸 튕기면 버그 제보에 이 서버의 로그를 넣어 보내 주세요. 원인을 찾는 데 필요한 내용이 같이 들어가요.'],
      action: 'folder'
    },
  (c) =>
    has(c, /Unrecognized VM option|Unrecognized option: |Could not create the Java Virtual Machine|Invalid (?:maximum|initial) heap size|Conflicting collector combinations/) && {
      title: '자바 실행 옵션이 잘못됐어요',
      cause: '서버를 켤 때 주는 자바 옵션 중에 이 자바가 모르거나 같이 쓸 수 없는 것이 있어요. 설정 → 성능에서 "추가 자바 옵션"을 지우고 다시 켜 보세요.',
      fixes: ['설정 → 성능에서 "추가 자바 옵션"을 비우고 다시 켜 보세요.'],
      action: 'settings'
    },
  (c) =>
    has(c, /Unable to access jarfile|Invalid or corrupt jarfile|Error: Could not find or load main class/) && {
      title: '서버 파일이 없거나 깨졌어요',
      cause: '서버를 켜는 데 필요한 파일이 없어졌거나 깨졌어요. 백신이 지웠거나, 내려받다가 끊겼을 때 생겨요. 백신의 차단 기록에서 되살리거나, 같은 버전으로 서버를 새로 만들어 이 월드를 가져오면 돼요.',
      fixes: ['백신의 차단 기록을 확인해 보세요.'],
      action: 'folder'
    },
  (c) =>
    has(c, /session\.lock: already locked|already locked \(possibly by other Minecraft instance|Is another (?:server|instance) running|DirectoryLock\$LockException/i) && {
      title: '월드를 다른 프로그램이 쓰고 있어요',
      cause: '이 서버의 월드가 이미 열려 있어요. 전에 켠 서버가 작업 관리자에 java로 남아 있거나, 같은 월드를 다른 곳에서 켜 놓았을 때 생겨요.',
      fixes: ['작업 관리자에서 남아 있는 java를 끄거나 컴퓨터를 다시 켠 뒤 해 보세요.']
    },
  (c) =>
    has(c, /There is not enough space on the disk|No space left on device|디스크 공간이 부족/i) && {
      title: '컴퓨터 저장 공간이 부족해요',
      cause: '디스크가 가득 차서 서버가 파일을 저장하지 못했어요. 안 쓰는 파일이나 오래된 백업을 지우고 다시 켜 주세요.',
      fixes: ['디스크에서 안 쓰는 파일을 지워 주세요.']
    },
  // 옛날(1.7 전) 방식의 플레이어 파일(players 폴더)이 든 맵: 서버가 켜질 때 바꾸려다 실패하고 멈춘다
  (c) =>
    has(c, /Could not convert file for|Conversion failed, please try again later/i) && {
      title: '월드 안의 옛날 플레이어 파일을 바꾸지 못했어요',
      cause: '이 월드에는 아주 옛날 방식으로 저장된 플레이어 파일(players 폴더)이 들어 있어요. 서버가 켜질 때 이것을 새 방식으로 바꾸려다 실패해서 멈췄어요. 받은 맵에서 자주 생겨요.',
      fixes: ['서버 폴더 → 월드 폴더 안의 players 폴더를 지우고 다시 켜 보세요.'],
      action: 'folder'
    },
  // 월드 생성 설정이 없어도 서버가 "Failed to load datapacks"라고 찍어서, 데이터팩 규칙보다 먼저 본다
  (c) =>
    has(c, /Overworld settings missing|Unable to read or access the world gen settings file/i) && {
      title: '월드 설정 파일을 읽지 못했어요',
      cause: '월드의 생성 설정 파일(world_gen_settings)이 없거나 망가졌어요. 처음 켤 때 월드를 만들다가 멈췄거나, 다른 버전에서 만든 월드일 때 생겨요.',
      fixes: ['설정 → 월드에서 월드를 리셋하거나, 백업 탭에서 이전 월드로 되돌려 보세요.'],
      action: 'folder'
    },
  // "Failed to load datapacks"만으로는 데이터팩 탓인지 알 수 없다. 데이터팩 파일을 읽다 실패한 흔적이 있어야 한다
  (c) =>
    has(c, /Failed to parse [^\n]* from pack file\/|Errors in currently selected data ?packs/i) && {
      title: '데이터팩이 이 버전과 맞지 않아요',
      cause: `월드에 들어 있는 데이터팩이 다른 마인크래프트 버전용이라 읽지 못했어요. 맵을 가져왔다면 그 맵이 만들어진 버전과 서버 버전이 다를 때 자주 생겨요.`,
      fixes: ['아래 데이터팩을 끄고 다시 켜 보세요. (맵의 일부 기능이 빠질 수 있어요)', '맵이 만들어진 버전으로 서버를 새로 만들어 맵을 가져오면 제대로 돌아가요.'],
      action: 'folder'
    },
  (c) =>
    has(c, /OutOfMemoryError|GC overhead limit exceeded/i) && {
      title: '메모리가 부족해요',
      cause: '서버가 쓸 수 있는 메모리를 다 써서 멈췄어요. 모드가 많거나 여러 사람이 넓은 곳을 돌아다니면 생겨요.',
      fixes: ['설정 → 성능에서 메모리를 1~2GB 늘려 주세요.', '설정 → 월드에서 "보이는 거리"를 8~10으로 줄여 보세요.', '무거운 모드를 몇 개 빼 보세요.'],
      action: 'memory'
    },
  (c) =>
    has(c, /FAILED TO BIND TO PORT|Address already in use|BindException/i) && {
      title: '포트를 다른 프로그램이 쓰고 있어요',
      cause: '같은 포트(보통 25565)를 쓰는 다른 서버나 프로그램이 이미 켜져 있어요.',
      fixes: ['다른 마인크래프트 서버를 끄고 다시 켜 보세요.', '설정 → 접속에서 포트 번호를 바꿔 보세요 (예: 25566).'],
      action: 'settings'
    },
  (c) => {
    const m = has(c, /has been compiled by a more recent version of the Java Runtime \(class file version ([\d.]+)\)/)
    if (!m && !has(c, /UnsupportedClassVersionError/)) return null
    return {
      title: '자바 버전이 맞지 않는 모드가 있어요',
      cause: '어떤 모드(또는 플러그인)가 이 서버 버전보다 새 자바로 만들어졌어요. 보통 다른 마인크래프트 버전용 파일이에요.',
      fixes: ['아래 의심 파일이 이 서버 버전용인지 확인하고, 맞는 버전으로 바꿔 주세요.', '최근에 넣은 모드·플러그인을 꺼 보세요.']
    }
  },
  (c) => {
    const deps = depsOf(c)
    if (!deps.length && !loaderDepsOf(c).length && !has(c, /Incompatible mods? (?:found|set)|Missing or unsupported mandatory dependencies|ModResolutionException|Mod resolution failed|MissingModsException/i)) return null
    // 서버가 로그에 "이게 없다"고 직접 적은 모드만 이름을 알려 준다 (원인일 것 같은 의심 모드 이름은 말하지 않는다)
    const BASE: Record<string, string> = { 'fabric-api': 'Fabric API', qsl: 'QSL', 'quilted-fabric-api': 'Quilted Fabric API' }
    const lines = deps
      .filter((d) => BASE[d.id] && !d.breaks)
      .map((d) => `${BASE[d.id]}${d.missing ? '가 설치돼 있지 않아요' : ' 버전이 맞지 않아요'}. 대부분의 모드가 필요로 하는 기본 모드예요.`)
    const oldForge = !!has(c, /MissingModsException/) // 없는 것과 버전이 다른 것을 구분해서 찍지 않는다
    const names = deps
      .filter((d) => !BASE[d.id] && !d.breaks)
      .map((d) => {
        const what = rangeText(d.id, d.range)
        if (oldForge) return `${what} · ${d.requiredBy}에 필요 · 없거나 버전이 안 맞음`
        return d.missing ? `${what} · ${d.requiredBy}에 필요 · 없음` : `${what} · ${d.requiredBy}에 필요 · 버전이 안 맞음`
      })
    // 로더 버전 때문이면 서버 설정에서 바꾸라고 알려 준다. "몇 이상"만 적혀 있으면 지금 것이 낮은 것이다
    const loader = loaderDepsOf(c)
    if (loader.length) {
      const label = LOADERS[loader[0].id]
      const low = loader.every((d) => /^([[(][^,\])]+,\)|>=[\w.+-]+)$/.test(d.range ?? ''))
      lines.push(low ? `서버의 ${label} 버전이 낮아요. 설정 → 버전에서 새 버전으로 바꿔 주세요.` : `서버의 ${label} 버전이 맞지 않아요. 설정 → 버전에서 다른 버전으로 바꿔 주세요.`)
      for (const d of loader) lines.push(`${rangeText(LOADERS[d.id], d.range)} · ${d.requiredBy}에 필요 · 버전이 안 맞음`)
    }
    if (names.length) lines.push('아래 이름으로 찾아서 이 서버 버전에 맞는 것을 넣어 주세요.', ...names)
    return {
      title: /Could not load (?:plugin )?'/.test(c.text) ? '필요한 플러그인이 없거나 버전이 맞지 않아요' : '모드끼리 맞지 않거나 필요한 모드가 없어요',
      cause: lines.length ? [...new Set(lines)].join('\n') : '어떤 모드가 필요로 하는 다른 모드가 없거나, 버전이 맞지 않아요.',
      fixes: deps.length
        ? ['아래 "필요한 모드"에서 설치·업데이트를 눌러 주세요.', '그래도 안 되면 아래 의심 모드를 꺼 주세요.']
        : ['모드 탭에서 빠진 모드를 검색해서 설치해 주세요.', '모드 탭 → 업데이트 확인으로 모두 최신으로 맞춰 보세요.'],
      action: 'mods'
    }
  },
  (c) =>
    has(c, /Found duplicate mods|Duplicate mods? found|DuplicateModsFoundException/i) && {
      title: '같은 모드가 두 번 들어 있어요',
      cause: '같은 모드의 파일이 mods 폴더에 두 개 있어요 (보통 버전만 다른 파일).',
      fixes: ['서버 폴더의 mods 폴더를 열어 같은 이름의 파일 중 오래된 것을 지워 주세요.'],
      action: 'folder'
    },
  (c) =>
    // 서버에서도 쓰는 모드인데 게임 화면 코드를 고치려다 실패 (클라이언트 전용 모드가 아니라 모드 쪽 버그)
    has(c, /@Mixin target net[./]minecraft[./]client[^\n]* was not found/i) && {
      title: '모드 하나가 서버에서 화면 코드를 건드려요',
      cause: '서버에서도 쓰는 모드인데, 이 버전은 서버에 없는 게임 화면 코드를 고치려다 튕겨요. 모드 쪽 버그라서 고쳐질 때까지는 그 모드를 빼야 해요.',
      fixes: ['아래 의심 모드를 꺼 주세요.', '모드 탭 → 업데이트 확인으로 고쳐진 버전이 나왔는지 보세요.'],
      action: 'mods'
    },
  (c) =>
    // 로그에는 net.minecraft.client 와 net/minecraft/client 두 가지로 적힌다
    has(c, /Environment type CLIENT|invalid dist DEDICATED_SERVER|Attempted to load class net[./]minecraft[./]client|NoClassDefFoundError: net[./]minecraft[./]client|ClassNotFoundException: net[./]minecraft[./]client/i) && {
      title: '게임하는 사람 컴퓨터용 모드가 서버에 있어요',
      cause: '미니맵·셰이더처럼 화면에 관련된 "클라이언트 전용" 모드는 서버에서 켜지면 튕겨요.',
      fixes: ['아래 의심 모드를 꺼 주세요.', '모르겠으면 최근에 넣은 모드부터 하나씩 꺼 보세요.'],
      action: 'mods'
    },
  (c) =>
    has(c, /Mixin apply failed|MixinApplyError|InvalidMixinException|MixinTransformerError|Critical injection failure/i) && {
      title: '모드 하나가 이 버전과 맞지 않아요',
      cause: '모드가 마인크래프트 코드를 고치려다 실패했어요. 보통 다른 버전용 모드이거나, 다른 모드와 부딪혀요.',
      fixes: ['아래 의심 모드를 이 서버 버전용으로 바꾸거나 꺼 주세요.', '모드 탭 → 업데이트 확인을 해 보세요.'],
      action: 'mods'
    },
  (c) =>
    has(c, /Ticking (?:block )?entity|Ticking player|Exception ticking world/i) && {
      title: '월드 안의 무언가가 계속 오류를 내요',
      cause: (() => {
        const type = c.text.match(/(?:Entity Type|Block type|Name): ([^\n]+)/)?.[1]?.trim()
        const where = c.text.match(/(?:Entity's Exact location|Block location): ([^\n]+)/)?.[1]?.trim()
        return `특정 몹이나 블록이 움직일 때마다 오류가 나서 서버가 멈췄어요.${type ? `\n원인: ${type}` : ''}${where ? `\n위치: ${where}` : ''}`
      })(),
      fixes: ['그 몹·블록을 추가한 모드가 있으면 업데이트하거나 꺼 보세요.', '백업 탭에서 문제가 생기기 전 월드로 되돌릴 수 있어요.'],
      action: 'backup'
    },
  (c) =>
    has(c, HANG) && {
      title: HANG_TITLE,
      cause: HANG_HEAD + '\n' + HANG_TEXT[hangKind(c)],
      fixes: ['설정 → 성능에서 "멈춤 감지 시간"을 늘리거나 끄세요 (-1).', '메모리를 늘려 보세요.', '보이는 거리를 줄여 보세요.'],
      action: 'settings'
    },
  (c) =>
    // "RegionFile"·"corrupt"만으로는 정상 경고에도 걸려서, 월드 파일과 같이 나올 때만 본다
    (has(c, /Failed to load level|Exception reading [^\n]*level\.dat|Couldn't load chunk|Chunk file at [^\n]* is in the wrong location|(?:chunk|region|level\.dat)[^\n]*corrupt|corrupt[^\n]*(?:chunk|region|level\.dat)/i) || has(c, NBT_BROKEN)) && {
      title: '월드 파일이 손상됐을 수 있어요',
      cause: '월드 파일을 읽다가 오류가 났어요. 컴퓨터가 갑자기 꺼졌거나, 월드가 저장되는 중에 서버가 강제로 꺼지면 생겨요.',
      fixes: ['백업 탭에서 최근 백업으로 되돌려 보세요.', '백업이 없으면 설정 → 월드 리셋으로 새로 시작할 수 있어요.'],
      action: 'backup'
    },
  (c) =>
    // "DataFixer"는 정상 로그(Datafixer Bootstrap, datafixerupper.jar)에도 있어서 넣지 않는다
    has(c, /newer version of Minecraft|was last played in a newer|Invalid world version/i) && {
      title: '더 새 버전에서 쓰던 월드예요',
      cause: '이 월드는 서버보다 새 버전의 마인크래프트에서 저장됐어요. 새 버전의 월드는 옛 버전에서 열 수 없어요.',
      fixes: ['같은 버전(또는 더 새 버전)으로 서버를 새로 만들어 이 월드를 가져오세요.', '백업 탭에서 원래 월드로 되돌릴 수 있어요.'],
      action: 'backup'
    },
  (c) =>
    has(c, /StackOverflowError/) && {
      title: '모드끼리 무한 반복에 빠졌어요',
      cause: '어떤 처리가 끝없이 자기 자신을 불러서 멈췄어요. 모드끼리 부딪힐 때 자주 생겨요.',
      fixes: ['최근에 넣은 모드를 꺼 보세요.', '아래 의심 모드가 있으면 그것부터 꺼 주세요.'],
      action: 'mods'
    },
  (c) =>
    has(c, /Could not load (?:'|")?plugins[\\/][^\n]*|Error occurred while enabling|Plugin [^\n]* is not compatible|UnknownDependencyException/i) && {
      title: '플러그인 오류예요',
      cause: '플러그인 하나가 켜지다 오류를 냈어요. 다른 버전용이거나 필요한 플러그인이 없어요.',
      fixes: ['아래 의심 플러그인을 이 버전용으로 바꾸거나 꺼 주세요.', '플러그인 탭에서 업데이트 확인을 해 보세요.'],
      action: 'mods'
    },
  (c) =>
    !!(has(c, /Failed loading config file |ConfigLoadingException/) || /nightconfig\.core\.io\.ParsingException/.test(fatalPart(c))) ? {
      title: '모드 설정 파일이 깨졌어요',
      cause: '모드의 설정 파일을 읽지 못했어요. 컴퓨터가 갑자기 꺼지면 이렇게 되기도 해요. 오류 내용에 나온 파일을 config 폴더에서 지우면 처음 값으로 새로 만들어져요.',
      fixes: ['오류 내용에 나온 설정 파일을 지우고 다시 켜 보세요.'],
      action: 'folder'
    } : null,
  (c) =>
    // 모드가 없는 서버에서는 나오지 않는 오류: 다른 버전용 모드이거나 모드끼리 버전이 어긋난 것
    // 서버를 멈춘 오류 뒤에 있을 때만 본다 (멀쩡한 모드 서버도 켤 때 ClassNotFoundException 경고를 많이 찍는다)
    fatalPart(c).match(/(?:java\.lang\.)?(?:NoSuchMethodError|NoSuchFieldError|AbstractMethodError|IncompatibleClassChangeError|NoClassDefFoundError|ClassNotFoundException)\b/) && {
      title: '모드 하나가 이 버전과 맞지 않아요',
      cause: '모드나 플러그인이 지금 없는 코드를 쓰려다 오류가 났어요. 다른 버전용 파일이거나, 같이 쓰는 모드의 버전이 서로 어긋난 거예요. 최근에 넣거나 업데이트한 것부터 확인해 보세요.',
      fixes: ['모드 탭 → 업데이트 확인을 해 보세요.'],
      action: 'mods'
    },
  // 위에서 원인을 못 찾았는데 월드를 불러오다 멈춘 경우 (서버는 이때도 "Failed to load datapacks"라고 찍는다)
  (c) =>
    has(c, /Failed to load datapacks|can't proceed with server load/i) && {
      title: '월드를 불러오지 못했어요',
      cause: '월드나 데이터팩을 읽다가 오류가 나서 서버를 켜지 못했어요. 정확한 원인은 아래 오류 내용에 있어요.',
      fixes: ['백업 탭에서 이전 월드로 되돌려 보세요.'],
      action: 'backup'
    }
]

// 모드 이름·ID를 로그에서 찾는다: Forge/Fabric 크래시 보고서의 "Suspected Mod(s)", Mixin 설정 이름, 패키지 이름
function suspectIds(c: Ctx): string[] {
  const ids = new Set<string>()
  const block = c.text.match(/Suspected Mods?:\s*([\s\S]{0,400}?)\n\s*\n/)
  if (block) for (const m of block[1].matchAll(/([\w .'-]+?) \(([\w-]+)\)/g)) ids.add(m[2].toLowerCase()), ids.add(m[1].trim().toLowerCase())
  for (const m of c.text.matchAll(/([\w-]+)\.mixins?\.json/gi)) ids.add(m[1].toLowerCase().replace(/[-_]?mixins?$/, ''))
  for (const m of c.text.matchAll(/Mod '([^']+)' \(([\w-]+)\)/g)) ids.add(m[2].toLowerCase())
  for (const m of c.text.matchAll(/(?:HARD_DEP|BREAKS?)\w* ([\w-]+) \S+ \{/g)) ids.add(m[1].toLowerCase())
  for (const m of c.text.matchAll(/(?:Could not load|enabling) (?:'|")?(?:plugins[\\/])?([\w .-]+?)(?:\.jar)?(?:'|")?(?:\s|$)/gi)) ids.add(m[1].toLowerCase())
  // 스택의 패키지 이름 (net.minecraft·java 등 기본 패키지는 뺀다)
  for (const m of c.text.matchAll(/\bat (?:knot\/\/)?(?:[\w$]+\.)*?([a-z][\w]{2,})\.[\w$.]+\(/g)) {
    const pkg = m[1].toLowerCase()
    if (!/^(net|java|javax|jdk|sun|com|org|io|it|cpw|mixin|fabricmc|minecraft|mojang|spongepowered|neoforged|minecraftforge|google|apache|lwjgl)$/.test(pkg)) ids.add(pkg)
  }
  // 모드 패키지는 "제작자.모드이름.…"(gvoper.gokis, dev.architectury)처럼 두 번째 칸에 모드 이름이 있는 경우가 많다
  for (const m of c.text.matchAll(/\bat (?:knot\/\/)?((?:[a-z][\w$]*\.){1,3})[A-Z]/g)) {
    const segs = m[1].split('.').filter(Boolean)
    if (/^(net|java|javax|jdk|sun|com|org|io|it|cpw)$/.test(segs[0]) && segs[1] !== 'architectury') continue
    for (const s of segs.slice(0, 2)) if (s.length >= 4 && !/^(dev|mods?|impl|api|common|core|client|server|util|utils|network|networking|event|events|fabric|forge|minecraft|mojang)$/.test(s)) ids.add(s.toLowerCase())
  }
  ids.delete('')
  return [...ids]
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '')

function matchInstalled(folderPath: string, ids: string[]): CrashSuspect[] {
  let installed: ReturnType<typeof mods.list> = []
  try {
    installed = mods.list(folderPath)
  } catch {
    return []
  }
  const out: CrashSuspect[] = []
  for (const m of installed) {
    const keys = [norm(m.title), norm(m.fileName.replace(/[-_+]?\d[\w.+-]*\.jar$/i, '').replace(/\.jar$/i, ''))]
    if (ids.some((id) => norm(id).length >= 3 && keys.some((k) => k === norm(id) || (norm(id).length >= 5 && k.includes(norm(id))))))
      out.push({ title: m.title, fileName: m.fileName, enabled: m.enabled })
  }
  return out.slice(0, 5)
}

function newestReport(folderPath: string, since: number): string | null {
  const dir = path.join(folderPath, 'crash-reports')
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.txt'))
      .map((f) => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .filter((x) => x.t >= since - 1000)
      .sort((a, b) => b.t - a.t)
    return files[0]?.f ?? null
  } catch {
    return null
  }
}

// 자바가 튕기면 서버 폴더에 남기는 hs_err_pid….log의 앞부분. 뒤쪽에는 컴퓨터 환경 변수(사용자 이름 등)가 있어서 읽지 않는다.
// 메모리 상태 줄은 뒤쪽에 있어도 원인을 가리는 데 꼭 필요해서 그 줄만 가져온다
const JVM_LINES = 70
export function jvmCrash(folderPath: string, since = 0): { name: string; at: number; text: string } | null {
  try {
    const newest = fs
      .readdirSync(folderPath)
      .filter((f) => /^hs_err_pid\d+\.log$/.test(f))
      .map((f) => ({ f, t: fs.statSync(path.join(folderPath, f)).mtimeMs }))
      .filter((x) => x.t >= since - 1000)
      .sort((a, b) => b.t - a.t)[0]
    if (!newest) return null
    const lines = fs.readFileSync(path.join(folderPath, newest.f), 'utf8').split(/\r?\n/)
    const end = lines.findIndex((l) => /^-+ {2}P R O C E S S/.test(l))
    const head = lines.slice(0, Math.min(end === -1 ? JVM_LINES : end, JVM_LINES))
    const memory = lines.filter((l) => /^(Memory: |TotalPageFile size |current process (WorkingSet|commit charge))/.test(l)).slice(0, 4)
    return { name: newest.f, at: newest.t, text: [...head, ...memory].join('\n').trim() }
  } catch {
    return null
  }
}

// 켜진 채로 있다가 오류 한 줄 없이 끝났는지 (보고서도, 자바 튕김 파일도 없을 때만 부른다)
const endedSilently = (log: string[]): boolean => !log.slice(-40).some((l) => /\bat [\w$./]+\(|Exception|Error\b|\/(?:ERROR|FATAL)\]| (?:ERROR|FATAL)\]|Stopping (?:the )?server/.test(l))

// 사람이 읽을 만한 오류 줄 몇 개
function excerptOf(c: Ctx): string {
  const lines = c.text.split(/\r?\n/)
  const i = lines.findIndex((l) => /Description:|Exception|Error:|ERROR\]|FATAL/.test(l))
  return (i === -1 ? lines.slice(-8) : lines.slice(i, i + 8)).map((l) => l.slice(0, 220)).join('\n').trim()
}

// "from pack file/이름" → 월드의 datapacks 폴더 안 이름
const dataPacksOf = (c: Ctx): string[] => [...new Set([...c.text.matchAll(/from pack file\/([^\s:,)]+)/g)].map((m) => m[1]))].slice(0, 5)

export function disableDatapack(folderPath: string, name: string): void {
  if (getState(folderPath) !== 'stopped') throw new Error('서버를 끈 다음에 할 수 있어요.')
  if (!name || /[\\/]|\.\./.test(name)) throw new Error('잘못된 데이터팩 이름이에요.')
  const world = path.join(folderPath, readProperties(folderPath)['level-name'] || 'world')
  const from = path.join(world, 'datapacks', name)
  if (!fs.existsSync(from)) throw new Error('데이터팩을 찾을 수 없어요.')
  const toDir = path.join(world, 'datapacks-disabled') // 지우지 않고 옮겨 둬서 되살릴 수 있다
  fs.mkdirSync(toDir, { recursive: true })
  fs.renameSync(from, path.join(toDir, name))
}

// 켜진 채로 있는데 플레이어가 들어오는 순간 모드가 오류를 내서 못 들어오는 경우 ("Couldn't place player in world").
// 서버는 안 꺼지니 튕김 분석에 안 걸린다. 오류 아래 스택에서 모드를 찾아 알려 준다
export interface JoinFailure {
  title: string
  cause: string
  suspects: CrashSuspect[]
  fix?: string // 없으면 모드 쪽 해결 안내
}
export function analyzeJoinFailure(folderPath: string, log: string[]): JoinFailure | null {
  const i = log.map((l) => JOIN_ERROR.test(l)).lastIndexOf(true)
  if (i === -1) return null
  const block = log.slice(i, i + 40)
  // 오류 한 건의 스택만 읽는다 ("at ..." 줄이 끝나는 곳까지)
  const end = block.findIndex((l, k) => k > 0 && !/^\s*(at |\.\.\.|Caused by|java\.|[\w.$]+(?:Exception|Error))/.test(l))
  const text = block.slice(0, end === -1 ? block.length : end).join('\n')
  // 모드가 아니라 월드·플레이어 파일이 깨져서 못 들어오는 경우 (컴퓨터가 갑자기 꺼진 뒤 계속 떨어지기만 하는 등)
  if (NBT_BROKEN.test(text)) {
    return {
      title: '플레이어나 월드 파일이 깨졌어요',
      cause: '들어오는 사람의 저장 파일(playerdata)이나 월드 파일을 읽다가 깨진 걸 찾았어요. 컴퓨터가 갑자기 꺼지거나 서버가 강제로 꺼질 때 저장 중이던 파일이 깨질 수 있어요.',
      suspects: [],
      fix: '백업 탭에서 최근 백업으로 되돌려 보세요. (서버를 켤 때마다 자동으로 백업해 둬요)'
    }
  }
  const suspects = matchInstalled(folderPath, suspectIds({ text, report: null }))
  const names = suspects.map((s) => s.title)
  return {
    title: '플레이어가 들어오는 순간 모드가 오류를 내요',
    cause: names.length
      ? `${names.join(', ')} 모드가 플레이어가 들어올 때 오류를 내서 접속이 거부돼요. 서버는 꺼지지 않지만 이 모드가 있는 동안은 들어올 수 없어요. 모드 쪽 문제라서 아래처럼 해 보세요.`
      : '모드 하나가 플레이어가 들어올 때 오류를 내서 접속이 거부돼요. 정확한 모드는 콘솔의 오류 줄에서 찾을 수 있어요.',
    suspects
  }
}

// 월드에는 있는데 지금 없는 모드 (포지가 묻기 전에 찍는 "Missing minecraft:blocks:" 아래의 "모드이름:블록" 줄에서 읽는다)
// off: 그중 설치돼 있지만 꺼 둔 것 (다시 켜기만 하면 된다)
export function missingWorldMods(folderPath: string, log: string[]): { ids: string[]; off: string[] } {
  const ids = new Set<string>()
  let inList = false
  for (const l of log) {
    if (/^Missing [\w.-]+:[\w./-]+:\s*$/.test(l)) inList = true
    else if (inList) {
      const m = /^\s+([a-z0-9_.-]+):\S+\s*$/i.exec(l)
      if (m) ids.add(m[1].toLowerCase())
      else if (l.trim()) inList = false
    }
  }
  ids.delete('minecraft')
  const list = [...ids]
  return { ids: list, off: matchInstalled(folderPath, list).filter((m) => !m.enabled).map((m) => m.title) }
}

// 종료 번호로만 알 수 있는 것 (윈도우). 로그에서 원인을 못 찾았을 때만 본다
function byExitCode(code: number | null): ReturnType<Rule> {
  const n = code == null ? null : code >>> 0
  if (n === 0x40010004 || n === 0xc000013a || n === 0xc000026b)
    return {
      title: '컴퓨터가 꺼지거나 로그아웃되면서 서버도 꺼졌어요',
      cause: '윈도우가 꺼지거나 다시 시작하거나 로그아웃하면서 서버를 같이 껐어요. 컴퓨터를 끄기 전에 서버를 먼저 끄면 월드가 안전하게 저장돼요.',
      fixes: ['컴퓨터를 끄기 전에 서버를 먼저 꺼 주세요.']
    }
  if (n === 0xc0000005 || n === 0xc0000409 || n === 0xc0000374 || n === 0xc000001d)
    return {
      title: '자바가 오류로 꺼졌어요',
      cause: '마인크래프트 서버가 아니라 서버를 돌리는 자바 프로그램이 튕겼어요. 최근에 넣은 모드나 플러그인을 꺼 보고, 그래도 자꾸 튕기면 버그 제보로 로그를 보내 주세요.',
      fixes: ['최근에 넣은 모드·플러그인을 꺼 보세요.']
    }
  return null
}

// 통계용 단서: 정해 둔 오류 이름만 고른다 (모드 이름이나 로그 내용이 섞이지 않게)
const CLUES: [RegExp, string][] = [
  [/NullPointerException/, 'npe'],
  [/ConcurrentModificationException/, 'cme'],
  [/IllegalStateException/, 'illegal-state'],
  [/IllegalArgumentException/, 'illegal-arg'],
  [/IndexOutOfBounds/, 'index'],
  [/ClassCastException/, 'cast'],
  [/ExceptionInInitializerError/, 'init'],
  [/AccessDeniedException|FileSystemException/, 'file-access'],
  [/NoSuchFileException|FileNotFoundException/, 'file-missing'],
  [/UnknownHostException|ConnectException|SocketTimeoutException|SSLHandshakeException/, 'network'],
  [/JsonSyntaxException|JsonParseException|MalformedJsonException/, 'json'],
  [/YAMLException|snakeyaml/, 'yaml'],
  [/Exception\b|Error:/, 'exception']
]
// 서버를 멈춘 오류에서 먼저 찾는다 (켤 때 지나간 상관없는 경고를 단서로 보내지 않게)
const clueOf = (c: Ctx, code: number | null): string => (CLUES.find(([re]) => re.test(fatalPart(c))) ?? CLUES.find(([re]) => re.test(c.text)))?.[1] ?? (code === 0 ? 'exit0' : code === 1 ? 'exit1' : code == null ? 'nocode' : 'exitx')

// 컴퓨터가 절전에서 깨어난 때 (index.ts가 알려 준다)
let wokeAt = 0
export const noteWake = (at = Date.now()): void => void (wokeAt = at)
const AFTER_WAKE_MS = 3 * 60_000

export function analyzeCrash(folderPath: string, log: string[], startedAt: number, wasRunning = false, code: number | null = null): CrashAnalysis {
  const reportPath = newestReport(folderPath, startedAt)
  let report: string | null = null
  try {
    report = reportPath ? fs.readFileSync(reportPath, 'utf8').slice(0, 200_000) : null
  } catch {
    report = null
  }
  const jvm = jvmCrash(folderPath, startedAt)
  const c: Ctx = { text: [...log.slice(-300), report ?? '', jvm?.text ?? ''].join('\n'), report }
  const silent = wasRunning && !report && !jvm && endedSilently(log)
  const hung = has(c, HANG) && Date.now() - wokeAt < AFTER_WAKE_MS
  const found: ReturnType<Rule> = hung
    ? { title: '컴퓨터가 절전에서 깨어나면서 서버가 꺼졌어요', cause: HANG_TEXT.sleep, fixes: ['윈도우 설정 → 전원에서 절전을 꺼 주세요.'] }
    : RULES.map((r) => r(c)).find(Boolean) || byExitCode(code)
  const unknown = !found
  const clue = found ? (found.title === HANG_TITLE ? hangKind(c) : undefined) : silent ? 'silent' : clueOf(c, code)
  const base = found ?? (silent ? {
    title: '서버가 이유를 남기지 않고 꺼졌어요',
    cause: '오류가 하나도 찍히지 않고 갑자기 끝났어요. 다른 프로그램(작업 관리자, 백신, PC 최적화 프로그램 등)이 자바를 강제로 껐거나, 컴퓨터 메모리가 모자랐을 때 이럴 수 있어요.',
    fixes: ['PC 최적화·메모리 정리 프로그램을 쓰고 있으면 잠시 끄고 해 보세요.', '작업 관리자 → 성능에서 메모리가 거의 다 찼는지 보세요. 찼으면 안 쓰는 프로그램을 꺼 주세요.', '백신의 차단 기록에 java.exe가 있는지 확인해 보세요.']
  } : {
    title: '서버가 갑자기 꺼졌어요',
    cause: report ? '서버가 오류로 멈췄어요. 정확한 원인은 아래 오류 내용과 크래시 보고서에 있어요.' : '서버가 오류 코드와 함께 꺼졌어요.',
    fixes: ['최근에 넣은 모드·플러그인이나 바꾼 설정이 있으면 되돌려 보세요.', '다시 켜도 같으면 백업 탭에서 이전 월드로 되돌려 보세요.']
  })
  const suspects = matchInstalled(folderPath, suspectIds(c))
  // 필요한 모드가 이미 설치돼 있으면(버전 문제) 그 파일을 적어 둔다 → 창에서 업데이트 버튼
  const deps = depsOf(c).map((d) => ({ ...d, installedFile: matchInstalled(folderPath, [d.id])[0]?.fileName }))
  return { ...base, suspects, deps, datapacks: dataPacksOf(c), reportPath, excerpt: excerptOf(c), ...(unknown && { unknown }), ...(clue && { clue }) }
}
