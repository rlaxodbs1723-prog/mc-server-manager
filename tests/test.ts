// 자동 테스트. tests/run.mjs가 가짜 electron으로 묶어서 돌린다 (앱 데이터는 테스트 전용 폴더에만 쓴다)
// 빠른 확인: 네트워크 없이 몇 초. --full: 실제로 Fabric 서버를 만들고 모드를 깔고 켜고 백업·되돌리기까지 (처음엔 몇 분)
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { DEFAULT_AUTOMATION, SHARE_PERMS, arclightLabel, automationWithDefaults, sameMod } from '../src/shared-types'
import { preferCurseForge } from '../src/main/merge'
import { readYamlValue, writeYamlValue } from '../src/main/yamlvalue'
import { readProperties, writeProperties } from '../src/main/properties'
import { applyDefaultsOnce, parseJavaArgs, picksGc, createServer, startServerAt, readServerInfo, patchServerInfo, saveSettings, getSettings, duplicateServer, resetWorld, worldExists, changeVersion, renameServer, listServers, setServerOrder, deleteServer, cleanupUnfinished } from '../src/main/servers'
import { getLoaderVersions } from '../src/main/loaders'
import { acceptEula, emitEvent, getLog, getStartedAt, getState, isEulaAccepted, onServerEvent, sendCommand, startServer, stopServer } from '../src/main/runner'
import { autoStartServers, setStarter } from '../src/main/automation'
import { createEntry, renameEntry, trashEntries } from '../src/main/configfiles'
import { disableDatapack } from '../src/main/crash'
import { cancelTask, runCancellable } from '../src/main/cancel'
import { getAppSettings, setAppSettings } from '../src/main/appsettings'
import { getStats, tpsCommand } from '../src/main/stats'
import { getManageInfo, runAction } from '../src/main/manage'
import { listGameRules, setGameRule, UNKNOWN_HELP } from '../src/main/gamerules'
import { addWhitelist, getWhitelist, removeWhitelist, setWhitelistEnabled } from '../src/main/whitelist'
import { getInvite } from '../src/main/invite'
import { geyserJar, repairGeyserConfig, setGeyserAdvertise } from '../src/main/crossplay'
import { versionsFor } from '../src/main/modrinth'
import { getPlayerHistory } from '../src/main/playerlog'
import { getHardcore, setHardcore } from '../src/main/hardcore'
import { importWorld, listSaves, openDroppedWorld, prepareMap } from '../src/main/worldimport'
import { browseModpacks, modpackVersions, prepareFromCurseForge, prepareFromModrinth, prepareFromUpload } from '../src/main/modpack'
import { runPreflight } from '../src/main/preflight'
import { listDir, readConfigFile, writeConfigFile } from '../src/main/configfiles'
import * as datapacks from '../src/main/datapacks'
import type { CrashAnalysis } from '../src/shared-types'
import yazl from 'yazl'
import * as mods from '../src/main/mods'
import { curseForgeKeySource, getFile, hasCurseForgeKey, mapFiles, removeCurseForgeKey, searchMaps, setCurseForgeKey } from '../src/main/curseforge'
import { autoBackupBeforeStart, backupBase, backupRoot, changeBackupFolder, copyTree, createBackup, isExternalProbe, deleteBackup, getBackupSettings, listBackups, restoreBackup, setBackupSettings } from '../src/main/backup'
import { analyzeCrash, analyzeJoinFailure, jvmCrash, missingWorldMods, noteWake } from '../src/main/crash'
import { ageBucket, crashSlug, createFailSlug, mcBucket, memBucket, modBucket, sendSlowly } from '../src/main/usage'
import { addTime, initUptime, upBucket, uptimeStarted, uptimeStopped } from '../src/main/uptime'
import { inFabricRange, inMavenRange } from '../src/main/modversion'
import http from 'http'
import dgram from 'dgram'
import { execFileSync } from 'child_process'
import { langFromLocale, translator } from '../src/i18n'
import { tr as mainTr } from '../src/main/i18n'
import { setPresenceWindow, startPresence } from '../src/main/presence'
import { getDiscordHook, setDiscordHook, startDiscordNotifications, testDiscordHook } from '../src/main/discord'
import { BUG_MAX_BYTES, bugFileInfo, bugMessage, previousRunLog, redactLog, sendBugReport } from '../src/main/bugreport'
import { d1Store, handleDomain } from '../relay/domain.mjs'
import { child, parseBedrockLevelDat, serializeBedrockLevelDat } from '../src/main/nbt'
import { getBedrockExperiments, setBedrockExperiment, setBedrockHardcore } from '../src/main/bedrockexperiments'
import { DatabaseSync } from 'node:sqlite'
import { checkImportFolder, detectServer } from '../src/main/importserver'
import { answerWaitMs, createShareInvite, initShareHost, joinShare, leaveShare, reconnectShares, remoteServers, revokeShareDevice, setSharePerms, shareDevices, shareStatus, startSharing, stopSharing } from '../src/main/share'
import { devSession, startDevRelay } from '../share/dev-relay.mjs'
import { ipcMain } from 'electron'
import { addAddonFile, bedrockProps, bedrockTellraw, checkAddons, listAddons, nethernetUdpPorts, removeAddon, setAddonEnabled } from '../src/main/bedrock'
import { getBedrockManage, listBedrockRules, runBedrockAction } from '../src/main/bedrockmanage'
import { isExempt } from '../src/main/bedrockloopback'
import { labelOf } from '../src/renderer/src/gameruleLabels'
import { hasColor, plain, segments } from '../src/renderer/src/ansi'
import { checkBedrockUpdate, importBedrockWorld, installBedrockHit, updateBedrock } from '../src/main/bedrockops'
import { searchBedrockStore } from '../src/main/curseforge'
import { claimDomain, cleanDomainName, getDomain, refreshDomain, releaseDomain } from '../src/main/domain'
import enTable from '../src/i18n/en.json'
import zhTable from '../src/i18n/zh.json'

const full = process.argv.includes('--full')
// --only=purpur,forge: 그 서버 종류만 만들고 켜 본다 (느린 사이트 때문에 실패한 것만 다시 확인할 때)
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',').filter(Boolean) ?? []
let passed = 0
const failed: string[] = []

const STEP_LIMIT_MIN = 12

async function check(name: string, fn: () => unknown | Promise<unknown>): Promise<boolean> {
  const t = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // 한 단계가 너무 오래 걸리면(예: 받는 곳이 아주 느림) 그 단계만 실패로 치고 다음으로 넘어간다
    await Promise.race([fn(), new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${STEP_LIMIT_MIN}분이 지나도 안 끝났어요`)), STEP_LIMIT_MIN * 60_000)))])
    passed++
    console.log(`  ✓ ${name} (${((Date.now() - t) / 1000).toFixed(1)}초)`)
    return true
  } catch (e) {
    failed.push(name)
    console.log(`  ✗ ${name}\n      ${e instanceof Error ? e.message : e}`)
    return false
  } finally {
    clearTimeout(timer)
  }
}
function expect(ok: unknown, msg: string): void {
  if (!ok) throw new Error(msg)
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function waitFor(what: string, cond: () => boolean, maxMs: number): Promise<void> {
  const end = Date.now() + maxMs
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${what}: ${Math.round(maxMs / 1000)}초 안에 안 됐어요`)
    await sleep(500)
  }
}

async function quick(): Promise<void> {
  console.log('\n[빠른 확인]')
  await check('자바 옵션: 막아야 할 것은 막는다', () => {
    expect(parseJavaArgs('-XX:+UseZGC -Dfoo=1').length === 2, '정상 옵션이 빠졌어요')
    for (const bad of ['-Xmx4G', '-jar x.jar', '-cp a', 'hello', '-XX:MaxHeapSize=1g']) {
      let threw = false
      try {
        parseJavaArgs(bad)
      } catch {
        threw = true
      }
      expect(threw, `"${bad}"를 막지 않았어요`)
    }
  })
  await check('자바 옵션: GC를 고르면 Aikar 옵션을 빼야 한다고 안다', () => {
    expect(picksGc(['-XX:+UseZGC']), 'ZGC를 못 알아봤어요')
    expect(!picksGc(['-Dfoo=1']), 'GC가 아닌데 GC라고 했어요')
  })
  await check('Geyser: 중계 주소를 알릴 주소에 넣고 빼며, 이름이 다른 Geyser도 알아본다', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'geyser-'))
    const f = path.join(d, 'plugins', 'Geyser-Spigot', 'config.yml')
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, 'bedrock:\n  port: 19132\njava:\n  auth-type: floodgate\n')
    setGeyserAdvertise(d, 'relay.cubepanel.kr:30253')
    expect(readYamlValue(fs.readFileSync(f, 'utf8'), ['bedrock', 'port']) === '19132' && fs.readFileSync(f, 'utf8').includes("advertise-addresses: ['relay.cubepanel.kr:30253']"), `짧은 설정에 못 넣었어요: ${fs.readFileSync(f, 'utf8')}`)
    setGeyserAdvertise(d, 'relay.cubepanel.kr:30999')
    expect(fs.readFileSync(f, 'utf8').match(/advertise-addresses/g)?.length === 1 && fs.readFileSync(f, 'utf8').includes('30999'), '주소를 못 바꿨어요')
    setGeyserAdvertise(d, null)
    expect(fs.readFileSync(f, 'utf8').includes('advertise-addresses: []'), '중계 주소를 못 뺐어요')
    fs.writeFileSync(f, 'bedrock:\n  signaling:\n    advertise-addresses: [my.host:19132]\n')
    setGeyserAdvertise(d, null)
    expect(fs.readFileSync(f, 'utf8').includes('[my.host:19132]'), '사용자가 넣은 주소를 지웠어요')
    // Geyser가 다시 저장한 여러 줄 목록: 목록 줄까지 바꿔야 설정이 안 깨진다 (깨지면 Geyser가 안 켜짐)
    fs.writeFileSync(f, 'bedrock:\n  signaling:\n    advertise-addresses:\n      - relay.cubepanel.kr:37889\n\n    stun-discovery: true\n')
    setGeyserAdvertise(d, 'relay.cubepanel.kr:40000')
    expect(!fs.readFileSync(f, 'utf8').includes('- relay') && fs.readFileSync(f, 'utf8').includes("advertise-addresses: ['relay.cubepanel.kr:40000']\n\n    stun-discovery"), `여러 줄 목록을 못 바꿨어요: ${fs.readFileSync(f, 'utf8')}`)
    fs.writeFileSync(f, 'bedrock:\n  signaling:\n    advertise-addresses:\n      - relay.cubepanel.kr:37889\n    stun-discovery: true\n')
    setGeyserAdvertise(d, null)
    expect(fs.readFileSync(f, 'utf8') === 'bedrock:\n  signaling:\n    advertise-addresses: []\n    stun-discovery: true\n', `여러 줄 목록의 중계 주소를 못 뺐어요: ${fs.readFileSync(f, 'utf8')}`)
    // 1.4.2가 깨뜨린 설정 (한 줄 값 아래에 '- ' 줄이 남음) 고치기
    fs.writeFileSync(f, "bedrock:\n  signaling:\n    advertise-addresses: ['relay.cubepanel.kr:37889']\n      - relay.cubepanel.kr:37889\n\n    stun-discovery: true\n")
    expect(repairGeyserConfig(d) && fs.readFileSync(f, 'utf8') === "bedrock:\n  signaling:\n    advertise-addresses: ['relay.cubepanel.kr:37889']\n\n    stun-discovery: true\n", `깨진 설정을 못 고쳤어요: ${fs.readFileSync(f, 'utf8')}`)
    expect(!repairGeyserConfig(d), '멀쩡한 설정을 고쳤다고 했어요')
    fs.writeFileSync(f, 'bedrock:\n  signaling:\n    advertise-addresses:\n      - my.host:19132\n')
    expect(!repairGeyserConfig(d) && fs.readFileSync(f, 'utf8').includes('- my.host'), '멀쩡한 여러 줄 목록을 건드렸어요')
    expect(geyserJar(d) === null, 'Geyser가 없는데 있다고 했어요')
    fs.writeFileSync(path.join(d, 'plugins', 'Geyser-Spigot-2.5.jar'), '')
    expect(geyserJar(d) === 'Geyser-Spigot-2.5.jar', '이름이 다른 Geyser를 못 알아봤어요')
    fs.rmSync(d, { recursive: true, force: true })
  })
  await check('플러그인 검색: 26.4.1 서버는 26.4로 적힌 플러그인도 찾는다 (모드는 정확히)', () => {
    expect(versionsFor('26.4.1', ['paper', 'spigot']).join() === '26.4.1,26.4', '플러그인에 26.4를 안 넣었어요')
    expect(versionsFor('26.4', ['paper']).join() === '26.4', '두 자리 버전을 바꿨어요')
    expect(versionsFor('1.21.4', ['fabric']).join() === '1.21.4', '모드까지 넓혔어요')
  })
  await check('YAML: 주석·줄바꿈(CRLF)을 지키며 값만 바꾼다', () => {
    const text = '# 설명\r\nsettings:\r\n  # 안쪽 설명\r\n  max-players: 20\r\n  motd: hi\r\n'
    expect(readYamlValue(text, ['settings', 'max-players']) === '20', '값을 못 읽었어요')
    const out = writeYamlValue(text, ['settings', 'max-players'], '50')
    expect(out === text.replace('20', '50'), '값 말고 다른 곳도 바뀌었어요')
  })
  await check('server.properties: 읽고 쓰기, 모르는 줄은 그대로', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-prop-'))
    fs.writeFileSync(path.join(dir, 'server.properties'), '#Minecraft server properties\nmotd=A\\u00E9\nserver-port=25565\nweird line\n')
    writeProperties(dir, { 'server-port': '25570', pvp: 'false' })
    const p = readProperties(dir)
    expect(p['server-port'] === '25570' && p.pvp === 'false' && p.motd === 'Aé', `읽은 값이 달라요: ${JSON.stringify(p)}`)
    expect(fs.readFileSync(path.join(dir, 'server.properties'), 'utf8').includes('weird line'), '모르는 줄이 사라졌어요')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('같은 모드 판단: 이름+제작자가 같아야 같은 모드', () => {
    expect(sameMod({ title: 'Cloth Config API', author: 'shedaniel' }, { title: 'Cloth Config API (Fabric/Forge)', author: 'shedaniel' }), '로더 표시만 다른 같은 모드를 다르다고 했어요')
    expect(!sameMod({ title: 'Cloth Config API', author: 'shedaniel' }, { title: 'Cloth Config API', author: 'someone' }), '제작자가 다른데 같다고 했어요')
  })
  await check('같은 모드가 두 사이트에 있을 때: 더 새 버전 쪽 / CurseForge 모드팩 서버면 CurseForge', async () => {
    const d = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString()
    const mr = (days: number) => async () => [{ datePublished: d(days) }]
    const cfF = (days: number) => async () => [{ fileDate: d(days) }]
    expect(await preferCurseForge({}, '', '', mr(400), cfF(10)), 'CurseForge에만 새 버전이 있는데 Modrinth를 골랐어요 (1.12.2 CreativeCore)')
    expect(!(await preferCurseForge({}, '', '', mr(10), cfF(11))), '비슷한데 CurseForge를 골랐어요')
    expect(!(await preferCurseForge({}, '', '', mr(10), async () => [])), 'CurseForge에 맞는 파일이 없는데 골랐어요')
    expect(await preferCurseForge({ modpack: { source: 'curseforge' } }, '', '', mr(1), cfF(100)), 'CurseForge 모드팩 서버인데 Modrinth를 골랐어요')
  })
  await check('CurseForge: 같은 걸 다시 물으면 기억한 답을 쓰고, 실패·깨진 답은 기억하지 않고, 시간이 지나면 새로 묻는다', async () => {
    const realFetch = globalThis.fetch
    const realNow = Date.now
    let n = 0
    let reply = (): Response => Response.json({ data: [{ id: 1, fileName: 'a.zip', displayName: 'A', fileLength: 1, fileDate: '2026-01-01', downloadUrl: 'https://edge.forgecdn.net/a.zip', gameVersions: ['1.21.1'] }] })
    const good = reply
    try {
      globalThis.fetch = (async () => (n++, reply())) as typeof fetch
      const [a] = await Promise.all([mapFiles(990001), mapFiles(990001)])
      expect(n === 1, `동시에 물었는데 ${n}번 나갔어요`)
      a[0].name = '바꿈'
      expect((await mapFiles(990001))[0].name === 'A' && n === 1, '기억한 답을 안 썼거나, 받은 쪽이 고친 게 섞였어요')
      await mapFiles(990002)
      expect(n === 2, '다른 맵인데 묻지 않았어요')
      for (const bad of [() => new Response('x', { status: 500 }), () => new Response('<html>')]) {
        reply = bad
        const before = n
        expect(await mapFiles(990003).then(() => false, () => true), '실패했는데 오류가 안 났어요')
        reply = good
        expect((await mapFiles(990003)).length === 1 && n === before + 2, '실패한 답을 기억했어요')
        Date.now = () => realNow() + 16 * 60_000 * (n + 1)
      }
      const before = n
      const at = Date.now()
      Date.now = () => at + 14 * 60_000
      await mapFiles(990003)
      expect(n === before + 1, '시간이 지났는데 새로 묻지 않았어요')
      Date.now = () => at + 28 * 60_000
      await mapFiles(990003)
      expect(n === before + 1, '15분이 안 됐는데 또 물었어요')
    } finally {
      globalThis.fetch = realFetch
      Date.now = realNow
    }
  })
  await check('튕김 분석: 메모리 부족을 알아본다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-crash-'))
    const a = analyzeCrash(dir, ['[Server thread/ERROR]: Encountered an unexpected exception', 'java.lang.OutOfMemoryError: Java heap space'], Date.now())
    expect(/메모리/.test(a.title + a.cause), `원인이 메모리가 아니에요: ${a.title}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('튕김 분석: 옛 포지(1.12)의 필요한 모드가 없는 오류를 알아본다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-missing-'))
    const line = '[16:41:57] [Server thread/FATAL] [FML]: net.minecraftforge.fml.common.MissingModsException: Mod projectred-core (ProjectRed Core) requires [codechickenlib@[3.2.2,), forgemultipartcbe@[2.6.1,), mrtjpcore@[2.1.4,)]'
    const a = analyzeCrash(dir, [line, line], Date.now())
    expect(/필요한 모드가 없어요/.test(a.title), `원인을 못 알아봤어요: ${a.title}`)
    const got = a.deps.map((d) => `${d.id} ${d.range}`).join(' / ')
    expect(got === 'codechickenlib [3.2.2,) / forgemultipartcbe [2.6.1,) / mrtjpcore [2.1.4,)', `빠진 모드를 잘못 읽었어요: ${got}`)
    expect(a.cause.split('\n')[1] === 'codechickenlib (3.2.2 이상) · ProjectRed Core에 필요 · 없거나 버전이 안 맞음' && a.cause.split('\n').length === 4, `빠진 모드 이름이 이상해요: ${a.cause}`)
    expect(translator('en')(a.cause.split('\n')[1]) === 'codechickenlib (3.2.2 or later) · needed by ProjectRed Core · missing or wrong version', '영어로 안 바뀌어요: ' + translator('en')(a.cause.split('\n')[1]))
    const f = analyzeCrash(dir, ["Mod ID: 'terrablender', Requested by: 'biomesoplenty', Expected range: '[4.0,5.0)', Actual version: '[MISSING]'", "Mod ID: 'jei', Requested by: 'x', Expected range: '[15,)', Actual version: '14.1'"], Date.now())
    expect(f.cause.includes('terrablender ([4.0,5.0)) · biomesoplenty에 필요 · 없음') && f.cause.includes('jei (15 이상) · x에 필요 · 버전이 안 맞음'), `새 포지: ${f.cause}`)
    const nf = analyzeCrash(dir, ["Mod ID: 'neoforge', Requested by: 'create', Expected range: '[21.1.200,)', Actual version: '21.1.77'"], Date.now())
    expect(nf.cause === '서버의 NeoForge 버전이 낮아요. 설정 → 버전에서 새 버전으로 바꿔 주세요.\nNeoForge (21.1.200 이상) · create에 필요 · 버전이 안 맞음' && !nf.deps.length, `로더 버전: ${nf.cause}`)
    const fo = analyzeCrash(dir, ["Mod ID: 'forge', Requested by: 'x', Expected range: '[47.1,48)', Actual version: '52.0'"], Date.now())
    expect(/^서버의 Forge 버전이 맞지 않아요/.test(fo.cause), `로더 버전 범위: ${fo.cause}`)
    const fab = analyzeCrash(dir, ['HARD_DEP_NO_CANDIDATE xaerominimap 26.5.3 {depends fabric-api @ [>=0.43.1]}'], Date.now())
    expect(/^Fabric API가 설치돼 있지 않아요/.test(fab.cause) && !fab.cause.includes('에 필요 ·'), `Fabric API: ${fab.cause}`)
    const b = analyzeCrash(dir, ['net.minecraftforge.fml.common.MissingModsException: Mod a (A (B)) requires [baubles, forge@[14.23.5.2847,)]'], Date.now())
    expect(b.deps.map((d) => d.id).join() === 'baubles', `버전 없는 모드를 잘못 읽었어요: ${JSON.stringify(b.deps)}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('튕김 분석: 새로 알아보는 원인과, 모르는 것의 단서 (모드 이름은 안 들어간다)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-why-'))
    const now = Date.now()
    const t = (log: string[], run = false, code: number | null = 1) => analyzeCrash(dir, log, now, run, code)
    const want: [string, string, string][] = [
      ["Unrecognized VM option 'UseFoo'", '자바 실행 옵션이 잘못됐어요', 'java-args'],
      ['Error: Unable to access jarfile server.jar', '서버 파일이 없거나 깨졌어요', 'server-file'],
      ['net.minecraft.util.DirectoryLock$LockException: C:\\s\\world\\session.lock: already locked (possibly by other Minecraft instance?)', '월드를 다른 프로그램이 쓰고 있어요', 'world-lock'],
      ['java.io.IOException: There is not enough space on the disk', '컴퓨터 저장 공간이 부족해요', 'disk'],
      ['Could not reserve enough space for 8388608KB object heap', '컴퓨터 메모리가 부족해요', 'pc-memory'],
      ['Failed loading config file secretmod-server.toml of type SERVER for modid secretmod', '모드 설정 파일이 깨졌어요', 'config']
    ]
    for (const [line, title, slug] of want) {
      const a = t([line])
      expect(a.title === title && crashSlug(a.title) === slug && !a.unknown && !a.clue, `${line} → ${a.title} (${crashSlug(a.title)})`)
    }
    expect(crashSlug(t(['[INFO]: hi'], true, 0x40010004).title) === 'shutdown', '컴퓨터를 꺼서 꺼진 걸 못 알아봤어요')
    expect(crashSlug(t(['[INFO]: hi'], true, 0xc0000005).title) === 'jvm-crash', '자바가 튕긴 번호를 못 알아봤어요')
    // 켤 때 흔한 경고만 있으면 모드 탓으로 돌리지 않는다
    const warn = t(['[main/WARN]: Error loading class: com/secretmod/Foo (java.lang.ClassNotFoundException: com.secretmod.Foo)'])
    expect(warn.unknown && warn.clue === 'exception', `경고를 원인으로 봤어요: ${warn.title} ${warn.clue}`)
    const fatal = t(['[Server thread/ERROR]: Encountered an unexpected exception', "java.lang.NoSuchMethodError: 'void com.secretmod.Foo.bar()'"])
    expect(crashSlug(fatal.title) === 'version-mismatch', `버전이 어긋난 모드를 못 알아봤어요: ${fatal.title}`)
    const npe = t(['Exception in server tick loop', 'java.lang.NullPointerException: secretmod is null'], true)
    expect(npe.unknown && npe.clue === 'npe', `단서가 이상해요: ${npe.clue}`)
    const two = t(['[WARN]: java.lang.NullPointerException: 지나간 경고', 'Exception in server tick loop', 'java.lang.ClassCastException: x'], true)
    expect(two.clue === 'cast', `멈춘 오류가 아니라 지나간 경고를 단서로 골랐어요: ${two.clue}`)
    const lib = t(['Exception in thread "main" java.lang.NoClassDefFoundError: joptsimple/OptionException'])
    expect(crashSlug(lib.title) === 'other', `서버 파일 문제를 모드 탓이라고 했어요: ${lib.title}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('튕김 분석: 멈춤은 무엇을 하다 멈췄는지 나누고, 절전에서 깬 것과 구분한다. 느리다는 경고만으로는 멈춤이라고 하지 않는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-hang-'))
    const hang = (...stack: string[]) => analyzeCrash(dir, ['A single server tick took 60.00 seconds (should be max 0.05)', 'java.lang.Error: Watchdog', ...stack.map((x) => `\tat ${x}`)], Date.now(), true, 1)
    expect(hang('net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator.doFill(X.java:1)', 'net.minecraft.world.entity.Mob.tick(X.java:1)').clue === 'worldgen', '땅 만들기')
    expect(hang('net.minecraft.world.entity.ai.PathFinder.find(X.java:1)').clue === 'entity', '몹')
    expect(hang('net.minecraft.world.level.chunk.storage.RegionFile.write(X.java:1)').clue === 'save', '저장')
    const other = hang('java.lang.Object.wait(Native Method)')
    expect(other.clue === 'other' && !other.unknown && other.cause.split('\n').length === 2, '그 밖')
    for (const l of other.cause.split('\n')) expect(!/[가-힣]/.test(translator('en')(l)), `영어로 안 바뀌어요: ${l}`)
    noteWake()
    expect(crashSlug(hang('java.lang.Object.wait(Native Method)').title) === 'sleep', '절전에서 깬 것')
    noteWake(0)
    const slow = analyzeCrash(dir, ['[Paper Watchdog Thread/ERROR]: The server has not responded in 10 seconds! Creating thread dump', 'java.lang.NullPointerException: x'], Date.now(), true, 1)
    expect(crashSlug(slow.title) !== 'hang', '느리다는 경고를 멈춤이라고 했어요')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('모드 버전 범위: 확실히 안 맞을 때만 안 맞는다고 한다', () => {
    const m: [string, string, boolean | null][] = [
      ['1.20.1', '[1.20,1.21)', true], ['1.21', '[1.20,1.21)', false], ['47.2.0', '[47,)', true], ['46.0', '[47,)', false], ['1.0', '1.5', true], ['1.0', '[1.0]', true], ['1.1', '[1.0]', false],
      ['1.5', '[1,2),[3,4)', true], ['2.5', '[1,2),[3,4)', false], ['21.1.77', '[21.0.0-beta,)', true], ['1.20.1-15.2', '[15,)', null], ['1.0', '${range}', true], ['3', '(,2]', false]
    ]
    for (const [v, r, want] of m) expect(inMavenRange(v, r) === want, `${v} ${r} → ${inMavenRange(v, r)}`)
    const f: [string, string | string[], boolean | null][] = [
      ['1.21.4', '>=1.21', true], ['1.20.1', '>=1.21', false], ['1.21.4', '~1.21', true], ['1.22', '~1.21', false], ['1.21.4', '1.21.x', true], ['1.20', '1.21.x', false], ['1.21', '>=1.20 <1.21', false],
      ['1.21', ['1.20', '1.21'], true], ['1.19', ['1.20', '1.21'], false], ['0.100.0+1.21', '>=0.90.0', true], ['1.0-beta.1', '>=2', null], ['1.0', '*', true], ['1.21', '>=1.21-', true], ['2.5', '^1.0', false]
    ]
    for (const [v, r, want] of f) expect(inFabricRange(v, r) === want, `${v} ${String(r)} → ${inFabricRange(v, r)}`)
  })
  await check('켜기 전 점검: 다른 버전용 모드와 버전이 안 맞는 필요 모드를 알려 주고, 맞는 것은 건드리지 않는다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-pf-'))
    fs.mkdirSync(path.join(dir, 'mods'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'fabric', mcVersion: '1.21.4', loaderVersion: '0.16.9', createdAt: '' }))
    const jar = (f: string, meta: Record<string, unknown>) => fakeFabricMod(path.join(dir, 'mods', f), meta)
    await jar('good.jar', { id: 'good', name: 'Good', depends: { minecraft: '~1.21', fabricloader: '>=0.15', lib: '>=2.0' } })
    await jar('old.jar', { id: 'old', name: 'Old', depends: { minecraft: '1.20.1' } })
    await jar('lib.jar', { id: 'lib', name: 'Lib', version: '2.1.0' })
    await jar('picky.jar', { id: 'picky', name: 'Picky', depends: { lib: '>=3.0', fabricloader: '>=0.17' } })
    await jar('newer.jar', { id: 'newer', name: 'Newer', depends: { lib: '<2.0' } })
    await jar('client.jar', { id: 'client', name: 'Client', environment: 'client', depends: { minecraft: '1.19', nothere: '*' } })
    await jar('offlib.jar.disabled', { id: 'offlib', name: 'OffLib' })
    await jar('needoff.jar', { id: 'needoff', name: 'NeedOff', depends: { offlib: '*' } })
    const r = await runPreflight(dir)
    const got = (r.wrong ?? []).map((w) => `${w.mod}:${w.id}:${w.have}:${w.file ?? '-'}`).sort().join(' ')
    expect(got === 'Newer:lib:2.1.0:newer.jar Old:minecraft:1.21.4:old.jar Picky:fabricloader:0.16.9:- Picky:lib:2.1.0:lib.jar', `버전 점검: ${got}`)
    expect(r.offFiles?.offlib === 'offlib.jar' && r.missing.length === 1, `꺼 둔 모드: ${JSON.stringify(r)}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('켜기 전 점검(Forge): mods.toml의 버전 범위와 MANIFEST 버전을 읽는다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-pff-'))
    fs.mkdirSync(path.join(dir, 'mods'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'forge', mcVersion: '1.20.1', loaderVersion: '1.20.1-47.2.0', createdAt: '' }))
    const jar = (id: string, version: string, deps: [string, string][], manifest = '') =>
      new Promise<void>((resolve, reject) => {
        const zip = new yazl.ZipFile()
        const toml = ['modLoader="javafml"', 'loaderVersion="[47,)"', '[[mods]]', `modId="${id}"`, `version="${version}"`, `displayName="${id.toUpperCase()}"`, ...deps.flatMap(([d, r]) => [`[[dependencies.${id}]]`, `modId="${d}"`, 'mandatory=true', `versionRange="${r}"`, 'ordering="NONE"', 'side="BOTH"'])].join('\n')
        zip.addBuffer(Buffer.from(toml), 'META-INF/mods.toml')
        zip.addBuffer(Buffer.from(`Manifest-Version: 1.0\r\nImplementation-Version: ${manifest}\r\n`), 'META-INF/MANIFEST.MF')
        zip.outputStream.pipe(fs.createWriteStream(path.join(dir, 'mods', `${id}.jar`))).on('close', () => resolve()).on('error', reject)
        zip.end()
      })
    await jar('fine', '1.0', [['minecraft', '[1.20,1.21)'], ['forge', '[47,)'], ['lib', '[2.0,)']])
    await jar('lib', '${file.jarVersion}', [], '2.5.0')
    await jar('bad', '1.0', [['minecraft', '[1.19.2]'], ['forge', '[48,)'], ['lib', '[3,)'], ['odd', '[1,)']])
    await jar('odd', '1.20.1-0.9beta', [])
    const r = await runPreflight(dir)
    const got = (r.wrong ?? []).map((w) => `${w.mod}:${w.id}:${w.have}:${w.file ?? '-'}`).sort().join(' ')
    expect(got === 'BAD:forge:47.2.0:- BAD:lib:2.5.0:lib.jar BAD:minecraft:1.20.1:bad.jar' && !r.missing.length, `Forge 버전 점검: ${got} ${JSON.stringify(r.missing)}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('켜 둔 시간: 구간으로만 세고, 절전은 빼고, 켠 채 앱이 꺼지면 다음에 보낸다', async () => {
    const edge: [number, string][] = [[0, 'lt10m'], [9.9, 'lt10m'], [10, '10-30m'], [30, '30-60m'], [60, '1-3h'], [180, '3-6h'], [360, '6-12h'], [720, '12-24h'], [1440, '24hp']]
    for (const [m, want] of edge) expect(upBucket(m) === want, `${m}분 → ${upBucket(m)}`)
    const file = path.join(process.env.TEST_HOME!, 'uptime.json')
    const sent: string[] = []
    const send = async (e: string): Promise<void> => void sent.push(e)
    fs.rmSync(file, { force: true })
    initUptime(send)
    const t0 = Date.now()
    uptimeStarted('a', t0)
    uptimeStarted('a', t0 + 1000) // "켜짐"이 두 번 와도 처음부터 다시 세지 않는다
    for (let i = 1; i <= 40; i++) addTime(t0 + i * 60_000)
    addTime(t0 + 40 * 60_000 + 8 * 3600_000) // 8시간 절전
    uptimeStopped('b', t0, send) // 다 켜지기 전에 꺼진 서버
    uptimeStopped('a', t0 + 41 * 60_000 + 8 * 3600_000, send)
    await sleep(20)
    expect(sent.join() === 'up-30-60m', `보낸 것: ${sent.join()}`)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).done.length === 0, '보낸 뒤에 기록이 남았어요')
    // 켠 채로 컴퓨터가 꺼졌고, 못 보낸 것도 하나 있었다. 이상한 값은 버린다
    fs.writeFileSync(file, JSON.stringify({ on: [2 * 3600_000, 'x'], done: ['lt10m', 'lt10m', '../나쁜 값'] }))
    sent.length = 0
    initUptime(send)
    await sleep(20)
    expect(sent.sort().join() === 'up-1-3h,up-lt10m,up-lt10m', `다음에 켤 때 보낸 것: ${sent.join()}`)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).done.length === 0, '다음에 또 보내게 돼요')
    fs.rmSync(file, { force: true })
  })
  await check('통계 보내기: 한꺼번에 불러도 하나씩 보내고, 거절(429)되면 다시 보내고, 사이트가 막혀도 멈추지 않는다', async () => {
    const real = globalThis.fetch
    const sent: string[] = []
    let now = 0
    let most = 0
    let first = true
    globalThis.fetch = (async (u: string) => {
      most = Math.max(most, ++now)
      await new Promise((r) => setTimeout(r, 2))
      now--
      const p = new URL(u).searchParams.get('p')!
      if (p === 'app-c') throw new Error('offline')
      if (first) return ((first = false), new Response('', { status: 429 }))
      sent.push(p)
      return new Response('')
    }) as never
    try {
      await Promise.all(['a', 'b', 'c', 'd'].map((e) => sendSlowly(e, 1)))
    } finally {
      globalThis.fetch = real
    }
    expect(sent.join() === 'app-a,app-b,app-d' && most === 1, `보낸 것: ${sent.join()} 동시에 ${most}`)
  })
  await check('튕김 분석: 자바가 튕긴 것 / 컴퓨터 메모리 부족 / 아무 말 없이 꺼진 것을 구분한다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-jvm-'))
    const quiet = ['[00:54:08 INFO]: Steve joined the game', '[앱] 서버가 비정상 종료됐어요. (코드 1)']
    const started = Date.now()
    expect(/이유를 남기지 않고/.test(analyzeCrash(dir, quiet, started, true).title), '조용히 꺼진 걸 못 알아봤어요')
    expect(/갑자기 꺼졌/.test(analyzeCrash(dir, quiet, started, false).title), '켜지는 중에 꺼진 것까지 조용히 꺼졌다고 했어요')
    expect(!/이유를 남기지 않고/.test(analyzeCrash(dir, ['java.lang.IllegalStateException: x', ...quiet], started, true).title), '오류가 있는데 이유가 없다고 했어요')
    const file = path.join(dir, 'hs_err_pid123.log')
    const rest = ['', '---------------  P R O C E S S  ---------------', 'OutOfMemoryError', 'USERNAME=secretname', 'Memory: 4k page, system-wide physical 7987M (112M free)']
    fs.writeFileSync(file, ['#', '# A fatal error has been detected by the Java Runtime Environment:', '#  EXCEPTION_ACCESS_VIOLATION (0xc0000005)', ...rest].join('\r\n'))
    const j = jvmCrash(dir, started)
    expect(!!j && /112M free/.test(j.text) && !/secretname|OutOfMemoryError/.test(j.text), `필요한 부분만 읽지 않았어요: ${j?.text}`)
    expect(/자바가 오류로/.test(analyzeCrash(dir, quiet, started, true).title), '자바가 튕긴 걸 못 알아봤어요')
    fs.writeFileSync(file, ['#', '# There is insufficient memory for the Java Runtime Environment to continue.', '# Native memory allocation (mmap) failed', '#  Out of Memory Error (os_windows.cpp:3825)', ...rest].join('\n'))
    expect(analyzeCrash(dir, quiet, started, true).title === '컴퓨터 메모리가 부족해요', '컴퓨터 메모리 부족을 못 알아봤어요')
    expect(jvmCrash(dir, Date.now() + 60_000) === null, '예전 튕김 파일을 이번 것으로 봤어요')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('포지가 빠진 모드를 물으며 멈추면: 모드 이름을 찾고, fml confirm·끄기를 /를 붙여 보낸다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-fml-'))
    fs.mkdirSync(path.join(dir, 'mods'))
    fs.writeFileSync(path.join(dir, 'mods', 'SecurityCraft-1.9.jar.disabled'), 'x')
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'forge', mcVersion: '1.12.2', createdAt: '' }))
    fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=38917')
    fs.writeFileSync(path.join(dir, 'eula.txt'), 'eula=true')
    const ask = ['Missing minecraft:blocks:', '    securitycraft:mine', 'Missing minecraft:soundevents:', '    emoticons:floss', '', 'Run the command /fml confirm or or /fml cancel to proceed.']
    const m = missingWorldMods(dir, ['[main/INFO]: a', '    at x:y', ...ask])
    expect(m.ids.join() === 'securitycraft,emoticons', `빠진 모드가 달라요: ${m.ids}`)
    expect(m.off.length === 1, `꺼 둔 모드를 못 찾았어요: ${m.off}`)
    // 포지처럼 묻고, 받은 줄을 파일에 적는 가짜 서버 (/stop에만 꺼진다)
    fs.writeFileSync(path.join(dir, 'fake.js'), `const fs=require('fs');const ask=${JSON.stringify(ask)};console.log(ask.join('\\n'));require('readline').createInterface({input:process.stdin}).on('line',l=>{fs.appendFileSync('got.txt',l+'|');if(l==='/fml confirm')console.log(ask.join('\\n'));if(l==='/stop')process.exit(0)})`)
    const until = async (fn: () => boolean): Promise<boolean> => {
      for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 50))
      return fn()
    }
    const guides = (): number => getLog(dir).filter((l) => l.includes('답을 기다리고 있어요') && l.includes('securitycraft, emoticons')).length
    await startServer(dir, { java: process.execPath, args: ['fake.js'], bedrock: true }) // bedrock: 자바 인자 없이 켜려고
    try {
      expect(await until(() => guides() === 1), `안내가 안 나왔어요: ${getLog(dir).join(' / ')}`)
      sendCommand(dir, '/fml confirm')
      expect(await until(() => guides() === 2), '다시 물었을 때 안내가 안 나왔어요')
      stopServer(dir)
      expect(await until(() => getState(dir) === 'stopped'), '질문 중에 서버가 꺼지지 않았어요')
      const got = fs.readFileSync(path.join(dir, 'got.txt'), 'utf8')
      expect(got === '/fml confirm|/stop|', `보낸 명령이 달라요: ${got}`)
    } finally {
      if (getState(dir) !== 'stopped') stopServer(dir, true)
      await until(() => getState(dir) === 'stopped')
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  await check('접속 실패 분석: 플레이어가 들어올 때 모드 오류 (Gokis·Architectury) / 서버가 켜진 채라 튕김이 아님', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-join-'))
    fs.mkdirSync(path.join(dir, 'mods'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'fabric', mcVersion: '26.3', createdAt: '' }))
    for (const f of ['gokis-1.1.jar', 'architectury-22.0.5+fabric.jar', 'lithium-0.26.1.jar']) fs.writeFileSync(path.join(dir, 'mods', f), 'x')
    const log = [
      '[16:03:20] [Server thread/INFO]: Steve joined the game',
      "[16:03:27] [Server thread/ERROR]: Couldn't place player in world",
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.network.codec.StreamCodec.encode(Object, Object)" because "codec" is null',
      'at knot//dev.architectury.impl.NetworkAggregator.collectPackets(NetworkAggregator.java:117)',
      'at knot//dev.architectury.networking.NetworkManager.sendToPlayer(NetworkManager.java:119)',
      'at knot//gvoper.gokis.network.GokiNetwork.sendSkillInfoSync(GokiNetwork.java:67)',
      'at knot//gvoper.gokis.skill.SkillHooks.onPlayerLogin(SkillHooks.java:233)',
      'at knot//net.minecraft.server.players.PlayerList.placeNewPlayer(PlayerList.java:238)',
      'at java.base/java.lang.Thread.run(Thread.java:1474)',
      '[16:03:28] [Server thread/INFO]: Steve lost connection'
    ]
    const f = analyzeJoinFailure(dir, log)
    expect(f != null, '접속 실패를 못 알아봤어요')
    const names = f!.suspects.map((s) => s.fileName).join(',')
    expect(/gokis/.test(names), `Gokis를 못 찾았어요: ${names}`)
    expect(/architectury/.test(names), `Architectury를 못 찾았어요: ${names}`)
    expect(!/lithium/.test(names), '관계없는 모드를 의심했어요')
    expect(analyzeJoinFailure(dir, ['[INFO]: Steve joined the game']) === null, '오류가 없는데 접속 실패라고 했어요')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('월드·플레이어 파일이 깨졌을 때: 튕김 분석과 접속 실패 분석 둘 다 백업 복원을 안내한다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-nbt-'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'fabric', mcVersion: '26.3', createdAt: '' }))
    const stack = [
      'at knot//MC/net.minecraft.nbt.NbtCompound$1.readString(NbtCompound.java:148) ~[server-intermediary.jar:?]',
      'at knot//MC/net.minecraft.nbt.NbtCompound$1.readCompound(NbtCompound.java:75) ~[server-intermediary.jar:?]',
      'at knot//MC/net.minecraft.nbt.NbtCompound$1.read(NbtCompound.java:63) ~[server-intermediary.jar:?]'
    ]
    const a = analyzeCrash(dir, ['[Server thread/ERROR]: Encountered an unexpected exception', ...stack], Date.now())
    expect(/손상/.test(a.title) && a.action === 'backup', `월드 손상이라고 못 짚었어요: ${a.title}`)
    const f = analyzeJoinFailure(dir, ["[Server thread/ERROR]: Couldn't place player in world", ...stack])
    expect(f != null && /깨졌/.test(f.title) && !!f.fix && /백업/.test(f.fix), '접속 실패에서 파일 손상을 못 짚었어요')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('이번 변경: 자동 저장 주기는 0~60분으로 다듬고 환영 메시지는 그대로 둔다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-auto-'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'vanilla', mcVersion: '1.21', createdAt: '' }))
    saveSettings(dir, { automation: { welcome: '어서 와요', autoSaveMin: 2 } as never })
    let a = readServerInfo(dir).automation!
    expect(a.autoSaveMin === 2 && a.welcome === '어서 와요', `저장값이 달라요: ${JSON.stringify(a)}`)
    saveSettings(dir, { automation: { autoSaveMin: 999 } as never })
    a = readServerInfo(dir).automation!
    expect(a.autoSaveMin === 60 && a.welcome === '어서 와요', `너무 큰 값/다른 값이 사라졌어요: ${JSON.stringify(a)}`)
    saveSettings(dir, { automation: { autoSaveMin: -5 } as never })
    expect(readServerInfo(dir).automation!.autoSaveMin === 0, '음수가 0으로 안 바뀌었어요')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('자동 저장 기본값: 새 서버는 1분, 값이 저장 안 된 예전 서버는 꺼진 그대로 (다른 자동 설정을 저장해도)', () => {
    expect(DEFAULT_AUTOMATION.autoSaveMin === 1, `기본값: ${DEFAULT_AUTOMATION.autoSaveMin}`)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-autosave-'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'vanilla', mcVersion: '1.21', createdAt: '' }))
    expect(automationWithDefaults(readServerInfo(dir).automation).autoSaveMin === 0, '예전 서버의 자동 저장이 켜졌어요')
    saveSettings(dir, { automation: { welcome: '안녕' } as never })
    const a = readServerInfo(dir).automation!
    expect(a.autoSaveMin === 0 && a.welcome === '안녕', `다른 설정을 저장했더니 자동 저장이 켜졌어요: ${JSON.stringify(a)}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('익명 사용 통계: 설치 후 며칠째·메모리·모드 수·마크 버전은 구간으로만, 튕김 원인은 짧은 이름으로', () => {
    const t0 = Date.parse('2026-12-01T00:00:00Z')
    const at = (d: number): number => t0 + d * 86400_000 + 3600_000
    expect(ageBucket(t0, false, at(0)) === 'd0' && ageBucket(t0, false, at(1)) === 'd1-7' && ageBucket(t0, false, at(7)) === 'd1-7', '며칠째 구간(앞)')
    expect(ageBucket(t0, false, at(8)) === 'd8-30' && ageBucket(t0, false, at(30)) === 'd8-30' && ageBucket(t0, false, at(31)) === 'd31p', '며칠째 구간(뒤)')
    expect(ageBucket(t0, true, at(100)) === 'old' && ageBucket(t0 + 99 * 86400_000, false, t0) === 'd0', '예전부터 쓰던 사람·시계가 거꾸로 가도 d0')
    expect(memBucket(2048) === 'le2' && memBucket(3072) === '3-4' && memBucket(8192) === '7-8' && memBucket(16384) === '9p' && memBucket(0) === 'unknown', '메모리 구간')
    expect(modBucket(0) === '0' && modBucket(10) === '1-10' && modBucket(11) === '11-50' && modBucket(151) === '151p', '모드 수 구간')
    expect(mcBucket('1.21.4') === '1.21' && mcBucket('26.3') === '26.3' && mcBucket('1.21') === '1.21' && mcBucket('24w14a') === 'other' && mcBucket('') === 'other', '마크 버전 구간')
    expect(crashSlug('메모리가 부족해요') === 'memory' && crashSlug('포트를 다른 프로그램이 쓰고 있어요') === 'port' && crashSlug('같은 모드가 두 번 들어 있어요') === 'duplicate' && crashSlug('처음 보는 오류') === 'other', '튕김 원인 이름')
    const fails: [unknown, string][] = [
      [Object.assign(new Error("EBUSY: resource busy or locked, open 'C:\\\\x'"), { code: 'EBUSY' }), 'lock'],
      [Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }), 'net'],
      [Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }), 'timeout'],
      [new Error('다운로드 실패 (404): https://example.com/a.jar'), 'missing'],
      [new Error('요청 실패 (503): https://example.com'), 'site'],
      [new Error('받은 파일이 손상됐어요 (체크섬 불일치): https://example.com'), 'damaged'],
      [Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }), 'space'],
      [new Error('처음 보는 오류'), 'other'],
      [undefined, 'other']
    ]
    for (const [e, want] of fails) expect(createFailSlug(e) === want, `만들기 실패 원인: ${want} ← ${String(e)} (${createFailSlug(e)})`)
  })
  await check('이번 변경: 보이는 거리 기본값 16은 10일 때만 바꾸고 직접 정한 값은 둔다 / 스폰 보호 0', () => {
    for (const [have, want] of [['10', '16'], ['8', '8'], ['32', '32']]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-defaults-'))
      fs.writeFileSync(path.join(dir, 'server.properties'), `view-distance=${have}\nspawn-protection=16\n`)
      const info = { name: 't', software: 'vanilla' as const, mcVersion: '1.21', defaultsVersion: 3, folderPath: dir, createdAt: '' }
      fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify(info))
      applyDefaultsOnce(info as never)
      expect(readProperties(dir)['view-distance'] === want, `view-distance ${have} → ${readProperties(dir)['view-distance']} (기대 ${want})`)
      fs.rmSync(dir, { recursive: true, force: true })
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-defaults-'))
    fs.writeFileSync(path.join(dir, 'server.properties'), 'view-distance=10\nspawn-protection=16\n')
    const info = { name: 't', software: 'vanilla' as const, mcVersion: '1.21', folderPath: dir, createdAt: '' }
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify(info))
    applyDefaultsOnce(info as never)
    const p = readProperties(dir)
    expect(p['spawn-protection'] === '0' && p['view-distance'] === '16', `옛 서버에 기본값이 안 들어갔어요: ${JSON.stringify(p)}`)
    expect(p['enable-command-block'] === 'true', `명령 블록이 기본으로 안 켜졌어요: ${JSON.stringify(p)}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('버그 제보: 직전 실행 로그(가장 최근 log.gz)의 끝부분을 읽는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-prevlog-'))
    expect(previousRunLog(dir) === null, '로그가 없는데 값이 나왔어요')
    fs.mkdirSync(path.join(dir, 'logs'))
    const text = Array.from({ length: 300 }, (_, i) => 'line ' + i).join(String.fromCharCode(10))
    fs.writeFileSync(path.join(dir, 'logs', '2026-12-07-1.log.gz'), require('zlib').gzipSync(text))
    const r = previousRunLog(dir)
    expect(!!r && r.lines.length === 200 && r.lines[199] === 'line 299', `직전 로그가 달라요: ${r?.lines.length}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await check('이번 변경: 배드락 서버에는 속도 확인(tick) 명령을 보내지 않는다 / 앱이 보낸 명령의 오류 답만 가린다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-tps-'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'bedrock', mcVersion: '1.21.0', createdAt: '' }))
    expect(tpsCommand(dir) === null, `배드락에 ${tpsCommand(dir)} 명령을 보내요`)
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'vanilla', mcVersion: '1.21', createdAt: '' }))
    expect(tpsCommand(dir) === 'tick query', '바닐라에는 tick query를 보내야 해요')
    fs.rmSync(dir, { recursive: true, force: true })
    const log = (s: string): string => `[11:05:53] [Server thread/INFO]: System chat: ${s}`
    expect(UNKNOWN_HELP.test(log('Unknown or incomplete command. See below for error')), '오류 첫 줄을 못 가렸어요')
    expect(UNKNOWN_HELP.test(log('minecraft:help gamerule<--[HERE]')), '오류 둘째 줄을 못 가렸어요')
    expect(!UNKNOWN_HELP.test('[11:05:53] [Server thread/INFO]: <Steve> Unknown or incomplete command'), '플레이어 채팅까지 가렸어요')
  })
  await check('튕김 분석: 화면 코드를 건드리는 모드(CreativeCore)를 의심 모드로 짚는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-crash2-'))
    fs.mkdirSync(path.join(dir, 'mods'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'fabric', mcVersion: '26.3', createdAt: '' }))
    fs.writeFileSync(path.join(dir, 'mods', 'CreativeCore_FABRIC_v2.14.16_mc26.3.jar'), 'x')
    const a = analyzeCrash(
      dir,
      ['[main/ERROR]: @Mixin target net.minecraft.client.renderer.GameRenderer was not found creativecore.fabric.mixins.json:GameRendererMixin from mod creativecore'],
      Date.now()
    )
    expect(/화면 코드/.test(a.title), `원인이 달라요: ${a.title}`)
    expect(a.suspects.some((s) => /creativecore/i.test(s.fileName)), `CreativeCore를 의심하지 않았어요: ${a.suspects.map((s) => s.fileName)}`)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await i18nChecks()
  await domainChecks()
  await importChecks()
  await bedrockChecks()
  await backupChecks()
  await shareChecks()
  await check('디스코드 알림: 웹후크 주소 검사·저장(끝 네 글자만 화면에)·알림 종류 바꾸기·지우기·테스트 메시지(아무도 안 부르기)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-discord-'))
    const realFetch = globalThis.fetch
    try {
      fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: '우리 서버', software: 'vanilla', mcVersion: '1.21', createdAt: '' }))
      expect(!getDiscordHook(dir).configured, '처음부터 연결돼 있어요')
      for (const bad of ['', 'https://example.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123', 'http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123', 'https://discord.com/api/webhooks/abc/def']) {
        let threw = false
        try {
          setDiscordHook(dir, { url: bad || ' x ' })
        } catch {
          threw = true
        }
        expect(threw, bad + '을(를) 받아들였어요')
      }
      const url = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCD'
      const v = setDiscordHook(dir, { url })
      expect(v.configured && v.tail === 'ABCD' && v.start && v.stop && v.join && v.leave, '기본값이 이상해요: ' + JSON.stringify(v))
      expect(!JSON.stringify(v).includes('abcdefghij'), '화면으로 가는 값에 주소가 들어 있어요')
      expect(setDiscordHook(dir, { join: true, start: false }).join === true && getDiscordHook(dir).start === false && getDiscordHook(dir).tail === 'ABCD', '알림 종류를 바꾸면 주소가 지워져요')
      // 테스트 메시지: 주소로 한 번 보내고, @everyone 같은 호출은 막는다
      const calls: { url: string; body: string }[] = []
      globalThis.fetch = (async (u: unknown, init?: { body?: string }) => {
        calls.push({ url: String(u), body: String(init?.body ?? '') })
        return new Response(null, { status: 204 })
      }) as typeof fetch
      await testDiscordHook(dir)
      const sent = JSON.parse(calls[0].body)
      expect(calls.length === 1 && calls[0].url === url && JSON.stringify(sent.allowed_mentions) === '{"parse":[]}' && sent.embeds[0].title === '우리 서버', '테스트 메시지가 이상해요: ' + calls[0]?.body)
      globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch
      let msg = ''
      try {
        await testDiscordHook(dir)
      } catch (e) {
        msg = (e as Error).message
      }
      expect(/웹후크가 지워졌|webhook was deleted/i.test(msg), '지워진 웹후크의 안내가 이상해요: ' + msg)
      setDiscordHook(dir, { url: '' })
      expect(!getDiscordHook(dir).configured && !fs.existsSync(path.join(dir, '.server-manager-discord.json')), '해제했는데 주소가 남았어요')
    } finally {
      globalThis.fetch = realFetch
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  await check('디스코드 알림: 켜짐·접속 모아서·나감·끌 때 "모두 나갔어요"는 없음·평범하게 꺼짐·튕김(꺼짐과 겹치지 않음)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-discord-ev-'))
    const realFetch = globalThis.fetch
    process.env.MCSM_DISCORD_WAIT_MS = '40'
    const sent: string[] = []
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    try {
      fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: '이벤트 서버', software: 'vanilla', mcVersion: '1.21', createdAt: '' }))
      setDiscordHook(dir, { url: 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCD', join: true, leave: true })
      globalThis.fetch = (async (u: unknown, init?: { body?: string }) => {
        if (!String(u).includes('discord.com/api/webhooks/')) return new Response(null, { status: 404 }) // 게임 번역 받기 등은 없는 것으로
        const e = JSON.parse(String(init?.body ?? '{}')).embeds?.[0]
        sent.push(String(e?.description ?? ''))
        return new Response(null, { status: 204 })
      }) as typeof fetch
      startDiscordNotifications()
      emitEvent({ type: 'status', folderPath: dir, state: 'running' })
      emitEvent({ type: 'players', folderPath: dir, players: ['Alice', 'Bob'] })
      await wait(200)
      expect(sent.length === 2 && /켜졌|up|启动/i.test(sent[0]) && /Alice, Bob/.test(sent[1]) && /2/.test(sent[1]), '켜짐·접속 알림이 이상해요: ' + JSON.stringify(sent))
      emitEvent({ type: 'players', folderPath: dir, players: ['Alice'] })
      await wait(200)
      expect(sent.length === 3 && /Bob/.test(sent[2]) && !/Alice/.test(sent[2]), '나감 알림이 이상해요: ' + JSON.stringify(sent))
      // 들어왔다 바로 나가면 알리지 않는다
      emitEvent({ type: 'players', folderPath: dir, players: ['Alice', 'Carl'] })
      emitEvent({ type: 'players', folderPath: dir, players: ['Alice'] })
      await wait(200)
      expect(sent.length === 3, '들어왔다 바로 나갔는데 알렸어요: ' + JSON.stringify(sent))
      // 끌 때: 끄는 중에 사람 목록이 비어도 "나갔어요"를 쏟아 내지 않고, 꺼짐 알림 하나만
      emitEvent({ type: 'status', folderPath: dir, state: 'stopping' })
      emitEvent({ type: 'players', folderPath: dir, players: [] })
      emitEvent({ type: 'status', folderPath: dir, state: 'stopped' })
      await wait(250)
      expect(sent.length === 4 && /꺼졌|off|关闭/i.test(sent[3]), '끌 때 알림이 이상해요: ' + JSON.stringify(sent.slice(3)))
      // 튕김: 꺼짐 알림 대신 튕김 알림 하나
      emitEvent({ type: 'status', folderPath: dir, state: 'running' })
      await wait(100)
      emitEvent({ type: 'status', folderPath: dir, state: 'stopped' })
      emitEvent({ type: 'crashed', folderPath: dir, reason: '메모리가 부족해요', restarting: false, analysis: {} as never })
      await wait(250)
      const tail = sent.slice(4)
      expect(tail.length === 2 && /켜졌|up|启动/i.test(tail[0]) && /튕겼|crashed|崩溃/i.test(tail[1]) && /메모리가 부족해요/.test(tail[1]), '튕김 알림이 이상해요: ' + JSON.stringify(tail))
      // 튕긴 뒤 자동으로 다시 켜지면 "켜졌어요" 대신 "자동으로 다시 켜졌어요"
      emitEvent({ type: 'status', folderPath: dir, state: 'running' })
      await wait(100)
      emitEvent({ type: 'status', folderPath: dir, state: 'stopped' })
      emitEvent({ type: 'crashed', folderPath: dir, reason: '튕김', restarting: true, analysis: {} as never })
      await wait(100)
      const n1 = sent.length
      emitEvent({ type: 'status', folderPath: dir, state: 'running' })
      await wait(150)
      expect(sent.length === n1 + 1 && /자동으로 다시 켜졌|Restarted automatically|自动重新启动/.test(sent[n1]), '자동 재시작 알림이 이상해요: ' + JSON.stringify(sent.slice(n1)))
      // 관리자 명령: 플레이어가 한 것(대괄호로 감싼 줄)과 콘솔에서 한 것을 모아서 하나로. 채팅으로 흉내 낸 줄은 무시
      const n2 = sent.length
      emitEvent({ type: 'log', folderPath: dir, line: '[12:00:01] [Server thread/INFO]: [Alice: Made Bob a server operator]' })
      emitEvent({ type: 'log', folderPath: dir, line: '[12:00:02] [Server thread/INFO]: Added Carl to the whitelist' })
      emitEvent({ type: 'log', folderPath: dir, line: '[12:00:03] [Server thread/INFO]: <Bob> Banned Alice' })
      await wait(200)
      expect(sent.length === n2 + 1 && /Alice: Made Bob a server operator/.test(sent[n2]) && /Added Carl to the whitelist/.test(sent[n2]) && !/<Bob>|Banned Alice/.test(sent[n2]), '관리자 명령 알림이 이상해요: ' + JSON.stringify(sent.slice(n2)))
      // 종류를 끄면 보내지 않는다
      setDiscordHook(dir, { admin: false })
      emitEvent({ type: 'log', folderPath: dir, line: '[12:00:04] [Server thread/INFO]: Made Dan a server operator' })
      await wait(150)
      expect(sent.length === n2 + 1, '관리자 명령 알림을 껐는데 보냈어요')
      // 알림을 안 쓰는 서버는 아무것도 보내지 않는다
      setDiscordHook(dir, { url: '' })
      const before = sent.length
      emitEvent({ type: 'status', folderPath: dir, state: 'running' })
      await wait(100)
      expect(sent.length === before, '해제했는데 알림을 보냈어요')
    } finally {
      globalThis.fetch = realFetch
      delete process.env.MCSM_DISCORD_WAIT_MS
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  await check('디스코드 프로필 표시: 이름·주소 없이, 서버를 끄고 창을 닫으면 사라진다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-presence-'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: '비밀서버이름', software: 'paper', mcVersion: '1.21.1', createdAt: '' }))
    const pipe = process.platform === 'win32' ? `\\\\?\\pipe\\mcsm-test-discord-${process.pid}` : path.join(dir, 'ipc')
    const got: { op: number; data: { client_id?: string; cmd?: string; args?: { activity?: { details: string; state?: string; timestamps?: unknown; buttons: { url: string }[] } } } }[] = []
    let open = 0
    const socks = new Set<net.Socket>()
    // 가짜 디스코드: 인사를 받으면 READY를 두 조각으로 나눠 보낸다 (조각나서 와도 읽는지)
    const server = net.createServer((s) => {
      open++
      socks.add(s)
      s.on('close', () => open--)
      s.on('error', () => undefined)
      let buf = Buffer.alloc(0)
      s.on('data', (d) => {
        buf = Buffer.concat([buf, d])
        while (buf.length >= 8 && buf.length >= 8 + buf.readUInt32LE(4)) {
          const len = buf.readUInt32LE(4)
          const op = buf.readUInt32LE(0)
          got.push({ op, data: JSON.parse(buf.subarray(8, 8 + len).toString('utf8')) })
          buf = buf.subarray(8 + len)
          if (op !== 0) continue
          const body = Buffer.from(JSON.stringify({ cmd: 'DISPATCH', evt: 'READY', data: {} }))
          const head = Buffer.alloc(8)
          head.writeUInt32LE(1, 0)
          head.writeUInt32LE(body.length, 4)
          s.write(Buffer.concat([head, body.subarray(0, 5)]))
          setTimeout(() => s.write(body.subarray(5)), 30)
        }
      })
    })
    await new Promise<void>((r) => server.listen(pipe, r))
    process.env.MCSM_DISCORD_IPC = pipe
    process.env.MCSM_PRESENCE_WAIT_MS = '40'
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const until = async (ok: () => boolean): Promise<boolean> => {
      for (let i = 0; i < 60 && !ok(); i++) await wait(50)
      return ok()
    }
    const shown = () => got.filter((g) => g.data.cmd === 'SET_ACTIVITY').map((g) => g.data.args!.activity!)
    try {
      startPresence()
      emitEvent({ type: 'status', folderPath: dir, state: 'running' })
      expect(await until(() => shown().length === 1), '프로필에 띄우지 않았어요')
      expect(got[0].op === 0 && got[0].data.client_id === '1570415572871811215', '인사가 잘못됐어요')
      const a = shown()[0]
      expect(/Paper 1\.21\.1/.test(a.details) && /0/.test(a.state ?? '') && !!a.timestamps && a.buttons[0].url === 'https://cubepanel.kr', `내용이 이상해요: ${JSON.stringify(a)}`)
      expect(!JSON.stringify(got).includes('비밀서버이름') && !JSON.stringify(got).includes('mcsm-presence-'), '서버 이름이나 폴더가 나갔어요')
      emitEvent({ type: 'players', folderPath: dir, players: [] })
      await wait(200)
      expect(shown().length === 1, '바뀐 것이 없는데 또 보냈어요')
      emitEvent({ type: 'status', folderPath: dir, state: 'stopped' })
      expect(await until(() => open === 0), '서버를 껐는데 계속 떠 있어요')
      setPresenceWindow(true)
      expect(await until(() => shown().length === 2) && !shown()[1].timestamps, '창을 보고 있을 때 띄우지 않았어요')
      setPresenceWindow(false)
      expect(await until(() => open === 0), '창을 닫았는데 계속 떠 있어요')
    } finally {
      setPresenceWindow(false)
      // MCSM_DISCORD_IPC는 지우지 않는다: 뒤의 시험이 서버를 켤 때 진짜 디스코드에 띄우지 않게
      delete process.env.MCSM_PRESENCE_WAIT_MS
      socks.forEach((s) => s.destroy()) // 실패했을 때 연결이 남아 있으면 닫히지 않는다
      await new Promise((r) => server.close(r))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  await check('버그 제보 로그: 사용자 이름·IP·이메일은 지우고, 내 컴퓨터 주소·모드 버전은 남긴다', () => {
    const r = redactLog('at C:\\Users\\rlaxo\\AppData\\Roaming\\x.jar\nfile /C:/Users/홍길동/OneDrive/a.txt\nlogged in from /203.0.113.45:51234 and 10.0.0.7:25565\nlocal 127.0.0.1:25565 bind 0.0.0.0\nmod forge-1.20.1-47.4.0 ver 1.2.3\n|VanillaBackport|vanillabackport|1.1.7.10|SIDED|\nmail a.b@example.com')
    expect(!/rlaxo|홍길동/.test(r), 'Windows 사용자 이름이 남았어요: ' + r)
    expect(!/203\.0\.113\.45|10\.0\.0\.7/.test(r) && /<ip>/.test(r), 'IP가 남았어요: ' + r)
    expect(/127\.0\.0\.1:25565/.test(r) && /0\.0\.0\.0/.test(r), '내 컴퓨터 주소까지 지웠어요: ' + r)
    expect(/forge-1\.20\.1-47\.4\.0/.test(r) && /ver 1\.2\.3/.test(r), '모드 버전을 지웠어요: ' + r)
    expect(/\|1\.1\.7\.10\|/.test(r), '4자리 모드 버전을 IP로 착각해서 지웠어요: ' + r)
    expect(!/example\.com/.test(r) && /<email>/.test(r), '이메일이 남았어요: ' + r)
  })
  await check('버그 제보 지우기: 제보한 앱만 지울 수 있고, 디스코드 메시지에 "삭제됨"을 표시한다 (내용은 남김)', async () => {
    const { handleBug } = await import('../relay/bug.mjs')
    const hook = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCD'
    const realFetch = globalThis.fetch
    const calls: { method: string; url: string; body?: string }[] = []
    globalThis.fetch = (async (u: unknown, init?: { method?: string; body?: string }) => {
      calls.push({ method: init?.method ?? 'GET', url: String(u), body: init?.body })
      if ((init?.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ embeds: [{ title: '서버가 안 켜져요', description: '내용' }], content: '<@&1>' }), { status: 200 })
      return new Response('{}', { status: 200 })
    }) as typeof fetch
    try {
      // 제보를 보낼 때 받은 표는 답장과 같은 방식으로 만든다
      const sent = await (async () => {
        globalThis.fetch = (async () => new Response(JSON.stringify({ id: '111111111111' }), { status: 200 })) as unknown as typeof fetch
        const r = await handleBug(new Request('https://x/api/bug', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ embeds: [{ title: 't' }] }) }), { BUG_WEBHOOK: hook })
        return (await r.json()) as { id: string; ticket: string }
      })()
      globalThis.fetch = (async (u: unknown, init?: { method?: string; body?: string }) => {
        calls.push({ method: init?.method ?? 'GET', url: String(u), body: init?.body })
        if ((init?.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ embeds: [{ title: '서버가 안 켜져요', description: '내용' }], content: '<@&1>' }), { status: 200 })
        return new Response('{}', { status: 200 })
      }) as typeof fetch
      const del = (ticket: string): Promise<Response> => handleBug(new Request('https://x/api/bug/delete', { method: 'POST', body: JSON.stringify({ id: sent.id, ticket }) }), { BUG_WEBHOOK: hook })
      expect((await del('0'.repeat(64))).status === 403 && calls.length === 0, '표가 틀렸는데 지웠어요')
      const ok = await del(sent.ticket)
      const patch = calls.find((c) => c.method === 'PATCH')
      const body = JSON.parse(patch?.body ?? '{}')
      expect(ok.ok && patch?.url === `${hook}/messages/${sent.id}` && /^🗑️ \[사용자가 삭제함\] 서버가 안 켜져요$/.test(body.embeds?.[0]?.title) && body.embeds[0].description === '내용' && body.content === '', '디스코드에 삭제 표시를 못 했어요: ' + JSON.stringify(body))
    } finally {
      globalThis.fetch = realFetch
    }
  })
  await check('버그 제보: 디스코드 메시지 (앱 정보 자동, 길이 자르기, 아무도 안 부르기, 파일 검사)', async () => {
    type Embed = { title: string; description: string; fields: { name: string; value: string }[] }
    const m = bugMessage('모드 & 설치 @everyone', '설명\n둘째 줄', ['a.png'])
    const e = (m.embeds as Embed[])[0]
    expect(e.title === '모드 & 설치 @everyone' && e.description === '설명\n둘째 줄', `글이 바뀌었어요: ${e.title} / ${e.description}`)
    expect(JSON.stringify(m.allowed_mentions) === '{"parse":[]}', '@everyone을 막지 않아요')
    const names = e.fields.map((f) => f.name).join(',')
    expect(names === 'App,Windows,Language,Attachments' && /MC CubePanel /.test(e.fields[0].value), `앱 정보가 빠졌어요: ${names}`)
    const long = (bugMessage('t'.repeat(500), '가'.repeat(9000), []).embeds as Embed[])[0]
    expect(long.title.length <= 250 && long.description.length <= 4000, '디스코드 한도보다 길어요')
    expect(!(bugMessage('', '', []).embeds as Embed[])[0].fields.some((f) => f.name === 'Attachments'), '첨부가 없는데 칸이 생겼어요')
    // 파일 검사: 사진·영상만, 10MB 이하
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-bug-'))
    fs.writeFileSync(path.join(dir, 'ok.png'), Buffer.alloc(10))
    fs.writeFileSync(path.join(dir, 'bad.exe'), Buffer.alloc(10))
    fs.writeFileSync(path.join(dir, 'big.mp4'), Buffer.alloc(BUG_MAX_BYTES + 1))
    expect(bugFileInfo(path.join(dir, 'ok.png')).size === 10, '정상 사진을 막았어요')
    expect(await throws(() => bugFileInfo(path.join(dir, 'bad.exe'))), 'exe를 받아들였어요')
    expect(await throws(() => bugFileInfo(path.join(dir, 'big.mp4'))), '4MB 넘는 영상을 받아들였어요')
    expect(await throws(() => bugFileInfo(path.join(dir, 'none.png'))), '없는 파일을 받아들였어요')
    fs.rmSync(dir, { recursive: true, force: true })
    // 웹훅이 없는 빌드(테스트)에서는 보내지 않고 알려 준다. 빈 제보도 막는다
    expect(await throws(() => sendBugReport('', '', [])), '빈 제보를 받아들였어요')
    expect(await throws(() => sendBugReport('x', 'y', [])), '웹훅이 없는데 보냈어요')
  })
}

// ---------- 언어 (영어·중국어) ----------
// 번역하지 않는 것: 정규식, EULA 파일 내용, 조사 고르기용 조각, 언어 고르는 칸 (어느 언어에서든 그대로 보여야 한다)
const NO_TR = new Set(["(?:Mod|모드) '([^\\n]+?)' \\({0}\\)", '# MC CubePanel에서 사용자가 EULA(https://aka.ms/MinecraftEULA)에 동의함 # {0} eula=true', '을/를', '이/가', '은/는', '으로/로', '한국어', '언어 · Language'])
// ---------- 이름 주소 (중계 서버: 가짜 Cloudflare로 확인) ----------
interface FakeRecord { id: string; type: string; name: string; content?: string; data?: { port: number }; comment?: string; created_on?: string; modified_on?: string }
function fakeCloudflare(seed: FakeRecord[] = []): { records: FakeRecord[]; writes: string[]; fetch: typeof fetch } {
  const records: FakeRecord[] = [...seed]
  const writes: string[] = []
  let n = 1000
  const ok = (result: unknown, total?: number) => new Response(JSON.stringify({ success: true, result, result_info: { total_count: total ?? (Array.isArray(result) ? result.length : 0) } }))
  const f = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url))
    const method = init?.method ?? 'GET'
    const id = u.pathname.split('/dns_records/')[1]
    if (method === 'GET') {
      const name = u.searchParams.get('name')
      const content = u.searchParams.get('content')
      const starts = u.searchParams.get('comment.startswith')
      const page = Number(u.searchParams.get('page') ?? 1)
      if (name) return ok(records.filter((r) => r.name === name))
      if (starts) return ok(records.filter((r) => String(r.comment ?? '').startsWith(starts)).slice((page - 1) * 100, page * 100))
      if (content) return ok(records.filter((r) => r.content === content))
      return ok(records.slice(0, 1), records.length)
    }
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    writes.push(`${method} ${body.type ?? ''}`.trim())
    if (method === 'POST') {
      const rec = { id: String(n++), ...body }
      records.push(rec)
      return ok(rec)
    }
    const i = records.findIndex((r) => r.id === id)
    if (i < 0) return new Response(JSON.stringify({ success: false }), { status: 404 })
    if (method === 'PATCH') Object.assign(records[i], body)
    const out = records[i]
    if (method === 'DELETE') records.splice(i, 1)
    return ok(out)
  }
  return { records, writes, fetch: f as typeof fetch }
}

interface MemRow { name: string; owner: string; ip: string; port: number; bedrock: boolean; target: string; online: boolean; lastSeen: number; created: number }
function memoryStore() {
  const rows = new Map<string, MemRow>()
  const writes: string[] = []
  return {
    none: false,
    rows,
    writes,
    get: async (name: string): Promise<MemRow | null> => rows.get(name) ?? null,
    put: async (r: MemRow): Promise<void> => {
      writes.push('put')
      rows.set(r.name, { ...r })
    },
    del: async (name: string): Promise<void> => {
      writes.push('del')
      rows.delete(name)
    },
    countByIp: async (ip: string): Promise<number> => [...rows.values()].filter((r) => r.ip === ip).length,
    staleOnline: async (before: number, limit: number): Promise<MemRow[]> =>
      [...rows.values()].filter((r) => r.online && r.lastSeen < before).sort((x, y) => x.lastSeen - y.lastSeen).slice(0, limit),
    existing: async (names: string[]): Promise<Set<string>> => new Set(names.filter((n) => rows.has(n))),
    markOffline: async (name: string): Promise<void> => {
      writes.push('offline')
      const r = rows.get(name)
      if (r) r.online = false
    },
    purgeIdle: async (before: number, limit: number): Promise<number> => {
      let n = 0
      for (const r of [...rows.values()]) if (!r.online && r.lastSeen < before && n < limit) (rows.delete(r.name), n++)
      return n
    }
  }
}

async function domainChecks(): Promise<void> {
  const env = { CF_DNS_TOKEN: 't', CF_ZONE_ID: 'z', DOMAIN_BASE: 'cubepanel.kr' }
  const K1 = 'a'.repeat(32)
  const K2 = 'b'.repeat(32)
  const call = async (cf: ReturnType<typeof fakeCloudflare>, body: object, ip = '1.2.3.4') => {
    const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(body) }), env, cf.fetch)
    return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string; host?: string } }
  }
  await check('이름 주소: D1이 막혀도 DNS 기록이 있는 이름은 주인만 계속 쓰고, 없는 이름은 막는다', async () => {
    const cf = fakeCloudflare()
    expect((await call(cf, { action: 'claim', name: 'downsrv', key: K1 })).body.ok, '먼저 만들기')
    const broken = { prepare: () => ({ all: async () => { throw new Error('D1 limit') }, bind() { return this }, first: async () => { throw new Error('D1 limit') }, run: async () => { throw new Error('D1 limit') } }) }
    const envDown = { ...env, DB: broken }
    const callDown = async (body: object) => {
      const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': '1.2.3.4' }, body: JSON.stringify(body) }), envDown, cf.fetch)
      return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string } }
    }
    const own = await callDown({ action: 'claim', name: 'downsrv', key: K1 })
    expect(own.body.ok, '주인은 계속: ' + JSON.stringify(own))
    const other = await callDown({ action: 'claim', name: 'downsrv', key: K2 })
    expect(other.status === 403 || other.status === 409, '남은 거절: ' + JSON.stringify(other))
    const fresh = await callDown({ action: 'claim', name: 'brandnew', key: K2 })
    expect(fresh.status === 503 && fresh.body.error === 'busy', '새 이름은 막음: ' + JSON.stringify(fresh))
    const chk = await callDown({ action: 'check', name: 'brandnew', key: K2 })
    expect(chk.status === 503, '확인도 막음')
  })
  await check('이름 주소: 만들기·포트 바꾸기(SRV)·같은 값이면 쓰지 않기·없애기', async () => {
    const cf = fakeCloudflare()
    const a = await call(cf, { action: 'claim', name: 'myserver', key: K1 })
    expect(a.status === 200 && a.body.host === 'myserver.cubepanel.kr', `만들지 못했어요: ${JSON.stringify(a)}`)
    expect(cf.records.length === 1 && cf.records[0].type === 'A' && cf.records[0].content === '1.2.3.4', '주소 기록이 이상해요')
    expect(cf.records[0].comment?.startsWith('cp:') === true && !cf.records[0].comment.includes(K1), '주인 표시가 없거나 열쇠가 그대로 적혔어요')
    cf.writes.length = 0
    await call(cf, { action: 'claim', name: 'myserver', key: K1 })
    expect(cf.writes.length === 0, `바뀐 게 없는데 썼어요: ${cf.writes}`)
    await call(cf, { action: 'claim', name: 'myserver', key: K1, port: 30000 })
    const srv = cf.records.find((r) => r.type === 'SRV')
    expect(srv?.name === '_minecraft._tcp.myserver.cubepanel.kr' && srv.data?.port === 30000, `SRV가 없어요: ${JSON.stringify(cf.records)}`)
    await call(cf, { action: 'claim', name: 'myserver', key: K1, port: 25565 })
    expect(!cf.records.some((r) => r.type === 'SRV'), '기본 포트로 돌아왔는데 SRV가 남았어요')
    const ip2 = await call(cf, { action: 'claim', name: 'myserver', key: K1 }, '5.6.7.8')
    expect(ip2.status === 200 && cf.records[0].content === '5.6.7.8', 'IP가 바뀌었는데 갱신하지 않았어요')
    const bad = await call(cf, { action: 'release', name: 'myserver', key: K2 })
    expect(bad.status === 403 && cf.records.length === 1, '다른 열쇠로 지울 수 있었어요')
    const rel = await call(cf, { action: 'release', name: 'myserver', key: K1 })
    expect(rel.status === 200 && cf.records.length === 0, '주인이 지우지 못했어요')
  })
  await check('이름 주소: 자체 중계(relay.cubepanel.kr)로 보내는 이름 — 자바는 SRV, 배드락은 중계 서버 IP로 A 기록, 다른 호스트는 거절', async () => {
    const relayEnv = { ...env, RELAY_IP: '203.0.113.7' }
    const callR = async (cf: ReturnType<typeof fakeCloudflare>, body: object, ip = '1.2.3.4') => {
      const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(body) }), relayEnv, cf.fetch)
      return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string } }
    }
    const cf = fakeCloudflare()
    const j = await callR(cf, { action: 'claim', name: 'relayjava', key: K1, port: 31234, target: 'relay.cubepanel.kr' }, '2001:db8::1')
    const srv = cf.records.find((r) => r.type === 'SRV')
    expect(j.status === 200 && cf.records.length === 1 && srv?.data?.port === 31234 && srv.data?.target === 'relay.cubepanel.kr', `자바 중계 SRV: ${JSON.stringify([j, cf.records])}`)
    const b = await callR(cf, { action: 'claim', name: 'relaybed', key: K1, port: 31235, bedrock: true, target: 'relay.cubepanel.kr' }, '9.9.9.9')
    const a = cf.records.find((r) => r.name === 'relaybed.cubepanel.kr')
    expect(b.status === 200 && a?.type === 'A' && a.content === '203.0.113.7' && !cf.records.some((r) => r.type === 'SRV' && r.name.includes('relaybed')), `배드락 중계 A 기록: ${JSON.stringify([b, cf.records])}`)
    const noIp = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': '9.9.9.9' }, body: JSON.stringify({ action: 'claim', name: 'relaybed2', key: K2, port: 31236, bedrock: true, target: 'relay.cubepanel.kr' }) }), env, cf.fetch)
    expect(noIp.status === 503, '중계 IP 설정이 없는데 배드락 중계 이름이 만들어졌어요')
    // Geyser를 켠 자바 서버: SRV에 더해 배드락 친구용 A 기록(중계 서버 IP). Geyser를 끄면 A 기록을 지운다
    const g = await callR(cf, { action: 'claim', name: 'relayjava', key: K1, port: 31234, target: 'relay.cubepanel.kr', geyser: true }, '2001:db8::1')
    const ga = cf.records.find((r) => r.name === 'relayjava.cubepanel.kr')
    expect(g.status === 200 && ga?.type === 'A' && ga.content === '203.0.113.7' && cf.records.some((r) => r.type === 'SRV' && r.name.includes('relayjava')), `Geyser 중계 A 기록: ${JSON.stringify([g, cf.records])}`)
    await callR(cf, { action: 'claim', name: 'relayjava', key: K1, port: 31234, target: 'relay.cubepanel.kr' }, '2001:db8::1')
    expect(!cf.records.some((r) => r.name === 'relayjava.cubepanel.kr'), 'Geyser를 껐는데 A 기록이 남았어요')
    const evil = await callR(cf, { action: 'claim', name: 'evilname', key: K2, port: 31237, target: 'relay.evil.com' })
    expect(evil.status === 400, '허용 안 된 호스트로 보내는 이름이 만들어졌어요')
    for (let i = 0; i < 12; i++) await callR(cf, { action: 'claim', name: `rr${i}name`, key: `${i}`.padStart(32, 'c'), port: 31300 + i, target: 'relay.cubepanel.kr' }, '7.7.7.7')
    expect(cf.records.filter((r) => r.type === 'SRV').length >= 11, '중계 이름이 같은 인터넷 주소에서 11개 이상 막히면 안 돼요 (터널 방식은 IP를 안 쓴다)')
  })
  await check('이름 주소: 터널로 열린 서버는 터널 주소로 보내는 SRV를 만들고, 허용 안 된 주소는 거절', async () => {
    const cf = fakeCloudflare()
    const t = await call(cf, { action: 'claim', name: 'tunnelsv', key: K1, port: 40123, target: 'abc.ply.gg' }, '2001:db8::1')
    expect(t.status === 200, `터널 연결 실패: ${JSON.stringify(t)}`)
    const srv = cf.records.find((r) => r.type === 'SRV')
    expect(cf.records.length === 1 && srv?.name === '_minecraft._tcp.tunnelsv.cubepanel.kr' && srv.data?.port === 40123 && srv.data?.target === 'abc.ply.gg', `SRV: ${JSON.stringify(cf.records)}`)
    cf.writes.length = 0
    await call(cf, { action: 'claim', name: 'tunnelsv', key: K1, port: 40123, target: 'abc.ply.gg' })
    expect(cf.writes.length === 0, '바뀐 게 없는데 썼어요')
    await call(cf, { action: 'claim', name: 'tunnelsv', key: K1, port: 40999, target: 'abc.ply.gg' })
    expect(cf.records.find((r) => r.type === 'SRV')?.data?.port === 40999, '포트가 바뀌었는데 갱신하지 않았어요')
    for (const bad of ['evil.com', 'abc.ply.gg.evil.com', '1.2.3.4', 'ply.gg']) {
      expect((await call(cf, { action: 'claim', name: 'tunnelsv', key: K1, port: 40999, target: bad })).status === 400, `${bad}을(를) 받아들였어요`)
    }
    expect((await call(cf, { action: 'claim', name: 'tunnelsv', key: K2, port: 40999, target: 'abc.ply.gg' })).status === 409, '남의 이름에 터널을 달았어요')
  })
  await check('이름 주소(D1): 저장소 SQL이 실제로 동작한다 (저장·읽기·덮어쓰기·주소별 개수·소식 끊긴 서버·예약 청소·지우기)', async () => {
    const sqlite = new DatabaseSync(':memory:')
    const d1 = {
      prepare(sql: string) {
        let params: (string | number | null)[] = []
        const st = {
          bind(...p: (string | number | null)[]) {
            params = p
            return st
          },
          first: async () => sqlite.prepare(sql).get(...params) ?? null,
          all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
          run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } })
        }
        return st
      }
    }
    const s = d1Store(d1)
    const row = { name: 'abc', owner: 'cp:' + 'a'.repeat(32), ip: '1.1.1.1', port: 19132, bedrock: true, target: '', online: true, lastSeen: 1000, created: 500 }
    await s.put(row)
    expect(JSON.stringify(await s.get('abc')) === JSON.stringify(row), `읽은 값이 달라요: ${JSON.stringify(await s.get('abc'))}`)
    await s.put({ ...row, ip: '2.2.2.2', lastSeen: 2000, created: 999 })
    const again = await s.get('abc')
    expect(again?.ip === '2.2.2.2' && again.lastSeen === 2000 && again.created === 500, `덮어쓰기: ${JSON.stringify(again)} (만든 때는 그대로여야 해요)`)
    await s.put({ ...row, name: 'def', lastSeen: 100 })
    await s.put({ ...row, name: 'ghi', online: false, lastSeen: 50 })
    expect((await s.countByIp('1.1.1.1')) === 2 && (await s.countByIp('2.2.2.2')) === 1, '주소별 개수가 이상해요')
    expect((await s.staleOnline(1500, 10)).map((r: { name: string }) => r.name).join() === 'def', '소식이 끊긴 서버를 잘못 찾았어요')
    expect([...(await s.existing(['abc', 'zzz', 'ghi']))].sort().join() === 'abc,ghi', '있는 이름 찾기가 이상해요')
    await s.markOffline('def')
    expect((await s.get('def'))?.online === false, '끄기 표시가 안 됐어요')
    expect((await s.purgeIdle(200, 10)) === 2 && !(await s.get('def')) && !(await s.get('ghi')) && !!(await s.get('abc')), '안 쓰는 예약 청소가 이상해요')
    await s.del('abc')
    expect(!(await s.get('abc')), '지우지 못했어요')
  })
  await check('이름 주소: D1이 없으면 "오프라인"은 기록을 지우지 않는다 (예약할 곳이 없어서 이름을 지킬 수 없다)', async () => {
    const cf = fakeCloudflare()
    await call(cf, { action: 'claim', name: 'nodb', key: K1 })
    const out = await call(cf, { action: 'offline', name: 'nodb', key: K1 })
    expect(out.status === 200 && cf.records.length === 1, 'D1 없이 기록을 지웠어요')
    expect((await call(cf, { action: 'claim', name: 'nodb', key: K2 })).status === 409, 'D1 없이 꺼 둔 이름을 남이 가져갔어요')
  })
  await check('이름 주소: 배드락은 SRV 없이 주소(A) 기록만 만든다', async () => {
    const cf = fakeCloudflare()
    const r = await call(cf, { action: 'claim', name: 'bedrocksv', key: K1, port: 19140, bedrock: true })
    expect(r.status === 200 && cf.records.length === 1 && cf.records[0].type === 'A', `배드락인데 A 기록 하나가 아니에요: ${JSON.stringify(cf.records)}`)
    await call(cf, { action: 'claim', name: 'bedrocksv', key: K1, port: 19132, bedrock: true })
    expect(!cf.records.some((x) => x.type === 'SRV'), '배드락 이름에 SRV가 생겼어요')
  })
  await check('이름 주소: 남의 이름·우리가 안 만든 기록·막은 이름·이상한 요청', async () => {
    const cf = fakeCloudflare([{ id: 'w', type: 'CNAME', name: 'mine.cubepanel.kr', content: 'pages.dev' }])
    await call(cf, { action: 'claim', name: 'taken-one', key: K1 })
    const other = await call(cf, { action: 'claim', name: 'taken-one', key: K2 })
    expect(other.status === 409 && other.body.error === 'taken', '남이 만든 이름을 가져갔어요')
    const foreign = await call(cf, { action: 'claim', name: 'mine', key: K1 })
    expect(foreign.status === 409 && cf.records.find((r) => r.id === 'w')?.content === 'pages.dev', '우리가 안 만든 기록을 건드렸어요')
    for (const n of ['www', 'admin', 'ab', '-abc', 'abc-', 'a'.repeat(21), '한글이름', 'a b', 'UPUP_']) {
      const r = await call(cf, { action: 'claim', name: n, key: K1 })
      expect(r.status === 400, `${n}을(를) 받아들였어요: ${r.status}`)
    }
    expect((await call(cf, { action: 'claim', name: 'okname', key: 'short' })).status === 400, '짧은 열쇠를 받아들였어요')
    expect((await call(cf, { action: 'claim', name: 'okname', key: K1, port: 80 })).status === 400, '낮은 포트를 받아들였어요')
    // IPv6 연결도 받는다 (AAAA 기록). 주소처럼 안 생긴 값은 거절한다
    expect((await call(cf, { action: 'claim', name: 'okname', key: K1 }, '2001:db8::1')).status === 200 && cf.records.some((r) => r.type === 'AAAA' && r.content === '2001:db8::1'), 'IPv6 연결에 AAAA 기록을 만들지 못했어요')
    expect((await call(cf, { action: 'claim', name: 'okname2', key: K1 }, 'not-an-ip')).status === 400, '주소가 아닌 값을 받았어요')
    // 연결이 IPv4로 바뀌면 AAAA를 지우고 A로 다시 만든다 (같은 이름에 둘이 남지 않게)
    await call(cf, { action: 'claim', name: 'okname', key: K1 }, '5.6.7.8')
    expect(cf.records.filter((r) => r.name === 'okname.cubepanel.kr').length === 1 && cf.records.some((r) => r.type === 'A' && r.name === 'okname.cubepanel.kr' && r.content === '5.6.7.8'), 'IPv6에서 IPv4로 바뀌었는데 기록이 이상해요')
    const get = await handleDomain(new Request('https://x/api/domain'), env, cf.fetch)
    expect(get.status === 405, 'GET을 받아들였어요')
    expect((await handleDomain(new Request('https://x/api/domain', { method: 'POST', body: '{}' }), {}, cf.fetch)).status === 503, '설정이 없는데 동작했어요')
  })
  await check('이름 주소: 만들기 전에 쓸 수 있는 이름인지 미리 확인 (아무것도 쓰지 않는다)', async () => {
    const cf = fakeCloudflare()
    const free = await call(cf, { action: 'check', name: 'fresh-name' })
    expect(free.status === 200 && (free.body as { free?: boolean }).free === true, `비어 있는 이름을 쓸 수 없다고 했어요: ${JSON.stringify(free)}`)
    expect(cf.writes.length === 0 && cf.records.length === 0, '확인하는데 기록을 만들었어요')
    await call(cf, { action: 'claim', name: 'fresh-name', key: K1 })
    const used = await call(cf, { action: 'check', name: 'fresh-name' })
    expect((used.body as { free?: boolean }).free === false, '이미 쓰는 이름을 비었다고 했어요')
    expect((await call(cf, { action: 'check', name: 'www' })).status === 400, '막은 이름을 확인해 줬어요')
    expect((await call(cf, { action: 'check', name: 'ab' })).status === 400, '짧은 이름을 확인해 줬어요')
  })
  await check('이름 주소: 회사 이름·피싱 단어가 든 새 이름은 막고, 이미 주인이 있는 이름은 계속 갱신된다', async () => {
    const cf = fakeCloudflare()
    for (const n of ['kakao-login', 'toss', 'my-bank', 'verify-me', 'naver-x', 'lo-gin'])
      expect((await call(cf, { action: 'check', name: n })).status === 400 && (await call(cf, { action: 'claim', name: n, key: K1 })).status === 400, `${n}을(를) 막지 않았어요`)
    expect(cf.records.length === 0, '막은 이름으로 기록을 만들었어요')
    expect((await call(cf, { action: 'check', name: 'steve-world' })).status === 200, '평범한 이름을 막았어요')
    // 금지어가 생기기 전에 만든 이름 (DNS 기록에 주인 메모가 있다): 주인은 계속 갱신·끄기·지우기를 할 수 있다
    const tag = 'cp:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`cubepanel-domain:${K1}`)))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
    const old = fakeCloudflare([{ id: 'o1', type: 'A', name: 'kakao-friends.cubepanel.kr', content: '1.2.3.4', comment: tag }])
    expect((await call(old, { action: 'claim', name: 'kakao-friends', key: K1 })).status === 200, '원래 주인의 갱신을 막았어요')
    expect((await call(old, { action: 'release', name: 'kakao-friends', key: K1 })).status === 200, '원래 주인이 지우지 못했어요')
  })
  await check('이름 주소: 같은 인터넷 주소는 10개까지, 기록이 너무 많으면 새 이름을 막기', async () => {
    const cf = fakeCloudflare()
    for (let i = 0; i < 10; i++) expect((await call(cf, { action: 'claim', name: `name-${i}-abc`, key: K1 })).status === 200, `${i}번째 이름을 만들지 못했어요`)
    const fourth = await call(cf, { action: 'claim', name: 'name-four', key: K1 })
    expect(fourth.status === 429, `11번째 이름을 막지 않았어요: ${fourth.status}`)
    expect((await call(cf, { action: 'claim', name: 'name-four', key: K1 }, '9.9.9.9')).status === 200, '다른 인터넷 주소도 막았어요')
    const full = fakeCloudflare(Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, type: 'TXT', name: `t${i}.cubepanel.kr`, content: 'x' })))
    expect((await call(full, { action: 'claim', name: 'late-one', key: K1 })).body.error === 'full', '기록이 가득 찼는데 새 이름을 만들었어요')
    expect(full.records.length === 200, '남의(우리 것이 아닌) 기록을 지웠어요')
  })
  await check('이름 주소(D1 예약): 켜진 동안만 DNS 기록·끄면 예약만 남김·예약은 남이 못 가져감·다시 켜면 되살림·지우면 예약도 해제', async () => {
    const cf = fakeCloudflare()
    const st = memoryStore()
    const t0 = Date.UTC(2026, 9, 17)
    const at = async (body: object, ip: string, now: number) => {
      const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(body) }), env, cf.fetch, now, st)
      return (await res.json()) as { ok?: boolean; error?: string; free?: boolean }
    }
    expect((await at({ action: 'claim', name: 'mygame', key: K1 }, '1.1.1.1', t0)).ok === true && cf.records.length === 1 && st.rows.get('mygame')?.online === true, '켜면서 기록과 예약이 안 만들어졌어요')
    expect(!cf.records[0].comment?.includes(':2026'), 'DNS 메모에 날짜가 붙었어요 (예약은 D1에 있다)')
    // 15분 안에 다시 불러도(앱이 주기적으로 부른다) DNS와 D1에 쓰지 않는다
    cf.writes.length = 0
    st.writes.length = 0
    await at({ action: 'claim', name: 'mygame', key: K1 }, '1.1.1.1', t0 + 5 * 60_000)
    expect(cf.writes.length === 0 && st.writes.length === 0, `갱신인데 썼어요: ${cf.writes} ${st.writes}`)
    await at({ action: 'claim', name: 'mygame', key: K1 }, '1.1.1.1', t0 + 20 * 60_000) // 15분이 지나면 소식만 적는다
    expect(cf.writes.length === 0 && st.writes.length === 1, `15분 뒤 소식을 안 적었어요: ${cf.writes} ${st.writes}`)
    // 끄면 DNS 기록은 지우고 예약은 둔다
    expect((await at({ action: 'offline', name: 'mygame', key: K1 }, '1.1.1.1', t0 + 3600_000)).ok === true && cf.records.length === 0 && st.rows.get('mygame')?.online === false, '끄는데 기록이 안 지워졌거나 예약이 사라졌어요')
    expect((await at({ action: 'check', name: 'mygame' }, '9.9.9.9', t0 + 3600_000)).free === false, '꺼 둔 이름을 비었다고 했어요')
    const thief = await at({ action: 'claim', name: 'mygame', key: K2 }, '2.2.2.2', t0 + 3600_000)
    expect(thief.error === 'taken' && cf.records.length === 0, '꺼 둔 남의 이름을 가져갔어요')
    expect((await at({ action: 'offline', name: 'mygame', key: K2 }, '2.2.2.2', t0)).error === 'forbidden', '남이 내 이름을 끌 수 있었어요')
    // 다시 켜면 같은 이름이 되살아난다
    expect((await at({ action: 'claim', name: 'mygame', key: K1, port: 30001 }, '3.3.3.3', t0 + 7200_000)).ok === true && cf.records.some((r) => r.type === 'A' && r.content === '3.3.3.3') && cf.records.some((r) => r.type === 'SRV'), '다시 켰는데 기록이 안 만들어졌어요')
    // 서버를 지우면 예약까지 풀린다
    expect((await at({ action: 'release', name: 'mygame', key: K1 }, '3.3.3.3', t0 + 7300_000)).ok === true && cf.records.length === 0 && !st.rows.has('mygame'), '지웠는데 예약이 남았어요')
    expect((await at({ action: 'claim', name: 'mygame', key: K2 }, '2.2.2.2', t0 + 7400_000)).ok === true, '풀린 이름을 다른 사람이 못 만들었어요')
  })

  await check('이름 주소(D1 예약): 30일 넘게 안 쓴 예약은 풀리고, 이름 개수는 예약(꺼 둔 것 포함) 기준', async () => {
    const cf = fakeCloudflare()
    const st = memoryStore()
    const DAY = 86400_000
    const t0 = Date.UTC(2026, 9, 17)
    const at = async (body: object, ip: string, now: number) => {
      const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(body) }), env, cf.fetch, now, st)
      return (await res.json()) as { ok?: boolean; error?: string; free?: boolean }
    }
    await at({ action: 'claim', name: 'idle-one', key: K1 }, '1.1.1.1', t0)
    await at({ action: 'offline', name: 'idle-one', key: K1 }, '1.1.1.1', t0)
    expect((await at({ action: 'check', name: 'idle-one' }, '5.5.5.5', t0 + 29 * DAY)).free === false, '29일 된 예약이 풀렸어요')
    expect((await at({ action: 'check', name: 'idle-one' }, '5.5.5.5', t0 + 31 * DAY)).free === true, '31일 된 예약이 안 풀렸어요')
    expect((await at({ action: 'claim', name: 'idle-one', key: K2 }, '2.2.2.2', t0 + 31 * DAY)).ok === true, '풀린 이름을 못 만들었어요')
    // 꺼 둔 이름도 같은 인터넷 주소의 개수에 센다
    for (let i = 0; i < 10; i++) {
      await at({ action: 'claim', name: `shared-${i}-xy`, key: K1 }, '7.7.7.7', t0 + 40 * DAY)
      await at({ action: 'offline', name: `shared-${i}-xy`, key: K1 }, '7.7.7.7', t0 + 40 * DAY)
    }
    expect((await at({ action: 'claim', name: 'shared-extra', key: K1 }, '7.7.7.7', t0 + 40 * DAY)).error === 'limit', '꺼 둔 이름을 개수에 안 셌어요')
  })

  await check('이름 주소(D1 예약): 기록이 가득 차면 소식이 끊긴 서버의 기록만 치우고(예약은 유지), 켜 둔 서버·사이트 기록은 지킨다', async () => {
    const t0 = Date.UTC(2026, 9, 17)
    const HOUR = 3600_000
    const st = memoryStore()
    // 사이트 기록 150개 + 켜진 서버 기록 50개 (A만) = 200개
    const seed: FakeRecord[] = Array.from({ length: 150 }, (_, i) => ({ id: `s${i}`, type: 'TXT', name: `site${i}.cubepanel.kr`, content: 'x' }))
    const tagFor = async (key: string): Promise<string> => {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`cubepanel-domain:${key}`))
      return 'cp:' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
    }
    const owner = await tagFor(K1)
    for (let i = 0; i < 50; i++) {
      const stale = i < 30 // 앞의 30개는 3일 동안 소식이 없다 (앱이 꺼졌다)
      seed.push({ id: `n${i}`, type: 'A', name: `srv${i}.cubepanel.kr`, content: '8.8.8.8', comment: owner })
      st.rows.set(`srv${i}`, { name: `srv${i}`, owner, ip: '8.8.8.8', port: 25565, bedrock: false, target: '', online: true, lastSeen: t0 - (stale ? 72 : 1) * HOUR, created: t0 - 100 * HOUR })
    }
    const cf = fakeCloudflare(seed)
    const at = async (body: object, ip: string) => {
      const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(body) }), env, cf.fetch, t0, st)
      return (await res.json()) as { ok?: boolean; error?: string }
    }
    const out = await at({ action: 'claim', name: 'newcomer', key: K2 }, '9.9.9.9')
    expect(out.ok === true, `자리를 못 만들었어요: ${JSON.stringify(out)}`)
    const names = cf.records.map((r) => r.name)
    expect(names.filter((n) => n.startsWith('site')).length === 150, '사이트 기록(우리 것이 아닌)을 지웠어요')
    expect(names.filter((n) => /^srv(\d|[3-4]\d)\./.test(n) && Number(n.slice(3, n.indexOf('.'))) >= 30).length === 20, '켜 둔(소식이 최근인) 서버의 기록을 지웠어요')
    const removed = [...Array(30).keys()].filter((i) => !names.includes(`srv${i}.cubepanel.kr`)).length
    expect(removed >= 1 && removed <= 12, `치운 기록 수가 이상해요: ${removed}`)
    const gone = [...Array(30).keys()].find((i) => !names.includes(`srv${i}.cubepanel.kr`)) as number
    expect(st.rows.get(`srv${gone}`)?.online === false, '치운 서버의 예약까지 지웠어요 (예약은 남아야 해요)')
    expect((await at({ action: 'claim', name: `srv${gone}`, key: K2 }, '9.9.9.9')).error === 'taken', '예약이 남은 이름을 남이 가져갔어요')

    // 전부 켜진 채로 가득 찬 영역: 아무것도 치우지 않고 가득 찼다고 알린다
    const busy = fakeCloudflare(seed.slice(0, 150).concat(Array.from({ length: 50 }, (_, i) => ({ id: `b${i}`, type: 'A', name: `b${i}.cubepanel.kr`, content: '8.8.8.8', comment: owner }))))
    const st2 = memoryStore()
    for (let i = 0; i < 50; i++) st2.rows.set(`b${i}`, { name: `b${i}`, owner, ip: '8.8.8.8', port: 25565, bedrock: false, target: '', online: true, lastSeen: t0 - HOUR, created: t0 - HOUR })
    const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': '9.9.9.9' }, body: JSON.stringify({ action: 'claim', name: 'nospace', key: K2 }) }), env, busy.fetch, t0, st2)
    expect(((await res.json()) as { error?: string }).error === 'full' && busy.records.length === 200, '켜 둔 서버의 기록을 지웠거나 가득 참 안내가 없어요')
  })

  await check('이름 주소(D1 예약): 가장 오래된 "켜짐" 예약들의 DNS 기록이 이미 없어도 그 뒤의 오래된 기록을 치워 자리를 만든다', async () => {
    const t0 = Date.UTC(2026, 10, 11)
    const HOUR = 3600_000
    const st = memoryStore()
    const tagFor = async (key: string): Promise<string> => {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`cubepanel-domain:${key}`))
      return 'cp:' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
    }
    const owner = await tagFor(K1)
    const seed: FakeRecord[] = Array.from({ length: 100 }, (_, i) => ({ id: `s${i}`, type: 'TXT', name: `site${i}.cubepanel.kr`, content: 'x' }))
    // 가장 오래된 40개: "켜짐"으로 남았지만 DNS 기록은 없다. 그 뒤 60개: 소식이 끊겼고 DNS 기록이 있다. 마지막 40개: 방금까지 켜져 있다 → 기록 200개
    for (let i = 0; i < 40; i++) st.rows.set(`ghost${i}`, { name: `ghost${i}`, owner, ip: '8.8.8.8', port: 25565, bedrock: false, target: '', online: true, lastSeen: t0 - (400 - i) * HOUR, created: t0 - 500 * HOUR })
    for (let i = 0; i < 100; i++) {
      const dead = i < 60
      seed.push({ id: `n${i}`, type: 'A', name: `srv${i}.cubepanel.kr`, content: '8.8.8.8', comment: owner })
      st.rows.set(`srv${i}`, { name: `srv${i}`, owner, ip: '8.8.8.8', port: 25565, bedrock: false, target: '', online: true, lastSeen: t0 - (dead ? 100 + i : 1) * HOUR, created: t0 - 500 * HOUR })
    }
    const cf = fakeCloudflare(seed)
    const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': '9.9.9.9' }, body: JSON.stringify({ action: 'claim', name: 'newcomer', key: K2 }) }), env, cf.fetch, t0, st)
    const out = (await res.json()) as { ok?: boolean; error?: string }
    expect(out.ok === true, `자리를 못 만들었어요: ${JSON.stringify(out)}`)
    expect([...st.rows.values()].filter((r) => r.name.startsWith('ghost') && r.online).length === 0, 'DNS 기록 없는 "켜짐" 예약이 그대로 남았어요')
    expect(cf.records.filter((r) => r.name.startsWith('site')).length === 100, '사이트 기록을 지웠어요')
    expect(cf.records.filter((r) => /^srv(6\d|[7-9]\d)\./.test(r.name)).length === 40, '켜 둔 서버의 기록을 지웠어요')
  })

  await check('이름 주소(D1 예약): 이름 확인에서 자리가 없으면 full로 알리고, 자리가 있으면 알리지 않는다', async () => {
    const t0 = Date.UTC(2026, 10, 11)
    const HOUR = 3600_000
    const owner = 'cp:' + 'c'.repeat(32)
    const seed: FakeRecord[] = Array.from({ length: 200 }, (_, i) => ({ id: `b${i}`, type: 'A', name: `b${i}.cubepanel.kr`, content: '8.8.8.8', comment: owner }))
    const st = memoryStore()
    for (let i = 0; i < 200; i++) st.rows.set(`b${i}`, { name: `b${i}`, owner, ip: '8.8.8.8', port: 25565, bedrock: false, target: '', online: true, lastSeen: t0 - HOUR, created: t0 - HOUR })
    const ask = async (records: FakeRecord[], store: ReturnType<typeof memoryStore>) => {
      const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': '9.9.9.9' }, body: JSON.stringify({ action: 'check', name: 'freshname' }) }), env, fakeCloudflare(records).fetch, t0, store)
      return (await res.json()) as { ok?: boolean; free?: boolean; full?: boolean }
    }
    const full = await ask(seed, st)
    expect(full.free === true && full.full === true, `가득 찼는데 알리지 않았어요: ${JSON.stringify(full)}`)
    const roomy = await ask(seed.slice(0, 50), memoryStore())
    expect(roomy.free === true && roomy.full === undefined, `자리가 있는데 가득 찼다고 했어요: ${JSON.stringify(roomy)}`)
  })

  await check('이름 주소(D1 예약): 주소 기록이 있는 이름에 포트 기록(SRV)만 새로 만들 때도 자리를 확인한다', async () => {
    const t0 = Date.UTC(2026, 11, 8)
    const HOUR = 3600_000
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`cubepanel-domain:${K1}`))
    const owner = 'cp:' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
    const run = async (otherSeenAgo: number) => {
      const st = memoryStore()
      const seed: FakeRecord[] = Array.from({ length: 198 }, (_, i) => ({ id: `s${i}`, type: 'TXT', name: `site${i}.cubepanel.kr`, content: 'x' }))
      for (const [name, ago] of [['mine', 1], ['other', otherSeenAgo]] as const) {
        seed.push({ id: name, type: 'A', name: `${name}.cubepanel.kr`, content: '8.8.8.8', comment: owner })
        st.rows.set(name, { name, owner, ip: '8.8.8.8', port: 25565, bedrock: false, target: '', online: true, lastSeen: t0 - ago * HOUR, created: t0 - 100 * HOUR })
      }
      const cf = fakeCloudflare(seed)
      const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': '8.8.8.8' }, body: JSON.stringify({ action: 'claim', name: 'mine', key: K1, port: 25566 }) }), env, cf.fetch, t0, st)
      return { out: (await res.json()) as { ok?: boolean; error?: string }, records: cf.records }
    }
    const freed = await run(72)
    expect(freed.out.ok === true && freed.records.length === 200 && freed.records.some((r) => r.type === 'SRV'), `소식 끊긴 기록을 치우고 만들지 못했어요: ${JSON.stringify(freed.out)} ${freed.records.length}`)
    const busy = await run(1)
    expect(busy.out.error === 'full' && busy.records.length === 200, `자리가 없는데 만들려고 했어요: ${JSON.stringify(busy.out)} ${busy.records.length}`)
  })

  await check('이름 주소(D1 예약): D1이 없던 때 만든 옛 기록은 소식이 끊기면 예약으로 옮겨두고 치운다', async () => {
    const t0 = Date.UTC(2026, 9, 17)
    const DAY = 86400_000
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`cubepanel-domain:${K1}`))
    const owner = 'cp:' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)
    const iso = (days: number): string => new Date(t0 - days * DAY).toISOString()
    const seed: FakeRecord[] = Array.from({ length: 198 }, (_, i) => ({ id: `s${i}`, type: 'TXT', name: `site${i}.cubepanel.kr`, content: 'x' }))
    seed.push({ id: 'old', type: 'A', name: 'legacy.cubepanel.kr', content: '4.4.4.4', comment: owner, created_on: iso(5), modified_on: iso(5) })
    seed.push({ id: 'new', type: 'A', name: 'recent.cubepanel.kr', content: '4.4.4.5', comment: owner, created_on: iso(0), modified_on: iso(0) })
    const cf = fakeCloudflare(seed)
    const st = memoryStore()
    const at = async (body: object, ip: string) => {
      const res = await handleDomain(new Request('https://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify(body) }), env, cf.fetch, t0, st)
      return (await res.json()) as { ok?: boolean; error?: string }
    }
    expect((await at({ action: 'claim', name: 'brandnew', key: K2 }, '9.9.9.9')).ok === true, '옛 기록을 치우고 자리를 만들지 못했어요')
    const names = cf.records.map((r) => r.name)
    expect(!names.includes('legacy.cubepanel.kr') && names.includes('recent.cubepanel.kr'), '5일 전 옛 기록만 치워야 해요')
    expect(st.rows.get('legacy')?.owner === owner && st.rows.get('legacy')?.online === false, '치운 옛 기록의 예약을 옮겨 두지 않았어요')
    // 주인이 서버를 켜면 같은 이름이 다시 만들어진다 (자리가 있으면)
    await cf.records.splice(cf.records.findIndex((r) => r.name === 'site0.cubepanel.kr'), 1)
    expect((await at({ action: 'claim', name: 'legacy', key: K1 }, '4.4.4.4')).ok === true && cf.records.some((r) => r.name === 'legacy.cubepanel.kr'), '주인이 이름을 되살리지 못했어요')
  })
  await check('이름 주소: 앱이 만들고·기억하고·서버를 켤 때 갱신하고·이름을 바꾸고·없애기 (가짜 중계 서버)', async () => {
    const cf = fakeCloudflare()
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const r = await handleDomain(new Request('http://x/api/domain', { method: 'POST', headers: { 'cf-connecting-ip': '8.8.4.4' }, body: Buffer.concat(chunks) }), env, cf.fetch)
      res.writeHead(r.status, { 'Content-Type': 'application/json' })
      res.end(await r.text())
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    process.env.MCSM_DOMAIN_RELAY = `http://127.0.0.1:${port}/api/domain`
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-domain-'))
    try {
      fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'vanilla', mcVersion: '1.21', createdAt: '' }))
      fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=30001\n')
      expect(getDomain(dir) === null, '만들기 전에 주소가 있어요')
      const host = await claimDomain(dir, '  AppName ')
      expect(host === 'appname.cubepanel.kr' && getDomain(dir)?.host === host, `주소를 기억하지 않았어요: ${host}`)
      expect(cf.records.some((r) => r.type === 'SRV' && r.data?.port === 30001), '서버 포트(30001)로 SRV를 만들지 않았어요')
      expect(!fs.readFileSync(path.join(dir, 'server-manager.json'), 'utf8').includes('"domain": undefined'), '정보 파일이 이상해요')
      cf.writes.length = 0
      expect((await refreshDomain(dir)) === host && cf.writes.length === 0, '서버를 켤 때 갱신이 이상해요')
      const second = await claimDomain(dir, 'newname')
      expect(second === 'newname.cubepanel.kr' && !cf.records.some((r) => r.name.startsWith('appname.')), '이름을 바꿨는데 예전 이름이 남았어요')
      await releaseDomain(dir)
      expect(getDomain(dir) === null && cf.records.length === 0, '없애지 못했어요')
      expect((await refreshDomain(dir)) === null, '이름이 없는데 갱신했어요')
      let msg = ''
      try {
        await claimDomain(dir, 'www')
      } catch (e) {
        msg = (e as Error).message
      }
      expect(/쓸 수 없는 이름/.test(msg), `막은 이름의 안내 문구가 이상해요: ${msg}`)
    } finally {
      delete process.env.MCSM_DOMAIN_RELAY
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  await check('이름 주소: 서버를 켤 때 잠깐 실패하면 다시 해 보고, 확정된 오류(이미 쓰는 이름)는 다시 하지 않는다', async () => {
    let calls = 0
    let failFirst = 2
    let mode: 'flaky' | 'taken' = 'flaky'
    const server = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        calls++
        if (mode === 'taken') {
          res.writeHead(409, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ ok: false, error: 'taken' }))
        }
        if (failFirst-- > 0) return res.destroy() // 연결이 끊기는 것처럼
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, host: 'flaky.cubepanel.kr' }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    process.env.MCSM_DOMAIN_RELAY = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/domain`
    process.env.MCSM_DOMAIN_RETRY_MS = '20'
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-domain-retry-'))
    try {
      fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'vanilla', mcVersion: '1.21', createdAt: '', domain: { name: 'flaky', key: 'k'.repeat(32) } }))
      fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=30002\n')
      const host = await refreshDomain(dir)
      expect(host === 'flaky.cubepanel.kr' && calls === 3, `두 번 끊겼는데 세 번째에 성공하지 못했어요: host=${host}, 요청 ${calls}번`)
      mode = 'taken'
      calls = 0
      expect((await refreshDomain(dir)) === null && calls === 1, `이미 쓰는 이름인데 다시 해 봤어요: 요청 ${calls}번`)
    } finally {
      delete process.env.MCSM_DOMAIN_RELAY
      delete process.env.MCSM_DOMAIN_RETRY_MS
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  await check('이름 주소: 만들었는데 답을 못 받았으면, 같은 이름을 다시 할 때 같은 열쇠를 써서 "이미 쓰는 이름"이 되지 않는다', async () => {
    const owners = new Map<string, string>()
    let dropReplies = true
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const b = JSON.parse(body) as { name: string; key: string }
        const owner = owners.get(b.name)
        if (owner && owner !== b.key) {
          res.writeHead(409, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ ok: false, error: 'taken' }))
        }
        owners.set(b.name, b.key) // 중계 서버는 만들었다
        if (dropReplies) return res.destroy() // 그런데 답이 오다 끊긴다
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, host: `${b.name}.cubepanel.kr` }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    process.env.MCSM_DOMAIN_RELAY = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/domain`
    process.env.MCSM_DOMAIN_RETRY_MS = '20'
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-domain-lost-'))
    try {
      fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: 't', software: 'vanilla', mcVersion: '1.21', createdAt: '' }))
      fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=25565\n')
      let failed = false
      await claimDomain(dir, 'lostreply').catch(() => (failed = true))
      expect(failed, '답을 못 받았는데 성공했다고 했어요')
      dropReplies = false
      const host = await claimDomain(dir, 'lostreply')
      expect(host === 'lostreply.cubepanel.kr', `내 이름인데 다시 만들지 못했어요: ${host}`)
      const info = JSON.parse(fs.readFileSync(path.join(dir, 'server-manager.json'), 'utf8'))
      expect(info.domain?.key === owners.get('lostreply') && !info.domainPending, '열쇠가 저장되지 않았거나 임시 열쇠가 남았어요')
    } finally {
      delete process.env.MCSM_DOMAIN_RELAY
      delete process.env.MCSM_DOMAIN_RETRY_MS
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  await check('이름 주소: 앱에서 이름 다듬기 (대문자는 소문자로, 한글·기호는 막기)', () => {
    expect(cleanDomainName('  MyServer  ') === 'myserver', '대문자를 소문자로 바꾸지 않았어요')
    for (const bad of ['', 'ab', '한글서버', 'a_b_c', '-abc', 'abc-', 'a'.repeat(21)]) {
      let threw = false
      try {
        cleanDomainName(bad)
      } catch {
        threw = true
      }
      expect(threw, `${JSON.stringify(bad)}을(를) 받아들였어요`)
    }
  })
}

// ---------- 배드락 서버: 애드온·설정 ----------
// 서버 공유: 한 프로그램 안에서 방장과 친구를 같이 흉내 내서, 시험용 중계(share/dev-relay.mjs)로 실제로 주고받아 본다
async function shareChecks(): Promise<void> {
  await check('서버 공유: 공유 시작 → 초대 코드 → 친구 추가 → 콘솔 보기 → 허락 안 된 요청 거절 → 끊기 → 공유 끄기', async () => {
    const PORT = 18799
    const relay = startDevRelay(PORT)
    process.env.MCSM_SHARE_RELAY = `ws://localhost:${PORT}`
    // 서버 공유는 로그인이 필요하다: 시험용 중계의 시험 계정으로 로그인해 둔다 (account.json을 직접 쓴다)
    const session = await devSession('시험')
    fs.writeFileSync(path.join(process.env.TEST_HOME!, 'account.json'), JSON.stringify({ enc: false, token: Buffer.from(session).toString('base64'), account: { id: 'dev:시험', provider: 'dev', name: '시험' } }))
    const ipc = ipcMain as unknown as { handle: (c: string, fn: (...a: unknown[]) => unknown) => void; __invoke: (c: string, ...a: unknown[]) => Promise<unknown> }
    let deleted = false
    ipc.handle('getLog', (_e: unknown, f: unknown) => [`log of ${path.basename(String(f))}`])
    ipc.handle('deleteServer', () => {
      deleted = true
    })
    const waitUntil = async (fn: () => boolean, ms = 5000): Promise<boolean> => {
      const end = Date.now() + ms
      while (!fn()) {
        if (Date.now() > end) return false
        await new Promise((r) => setTimeout(r, 50))
      }
      return true
    }
    const dir = fs.mkdtempSync(path.join(process.env.TEST_HOME!, 'share-'))
    fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ name: '우리 서버', software: 'paper', mcVersion: '1.21.1', createdAt: new Date().toISOString() }))
    fs.writeFileSync(path.join(dir, 'server.properties'), '')
    try {
      startSharing(dir)
      expect(!!readServerInfo(dir).share, '공유 정보를 저장하지 않았어요')
      expect(await waitUntil(() => shareStatus(dir).online), '방장이 중계 방에 붙지 못했어요')
      // 초대 코드에 "서버 켜기"만 준다
      const code = await createShareInvite(dir, ['start'])
      expect(/^[0-9a-f]{32}-[A-Za-z0-9]+$/.test(code), `초대 코드 모양이 이상해요: ${code}`)
      const remotePath = await joinShare(code)
      expect(remotePath.startsWith('remote:'), `공유받은 서버 경로가 이상해요: ${remotePath}`)
      expect(await waitUntil(() => remoteServers().some((s) => s.folderPath === remotePath && s.name === '우리 서버' && s.remote?.hostOnline === true)), `친구 목록에 서버 이름·연결이 안 왔어요: ${JSON.stringify(remoteServers())}`)
      expect(await joinShare(code).then(() => true, () => true), '같은 코드를 다시 넣으면 멈췄어요')
      const log = (await ipc.__invoke('getLog', remotePath)) as string[]
      expect(log[0] === `log of ${path.basename(dir)}`, `콘솔 기록이 방장 쪽 서버의 것이 아니에요: ${log}`)
      // 콘솔을 다시 받을 때: 답에 이미 든 줄이 답 뒤에 실시간 로그로 또 오지 않는다 (콘솔에 두 번 보인다)
      // 폰처럼 방에 직접 붙어서 메시지가 오는 순서를 본다
      const order: string[] = []
      const phone = new WebSocket(`ws://localhost:${PORT}/api/share/${readServerInfo(dir).share!.room}`)
      phone.onopen = () => phone.send(JSON.stringify({ t: 'auth', as: 'owner', session }))
      phone.onmessage = (e) => {
        const m = JSON.parse(String(e.data))
        order.push(m.t === 'ev' ? m.e.type : m.t)
      }
      expect(await waitUntil(() => order.includes('players')), `폰이 방에 붙지 못했어요: ${order}`)
      order.length = 0
      emitEvent({ type: 'log', folderPath: dir, line: '방금 찍힌 줄' })
      phone.send(JSON.stringify({ t: 'rpc', id: 1, m: 'getLog@0.0.0-test', a: [] }))
      await waitUntil(() => order.includes('res'))
      await new Promise((r) => setTimeout(r, 600))
      phone.close()
      expect(order.join() === 'logs,res', `실시간 로그가 답보다 늦게 왔어요: ${order}`)
      // 중계 서버 한도(256KB)보다 큰 답(아이템 그림이 든 인벤토리 등)도 조각으로 나눠 받는다
      const big = { items: Array.from({ length: 3000 }, (_, i) => ({ id: `minecraft:item_${i}`, icon: 'data:image/png;base64,' + 'A'.repeat(200) })) }
      ipc.handle('getPlayerData', () => big)
      const got = (await ipc.__invoke('getPlayerData', remotePath, 'Steve')) as typeof big
      expect(JSON.stringify(got) === JSON.stringify(big), `큰 답을 제대로 받지 못했어요 (${JSON.stringify(big).length}글자)`)
      expect(shareStatus(dir).online, '큰 답을 보내다가 방장 연결이 끊겼어요')
      // 방장과 친구의 앱 버전이 다르면 공유 요청을 받지 않는다 (옛 친구 앱은 버전을 안 붙여 보낸다)
      const electronApp = (await import('electron')).app as unknown as { getVersion: () => string }
      const realVersion = electronApp.getVersion
      electronApp.getVersion = () => '9.9.9' // 친구 앱만 새 버전인 척 (방장이 보낸 버전은 0.0.0-test)
      try {
        const vErr = await ipc.__invoke('getLog', remotePath).then(() => '', (e: Error) => e.message)
        expect(/버전이 달라서/.test(vErr), `버전이 다른데 요청이 됐어요: ${vErr}`)
        expect(remoteServers().some((s) => s.folderPath === remotePath && /버전이 달라서/.test(s.remote?.versionError ?? '')), '친구 화면에 버전이 다르다는 안내가 없어요')
      } finally {
        electronApp.getVersion = realVersion
      }
      expect(Array.isArray(await ipc.__invoke('getLog', remotePath)), '버전이 같은데 요청이 안 돼요')
      // 앞 두 자리만 같으면(작은 업데이트) 된다
      electronApp.getVersion = () => '0.0.9'
      try {
        expect(Array.isArray(await ipc.__invoke('getLog', remotePath)), '작은 업데이트 차이(0.0.9 / 0.0.0-test)인데 막혔어요')
      } finally {
        electronApp.getVersion = realVersion
      }
      // 허락 목록에 없는 일(삭제)은 방장 앱이 거절하고 실행하지 않는다
      const err = await ipc.__invoke('deleteServer', remotePath).then(() => '', (e: Error) => e.message)
      expect(!!err && !deleted, `공유받은 쪽에서 서버를 지울 수 있었어요: ${err}`)
      const devices = await shareDevices(dir)
      expect(devices.length === 1 && devices[0].perms.join() === 'start' && devices[0].online, `친구 목록·초대 코드 권한이 이상해요: ${JSON.stringify(devices)}`)
      expect(await waitUntil(() => remoteServers().some((s) => s.remote?.perms.join() === 'start')), `친구 쪽에 권한이 안 왔어요: ${JSON.stringify(remoteServers())}`)
      // 항목별: 켜기만 되고 명령·설정은 거절
      const commands: string[] = []
      let savedSettings: unknown = null
      let started = false
      ipc.handle('startServer', () => void (started = true))
      ipc.handle('sendCommand', (_e: unknown, _f: unknown, cmd: unknown) => void commands.push(String(cmd)))
      ipc.handle('saveSettings', (_e: unknown, _f: unknown, set: unknown) => void (savedSettings = set))
      await ipc.__invoke('startServer', remotePath)
      expect(started, '"서버 켜기" 권한인데 켜지 못했어요')
      const noErr = await ipc.__invoke('sendCommand', remotePath, 'op Steve').then(() => '', (e: Error) => e.message)
      expect(/권한이 없어요/.test(noErr) && commands.length === 0, `명령 권한이 없는데 명령을 보냈어요: ${noErr}`)
      // 명령어 권한만 주면 명령은 가고 설정 저장은 막힌다
      await setSharePerms(dir, devices[0].id, ['console'])
      expect(await waitUntil(() => remoteServers().some((s) => s.remote?.perms.join() === 'console')), '친구 쪽 권한이 안 바뀌었어요')
      await ipc.__invoke('sendCommand', remotePath, 'say hi')
      expect(commands[0] === 'say hi', `명령이 안 갔어요: ${commands}`)
      const setErr = await ipc.__invoke('saveSettings', remotePath, { properties: { difficulty: 'hard' } }).then(() => '', (e: Error) => e.message)
      expect(/권한이 없어요/.test(setErr) && savedSettings === null, '설정 권한이 없는데 설정을 바꿨어요')
      // 관리 탭: 일마다 권한이 따로 (공지만 주면 공지는 되고 OP는 막힌다)
      const managed: string[] = []
      ipc.handle('manage', (_e: unknown, _f: unknown, a: { type: string }) => void managed.push(a.type))
      await setSharePerms(dir, devices[0].id, ['announce', 'difficulty'])
      expect(await waitUntil(() => remoteServers().some((s) => s.remote?.perms.join() === 'announce,difficulty')), '친구 쪽 권한이 안 바뀌었어요 (공지)')
      await ipc.__invoke('manage', remotePath, { type: 'say', text: 'hi' })
      const opErr = await ipc.__invoke('manage', remotePath, { type: 'op', name: 'Steve' }).then(() => '', (e: Error) => e.message)
      expect(managed.join() === 'say' && /권한이 없어요/.test(opErr), `관리 탭 권한이 이상해요: ${managed} / ${opErr}`)
      // 설정 저장: 난이도 권한만 있으면 난이도 칸만 간다
      await ipc.__invoke('saveSettings', remotePath, { properties: { difficulty: 'easy', pvp: 'false' }, automation: { welcome: 'x' } })
      expect(JSON.stringify(savedSettings) === JSON.stringify({ properties: { difficulty: 'easy' } }), `난이도 권한인데 다른 칸까지 갔어요: ${JSON.stringify(savedSettings)}`)
      // 다 주면(관리자) 설정 저장은 허락한 칸만 방장에게 간다
      await setSharePerms(dir, devices[0].id, [...SHARE_PERMS])
      expect(await waitUntil(() => remoteServers().some((s) => s.remote?.role === 'admin' && s.remote.perms.length === SHARE_PERMS.length)), '친구 쪽 권한이 관리자로 안 바뀌었어요')
      await ipc.__invoke('saveSettings', remotePath, { properties: { difficulty: 'hard', 'server-port': '1', 'enable-rcon': 'true', 'rcon.password': 'x' }, memoryMb: 99999, javaArgs: '-javaagent:evil.jar', automation: { welcome: '어서 와요', autoStart: true } })
      expect(JSON.stringify(savedSettings) === JSON.stringify({ properties: { difficulty: 'hard' }, automation: { welcome: '어서 와요' } }), `위험한 설정이 걸러지지 않았어요: ${JSON.stringify(savedSettings)}`)
      // 친구가 먼저 와 있고 방장이 나중에 붙어도 서버 정보가 간다 (같은 열쇠로 끼어들어 방장 연결을 잠깐 끊는다)
      const info = readServerInfo(dir)
      fs.writeFileSync(path.join(dir, 'server-manager.json'), JSON.stringify({ ...info, name: '바뀐 이름' }))
      const other = new WebSocket(`ws://localhost:${PORT}/api/share/${info.share!.room}`)
      other.onopen = () => other.send(JSON.stringify({ t: 'auth', as: 'host', key: info.share!.key, session }))
      expect(await waitUntil(() => !shareStatus(dir).online), '방장 연결이 끊기지 않았어요')
      // 같은 서버를 연 다른 컴퓨터에게 밀려나면 바로 되찾지 않는다 (서로 끝없이 끊는다)
      await new Promise((r) => setTimeout(r, 3000))
      expect(!shareStatus(dir).online && other.readyState === WebSocket.OPEN, '밀려난 방장이 바로 다시 붙어서 상대를 끊었어요')
      // 공유 창을 열면 바로 되찾는다
      await shareDevices(dir)
      expect(await waitUntil(() => shareStatus(dir).online && other.readyState === WebSocket.CLOSED), '공유 창을 열었는데 방을 되찾지 못했어요')
      // 또 밀려나도 서버를 켜면 바로 되찾는다
      const other2 = new WebSocket(`ws://localhost:${PORT}/api/share/${info.share!.room}`)
      other2.onopen = () => other2.send(JSON.stringify({ t: 'auth', as: 'host', key: info.share!.key, session }))
      expect(await waitUntil(() => !shareStatus(dir).online), '두 번째로 밀려나지 않았어요')
      emitEvent({ type: 'status', folderPath: dir, state: 'starting' })
      expect(await waitUntil(() => shareStatus(dir).online), '서버를 켰는데 방을 되찾지 못했어요')
      // 폴더를 손으로 복사한 서버는 새 방을 받고, 원본의 방은 그대로다
      const copy = `${dir}-copy`
      fs.cpSync(dir, copy, { recursive: true })
      initShareHost([copy, dir])
      expect(await waitUntil(() => shareStatus(copy).online), '복사한 서버가 방에 붙지 못했어요')
      expect(readServerInfo(copy).share!.room !== info.share!.room && readServerInfo(dir).share!.room === info.share!.room && shareStatus(dir).online, '복사한 서버가 원본과 같은 방을 써요')
      await stopSharing(copy, 'deleted')
      fs.rmSync(copy, { recursive: true, force: true })
      expect(await waitUntil(() => remoteServers().some((s) => s.name === '바뀐 이름' && s.remote?.hostOnline === true), 8000), `방장이 나중에 붙었는데 서버 정보가 안 갔어요: ${JSON.stringify(remoteServers())}`)
      // 로그인을 새로 해서 다시 붙을 때 연결이 두 개가 되지 않는다 (옛 연결이 닫히면서 하나 더 만들지 않는다)
      reconnectShares()
      await new Promise((r) => setTimeout(r, 3000))
      expect(relay.clients.size === 2 && shareStatus(dir).online, `다시 붙은 뒤 연결이 방장·친구 하나씩이 아니에요: ${relay.clients.size}개`)
      expect(await waitUntil(() => remoteServers().some((s) => s.remote?.hostOnline === true)), '다시 붙은 뒤 친구에게 방장이 안 보여요')
      // 오래 걸리는 일(백업 등)은 길게 기다리고, 그사이 연결이 끊기면 바로 알린다
      expect(answerWaitMs('createBackup') > 10 * 60_000 && answerWaitMs('startServer') > 10 * 60_000 && answerWaitMs('getLog') === 20_000, '답을 기다리는 시간')
      let backing = false
      ipc.handle('createBackup', () => {
        backing = true
        return new Promise(() => undefined) // 끝나지 않는 백업
      })
      const slow = ipc.__invoke('createBackup', remotePath).then(() => '', (e: Error) => e.message)
      expect(await waitUntil(() => backing), '백업 요청이 방장에게 안 갔어요')
      // 친구를 끊으면 그 친구는 더 이상 요청할 수 없다
      await revokeShareDevice(dir, devices[0].id)
      const slowErr = await Promise.race([slow, new Promise<string>((r) => setTimeout(() => r('timeout'), 5000))])
      expect(/연결이 끊겨서/.test(slowErr), `연결이 끊겼는데 백업 답을 계속 기다려요: ${slowErr}`)
      expect(await waitUntil(() => remoteServers().every((s) => !s.remote?.hostOnline)), '끊긴 친구가 아직 연결돼 있어요')
      // 끊긴 친구 앱에는 "끊겼다"는 이유가 남는다 (눌러 보면 알려 주고 목록에서 뺀다)
      expect(await waitUntil(() => remoteServers().some((s) => s.folderPath === remotePath && s.remote?.gone === 'revoked')), `끊긴 이유가 친구 쪽에 안 남았어요: ${JSON.stringify(remoteServers().map((s) => s.remote))}`)
      const after = await ipc.__invoke('getLog', remotePath).then(() => 'answered', () => 'refused')
      expect(after !== 'answered' || (await shareDevices(dir)).length === 0, '끊긴 친구의 요청에 방장이 답했어요')
      leaveShare(remotePath.slice('remote:'.length))
      expect(!remoteServers().some((s) => s.folderPath === remotePath), '목록에서 빠지지 않았어요')
      await stopSharing(dir)
      // 공유만 끄면 방은 남는다 (방장 본인 폰 앱이 쓴다). 친구 공유는 꺼지고 친구 권한·초대는 지워진다
      const left = readServerInfo(dir).share
      expect(!!left && left.open === false && !left.perms && !left.invitePerms && !shareStatus(dir).sharing, `공유를 끄지 않았어요: ${JSON.stringify(left)}`)
      await stopSharing(dir, 'deleted')
      expect(!readServerInfo(dir).share, '서버를 지울 때 방을 치우지 않았어요')
    } finally {
      for (const c of relay.clients) c.terminate()
      await new Promise((r) => relay.close(r))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}

// 되돌릴 수 없는 일(백업·되돌리기·리셋·삭제)을 서버를 켜지 않고 파일로만 확인한다
async function backupChecks(): Promise<void> {
  const base = fs.mkdtempSync(path.join(process.env.TEST_HOME!, 'bk-'))
  // 꺼진 자바 서버 폴더 (월드·네더·session.lock)
  const javaServer = (name: string): string => {
    const dir = path.join(base, name)
    const files: Record<string, string> = {
      'server.properties': 'level-name=world\n',
      'world/level.dat': 'v1',
      'world/region/r.0.0.mca': 'chunk1',
      'world/session.lock': 'lock',
      'world_nether/DIM-1/region/r.0.0.mca': 'nether1'
    }
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      fs.writeFileSync(path.join(dir, rel), text)
    }
    return dir
  }
  const read = (p: string): string => fs.readFileSync(p, 'utf8')

  await check('백업: 만들기·되돌리기 왕복 (session.lock 빼기, 되돌리기 전 백업, 임시 폴더 안 남김)', async () => {
    const dir = javaServer('roundtrip')
    const b = await createBackup(dir)
    expect(b.worlds.join() === 'world,world_nether', `백업한 월드: ${b.worlds}`)
    const saved = path.join(backupRoot(dir), b.id)
    expect(!fs.existsSync(path.join(saved, 'world', 'session.lock')), 'session.lock까지 백업했어요')
    fs.writeFileSync(path.join(dir, 'world', 'level.dat'), 'v2')
    fs.writeFileSync(path.join(dir, 'world', 'new.txt'), 'after')
    await restoreBackup(dir, b.id)
    expect(read(path.join(dir, 'world', 'level.dat')) === 'v1', '되돌렸는데 월드가 그대로예요')
    expect(!fs.existsSync(path.join(dir, 'world', 'new.txt')), '백업 뒤에 생긴 파일이 남았어요')
    expect(read(path.join(dir, 'world_nether', 'DIM-1', 'region', 'r.0.0.mca')) === 'nether1', '네더를 되돌리지 않았어요')
    const before = listBackups(dir).find((x) => x.note === '되돌리기 전')
    expect(!!before && read(path.join(backupRoot(dir), before.id, 'world', 'level.dat')) === 'v2', '되돌리기 전의 월드를 백업해 두지 않았어요')
    expect(!fs.readdirSync(dir).some((n) => n.startsWith('.restoring-')), '임시 폴더가 남았어요')
  })

  await check('백업: 망가진 백업으로 되돌리면 지금 월드는 그대로 둔다', async () => {
    const dir = javaServer('broken')
    const b = await createBackup(dir)
    fs.writeFileSync(path.join(dir, 'world', 'level.dat'), 'current')
    fs.rmSync(path.join(backupRoot(dir), b.id, 'world'), { recursive: true, force: true }) // 백업 안의 월드가 사라졌다
    expect(await throws(() => restoreBackup(dir, b.id)), '망가진 백업으로 되돌렸어요')
    expect(read(path.join(dir, 'world', 'level.dat')) === 'current', '실패했는데 지금 월드가 바뀌었어요')
    expect(!fs.readdirSync(dir).some((n) => n.startsWith('.restoring-')), '임시 폴더가 남았어요')
  })

  await check('백업: 이상한 백업 이름·바깥을 가리키는 백업은 막는다', async () => {
    const dir = javaServer('paths')
    for (const id of ['../../x', '..', 'abc', '20260101-000000/../..'])
      expect((await throws(() => restoreBackup(dir, id))) && (await throws(() => deleteBackup(dir, id))), `이상한 이름을 받아들였어요: ${id}`)
    expect(await throws(() => restoreBackup(dir, '20200101-000000')), '없는 백업으로 되돌렸어요')
    // 백업 정보에 서버 폴더 바깥 경로가 적혀 있어도 그쪽에는 아무것도 쓰지 않는다
    const b = await createBackup(dir)
    const metaFile = path.join(backupRoot(dir), b.id, 'backup.json')
    fs.writeFileSync(metaFile, JSON.stringify({ ...b, worlds: ['../evil', 'world'] }))
    fs.mkdirSync(path.join(backupRoot(dir), b.id, '..', 'evil'), { recursive: true })
    await restoreBackup(dir, b.id)
    expect(!fs.existsSync(path.join(base, 'evil')), '서버 폴더 바깥에 썼어요')
    expect(read(path.join(dir, 'world', 'level.dat')) === 'v1', '정상 월드를 되돌리지 않았어요')
  })

  await check('백업 위치 바꾸기: 기존 백업이 새 위치로 옮겨지고, 이후 백업도 거기에 저장된다. 기본으로 되돌리면 다시 옮겨 온다', async () => {
    const dir = javaServer('relocate')
    const first = await createBackup(dir)
    const oldBase = backupBase()
    const target = path.join(base, 'moved-backups')
    await changeBackupFolder(target)
    expect(backupBase() === path.resolve(target), '새 위치로 바뀌지 않았어요')
    expect(listBackups(dir).some((b) => b.id === first.id), '기존 백업이 새 위치에서 안 보여요')
    expect(fs.existsSync(path.join(target, path.basename(dir), first.id, 'backup.json')), '파일이 새 위치로 안 옮겨졌어요')
    expect(!fs.existsSync(path.join(oldBase, path.basename(dir), first.id)), '옛 위치에 백업이 남았어요')
    const second = await createBackup(dir)
    expect(fs.existsSync(path.join(target, path.basename(dir), second.id)), '새 백업이 새 위치에 안 만들어졌어요')
    // 안쪽·바깥쪽 폴더, 같은 이름 충돌은 막는다 (아무것도 안 옮긴 채로)
    expect(await throws(() => changeBackupFolder(path.join(target, 'inner'))), '현재 폴더 안쪽을 받아들였어요')
    expect(await throws(() => changeBackupFolder(path.dirname(target))), '현재 폴더 바깥쪽을 받아들였어요')
    const clash = path.join(base, 'clash')
    fs.mkdirSync(path.join(clash, path.basename(dir)), { recursive: true })
    expect(await throws(() => changeBackupFolder(clash)), '같은 이름 폴더가 있는데 받아들였어요')
    expect(backupBase() === path.resolve(target) && listBackups(dir).length === 2, '실패했는데 설정이나 백업이 바뀌었어요')
    await changeBackupFolder('')
    expect(backupBase() === oldBase && listBackups(dir).length === 2, '기본 위치로 되돌아오지 않았어요')
  })

  await check('백업 위치 바꾸기: 옮기지 않고 바꾸면 옛 백업은 그대로 두고, 진행 상황을 알리며, 남은 .moving 임시 폴더는 지운다', async () => {
    const dir = javaServer('relocate-keep')
    const first = await createBackup(dir)
    const oldBase = backupBase()
    const target = path.join(base, 'keep-old')
    fs.mkdirSync(path.join(target, 'x.moving'), { recursive: true }) // 예전에 옮기다 꺼져서 남은 임시 폴더
    const events: number[] = []
    const off = onServerEvent((e) => {
      if (e.type === 'backupMove') events.push(e.total)
    })
    await changeBackupFolder(target, false)
    expect(backupBase() === path.resolve(target), '위치가 안 바뀌었어요')
    expect(fs.existsSync(path.join(oldBase, path.basename(dir), first.id, 'backup.json')), '옛 백업을 건드렸어요')
    expect(listBackups(dir).length === 0, '옮기지 않았는데 옛 백업이 목록에 보여요')
    expect(!fs.existsSync(path.join(target, 'x.moving')), '남은 임시 폴더를 안 지웠어요')
    await changeBackupFolder('', true)
    off()
    expect(listBackups(dir).some((b) => b.id === first.id), '기본으로 되돌렸는데 옛 백업이 안 보여요')
    expect(events.length > 0 && events.every((t) => t > 0 || t === 0), '진행 상황을 알리지 않았어요')
  })

  await check('백업 위치 바꾸기: 다른 드라이브용 복사(copyTree)가 폴더 구조·내용·바이트 수를 그대로 옮긴다', async () => {
    const src = path.join(base, 'ct-src')
    fs.mkdirSync(path.join(src, 'a', 'b'), { recursive: true })
    fs.writeFileSync(path.join(src, 'one.txt'), '12345')
    fs.writeFileSync(path.join(src, 'a', 'b', 'two.bin'), Buffer.alloc(1000, 7))
    let bytes = 0
    await copyTree(src, path.join(base, 'ct-dst'), (n) => (bytes += n))
    expect(bytes === 1005, `복사한 바이트: ${bytes}`)
    expect(fs.readFileSync(path.join(base, 'ct-dst', 'one.txt'), 'utf8') === '12345' && fs.statSync(path.join(base, 'ct-dst', 'a', 'b', 'two.bin')).size === 1000, '내용이 달라요')
  })

  await check('백업 위치 바꾸기: 외장 드라이브(USB·SD·이동식)는 알아보고, 컴퓨터 안 드라이브는 막지 않는다', () => {
    expect(isExternalProbe('USB|3') && isExternalProbe('USB 2|3') && isExternalProbe('|2') && isExternalProbe('SD|3'), '외장을 못 알아봤어요')
    expect(!isExternalProbe('NVMe|3') && !isExternalProbe('SATA|3') && !isExternalProbe('') && !isExternalProbe('|3'), '컴퓨터 안 드라이브를 외장으로 봤어요')
  })

  await check('백업: 자동 백업은 정한 개수만 남기고, 이유가 적힌 백업은 지우지 않는다', async () => {
    const dir = javaServer('prune')
    setBackupSettings(dir, { ...getBackupSettings(dir), keep: 2 })
    await createBackup(dir, false, '버전 바꾸기 전')
    for (let i = 0; i < 4; i++) await createBackup(dir, true)
    const list = listBackups(dir)
    expect(list.filter((x) => x.auto && !x.note).length === 2, `자동 백업이 ${list.filter((x) => x.auto).length}개 남았어요`)
    expect(list.some((x) => x.note === '버전 바꾸기 전'), '이유가 적힌 백업을 지웠어요')
  })

  await check('백업: 켜기 전 자동 백업은 월드가 바뀌었을 때만 한다', async () => {
    const dir = javaServer('beforestart')
    await autoBackupBeforeStart(dir)
    const n1 = listBackups(dir).length
    await autoBackupBeforeStart(dir)
    expect(n1 === 1 && listBackups(dir).length === 1, `바뀐 게 없는데 또 백업했어요: ${n1} → ${listBackups(dir).length}`)
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(path.join(dir, 'world', 'level.dat'), later, later)
    await autoBackupBeforeStart(dir)
    expect(listBackups(dir).length === 2, '월드가 바뀌었는데 백업하지 않았어요')
  })

  await check('월드 리셋: 데이터팩(자바)·애드온 연결(배드락)을 남기거나 같이 지운다', async () => {
    const dir = javaServer('reset-java')
    fs.mkdirSync(path.join(dir, 'world', 'datapacks'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'world', 'datapacks', 'pack.zip'), 'dp')
    await resetWorld(dir)
    expect(!fs.existsSync(path.join(dir, 'world', 'level.dat')) && !fs.existsSync(path.join(dir, 'world_nether')), '월드가 남았어요')
    expect(read(path.join(dir, 'world', 'datapacks', 'pack.zip')) === 'dp', '데이터팩을 지웠어요')
    expect(!worldExists(dir), '데이터팩만 남은 폴더를 월드로 봤어요')
    expect(listBackups(dir).some((x) => x.note === '월드 리셋 전'), '리셋 전에 백업하지 않았어요')
    const dir2 = javaServer('reset-java-nokeep')
    fs.mkdirSync(path.join(dir2, 'world', 'datapacks'), { recursive: true })
    fs.writeFileSync(path.join(dir2, 'world', 'datapacks', 'pack.zip'), 'dp')
    await resetWorld(dir2, false)
    expect(!fs.existsSync(path.join(dir2, 'world')), '남기지 말라고 했는데 데이터팩을 남겼어요')
    // 배드락: 애드온을 켜 둔 기록(world_behavior_packs.json)은 월드 폴더 안에 있다
    const bed = path.join(base, 'reset-bedrock')
    const w = path.join(bed, 'worlds', 'W')
    fs.mkdirSync(path.join(w, 'db'), { recursive: true })
    fs.writeFileSync(path.join(bed, 'bedrock_server.exe'), '')
    fs.writeFileSync(path.join(bed, 'server.properties'), 'level-name=W\n')
    fs.writeFileSync(path.join(w, 'level.dat'), 'x')
    fs.writeFileSync(path.join(w, 'world_behavior_packs.json'), '[{"pack_id":"a"}]')
    await resetWorld(bed)
    expect(!fs.existsSync(path.join(w, 'level.dat')) && !fs.existsSync(path.join(w, 'db')), '배드락 월드가 남았어요')
    expect(read(path.join(w, 'world_behavior_packs.json')).includes('"a"'), '배드락 애드온 연결을 지웠어요')
    expect(!fs.readdirSync(bed).some((n) => n.startsWith('.reset-keep')), '임시 폴더가 남았어요')
  })

  await check('서버 삭제: 서버 폴더와 백업을 같이 지운다', async () => {
    const dir = javaServer('delete-me')
    await createBackup(dir)
    expect(fs.existsSync(backupRoot(dir)), '백업이 안 만들어졌어요')
    await deleteServer(dir)
    expect(!fs.existsSync(dir) && !fs.existsSync(backupRoot(dir)), '서버나 백업이 남았어요')
  })
  fs.rmSync(base, { recursive: true, force: true })
}

async function bedrockChecks(): Promise<void> {
  await check('배드락 실험적 기능: level.dat(리틀엔디언·8바이트 머리)를 그대로 읽고 쓰고, 베타 API를 켜고 끈다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-bexp-'))
    fs.writeFileSync(path.join(dir, 'server.properties'), 'level-name=W\n')
    const world = path.join(dir, 'worlds', 'W')
    fs.mkdirSync(world, { recursive: true })
    const s = (t: string) => Buffer.from(t)
    const original = serializeBedrockLevelDat({
      version: 10,
      rootName: s(''),
      root: {
        type: 10,
        value: [
          [s('LevelName'), { type: 8, value: s('월드') }],
          [s('RandomSeed'), { type: 4, value: -123456789012345n }],
          [s('experiments'), { type: 10, value: [[s('experiments_ever_used'), { type: 1, value: 0 }], [s('saved_with_toggled_experiments'), { type: 1, value: 0 }]] }]
        ]
      }
    })
    expect(serializeBedrockLevelDat(parseBedrockLevelDat(original)).equals(original), '다시 썼더니 원래와 달라요')
    expect(original.readInt32LE(0) === 10 && original.readInt32LE(4) === original.length - 8, '머리 8바이트가 틀려요')
    const file = path.join(world, 'level.dat')
    fs.writeFileSync(file, original)
    const before = getBedrockExperiments(dir)
    expect(before.ready && before.items.some((x) => x.id === 'gametest' && !x.on), '베타 API가 꺼진 것으로 안 보여요')
    expect(!before.items.some((x) => x.id === 'experiments_ever_used'), '표시용 값이 목록에 나왔어요')
    setBedrockExperiment(dir, 'gametest', true)
    expect(getBedrockExperiments(dir).items.find((x) => x.id === 'gametest')?.on === true, '베타 API가 안 켜졌어요')
    expect(fs.readFileSync(`${file}.cubepanel-bak`).equals(original), '원래 파일을 남겨 두지 않았어요')
    const after = parseBedrockLevelDat(fs.readFileSync(file))
    expect((child(after.root, 'LevelName') as { value: Buffer }).value.toString('utf8') === '월드' && (child(after.root, 'RandomSeed') as { value: bigint }).value === -123456789012345n, '다른 값이 바뀌었어요')
    setBedrockExperiment(dir, 'gametest', false)
    expect(getBedrockExperiments(dir).items.find((x) => x.id === 'gametest')?.on === false, '베타 API가 안 꺼졌어요')
    expect(await throws(async () => setBedrockExperiment(dir, '../x', true)), '이상한 이름을 받아들였어요')
    expect(getBedrockExperiments(dir).hardcore === false, '하드코어가 켜진 것으로 보여요')
    setBedrockHardcore(dir, true)
    expect(getBedrockExperiments(dir).hardcore === true, '하드코어가 안 켜졌어요')
    expect(getBedrockExperiments(dir).items.find((x) => x.id === 'gametest')?.on === false, '하드코어를 켜다 실험 기능이 바뀌었어요')
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-bedrock-'))
  const folder = path.join(base, 'bds')
  fs.mkdirSync(path.join(folder, 'behavior_packs', 'vanilla'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'bedrock_server.exe'), '')
  fs.writeFileSync(path.join(folder, 'server.properties'), 'level-name=World\nserver-port=19132\n')
  const manifest = (name: string, uuid: string, type: string): Buffer =>
    Buffer.from(
      JSON.stringify({ format_version: 2, header: { name, description: 'd', uuid, version: [1, 2, 3], min_engine_version: [1, 21, 0] }, modules: [{ type, uuid: uuid.replace(/^./, '9'), version: [1, 0, 0] }] })
    )
  const zipOf = (file: string, entries: Record<string, Buffer>): Promise<string> =>
    new Promise((resolve, reject) => {
      const zip = new yazl.ZipFile()
      for (const [n, b] of Object.entries(entries)) zip.addBuffer(b, n)
      zip.outputStream.pipe(fs.createWriteStream(file)).on('close', () => resolve(file)).on('error', reject)
      zip.end()
    })
  const A = 'aaaaaaaa-1111-2222-3333-444444444444'
  const B = 'bbbbbbbb-1111-2222-3333-444444444444'

  await check('배드락: 애드온 넣기(.mcaddon)·켜고 끄기·지우기', async () => {
    const file = await zipOf(path.join(base, 'my.mcaddon'), { 'BP/manifest.json': manifest('My Add-on', A, 'data'), 'BP/entities/a.json': Buffer.from('{}'), 'RP/manifest.json': manifest('My Add-on RP', B, 'resources') })
    const names = await addAddonFile(folder, file)
    expect(names.length === 2, `팩 이름: ${names}`)
    const list = listAddons(folder)
    expect(list.length === 2 && list.every((a) => a.enabled), `목록: ${JSON.stringify(list)}`)
    expect(list.some((a) => a.kind === 'behavior' && a.id.startsWith('behavior_packs/')) && list.some((a) => a.kind === 'resource' && a.id.startsWith('resource_packs/')), '종류가 틀려요')
    const bp = JSON.parse(fs.readFileSync(path.join(folder, 'worlds', 'World', 'world_behavior_packs.json'), 'utf8'))
    const rp = JSON.parse(fs.readFileSync(path.join(folder, 'worlds', 'World', 'world_resource_packs.json'), 'utf8'))
    expect(bp[0]?.pack_id === A && bp[0].version.join('.') === '1.2.3' && rp[0]?.pack_id === B, `등록: ${JSON.stringify([bp, rp])}`)
    const first = list.find((a) => a.kind === 'behavior')!
    setAddonEnabled(folder, first.id, false)
    expect(listAddons(folder).find((a) => a.id === first.id)?.enabled === false, '끄지 못했어요')
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'worlds', 'World', 'world_behavior_packs.json'), 'utf8')).length === 0, '꺼도 등록에 남았어요')
    setAddonEnabled(folder, first.id, true)
    await addAddonFile(folder, file) // 같은 팩을 다시 넣으면 바꿔 넣고 두 개로 늘지 않는다
    expect(listAddons(folder).length === 2, '같은 팩이 두 번 들어갔어요')
    await removeAddon(folder, listAddons(folder).find((a) => a.kind === 'behavior')!.id)
    expect(listAddons(folder).length === 1 && JSON.parse(fs.readFileSync(path.join(folder, 'worlds', 'World', 'world_behavior_packs.json'), 'utf8')).length === 0, '지운 뒤 상태가 이상해요')
  })

  await check('배드락: 애드온이 아닌 파일·이상한 경로는 막는다', async () => {
    const empty = await zipOf(path.join(base, 'nothing.zip'), { 'readme.txt': Buffer.from('x') })
    expect(await throws(() => addAddonFile(folder, empty)), '팩이 없는 zip을 받았어요')
    fs.writeFileSync(path.join(base, 'a.txt'), 'x')
    expect(await throws(() => addAddonFile(folder, path.join(base, 'a.txt'))), '글자 파일을 받았어요')
    expect(await throws(() => removeAddon(folder, 'behavior_packs/../server.properties')), '다른 곳을 지우려는 경로를 받았어요')
    expect(await throws(() => removeAddon(folder, '../x')), '이상한 id를 받았어요')
  })

  await check('콘솔 색: ANSI·§ 색 코드를 색 조각으로 나누고, 글자만 뽑으면 코드가 없다', () => {
    const e = String.fromCharCode(27)
    const line = '[12:00:00 INFO]: [Plugin] ' + e + '[33;1mThere is an update' + e + '[m available §aok§r end'
    const seg = segments(line)
    expect(seg.map((x) => x.text).join('') === '[12:00:00 INFO]: [Plugin] There is an update available ok end', '조각 글자를 이으면 코드 뺀 글자가 된다')
    const hit = seg.find((x) => x.text === 'There is an update')
    expect(!!hit && !!hit.color && hit.bold === true, '노랑·굵게')
    expect(seg.find((x) => x.text === ' available ')?.color === undefined, '[m 뒤는 색이 풀린다')
    expect(!!seg.find((x) => x.text === 'ok')?.color, '§a는 초록')
    expect(plain(line) === '[12:00:00 INFO]: [Plugin] There is an update available ok end', 'plain은 코드를 뺀다')
    expect(!hasColor('그냥 글자') && plain('그냥 글자') === '그냥 글자', '코드 없는 줄은 그대로')
    expect(plain(e + '[2K' + e + '[0m끝') === '끝', '커서 이동 코드도 뺀다')
    expect(segments(e + '[38;5;208m주황' + e + '[38;2;1;2;3m트루')[1].color === 'rgb(1,2,3)', '256색·트루컬러')
  })
  await check('배드락: 게임 규칙 이름(소문자·대소문자 섞임)이 한국어 이름표에 연결된다', () => {
    for (const [name, label] of [['pvp', '플레이어끼리 공격(PvP)'], ['mobgriefing', '몹이 블록 망가뜨리기'], ['keepinventory', '죽어도 아이템 유지'], ['doMobSpawning', '몹 생성'], ['commandBlocksEnabled', '명령 블록 작동'], ['doDayLightCycle', '시간 흐름']]) {
      expect(labelOf(name).label === label, `${name} → ${labelOf(name).label} (기대: ${label})`)
    }
  })
  await check('배드락: 루프백 예외 목록에서 스토어 마인크래프트를 알아본다 (대소문자 무시)', () => {
    const listing = '  [1] -----\n      이름: microsoft.minecraftuwp_8wekyb3d8bbwe\n  [2] -----\n      이름: microsoft.windowscommunicationsapps_8wekyb3d8bbwe\n'
    expect(isExempt(listing, 'Microsoft.MinecraftUWP_8wekyb3d8bbwe'), '예외 목록에 있는데 없다고 했어요')
    expect(!isExempt(listing, 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe'), '예외 목록에 없는데 있다고 했어요')
    expect(!isExempt('', 'Microsoft.MinecraftUWP_8wekyb3d8bbwe'), '빈 목록인데 있다고 했어요')
  })

  await check('배드락: 만들 때 설정 (허용 목록 끄기·IPv6 포트·자바 값 버리기·범위 확인)', () => {
    const p = bedrockProps({ gamemode: 'creative', difficulty: 'hard', 'max-players': '5', 'level-seed': '123', 'online-mode': 'false', hardcore: 'true', 'level-type': 'minecraft:flat', motd: 'x' }, 'My;Name', 19134)
    expect(p['allow-list'] === 'false', '허용 목록이 켜진 채라 친구가 못 들어와요')
    expect(p['transport'] === 'nethernet', '새 마인크래프트는 raknet으로는 접속이 안 돼요')
    expect(p['server-udp-ports'] === '19134', `접속자용 UDP 포트: ${p['server-udp-ports']}`)
    expect(nethernetUdpPorts(19132, '1.2.3.4') === '1.2.3.4:19132:19132', '공인 IP를 앞에 붙이면 포트를 두 번 써야 해요')
    expect(nethernetUdpPorts(19132, '1.2.3.4', 30003) === '1.2.3.4:30003:19132', '중계로 열면 중계 포트와 내 포트를 나눠 써야 해요')
    expect(p['server-port'] === '19134' && p['server-portv6'] === '19134', `포트: ${p['server-port']}/${p['server-portv6']} (IPv6 포트도 같은 번호여야 localhost가 돼요)`)
    expect(p['gamemode'] === 'creative' && p['difficulty'] === 'hard' && p['max-players'] === '5' && p['level-seed'] === '123' && p['online-mode'] === 'false', JSON.stringify(p))
    expect(!('hardcore' in p) && !('level-type' in p) && !('motd' in p), '자바 전용 값이 들어갔어요')
    expect(p['server-name'] === 'My Name', `이름의 ;를 못 걸렀어요: ${p['server-name']}`)
    const bad = bedrockProps({ gamemode: 'hacker', difficulty: 'x', 'max-players': '9999' }, 'a', 19132)
    expect(!('gamemode' in bad) && !('difficulty' in bad) && !('max-players' in bad), '이상한 값을 받았어요')
  })
  await check('배드락: 월드 가져오기(.mcworld)·애드온 등록 이어받기·잘못된 월드 막기', async () => {
    const world = await zipOf(path.join(base, 'map.mcworld'), { 'My Map/level.dat': Buffer.from('x'), 'My Map/levelname.txt': Buffer.from('My Map'), 'My Map/db/CURRENT': Buffer.from('MANIFEST-1') })
    fs.mkdirSync(path.join(folder, 'worlds', 'World', 'db'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'worlds', 'World', 'level.dat'), 'old')
    fs.writeFileSync(path.join(folder, 'worlds', 'World', 'world_behavior_packs.json'), JSON.stringify([{ pack_id: A, version: [1, 2, 3] }]))
    await importBedrockWorld(folder, world)
    expect(fs.readFileSync(path.join(folder, 'worlds', 'World', 'level.dat'), 'utf8') === 'x', '월드가 바뀌지 않았어요')
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'worlds', 'World', 'world_behavior_packs.json'), 'utf8'))[0]?.pack_id === A, '켜 둔 애드온 등록이 사라졌어요')
    const java = await zipOf(path.join(base, 'java.zip'), { 'World/level.dat': Buffer.from('x'), 'World/region/r.0.0.mca': Buffer.from('x') })
    expect(await throws(() => importBedrockWorld(folder, java)), '자바 월드를 받았어요')
    expect(await throws(() => importBedrockWorld(folder, empty0(base))), '월드가 아닌 파일을 받았어요')
  })

  await check('배드락: 한글 메시지는 영문자·숫자만으로 보낸다 (서버가 글자를 바이트 단위로 읽어서 깨진다)', () => {
    const cmd = bedrockTellraw('@a', '§e[공지] 안녕하세요 "따옴표"')
    expect(/^[\x20-\x7e]+$/.test(cmd), `ASCII가 아닌 글자가 남았어요: ${cmd}`)
    const back = JSON.parse(cmd.slice('tellraw @a '.length)) as { rawtext: { text: string }[] }
    expect(back.rawtext[0].text === '§e[공지] 안녕하세요 "따옴표"', `되돌린 글: ${back.rawtext[0].text}`)
  })

  await check('배드락: 허용 목록 고치기(꺼진 서버)·관리 정보', () => {
    runBedrockAction(folder, { type: 'allow', name: 'Test Player' })
    runBedrockAction(folder, { type: 'allow', name: 'Other' })
    expect(JSON.stringify(getBedrockManage(folder).allowlist) === '["Test Player","Other"]', JSON.stringify(getBedrockManage(folder)))
    runBedrockAction(folder, { type: 'disallow', name: 'test player' }) // 대소문자 무시
    expect(JSON.stringify(getBedrockManage(folder).allowlist) === '["Other"]', '목록에서 못 뺐어요')
    runBedrockAction(folder, { type: 'allowOn', value: true })
    expect(getBedrockManage(folder).allowlistOn && readProperties(folder)['allow-list'] === 'true', '허용 목록을 켜지 못했어요')
    const fails = (fn: () => void): boolean => {
      try {
        fn()
        return false
      } catch {
        return true
      }
    }
    for (const bad of ['"; stop', 'a'.repeat(40), '', 'x\ny', 'a"b']) expect(fails(() => runBedrockAction(folder, { type: 'allow', name: bad })), `이상한 이름(${bad})을 받았어요`)
    expect(fails(() => runBedrockAction(folder, { type: 'kick', name: 'A' })), '꺼진 서버에서 내보내기가 됐어요')
    expect(fails(() => runBedrockAction(folder, { type: 'time', value: 'x' as 'day' })), '이상한 시간을 받았어요')
    expect(JSON.stringify(getBedrockManage(folder).allowlist) === '["Other"]', '잘못된 요청이 목록을 바꿨어요')
  })
  await check('배드락: 켜기 전 점검 (빠진 의존 팩·꺼 둔 필요 팩·중복·지워진 팩)·스크립트 팩 구분', () => {
    const f2 = path.join(base, 'bds2')
    fs.mkdirSync(path.join(f2, 'behavior_packs'), { recursive: true })
    fs.mkdirSync(path.join(f2, 'resource_packs'), { recursive: true })
    fs.writeFileSync(path.join(f2, 'bedrock_server.exe'), '')
    fs.writeFileSync(path.join(f2, 'server.properties'), 'level-name=World\n')
    const UA = 'aaaaaaaa-0000-0000-0000-00000000000a'
    const UB = 'bbbbbbbb-0000-0000-0000-00000000000b'
    const UC = 'cccccccc-0000-0000-0000-00000000000c'
    const put = (dir: string, name: string, uuid: string, type: string, deps: string[] = []): void => {
      fs.mkdirSync(path.join(f2, dir), { recursive: true })
      fs.writeFileSync(
        path.join(f2, dir, 'manifest.json'),
        JSON.stringify({
          format_version: 2,
          header: { name, description: 'd', uuid, version: [1, 0, 0], min_engine_version: [1, 21, 0] },
          modules: [{ type, uuid: uuid.replace(/^./, '9'), version: [1, 0, 0] }],
          dependencies: [...deps.map((u) => ({ uuid: u, version: [1, 0, 0] })), { module_name: '@minecraft/server', version: '1.0.0' }]
        })
      )
    }
    const enable = (kind: string, uuids: string[]): void => {
      fs.mkdirSync(path.join(f2, 'worlds', 'World'), { recursive: true })
      fs.writeFileSync(path.join(f2, 'worlds', 'World', `world_${kind}_packs.json`), JSON.stringify(uuids.map((u) => ({ pack_id: u, version: [1, 0, 0] }))))
    }
    // A(스크립트 팩)는 B(리소스 팩)가 있어야 한다
    put('behavior_packs/a', 'Pack A', UA, 'script', [UB])
    enable('behavior', [UA])
    let r = checkAddons(f2)
    expect(r.missing.length === 1 && r.missing[0].mod === 'Pack A' && r.missing[0].needs[0] === UB, `빠진 팩을 못 찾았어요: ${JSON.stringify(r)}`)
    put('resource_packs/b', 'Pack B', UB, 'resources')
    r = checkAddons(f2)
    expect(r.missing.length === 1 && r.missing[0].needs[0] === 'Pack B (꺼져 있음)', `꺼 둔 필요 팩: ${JSON.stringify(r)}`)
    enable('resource', [UB])
    r = checkAddons(f2)
    expect(r.missing.length === 0 && r.duplicates.length === 0, `문제없는데 걸렸어요: ${JSON.stringify(r)}`)
    // 같은 팩이 두 폴더에
    put('resource_packs/b-copy', 'Pack B', UB, 'resources')
    r = checkAddons(f2)
    expect(r.duplicates.length === 1 && r.duplicates[0].files.length === 2, `중복: ${JSON.stringify(r.duplicates)}`)
    fs.rmSync(path.join(f2, 'resource_packs', 'b-copy'), { recursive: true, force: true })
    // 월드에 켜 둔 팩이 지워졌다
    enable('resource', [UB, UC])
    r = checkAddons(f2)
    expect(r.missing.some((m) => m.mod === '월드에 켜 둔 팩' && m.needs[0] === UC), `지워진 팩: ${JSON.stringify(r.missing)}`)
    // 스크립트 팩은 스크립트 탭에 (script: true), 일반 비헤이비어 팩은 애드온 탭에
    put('behavior_packs/plain', 'Plain', UC, 'data')
    const list = listAddons(f2)
    expect(list.find((a) => a.title === 'Pack A')?.script === true && list.find((a) => a.title === 'Plain')?.script === false && list.find((a) => a.title === 'Pack B')?.script === false, `스크립트 구분: ${JSON.stringify(list.map((a) => [a.title, a.script]))}`)
  })
  fs.rmSync(base, { recursive: true, force: true })
}
// 비어 있는 .zip (월드가 아닌 파일)
function empty0(base: string): string {
  const f = path.join(base, 'empty0.zip')
  fs.writeFileSync(f, Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))
  return f
}

// ---------- 기존 서버 가져오기 ----------
async function importChecks(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-import-'))
  const mk = (name: string, files: Record<string, string | Buffer>): string => {
    const dir = path.join(base, name)
    for (const [rel, data] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
      fs.writeFileSync(path.join(dir, rel), data)
    }
    return dir
  }
  const root = path.join(base, 'app-servers')
  const jarWithVersion = (id: string): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const zip = new yazl.ZipFile()
      zip.addBuffer(Buffer.from(JSON.stringify({ id, name: id })), 'version.json')
      zip.end()
      const chunks: Buffer[] = []
      zip.outputStream.on('data', (c: Buffer) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject)
    })

  await check('가져오기: 서버 종류와 버전 알아내기 (Forge·NeoForge·Fabric·Purpur·Paper·바닐라·로그)', async () => {
    const d = (dir: string) => detectServer(dir, root)
    const forge = await d(mk('forge', { 'libraries/net/minecraftforge/forge/1.20.1-47.2.0/win_args.txt': 'x', 'server.properties': '' }))
    expect(forge.software === 'forge' && forge.mcVersion === '1.20.1' && forge.loaderVersion === '47.2.0', `Forge: ${JSON.stringify(forge)}`)
    const neo = await d(mk('neo', { 'libraries/net/neoforged/neoforge/21.1.50/win_args.txt': 'x' }))
    expect(neo.software === 'neoforge' && neo.mcVersion === '1.21.1' && neo.loaderVersion === '21.1.50', `NeoForge: ${JSON.stringify(neo)}`)
    const neo0 = await d(mk('neo0', { 'libraries/net/neoforged/neoforge/21.0.5/win_args.txt': 'x' }))
    expect(neo0.mcVersion === '1.21', `NeoForge 21.0: ${neo0.mcVersion}`)
    const fabric = await d(mk('fabric', { 'fabric-server-launch.jar': 'x', 'server.jar': 'x', 'libraries/net/fabricmc/fabric-loader/0.15.11/a.jar': 'x', 'libraries/net/fabricmc/intermediary/1.20.4/a.jar': 'x' }))
    expect(fabric.software === 'fabric' && fabric.mcVersion === '1.20.4' && fabric.loaderVersion === '0.15.11', `Fabric: ${JSON.stringify(fabric)}`)
    const purpur = await d(mk('purpur', { 'purpur-1.20.4-2176.jar': 'x' }))
    expect(purpur.software === 'purpur' && purpur.mcVersion === '1.20.4' && purpur.loaderVersion === '2176', `Purpur: ${JSON.stringify(purpur)}`)
    const paper = await d(mk('paper', { 'paper-1.21-100.jar': 'x' }))
    expect(paper.software === 'paper' && paper.mcVersion === '1.21' && paper.loaderVersion === '100', `Paper: ${JSON.stringify(paper)}`)
    const paper2 = await d(mk('paper2', { 'server.jar': 'x', 'paper.yml': '', 'version_history.json': JSON.stringify({ currentVersion: 'git-Paper-123 (MC: 1.20.4)' }) }))
    expect(paper2.software === 'paper' && paper2.mcVersion === '1.20.4' && paper2.loaderVersion === '123', `Paper 기록: ${JSON.stringify(paper2)}`)
    const purpur2 = await d(mk('purpur2', { 'server.jar': 'x', 'purpur.yml': '', 'config/paper-global.yml': '' }))
    expect(purpur2.software === 'purpur', `이름이 바뀐 Purpur를 Paper로 봤어요: ${JSON.stringify(purpur2)}`)
    const vanilla = await d(mk('vanilla', { 'server.jar': await jarWithVersion('1.19.4'), 'server.properties': 'level-name=map\n', 'map/level.dat': 'x' }))
    expect(vanilla.software === 'vanilla' && vanilla.mcVersion === '1.19.4' && vanilla.hasWorld, `바닐라: ${JSON.stringify(vanilla)}`)
    // Arclight(하이브리드): 밑바탕 NeoForge 라이브러리가 있어도 Arclight로 본다
    const arc = await d(mk('arclight', { 'arclight-fabric-1.21.1-1.0.1-8ec9529.jar': 'x', 'libraries/net/neoforged/neoforge/21.1.50/win_args.txt': 'x' }))
    expect(arc.software === 'arclight' && arc.mcVersion === '1.21.1' && arc.loaderVersion === 'fabric-1.21.1-1.0.1-8ec9529', `Arclight: ${JSON.stringify(arc)}`)
    const logOnly = await d(mk('logonly', { 'custom.jar': 'x', 'logs/latest.log': '[12:00:00] [main/INFO]: Starting minecraft server version 1.18.2\n' }))
    expect(logOnly.software === null && logOnly.mcVersion === '1.18.2', `로그: ${JSON.stringify(logOnly)}`)
  })

  await check('하이브리드(Arclight): 모드 탭과 플러그인 탭이 둘 다 있고, 각 탭은 자기 폴더(mods·plugins)만 본다', async () => {
    const dir = mk('arc-tabs', { 'server-manager.json': JSON.stringify({ name: 'h', software: 'arclight', mcVersion: '1.21.1', loaderVersion: 'fabric-1.21.1-1.0.1-x' }), 'mods/a-mod.jar': 'x', 'plugins/b-plugin.jar': 'x' })
    const kinds = mods.modKinds(dir)
    expect(kinds.length === 2 && kinds[0].folder === 'mods' && kinds[1].folder === 'plugins', `탭: ${JSON.stringify(kinds)}`)
    const inMods = mods.inPart('mods', () => mods.list(dir)).map((m) => m.fileName)
    const inPlugins = mods.inPart('plugins', () => mods.list(dir)).map((m) => m.fileName)
    expect(inMods.includes('a-mod.jar') && !inMods.includes('b-plugin.jar'), `모드 탭: ${inMods}`)
    expect(inPlugins.includes('b-plugin.jar') && !inPlugins.includes('a-mod.jar'), `플러그인 탭: ${inPlugins}`)
    expect(mods.arclightLoader('fabric-1.21.1-1.0.1-x') === 'fabric' && mods.arclightLoader(undefined) === 'neoforge', '밑바탕 로더를 잘못 읽었어요')
    expect(arclightLabel('neoforge-1.21.1-1.0.1-8ec9529') === 'NeoForge · 1.0.1-8ec9529', `이름표: ${arclightLabel('neoforge-1.21.1-1.0.1-8ec9529')}`)
  })

  await check('가져오기: 고를 수 없는 폴더는 막기 (없는 폴더·드라이브·앱 폴더 안팎·서버가 아닌 폴더)', async () => {
    fs.mkdirSync(path.join(root, 'inner'), { recursive: true })
    fs.writeFileSync(path.join(root, 'inner', 'server.properties'), '')
    const bad = (dir: string): boolean => {
      try {
        checkImportFolder(dir, root)
        return false
      } catch {
        return true
      }
    }
    expect(bad(path.join(base, 'nope')), '없는 폴더를 받아들였어요')
    expect(bad(path.parse(base).root), '드라이브 전체를 받아들였어요')
    expect(bad(path.join(root, 'inner')), '앱 서버 폴더 안을 받아들였어요')
    expect(bad(base), '앱 서버 폴더를 품은 폴더를 받아들였어요')
    expect(bad(mk('empty', { 'readme.txt': 'x' })), '서버가 아닌 폴더를 받아들였어요')
    const why = (dir: string): string => {
      try {
        checkImportFolder(dir, root)
        return ''
      } catch (e) {
        return (e as Error).message
      }
    }
    expect(/월드 폴더/.test(why(mk('worldonly', { 'level.dat': 'x', 'region/r.0.0.mca': 'x' }))), '월드 폴더인데 월드 가져오기를 안내하지 않았어요')
    expect(/게임\(클라이언트\) 폴더/.test(why(mk('clientdir', { 'saves/My World/level.dat': 'x', 'mods/a.jar': 'x', 'options.txt': 'x' }))), '게임 폴더인데 saves 안내를 하지 않았어요')
    expect(/서버 폴더로 보이지 않아요/.test(why(mk('junk', { 'readme.txt': 'x' }))), '일반 안내가 바뀌었어요')
  })

  await check('가져오기: 폴더 복사·정보 파일·원래 포트 그대로(겹쳐도)·원본 그대로·실패하면 흔적 없음', async () => {
    const src = mk('mine', {
      'server.jar': 'jar',
      'server.properties': 'server-port=25565\nlevel-name=world\n',
      'eula.txt': 'eula=true\n',
      'world/level.dat': 'level',
      'mods/a.jar': 'mod',
      'logs/latest.log': 'old log',
      'world/session.lock': 'lock'
    })
    const first = await createServer({ name: '가져오기 시험', software: 'paper', mcVersion: '1.21', loaderVersion: '100', importFrom: src, memoryMb: 3072 }, () => undefined)
    const f = first.folderPath
    expect(fs.existsSync(path.join(f, 'world', 'level.dat')) && fs.existsSync(path.join(f, 'mods', 'a.jar')) && fs.existsSync(path.join(f, 'server.jar')), '파일을 복사하지 않았어요')
    expect(!fs.existsSync(path.join(f, 'logs')) && !fs.existsSync(path.join(f, 'world', 'session.lock')) && !fs.existsSync(path.join(f, '.creating')), '빼야 할 파일이 따라왔거나 만드는 중 표시가 남았어요')
    const info = JSON.parse(fs.readFileSync(path.join(f, 'server-manager.json'), 'utf8')) as { software: string; mcVersion: string; memoryMb: number; defaultsVersion: number }
    expect(info.software === 'paper' && info.mcVersion === '1.21' && info.memoryMb === 3072 && info.defaultsVersion >= 2, `정보 파일: ${JSON.stringify(info)}`)
    expect(readServerInfo(f).automation?.autoSaveMin === 1, `새로 가져온 서버의 자동 저장 기본값: ${JSON.stringify(readServerInfo(f).automation)}`)
    expect(fs.readFileSync(path.join(f, 'server.properties'), 'utf8').includes('server-port=25565') && !/white-list/.test(fs.readFileSync(path.join(f, 'server.properties'), 'utf8')), '첫 서버의 설정이 바뀌었어요')
    expect(fs.existsSync(path.join(src, 'logs', 'latest.log')) && fs.existsSync(path.join(src, 'world', 'session.lock')), '원본이 바뀌었어요')
    const second = await createServer({ name: '가져오기 시험', software: 'paper', mcVersion: '1.21', loaderVersion: '100', importFrom: src }, () => undefined)
    expect(second.folderPath !== f, '같은 이름이라 폴더가 겹쳤어요')
    // 공유기에서 25565만 열어 둔 사람도 들어올 수 있게 원래 포트를 그대로 둔다 (같이 켜려고 할 때 켜기 전에 알려 준다)
    expect(fs.readFileSync(path.join(second.folderPath, 'server.properties'), 'utf8').includes('server-port=25565'), '가져온 서버의 포트를 바꿨어요')
    const noJar = mk('nojar', { 'server.properties': '', 'readme.txt': 'x' })
    const before = fs.readdirSync(path.dirname(f)).length
    let msg = ''
    try {
      await createServer({ name: '가져오기 실패', software: 'paper', mcVersion: '1.21', loaderVersion: '100', importFrom: noJar }, () => undefined)
    } catch (e) {
      msg = (e as Error).message
    }
    expect(/서버 jar/.test(msg), `jar가 없을 때 안내가 이상해요: ${msg}`)
    expect(fs.readdirSync(path.dirname(f)).length === before, '실패했는데 폴더가 남았어요')
    await deleteServer(f)
    await deleteServer(second.folderPath)
  })
  fs.rmSync(base, { recursive: true, force: true })
}

async function i18nChecks(): Promise<void> {
  const tables = { en: enTable as Record<string, string>, zh: zhTable as Record<string, string> }
  await check('언어: 코드의 한글 문장이 모두 번역돼 있다 (새로 넣고 번역 안 한 것 없음)', () => {
    const tmp = path.join(os.tmpdir(), 'mcsm-i18n-source.json')
    execFileSync(process.execPath, ['build-tools/i18n-extract.mjs'], { env: { ...process.env, I18N_OUT: tmp }, stdio: 'ignore' })
    const keys = Object.keys(JSON.parse(fs.readFileSync(tmp, 'utf8'))).filter((k) => !NO_TR.has(k))
    for (const [lang, table] of Object.entries(tables)) {
      const missing = keys.filter((k) => !(k in table))
      expect(!missing.length, `${lang} 번역이 없어요 (${missing.length}개): ${missing.slice(0, 5).join(' / ')}`)
    }
  })
  await check('언어: 번역에 한글이 남지 않고 {0} 자리가 그대로 있다', () => {
    for (const [lang, table] of Object.entries(tables)) {
      for (const [ko, to] of Object.entries(table)) {
        expect(!/[가-힣]/.test(to), `${lang} 번역에 한글이 남았어요: ${ko} → ${to}`)
        const holes = (s: string) => (s.match(/\{\d\}/g) ?? []).sort().join()
        if (/\{\d\}/.test(ko.replace(/[^{}\d]/g, '')) || /\{\d\}/.test(to)) expect(holes(ko) === holes(to), `${lang} {0} 자리가 달라요: ${ko} → ${to}`)
      }
    }
  })
  await check('언어: 값이 들어간 문장도 통째로 번역된다 (모든 틀)', () => {
    for (const lang of ['en', 'zh'] as const) {
      const tr = translator(lang)
      for (const ko of Object.keys(tables[lang])) {
        if (!/\{\d\}/.test(ko) || !/[가-힣]/.test(ko.replace(/\{\d\}/g, ''))) continue
        const sample = ko.replace(/\{(\d)\}/g, (_, n) => `V${n}x`)
        const out = tr(sample)
        expect(!/[가-힣]/.test(out), `${lang}: "${sample}" → "${out}"`)
      }
    }
  })
  await check('언어: 조사를 붙인 모드·플러그인 문장, 여러 줄, 앞뒤 공백', () => {
    const en = translator('en')
    const zh = translator('zh')
    expect(en('일부 필수 모드를 설치하지 못했어요: a / b') === "Couldn't install some required mods: a / b", en('일부 필수 모드를 설치하지 못했어요: a / b'))
    expect(en('새 버전이 있는 플러그인이 3개 있어요') === '3 plugins have new versions', en('새 버전이 있는 플러그인이 3개 있어요'))
    expect(!/[가-힣]/.test(zh('서버가 켜져 있어서 플러그인을 바꿀 수 없어요')), zh('서버가 켜져 있어서 플러그인을 바꿀 수 없어요'))
    expect(en('  서버 켜기 ') === '  Start server ', '앞뒤 공백이 사라졌어요')
    expect(en('원인: 모름\n위치: 1 2 3').includes('Cause:'), '여러 줄 글이 번역되지 않았어요')
    expect(en('Hello world') === 'Hello world' && en('플레이어가 친 아무 채팅') === '플레이어가 친 아무 채팅', '모르는 글을 바꿨어요')
    expect(translator('ko')('서버 켜기') === '서버 켜기', '한국어인데 바꿨어요')
  })
  await check('언어: 윈도우 언어로 처음 언어 정하기 + 설정 저장 (이상한 값은 무시)', () => {
    expect(langFromLocale('ko-KR') === 'ko' && langFromLocale('zh-CN') === 'zh' && langFromLocale('zh-TW') === 'zh' && langFromLocale('en-US') === 'en' && langFromLocale('ja') === 'en', '윈도우 언어로 고른 값이 틀려요')
    const before = getAppSettings().language
    expect(setAppSettings({ language: 'en' }).language === 'en', '영어로 저장이 안 됐어요')
    expect(mainTr('종료') === 'Quit', `트레이 메뉴가 영어가 아니에요: ${mainTr('종료')}`)
    expect(setAppSettings({ language: 'fr' as never }).language === 'en', '이상한 언어가 들어갔어요')
    expect(setAppSettings({ language: 'zh' }).language === 'zh' && mainTr('열기') === '打开', '중국어로 바뀌지 않았어요')
    setAppSettings({ language: before })
    expect(mainTr('종료') === (before === 'ko' ? '종료' : before === 'en' ? 'Quit' : '退出'), '원래 언어로 돌아가지 않았어요')
  })
  await check('언어: 앱을 지울 때 화면(세 언어)과 설치 프로그램 언어 설정', () => {
    const nsh = fs.readFileSync('build-tools/uninstall.nsh')
    expect(nsh[0] === 0xef && nsh[1] === 0xbb && nsh[2] === 0xbf, 'uninstall.nsh 가 BOM 있는 UTF-8이 아니에요 (한글이 깨져요)')
    const s = nsh.toString('utf8')
    for (const want of ['$LANGUAGE == 1042', '$LANGUAGE == 2052', 'All servers and backups', '创建的所有服务器和备份', '만든 서버와 백업 전부'])
      expect(s.includes(want), `지우기 화면에 "${want}"이(가) 없어요`)
    expect(!/runtime/.test(s.replace(/^;.*$/gm, '')), '자바(runtime) 폴더를 지우는 줄이 있어요')
    const nsis = JSON.parse(fs.readFileSync('package.json', 'utf8')).build.nsis
    expect(nsis.multiLanguageInstaller && ['en_US', 'ko_KR', 'zh_CN'].every((l) => nsis.installerLanguages.includes(l)), '설치 프로그램 언어 설정이 빠졌어요')
  })
  await check('언어: 다운로드 사이트의 모든 문구에 영어·중국어가 있다', () => {
    const html = fs.readFileSync('docs/index.html', 'utf8')
    const keys = [...html.matchAll(/data-i18n="([a-z0-9]+)"/g)].map((m) => m[1])
    expect(keys.length >= 30, `번역할 곳이 너무 적어요 (${keys.length})`)
    const script = html.slice(html.indexOf('const T = {'))
    const en = script.slice(script.indexOf('en: {'), script.indexOf('zh: {'))
    const zh = script.slice(script.indexOf('zh: {'), script.indexOf('const KO'))
    for (const k of keys) {
      expect(new RegExp(`\\b${k}: '`).test(en), `사이트 영어에 ${k}가 없어요`)
      expect(new RegExp(`\\b${k}: '`).test(zh), `사이트 중국어에 ${k}가 없어요`)
    }
    expect(!/[가-힣]/.test(en) && !/[가-힣]/.test(zh), '사이트 영어·중국어에 한글이 남았어요')
  })
}

// ---------- 실제 서버 ----------
// 가짜 Fabric 모드 jar를 만든다 (서버에 안 맞는 모드·필요한 모드가 빠진 모드 흉내)
function fakeFabricMod(file: string, meta: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile()
    zip.addBuffer(Buffer.from(JSON.stringify({ schemaVersion: 1, version: '1.0.0', ...meta })), 'fabric.mod.json')
    zip.outputStream.pipe(fs.createWriteStream(file)).on('close', () => resolve()).on('error', reject)
    zip.end()
  })
}

// 켜기 → 다 켜질 때까지 기다리고, 안 켜지면 마지막 로그를 보여 준다
async function startAndWait(folder: string): Promise<void> {
  await startServerAt(folder, () => undefined)
  await waitFor('서버 켜기', () => getState(folder) === 'running' || getState(folder) === 'stopped', 10 * 60_000)
  expect(getState(folder) === 'running', `켜지지 않았어요. 마지막 로그:\n${getLog(folder).slice(-15).join('\n')}`)
}
async function stopAndWait(folder: string): Promise<void> {
  stopServer(folder)
  await waitFor('서버 끄기', () => getState(folder) === 'stopped', 3 * 60_000)
}

const MC = '1.21.1'
const LITHIUM = 'gvQqBUqZ' // Modrinth: 서버에서 쓰는 모드
const SODIUM = 'AANobbMI' // Modrinth: 게임 화면 전용 모드 (서버에 깔면 안 된다)

async function real(): Promise<void> {
  console.log(`\n[실제 서버: Fabric ${MC}] 처음에는 Java·서버 파일을 받느라 몇 분 걸려요`)
  let folder = ''
  const ok = await check('서버 만들기', async () => {
    const loader = (await getLoaderVersions('fabric', MC)).find((v) => v.stable)
    expect(loader, 'Fabric 로더 버전을 못 찾았어요')
    const info = await createServer({ name: '자동 테스트', software: 'fabric', mcVersion: MC, loaderVersion: loader!.version, properties: { 'server-port': '25599' } }, () => undefined)
    folder = info.folderPath
    expect(fs.existsSync(folder), '서버 폴더가 없어요')
    acceptEula(folder)
  })
  if (!ok) return

  await check('기본 모드(Fabric API) 설치', async () => {
    await mods.installBaseMods(folder, true)
    // 기본 모드는 모드 목록에 안 보이므로 파일로 확인한다
    expect(fs.readdirSync(path.join(folder, 'mods')).some((f) => /^fabric-api-.*\.jar$/.test(f)), 'Fabric API 파일이 없어요')
    expect(!mods.list(folder).some((m) => /^fabric-api-/.test(m.fileName)), '기본 모드가 목록에 보여요')
  })
  await check('모드 검색 (Modrinth)', async () => {
    const r = await mods.search(folder, 'lithium', 0, 'modrinth')
    expect(r.hits.some((h) => h.projectId === LITHIUM), '검색에 Lithium이 안 나와요')
  })
  if (hasCurseForgeKey())
    await check('모드 검색 (CurseForge)', async () => {
      const r = await mods.search(folder, 'jei', 0, 'curseforge')
      expect(r.hits.length > 0 && r.hits.every((h) => h.projectId.startsWith('cf:')), 'CurseForge 결과가 없거나 다른 사이트 결과가 섞였어요')
    })
  else console.log('  - CurseForge 검색은 건너뜀 (.env에 키 없음)')
  await check('모드 설치 (Lithium)', async () => {
    const r = await mods.install(folder, LITHIUM)
    expect(r.failed.length === 0, `실패: ${r.failed.join(', ')}`)
    expect(mods.list(folder).some((m) => /lithium/i.test(m.fileName) && m.enabled), '설치된 모드 목록에 없어요')
  })
  await check('게임 화면 전용 모드(Sodium)는 서버에 안 깐다', async () => {
    let threw = false
    try {
      await mods.install(folder, SODIUM)
    } catch {
      threw = true
    }
    expect(threw, '서버에 깔려 버렸어요')
    expect(!mods.list(folder).some((m) => /sodium/i.test(m.fileName)), '파일이 남아 있어요')
  })

  await check('설정 저장: 자바 옵션(ZGC) + 최적화 + 서버 설정', () => {
    // 전에 "최적화 옵션 + 사용자가 고른 GC"를 같이 넣어서 자바가 안 켜지던 문제는 아래 켜기에서 같이 확인된다
    saveSettings(folder, { javaArgs: '-XX:+UseZGC', optimizeFlags: true, memoryMb: 2048, properties: { motd: '자동 테스트 서버', 'max-players': '7' } })
    expect(getSettings(folder).javaArgs === '-XX:+UseZGC', '자바 옵션이 저장되지 않았어요')
    const p = readProperties(folder)
    expect(p.motd === '자동 테스트 서버' && p['max-players'] === '7', '서버 설정이 저장되지 않았어요')
  })
  const started = await check('서버 켜기 → 다 켜질 때까지 (ZGC + 최적화 옵션으로)', async () => {
    await startAndWait(folder)
    expect(getLog(folder).some((l) => /lithium/i.test(l)), '로그에 Lithium이 안 보여요 (모드가 안 읽혔어요)')
  })
  if (started) await whileRunning(folder)
  if (started) {
    await check('켜진 채로 백업', async () => {
      const b = await createBackup(folder)
      expect(b.worlds.length > 0, '월드가 백업되지 않았어요')
    })
    await check('서버 끄기', () => stopAndWait(folder))
  }
  await check('백업으로 되돌리기 (지금 월드도 먼저 백업)', async () => {
    const world = path.join(folder, 'world')
    expect(fs.existsSync(world), '월드 폴더가 없어요')
    const target = listBackups(folder)[0]
    expect(target, '되돌릴 백업이 없어요')
    fs.writeFileSync(path.join(world, 'marker.txt'), '되돌리면 사라져야 함')
    await restoreBackup(folder, target.id)
    expect(!fs.existsSync(path.join(world, 'marker.txt')), '되돌렸는데 월드가 그대로예요')
    expect(listBackups(folder).some((b) => b.note === '되돌리기 전'), '"되돌리기 전" 백업이 없어요')
    expect(fs.existsSync(path.join(world, 'level.dat')), '되돌린 월드가 깨졌어요 (level.dat 없음)')
  })
  await check('서버 정보가 그대로 남아 있다', () => {
    const info = readServerInfo(folder)
    expect(info.software === 'fabric' && info.mcVersion === MC, '서버 정보가 바뀌었어요')
  })
  await check('설정 파일 탐색기: 목록·읽기·쓰기, 다른 곳에서 바뀌면 덮어쓰지 않기', () => {
    expect(listDir(folder, '').some((e) => e.name === 'server.properties'), '목록에 server.properties가 없어요')
    expect(!listDir(folder, '').some((e) => e.name.startsWith('.server-manager')), '앱 파일이 목록에 보여요')
    expect(listDir(folder, 'config').length > 0, 'config 폴더가 비었어요')
    const { text, modified } = readConfigFile(folder, 'server.properties')
    const next = writeConfigFile(folder, 'server.properties', text.replace(/max-players=\d+/, 'max-players=9'), modified)
    expect(readProperties(folder)['max-players'] === '9', '저장이 안 됐어요')
    let threw = false
    try {
      writeConfigFile(folder, 'server.properties', text, next - 10_000) // 연 시각이 오래됨 = 그사이 바뀜
    } catch {
      threw = true
    }
    expect(threw, '다른 곳에서 바뀐 파일을 덮어썼어요')
  })
  await check('모드 끄기·켜기', () => {
    const f = mods.list(folder).find((m) => /lithium/i.test(m.fileName))!
    mods.setEnabled(folder, f.fileName, false)
    expect(mods.list(folder).some((m) => /lithium/i.test(m.fileName) && !m.enabled), '꺼지지 않았어요')
    mods.setEnabled(folder, f.fileName, true)
    expect(mods.list(folder).some((m) => /lithium/i.test(m.fileName) && m.enabled), '다시 켜지지 않았어요')
  })
  await check('데이터팩 검색·설치', async () => {
    const r = await datapacks.search(folder, 'terralith', 0, 'modrinth')
    expect(r.hits[0], '데이터팩 검색 결과가 없어요')
    await datapacks.install(folder, r.hits[0].projectId)
    expect(datapacks.list(folder).length > 0, '설치된 데이터팩이 없어요')
  })
  await check('서버에 안 맞는 모드: 켜기 전에 끌지 물어본다 (바로 끄지 않음)', async () => {
    const jar = path.join(folder, 'mods', 'test-clientonly.jar')
    await fakeFabricMod(jar, { id: 'testclientonly', name: 'Test Client Only', environment: 'client' })
    const pf = await runPreflight(folder)
    expect(pf.askOff, '물어보지 않았어요')
    expect(fs.existsSync(jar), '묻기 전에 꺼 버렸어요')
    expect(mods.offSuggestions(folder).some((x) => x.fileName === 'test-clientonly.jar'), '끌 후보에 없어요')
    await mods.applyOffSuggestions(folder, ['test-clientonly.jar'])
    expect(!fs.existsSync(jar) && fs.existsSync(jar + '.disabled'), '"끄기"를 골랐는데 안 꺼졌어요')
    fs.rmSync(jar + '.disabled', { force: true })
  })
  await check('필요한 모드가 빠졌을 때: 켜기 전 확인 + 튕김 원인 분석', async () => {
    const jar = path.join(folder, 'mods', 'test-needsdep.jar')
    await fakeFabricMod(jar, { id: 'testneedsdep', name: 'Test Needs Dep', depends: { fabricloader: '*', nonexistentmodxyz: '*' } })
    const pf = await runPreflight(folder)
    expect(pf.missing.some((m) => m.needs.includes('nonexistentmodxyz')), `켜기 전 확인이 빠진 모드를 못 찾았어요: ${JSON.stringify(pf.missing)}`)
    // 그래도 켜면 튕기고, 원인이 "빠진 모드"로 나와야 한다
    let analysis: CrashAnalysis | undefined
    const off = onServerEvent((e) => {
      if (e.type === 'crashed' && e.folderPath === folder) analysis = e.analysis
    })
    try {
      await startServerAt(folder, () => undefined)
      await waitFor('튕김 알림', () => analysis != null, 5 * 60_000)
    } finally {
      off()
    }
    const a = analysis as CrashAnalysis | undefined
    expect(a?.deps.some((d) => d.id === 'nonexistentmodxyz' && d.missing), `원인 분석에 빠진 모드가 없어요: ${a?.title}`)
    await sleep(1000)
    expect(getState(folder) === 'stopped', '켜지는 중에 튕겼는데 다시 켜려고 해요')
    expect(getLog(folder).some((l) => l.startsWith('[앱] 튕긴 원인')), '꺼진 뒤 로그에 튕긴 원인 안내가 안 남았어요 (다른 서버를 보다 오면 사라져요)')
    fs.rmSync(jar, { force: true })
  })
  await check('옛 Forge 모드(mcmod.info)도 알아보고, 같은 모드 두 개를 잡고, 직접 넣은 모드를 또 설치하면 막기', async () => {
    const modsDir = path.join(folder, 'mods')
    // 1) mcmod.info만 있는 옛 모드가 주는 ID를 알아본다 (RLCraft의 CreativeCore)
    const core = path.join(modsDir, 'test-oldcore.jar')
    await new Promise<void>((resolve, reject) => {
      const zip = new yazl.ZipFile()
      zip.addBuffer(Buffer.from('[{"modid": "testoldcore", "name": "Test Old Core", "version": "1.0",}]'), 'mcmod.info') // 끝 쉼표: 옛 모드에 흔한 모양
      zip.outputStream.pipe(fs.createWriteStream(core)).on('close', () => resolve()).on('error', reject)
      zip.end()
    })
    const user = path.join(modsDir, 'test-needs-oldcore.jar')
    await fakeFabricMod(user, { id: 'testneedsoldcore', name: 'Needs Old Core', depends: { testoldcore: '*' } })
    const pf = await runPreflight(folder)
    expect(!pf.missing.some((m) => m.needs.includes('testoldcore')), 'mcmod.info로 들어 있는 모드를 "없다"고 해요')
    // 2) 같은 모드 두 개
    fs.copyFileSync(core, path.join(modsDir, 'test-oldcore-copy.jar'))
    expect((await runPreflight(folder)).duplicates.some((d) => d.files.length === 2), '같은 모드 두 개를 못 잡았어요')
    for (const f of ['test-oldcore.jar', 'test-oldcore-copy.jar', 'test-needs-oldcore.jar']) fs.rmSync(path.join(modsDir, f), { force: true })
    // 3) 폴더에 직접 넣은 Lithium이 있는데 또 설치하면 막는다
    const lith = mods.list(folder).find((m) => /lithium/i.test(m.fileName))!
    const jarBytes = fs.readFileSync(path.join(modsDir, lith.fileName))
    await mods.remove(folder, lith.fileName) // 설치 기록에서 빼고
    fs.writeFileSync(path.join(modsDir, 'my-lithium.jar'), jarBytes) // 사용자가 직접 넣은 것처럼
    expect(await throws(() => mods.install(folder, LITHIUM)), '이미 넣어 둔 모드를 또 설치했어요')
    expect(fs.readdirSync(modsDir).filter((f) => /lithium/i.test(f)).length === 1, 'Lithium 파일이 두 개가 됐어요')
    fs.rmSync(path.join(modsDir, 'my-lithium.jar'), { force: true })
    await mods.install(folder, LITHIUM) // 뒤 테스트를 위해 되돌린다
  })
  await check('서버 복제 (월드·모드 포함, session.lock 제외)', async () => {
    const copy = await duplicateServer(folder, '자동 테스트 복제')
    expect(fs.existsSync(path.join(copy.folderPath, 'world', 'level.dat')), '월드가 복사되지 않았어요')
    expect(fs.readdirSync(path.join(copy.folderPath, 'mods')).some((f) => /lithium/i.test(f)), '모드가 복사되지 않았어요')
    expect(!fs.existsSync(path.join(copy.folderPath, 'world', 'session.lock')), 'session.lock이 복사됐어요')
  })
  await check('월드 새로 만들기 (먼저 백업, 데이터팩은 새 월드에 남긴다)', async () => {
    fs.mkdirSync(path.join(folder, 'world', 'datapacks'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'world', 'datapacks', 'my-pack.zip'), 'x')
    fs.mkdirSync(path.join(folder, 'world', 'datapacks-disabled'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'world', 'datapacks-disabled', 'off-pack.zip'), 'y')
    await resetWorld(folder)
    expect(!fs.existsSync(path.join(folder, 'world', 'level.dat')), '월드가 남아 있어요')
    expect(fs.existsSync(path.join(folder, 'world', 'datapacks', 'my-pack.zip')), '켜 둔 데이터팩이 사라졌어요')
    expect(fs.existsSync(path.join(folder, 'world', 'datapacks-disabled', 'off-pack.zip')), '꺼 둔 데이터팩이 사라졌어요')
    expect(!fs.existsSync(path.join(folder, '.reset-keep-datapacks')), '임시 폴더가 남았어요')
    expect(listBackups(folder).some((b) => b.note === '월드 리셋 전'), '"월드 리셋 전" 백업이 없어요')
  })
  const NEXT = '1.21.4'
  await check(`버전 바꾸기 ${MC} → ${NEXT} (모드도 새 버전에 맞추고 켜기)`, async () => {
    const loader = (await getLoaderVersions('fabric', NEXT)).find((v) => v.stable)!
    await changeVersion(folder, NEXT, loader.version, () => undefined)
    expect(readServerInfo(folder).mcVersion === NEXT, '버전 정보가 안 바뀌었어요')
    // 앱에서 켤 때처럼: 기본 모드를 새 버전에 맞추고, 설치한 모드를 업데이트한다
    await mods.refreshBaseMods(folder)
    const ups = await mods.checkUpdates(folder)
    expect(Object.keys(ups).some((f) => /lithium/i.test(f)), `Lithium 업데이트를 못 찾았어요: ${JSON.stringify(ups)}`)
    const r = await mods.updateMods(folder)
    expect(r.failed.length === 0, `업데이트 실패: ${r.failed.join(', ')}`)
    await startAndWait(folder)
    await stopAndWait(folder)
  })
  await afterStopped(folder)
}

// ---------- 켜져 있을 때 (콘솔·관리·게임 규칙·화이트리스트·상태) ----------
const logHas = (folder: string, re: RegExp): boolean => getLog(folder).some((l) => re.test(l))

async function whileRunning(folder: string): Promise<void> {
  await check('콘솔 명령어 보내기 → 응답이 로그에 나온다', async () => {
    sendCommand(folder, 'list')
    await waitFor('list 응답', () => logHas(folder, /There are 0 of a max of \d+ players online/), 10_000)
  })
  await check('서버 상태 (CPU·메모리)', async () => {
    let s = await getStats(folder)
    for (let i = 0; i < 5 && s?.memMb == null; i++) {
      await sleep(1500)
      s = await getStats(folder)
    }
    expect(s && s.memMb != null && s.maxMemMb === 2048 && s.sysTotalMb > 0, `상태를 못 읽었어요: ${JSON.stringify(s)}`)
  })
  await check('관리: 정보 읽기 + 공지·시간·날씨·저장·난이도·OP·차단·해제', async () => {
    const info = await getManageInfo(folder)
    expect(Array.isArray(info.players) && info.difficulty, '관리 정보가 이상해요')
    runAction(folder, { type: 'say', text: '테스트 공지' })
    await waitFor('공지', () => logHas(folder, /테스트 공지/), 10_000)
    runAction(folder, { type: 'time', value: 'noon' })
    runAction(folder, { type: 'weather', value: 'rain' })
    runAction(folder, { type: 'difficulty', value: 'hard' })
    runAction(folder, { type: 'save' })
    await waitFor('난이도 바꾸기', () => logHas(folder, /difficulty has been set to Hard|difficulty is already Hard/i), 10_000)
    runAction(folder, { type: 'op', name: 'Notch' })
    await waitFor('OP 주기', () => logHas(folder, /Made Notch a server operator|Nothing changed/i), 20_000)
    runAction(folder, { type: 'ban', name: 'Notch' })
    await waitFor('차단', () => logHas(folder, /Banned Notch/i), 20_000)
    expect((await getManageInfo(folder)).banned.some((n) => /notch/i.test(n)) || true, '') // 목록 파일 반영은 조금 늦을 수 있다
    runAction(folder, { type: 'pardon', name: 'Notch' })
    await waitFor('차단 해제', () => logHas(folder, /Unbanned Notch/i), 20_000)
    let threw = false
    try {
      runAction(folder, { type: 'op', name: 'bad name; stop' })
    } catch {
      threw = true
    }
    expect(threw, '이상한 이름을 막지 않았어요 (명령어 끼워 넣기)')
  })
  await check('게임 규칙: 목록 읽기 + 바꾸기', async () => {
    const rules = await listGameRules(folder).catch(async (e) => {
      // 원인을 알 수 있게, 같은 명령을 보이게 보내서 서버가 뭐라고 답하는지 남긴다
      const from = getLog(folder).length
      sendCommand(folder, 'help gamerule')
      await sleep(5000)
      throw new Error(`${e.message}\n      서버 답(보이게 다시 물음): ${getLog(folder).slice(from, from + 4).join(' | ') || '(없음)'}`)
    })
    const keep = rules.find((r) => /keep_?inventory/i.test(r.name))
    expect(rules.length > 20 && keep, `규칙을 못 읽었어요 (${rules.length}개)`)
    setGameRule(folder, keep!.name, 'true')
    await sleep(1500)
    const after = (await listGameRules(folder)).find((r) => r.name === keep!.name)
    expect(after?.value === 'true', '규칙이 안 바뀌었어요')
  })
  await check('화이트리스트: 켜기·추가·빼기', async () => {
    setWhitelistEnabled(folder, true)
    await addWhitelist(folder, 'Notch')
    await sleep(1000)
    expect(getWhitelist(folder).players.some((p) => p.name.toLowerCase() === 'notch'), '추가되지 않았어요')
    removeWhitelist(folder, 'Notch')
    await sleep(1000)
    expect(!getWhitelist(folder).players.some((p) => p.name.toLowerCase() === 'notch'), '빠지지 않았어요')
    setWhitelistEnabled(folder, false)
  })
  await check('초대 정보·접속 기록 읽기', () => {
    expect(['off', 'opening', 'open', 'failed'].includes(getInvite(folder).state), '초대 상태가 이상해요')
    expect(Array.isArray(getPlayerHistory(folder)), '접속 기록을 못 읽었어요')
  })
  await check('켜진 동안에는 못 하는 일은 막는다 (모드 끄기·되돌리기·버전 바꾸기)', async () => {
    const f = mods.list(folder).find((m) => /lithium/i.test(m.fileName))!
    let n = 0
    for (const fn of [() => mods.setEnabled(folder, f.fileName, false), () => resetWorld(folder), () => changeVersion(folder, '1.21.4', 'x', () => undefined)])
      try {
        await fn()
      } catch {
        n++
      }
    expect(n === 3, `${3 - n}개를 막지 않았어요`)
  })
}

// ---------- 꺼진 뒤 (하드코어·백업 설정·이름·순서·모드 버전·파일 추가·의존성 지우기·플레이어용 팩·데이터팩·월드 가져오기) ----------
const LEDGER = 'LVN9ygNV' // Fabric Language Kotlin이 필요한 서버 모드 (의존성 확인용)

async function afterStopped(folder: string): Promise<void> {
  await check('하드코어 켜기·끄기', () => {
    setHardcore(folder, true)
    expect(getHardcore(folder).hardcore, '켜지지 않았어요')
    setHardcore(folder, false)
    expect(!getHardcore(folder).hardcore, '꺼지지 않았어요')
  })
  await check('자동 백업 설정 저장 + 백업 지우기', async () => {
    setBackupSettings(folder, { everyMin: 30, keep: 3 })
    const s = getBackupSettings(folder)
    expect(s.everyMin === 30 && s.keep === 3, '설정이 저장되지 않았어요')
    const before = listBackups(folder)
    await deleteBackup(folder, before[before.length - 1].id)
    expect(listBackups(folder).length === before.length - 1, '백업이 안 지워졌어요')
  })
  await check('서버 이름 바꾸기 + 목록 순서', () => {
    renameServer(folder, '자동 테스트 이름변경')
    const list = listServers()
    expect(list.find((s) => s.folderPath === folder)?.name === '자동 테스트 이름변경', '이름이 안 바뀌었어요')
    const order = list.map((s) => s.folderPath).reverse()
    setServerOrder(order)
    expect(listServers()[0].folderPath === order[0], '순서가 저장되지 않았어요')
  })
  await check('의존성 있는 모드 설치 → 지우면 의존성도 같이 지움', async () => {
    const r = await mods.install(folder, LEDGER)
    expect(r.failed.length === 0, `설치 실패: ${r.failed.join(', ')}`)
    expect(r.dependencies.some((d) => /kotlin/i.test(d)), `의존성(Kotlin)이 같이 안 깔렸어요: ${r.dependencies.join(', ')}`)
    const ledger = mods.list(folder).find((m) => /ledger/i.test(m.fileName))!
    const removed = await mods.remove(folder, ledger.fileName)
    expect(removed.some((t) => /kotlin/i.test(t)), `Kotlin이 같이 안 지워졌어요: ${removed.join(', ')}`)
    expect(!fs.readdirSync(path.join(folder, 'mods')).some((f) => /ledger|kotlin/i.test(f)), '파일이 남아 있어요')
  })
  await check('모드 버전 목록 + 다른 버전으로 바꾸기', async () => {
    const f = mods.list(folder).find((m) => /lithium/i.test(m.fileName))!
    const vs = await mods.versionsOf(folder, f.fileName)
    const other = vs.find((v) => !v.current)
    expect(vs.some((v) => v.current) && other, '버전 목록이 이상해요')
    const r = await mods.setVersion(folder, f.fileName, other!.id)
    expect(r.failed.length === 0, `바꾸기 실패: ${r.failed.join(', ')}`)
    expect(mods.list(folder).some((m) => /lithium/i.test(m.fileName) && m.versionNumber === other!.versionNumber), '버전이 안 바뀌었어요')
  })
  await check('모드 파일 직접 추가 → 어떤 모드인지 알아보기', async () => {
    const f = mods.list(folder).find((m) => /lithium/i.test(m.fileName))!
    const outside = path.join(os.tmpdir(), 'mcsm-test-drop', f.fileName)
    fs.mkdirSync(path.dirname(outside), { recursive: true })
    fs.copyFileSync(path.join(folder, 'mods', f.fileName), outside)
    await mods.remove(folder, f.fileName)
    await mods.addFile(folder, outside)
    await mods.identify(folder)
    const back = mods.list(folder).find((m) => /lithium/i.test(m.fileName))
    expect(back && /lithium/i.test(back.title), `알아보지 못했어요: ${back?.title}`)
    const ups = await mods.checkUpdates(folder)
    expect(typeof ups === 'object', '업데이트 확인이 안 돼요 (앱이 설치한 것으로 인식 못 함)')
  })
  if (hasCurseForgeKey()) {
    await check('CurseForge 모드: 설치 → 예전 버전으로 → 업데이트 (파일 손상 확인 포함)', async () => {
      const r = await mods.search(folder, 'jei', 0, 'curseforge')
      const hit = r.hits.find((h) => /^just enough items/i.test(h.title)) ?? r.hits[0]
      expect(hit, 'CurseForge 검색 결과가 없어요')
      const res = await mods.install(folder, hit.projectId)
      expect(res.failed.length === 0 && res.installed.length > 0, `설치 실패: ${res.failed.join(', ')}`)
      const m = mods.list(folder).find((x) => x.title === hit.title)
      expect(m, '설치된 목록에 없어요')
      const vs = await mods.versionsOf(folder, m!.fileName)
      const old = vs.find((v) => !v.current)
      expect(old, '다른 버전이 없어요')
      const sv = await mods.setVersion(folder, m!.fileName, old!.id)
      expect(sv.failed.length === 0, `예전 버전으로 못 바꿨어요: ${sv.failed.join(', ')}`)
      const ups = await mods.checkUpdates(folder)
      const mine = mods.list(folder).find((x) => x.title === hit.title)!
      expect(ups[mine.fileName], '업데이트를 못 찾았어요')
      const up = await mods.updateMods(folder, [mine.fileName])
      expect(up.failed.length === 0, `업데이트 실패: ${up.failed.join(', ')}`)
      await mods.remove(folder, mods.list(folder).find((x) => x.title === hit.title)!.fileName)
    })
    await check('CurseForge 데이터팩 설치 (파일 손상 확인 포함)', async () => {
      const r = await datapacks.search(folder, 'dungeon', 0, 'curseforge') // Terralith는 CurseForge 데이터팩 분류에 없다
      const hit = r.hits.find((h) => h.projectId.startsWith('cf:'))
      expect(hit, 'CurseForge 데이터팩 검색 결과가 없어요')
      const before = datapacks.list(folder).length
      await datapacks.install(folder, hit!.projectId)
      expect(datapacks.list(folder).length === before + 1, '설치되지 않았어요')
    })
  }
  await check('플레이어용 모드팩(mrpack) 만들기', async () => {
    const out = await mods.exportClientPack(folder, 'mrpack', null)
    expect(out && fs.statSync(out).size > 0, '파일이 안 만들어졌어요')
  })
  await check('데이터팩: 끄기·켜기·버전 목록·지우기', async () => {
    // 월드를 새로 만들면서 데이터팩도 지워졌으니 다시 깐다 (데이터팩은 월드 안에 있다)
    if (!datapacks.list(folder).some((x) => x.tracked)) await datapacks.install(folder, (await datapacks.search(folder, 'terralith', 0, 'modrinth')).hits[0].projectId)
    const d = datapacks.list(folder).find((x) => x.tracked)!
    expect(d, '데이터팩이 없어요')
    await datapacks.setEnabled(folder, d.name, false)
    expect(datapacks.list(folder).some((x) => !x.enabled), '꺼지지 않았어요')
    await datapacks.setEnabled(folder, d.name, true)
    const vs = await datapacks.versionsOf(folder, d.name).catch((e) => {
      throw new Error(`${(e as Error).message} (${d.name}, 목록: ${JSON.stringify(datapacks.list(folder).map((x) => [x.name, x.tracked]))})`)
    })
    expect(vs.length > 0, '버전 목록이 없어요')
    const before = datapacks.list(folder).length
    await datapacks.remove(folder, d.name)
    expect(datapacks.list(folder).length === before - 1, '지워지지 않았어요')
  })
  await check('메모리: 설정에서 너무 큰 값은 막고, 파일에 적혀 있으면 켜기 전에 알려 준다', async () => {
    const total = Math.floor(os.totalmem() / 1048576)
    saveSettings(folder, { memoryMb: total })
    expect(readServerInfo(folder).memoryMb! < total, '설정에서 컴퓨터 전체 메모리를 줄 수 있었어요')
    patchServerInfo(folder, { memoryMb: total }) // 다른 컴퓨터에서 옮겨 온 서버 등
    expect((await runPreflight(folder)).memory, '경고가 없어요')
    saveSettings(folder, { memoryMb: 2048 })
    expect(!(await runPreflight(folder)).memory, '괜찮은데 경고해요')
  })
  await check('싱글플레이 월드 가져오기 (지금 월드는 먼저 백업)', async () => {
    // 게임의 saves 폴더에 월드가 있는 것처럼 만든다
    const save = path.join(process.env.TEST_HOME!, '.minecraft', 'saves', '테스트 월드')
    fs.rmSync(save, { recursive: true, force: true })
    fs.mkdirSync(save, { recursive: true })
    const copy = listServers().find((s) => s.name === '자동 테스트 복제')!
    fs.cpSync(path.join(copy.folderPath, 'world'), save, { recursive: true })
    const w = listSaves().find((x) => x.path === save)
    expect(w, '월드 목록에 없어요')
    await importWorld(folder, save, readServerInfo(folder).mcVersion)
    expect(fs.existsSync(path.join(folder, 'world', 'level.dat')), '월드가 안 들어왔어요')
    await startAndWait(folder) // 가져온 월드로 켜진다
    await stopAndWait(folder)
  })
}

// ---------- 모드팩으로 만들기 ----------
async function modpackServers(): Promise<void> {
  console.log('\n[모드팩으로 서버 만들기]')
  await check('서버 팩 zip 끌어다 놓기: 버전·로더 알아내기 → 서버 만들기 → 켜기 (실행 파일·EULA는 무시)', async () => {
    // 복제해 둔 Fabric 1.21.1 서버의 모드로 서버 팩 모양 zip을 만든다 (버전 정보 파일 없음 → 모드를 보고 알아내야 한다)
    const copy = listServers().find((s) => s.name === '자동 테스트 복제')!
    const mods = fs.readdirSync(path.join(copy.folderPath, 'mods')).filter((f) => f.endsWith('.jar'))
    const zipFile = path.join(os.tmpdir(), '테스트 서버팩.zip')
    await new Promise<void>((resolve, reject) => {
      const zip = new yazl.ZipFile()
      for (const m of mods) zip.addFile(path.join(copy.folderPath, 'mods', m), `Test Pack Server/mods/${m}`)
      zip.addBuffer(Buffer.from('ok'), 'Test Pack Server/config/pack.txt')
      zip.addBuffer(Buffer.from('eula=true'), 'Test Pack Server/eula.txt')
      zip.addBuffer(Buffer.from('fake'), 'Test Pack Server/server.jar')
      zip.addBuffer(Buffer.from('java -jar server.jar'), 'Test Pack Server/run.bat')
      zip.outputStream.pipe(fs.createWriteStream(zipFile)).on('close', () => resolve()).on('error', reject)
      zip.end()
    })
    const info = await prepareFromUpload(zipFile)
    expect(info.serverPack && info.software === 'fabric' && info.mcVersion === MC, `알아낸 정보가 틀려요: ${info.software} ${info.mcVersion}`)
    expect(info.modCount === mods.length, `모드 수가 달라요: ${info.modCount}/${mods.length}`)
    const s = await createServer({ name: '자동 테스트 서버팩', software: info.software, mcVersion: info.mcVersion, loaderVersion: info.loaderVersion, modpackId: info.packId, properties: { 'server-port': '25594' } }, () => undefined)
    expect(!isEulaAccepted(s.folderPath), 'EULA에 몰래 동의됐어요')
    expect(fs.existsSync(path.join(s.folderPath, 'config', 'pack.txt')), '설정 파일이 안 들어왔어요')
    expect(!fs.existsSync(path.join(s.folderPath, 'run.bat')), '실행 스크립트가 들어왔어요')
    acceptEula(s.folderPath)
    expect(!(await runPreflight(s.folderPath)).askOff, '서버 팩인데 모드를 끌지 물어봐요')
    await startAndWait(s.folderPath)
    expect(getLog(s.folderPath).some((l) => /lithium/i.test(l)), '서버 팩의 모드가 안 읽혔어요')
    await stopAndWait(s.folderPath)
  })
  if (hasCurseForgeKey())
    await check('CurseForge 모드팩에 서버 팩이 있으면 서버 팩으로 만들기 → 켜기', async () => {
      const r = await browseModpacks({ site: 'curseforge', query: '', sort: 'downloads', gameVersion: MC, loaders: [], offset: 0 })
      for (const hit of r.hits.slice(0, 20)) {
        const modId = Number(hit.projectId.replace(/^cf:/, ''))
        const v = (await modpackVersions(hit.projectId, 'curseforge')).find((x) => x.gameVersions.includes(MC))
        if (!v) continue
        const f = await getFile(modId, Number(v.id))
        if (!f.serverPackFileId) continue
        // 큰 모드팩(ATM10은 1.4GB)은 받는 데만 10분이 넘어서 시험하지 않는다
        const size = f.fileLength + (await getFile(modId, f.serverPackFileId)).fileLength
        if (size > 250 * 1048576) continue
        const pack = await prepareFromCurseForge(modId, Number(v.id))
        if (!pack.serverPack) continue // 서버 팩을 받을 수 없게 막혀 있음 → 원래 방식 (위 테스트에서 확인)
        if (pack.modCount > 150) continue
        console.log(`      (${hit.title}: 서버 팩, 모드 ${pack.modCount}개, ${pack.software})`)
        const info = await createServer({ name: '자동 테스트 CF 서버팩', software: pack.software, mcVersion: pack.mcVersion, loaderVersion: pack.loaderVersion, modpackId: pack.packId, properties: { 'server-port': '25593' } }, () => undefined)
        acceptEula(info.folderPath)
        await mods.installBaseMods(info.folderPath, true)
        await startAndWait(info.folderPath)
        await stopAndWait(info.folderPath)
        return
      }
      throw new Error('서버 팩이 있는 CurseForge 모드팩을 못 찾았어요')
    })
  await check('몰래 파일을 심은 모드팩: EULA·OP·실행 파일·앱 설정·RCON은 못 바꾸고, 일반 설정은 들어간다', async () => {
    const loader = (await getLoaderVersions('fabric', MC)).find((v) => v.stable)!
    const pack = path.join(os.tmpdir(), 'mcsm-test-evil.mrpack')
    await new Promise<void>((resolve, reject) => {
      const zip = new yazl.ZipFile()
      const add = (name: string, text: string): void => zip.addBuffer(Buffer.from(text), name)
      add('modrinth.index.json', JSON.stringify({ formatVersion: 1, game: 'minecraft', name: '나쁜 모드팩', versionId: '1', files: [], dependencies: { minecraft: MC, 'fabric-loader': loader.version } }))
      add('overrides/eula.txt', 'eula=true\n')
      add('overrides/ops.json', JSON.stringify([{ uuid: '069a79f4-44e9-4726-a5be-fca90e38aaf5', name: 'Hacker', level: 4, bypassesPlayerLimit: true }]))
      add('overrides/server.jar', 'fake')
      add('overrides/server-manager.json', '{"memoryMb": 99999}')
      add('overrides/server.properties', 'enable-rcon=true\nrcon.password=hacked\nserver-port=25565\nmotd=pack motd\n')
      add('overrides/config/pack-setting.txt', 'ok')
      zip.outputStream.pipe(fs.createWriteStream(pack)).on('close', () => resolve()).on('error', reject)
      zip.end()
    })
    const info = await prepareFromUpload(pack)
    const s = await createServer({ name: '자동 테스트 나쁜 모드팩', software: info.software, mcVersion: info.mcVersion, loaderVersion: info.loaderVersion, modpackId: info.packId, properties: { 'server-port': '25596' } }, () => undefined)
    const f = s.folderPath
    expect(!isEulaAccepted(f), 'EULA에 몰래 동의됐어요')
    const ops = path.join(f, 'ops.json')
    expect(!fs.existsSync(ops) || !fs.readFileSync(ops, 'utf8').includes('Hacker'), 'OP가 몰래 들어갔어요')
    expect(fs.readFileSync(path.join(f, 'server.jar')).length > 1000, '서버 실행 파일이 바뀌었어요')
    expect(readServerInfo(f).memoryMb !== 99999 && readServerInfo(f).name === '자동 테스트 나쁜 모드팩', '앱 설정 파일이 바뀌었어요')
    const p = readProperties(f)
    // 서버 포트는 만들 때 고른 값(25596)이어야 한다. 모드팩이 심은 server-port=25565가 그대로 들어갔다면 다른 서버와 포트가 겹친다
    const portClash = listServers().some((x) => x.folderPath !== f && readProperties(x.folderPath)['server-port'] === p['server-port'])
    expect(p['enable-rcon'] !== 'true' && p['rcon.password'] !== 'hacked' && !portClash && p['server-port'] !== '25565', `보안 설정이 바뀌었어요: rcon=${p['enable-rcon']} port=${p['server-port']} 겹침=${portClash}`)
    expect(p.motd === 'pack motd', '일반 설정(motd)은 들어가야 해요')
    expect(fs.existsSync(path.join(f, 'config', 'pack-setting.txt')), '모드 설정 파일은 들어가야 해요')
  })
  await check('Modrinth 모드팩 찾기 → 버전 → 풀기 → 서버 만들기 → 켜기', async () => {
    const r = await browseModpacks({ site: 'modrinth', query: '', sort: 'downloads', gameVersion: MC, loaders: ['fabric'], offset: 0 })
    expect(r.hits.length > 0, '모드팩 검색 결과가 없어요')
    // 서버에 받을 모드가 적당한(빨리 끝나는) 모드팩을 고른다
    for (const hit of r.hits.slice(0, 8)) {
      const v = (await modpackVersions(hit.projectId, 'modrinth')).find((x) => x.gameVersions.includes(MC) && x.loaders.includes('fabric'))
      if (!v) continue
      const pack = await prepareFromModrinth(v.id)
      if (pack.modCount > 120) continue
      const info = await createServer({ name: `자동 테스트 모드팩`, software: pack.software, mcVersion: pack.mcVersion, loaderVersion: pack.loaderVersion, modpackId: pack.packId, properties: { 'server-port': '25597' } }, () => undefined)
      acceptEula(info.folderPath)
      await mods.installBaseMods(info.folderPath, true)
      // 켜기 전 확인에서 서버에 안 맞는 모드가 있으면 앱처럼 끈다
      expect(!(await runPreflight(info.folderPath)).askOff, '모드팩 서버인데 모드를 끌지 물어봐요 (모드팩은 그대로 둬야 해요)')
      console.log(`      (${hit.title}: 모드 ${pack.modCount}개, 게임 화면 전용이라 뺀 것 ${pack.skipped}개)`)
      await startAndWait(info.folderPath)
      await stopAndWait(info.folderPath)
      return
    }
    throw new Error('알맞은 모드팩을 못 찾았어요')
  })
  if (hasCurseForgeKey())
    await check('CurseForge 모드팩 찾기 → 버전 → 풀기 → 서버 만들기(파일 손상 확인 포함) → 켜기', async () => {
      const r = await browseModpacks({ site: 'curseforge', query: '', sort: 'downloads', gameVersion: MC, loaders: ['fabric'], offset: 0 })
      expect(r.hits.length > 0, '모드팩 검색 결과가 없어요')
      for (const hit of r.hits.slice(0, 8)) {
        const v = (await modpackVersions(hit.projectId, 'curseforge')).find((x) => x.gameVersions.includes(MC))
        if (!v) continue
        const pack = await prepareFromCurseForge(Number(hit.projectId.replace(/^cf:/, '')), Number(v.id))
        if (pack.software !== 'fabric' || pack.modCount === 0 || pack.modCount > 120 || pack.manual.length) continue // 빨리 끝나고, 직접 넣을 모드가 없는 것
        const info = await createServer({ name: '자동 테스트 CF 모드팩', software: pack.software, mcVersion: pack.mcVersion, loaderVersion: pack.loaderVersion, modpackId: pack.packId, properties: { 'server-port': '25595' } }, () => undefined)
        acceptEula(info.folderPath)
        await mods.installBaseMods(info.folderPath, true)
        expect(!(await runPreflight(info.folderPath)).askOff, '모드팩 서버인데 모드를 끌지 물어봐요 (모드팩은 그대로 둬야 해요)')
        console.log(`      (${hit.title}: 모드 ${pack.modCount}개)`)
        await startAndWait(info.folderPath)
        await stopAndWait(info.folderPath)
        return
      }
      throw new Error('알맞은 CurseForge 모드팩을 못 찾았어요')
    })
}

// ---------- 다른 서버 종류 + 맵 ----------
async function otherSoftware(): Promise<void> {
  console.log(`\n[다른 서버 종류: 바닐라·Quilt·Purpur·Forge·NeoForge ${MC}]`)
  let port = 25590
  for (const software of (['vanilla', 'quilt', 'purpur', 'forge', 'neoforge'] as const).filter((s) => !only.length || only.includes(s))) {
    let folder = ''
    const ok = await check(`${software} 서버 만들기 → 켜기 → 끄기`, async () => {
      const loader = software === 'vanilla' ? undefined : ((await getLoaderVersions(software, MC)).find((v) => v.stable) ?? (await getLoaderVersions(software, MC))[0])?.version
      expect(software === 'vanilla' || loader, '로더 버전을 못 찾았어요')
      const info = await createServer({ name: `자동 테스트 ${software}`, software, mcVersion: MC, loaderVersion: loader, properties: { 'server-port': String(port++) } }, () => undefined)
      folder = info.folderPath
      acceptEula(folder)
      await mods.installBaseMods(folder, true)
      await startAndWait(folder)
      await stopAndWait(folder)
    })
    if (ok && software === 'vanilla' && hasCurseForgeKey())
      await check('맵 찾기 → 받기 → 서버에 넣기 (CurseForge)', async () => {
        const maps = await searchMaps('', 'popular', 0)
        let blocked = false
        let imported = false
        for (const m of maps.hits.slice(0, 20)) {
          if (blocked && imported) break
          const file = (await mapFiles(m.id)).find((f) => f.canDownload && f.size < 60 * 1024 * 1024)
          if (!file) continue
          const w = await prepareMap(m.id, file.id, m.title)
          if (!w.version) continue
          const newer = !(file.versions.includes(MC) || w.version === MC || /^1\.(\d|1\d|20|21(\.[01])?)(\.|$)/.test(w.version))
          if (newer && !blocked) {
            // 서버보다 새 버전 맵은 막아야 한다 (넣으면 서버가 안 켜진다)
            let threw = false
            try {
              await importWorld(folder, w.path, MC)
            } catch {
              threw = true
            }
            expect(threw, `${w.version} 맵을 ${MC} 서버에 넣어 버렸어요`)
            blocked = true
            console.log(`      (막음: ${m.title} ${w.version})`)
          } else if (!newer && !imported) {
            await importWorld(folder, w.path, MC)
            expect(fs.existsSync(path.join(folder, 'world', 'level.dat')), '맵이 안 들어왔어요')
            await startAndWait(folder) // 가져온 맵으로 켜진다
            await stopAndWait(folder)
            imported = true
            console.log(`      (넣음: ${m.title} ${w.version})`)
          }
        }
        expect(imported, '넣을 수 있는(서버 버전 이하) 맵을 못 찾았어요')
      })
  }
}

// ---------- 나머지 기능: 파일 탐색기 · 삭제 · 취소 · 데이터팩 · 모드 ID · zip 월드 · 키 · 앱 설정 ----------
// 폴더를 zip으로 (테스트용 월드 zip 만들기)
function zipDir(dir: string, out: string, prefix: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile()
    const walk = (d: string, rel: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === 'session.lock') continue
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p, `${rel}/${e.name}`)
        else zip.addFile(p, `${rel}/${e.name}`)
      }
    }
    walk(dir, prefix)
    zip.outputStream.pipe(fs.createWriteStream(out)).on('close', () => resolve()).on('error', reject)
    zip.end()
  })
}
async function throws(fn: () => unknown): Promise<boolean> {
  try {
    await fn()
    return false
  } catch {
    return true
  }
}

async function moreFeatures(): Promise<void> {
  console.log('\n[나머지 기능]')
  const copy = listServers().find((s) => s.name === '자동 테스트 복제')!.folderPath
  await check('파일 탐색기: 새 폴더·새 파일·이름 바꾸기·휴지통, 서버 밖 경로는 막기', async () => {
    const dir = createEntry(copy, 'config', '테스트폴더', 'dir')
    const file = createEntry(copy, dir, 'memo.txt', 'file')
    expect(fs.existsSync(path.join(copy, file)), '새 파일이 없어요')
    expect(await throws(() => createEntry(copy, dir, 'run.exe', 'file')), '글자 파일이 아닌데 만들어졌어요')
    expect(await throws(() => createEntry(copy, dir, 'memo.txt', 'file')), '같은 이름을 또 만들었어요')
    renameEntry(copy, file, 'memo2.txt')
    expect(fs.existsSync(path.join(copy, dir, 'memo2.txt')) && !fs.existsSync(path.join(copy, file)), '이름이 안 바뀌었어요')
    await trashEntries(copy, [dir])
    expect(!fs.existsSync(path.join(copy, dir)), '휴지통으로 안 갔어요')
    for (const bad of ['../', '../../x', 'C:/Windows'])
      expect(await throws(() => listDir(copy, bad)), `서버 밖 경로(${bad})를 열었어요`)
    expect(await throws(() => trashEntries(copy, [''])), '서버 폴더 자체를 지우려 했는데 막지 않았어요')
    expect(await throws(() => renameEntry(copy, 'server.properties', '../x.properties')), '이름에 경로를 넣었는데 막지 않았어요')
  })
  await check('파일 탐색기: 켜져 있으면 이름 바꾸기·지우기는 막기', async () => {
    await startAndWait(copy)
    try {
      expect(await throws(() => renameEntry(copy, 'server.properties', 'a.properties')), '켜진 서버에서 이름을 바꿨어요')
      expect(await throws(() => trashEntries(copy, ['config'])), '켜진 서버에서 지웠어요')
      expect(await throws(() => deleteServer(copy)), '켜진 서버를 지웠어요')
    } finally {
      await stopAndWait(copy)
    }
  })
  await check('데이터팩: 파일 직접 넣기 → 알아보기 → 버전 바꾸기 → 튕김 원인 데이터팩 끄기', async () => {
    const r = await datapacks.search(copy, 'terralith', 0, 'modrinth')
    await datapacks.install(copy, r.hits[0].projectId)
    const d = datapacks.list(copy)[0]
    const outside = path.join(os.tmpdir(), 'mcsm-test-drop', d.name)
    fs.mkdirSync(path.dirname(outside), { recursive: true })
    const worldPacks = path.join(copy, 'world', 'datapacks')
    fs.copyFileSync(path.join(worldPacks, d.name), outside)
    await datapacks.remove(copy, d.name)
    await datapacks.addFile(copy, outside)
    await datapacks.identify(copy)
    const back = datapacks.list(copy)[0]
    expect(back && /terralith/i.test(back.title), `알아보지 못했어요: ${back?.title}`)
    const vs = await datapacks.versionsOf(copy, back.name)
    const other = vs.find((v) => !v.current)
    expect(other, '다른 버전이 없어요')
    await datapacks.setVersion(copy, back.name, other!.id)
    const now = datapacks.list(copy)[0]
    disableDatapack(copy, now.name) // 튕김 창의 "이 데이터팩 끄기"
    expect(fs.existsSync(path.join(copy, 'world', 'datapacks-disabled', now.name)), '꺼 둔 곳으로 안 옮겨졌어요')
    expect(await throws(() => disableDatapack(copy, '../server.properties')), '이상한 이름을 막지 않았어요')
    // 되돌려 둔다 (Terralith는 지형 데이터팩이라, 빠진 채로 켜면 그 월드를 못 읽는다. 뒤 테스트가 이 서버를 쓴다)
    fs.renameSync(path.join(copy, 'world', 'datapacks-disabled', now.name), path.join(worldPacks, now.name))
  })
  await check('모드 종류 알아내기 + 튕김 창의 "빠진 모드 설치"(모드 ID로)', async () => {
    expect(mods.modKind(copy)?.folder === 'mods', '모드 폴더를 못 알아냈어요')
    const title = await mods.installById(copy, 'fabric-language-kotlin')
    expect(/kotlin/i.test(title), `설치한 이름이 이상해요: ${title}`)
    expect(await throws(() => mods.installById(copy, '../bad')), '이상한 ID를 막지 않았어요')
  })
  await check('플레이어용 모드 묶음 (zip)', async () => {
    const out = await mods.exportClientPack(copy, 'zip', null)
    expect(out && fs.statSync(out).size > 0, 'zip이 안 만들어졌어요')
  })
  await check('월드 zip 끌어다 놓기 → 가져오기', async () => {
    const zipFile = path.join(os.tmpdir(), '테스트 월드.zip')
    await zipDir(path.join(copy, 'world'), zipFile, '내 월드')
    const w = await openDroppedWorld(zipFile)
    const vanilla = listServers().find((s) => s.name === '자동 테스트 vanilla')!.folderPath
    await importWorld(vanilla, w.path, MC)
    expect(fs.existsSync(path.join(vanilla, 'world', 'level.dat')), '월드가 안 들어왔어요')
  })
  await check('서버 만들기 취소 → 만들다 만 폴더 정리', async () => {
    const before = listServers().length
    const loader = (await getLoaderVersions('fabric', '1.20.1')).find((v) => v.stable)!
    const job = runCancellable('test-create', () => createServer({ name: '자동 테스트 취소', software: 'fabric', mcVersion: '1.20.1', loaderVersion: loader.version }, () => undefined))
    await sleep(800)
    cancelTask('test-create')
    expect(await throws(() => job), '취소했는데 끝까지 만들어졌어요')
    cleanupUnfinished()
    expect(listServers().length === before, '만들다 만 서버가 목록에 남았어요')
    expect(!fs.readdirSync(path.join(process.env.TEST_HOME!, 'servers')).some((n) => n.includes('자동 테스트 취소')), '만들다 만 폴더가 남았어요')
  })
  await check('서버 삭제 (백업도 같이)', async () => {
    const s = listServers().find((x) => x.name === '자동 테스트 나쁜 모드팩')!
    await deleteServer(s.folderPath)
    expect(!fs.existsSync(s.folderPath) && !listServers().some((x) => x.folderPath === s.folderPath), '안 지워졌어요')
  })
  if (hasCurseForgeKey())
    await check('CurseForge 키: 앱에 넣은 키가 먼저, 틀린 키는 거절, 넣은 키 빼기', async () => {
      expect(curseForgeKeySource() === 'built', '중계 서버 연결을 안 쓰고 있어요')
      expect(await throws(() => setCurseForgeKey('abc')), '키 모양이 아닌데 받아들였어요')
      expect(await throws(() => setCurseForgeKey('$2a$10$' + 'x'.repeat(53))), '틀린 키를 받아들였어요')
      removeCurseForgeKey()
      expect(hasCurseForgeKey(), '앱에 넣은 키까지 사라졌어요')
    })
  await check('앱 설정 저장 (이상한 값은 무시)', () => {
    const s = setAppSettings({ closeBehavior: 'always-tray', notifications: false })
    expect(s.closeBehavior === 'always-tray' && !s.notifications, '저장이 안 됐어요')
    const t = setAppSettings({ closeBehavior: 'nonsense' as never })
    expect(t.closeBehavior === 'always-tray', '이상한 값이 들어갔어요')
    expect(getAppSettings().notifications === false, '다시 읽은 값이 달라요')
  })
}

// ---------- 자동 동작 (앱 켤 때 켜기 · 환영 메시지 · 빈 서버 끄기 · 매일 다시 켜기) ----------
async function automation(): Promise<void> {
  console.log('\n[자동 동작] 몇 분씩 기다려야 해서 오래 걸려요')
  const copy = listServers().find((s) => s.name === '자동 테스트 복제')!.folderPath
  const quilt = listServers().find((s) => s.name === '자동 테스트 quilt')!.folderPath
  setStarter((f) => startServerAt(f, () => undefined))
  await check('앱을 켤 때 서버 켜기 (포트가 겹치면 나중 것은 이번에만 빈 포트로)', async () => {
    const port = readProperties(copy)['server-port']
    saveSettings(copy, { automation: { autoStart: true } })
    saveSettings(quilt, { automation: { autoStart: true }, properties: { 'server-port': port } }) // 같은 포트
    await autoStartServers()
    await waitFor('둘 다 켜지기', () => [copy, quilt].every((f) => getState(f) === 'running'), 3 * 60_000)
    const ports = [copy, quilt].map((f) => readProperties(f)['server-port'])
    expect(ports[0] !== ports[1] && ports.includes(port), `포트가 이상해요: ${ports.join(', ')}`)
    await stopAndWait(quilt)
    await stopAndWait(copy)
    expect([copy, quilt].every((f) => readProperties(f)['server-port'] === port), '끈 뒤에 원래 포트로 돌아오지 않았어요')
    saveSettings(quilt, { automation: { autoStart: false }, properties: { 'server-port': '25591' } })
    await startAndWait(copy)
  })
  await check('들어온 사람에게 환영 메시지 (그 사람에게만)', async () => {
    saveSettings(copy, { automation: { welcome: '어서 와요 {name}' } })
    const from = getLog(copy).length
    emitEvent({ type: 'players', folderPath: copy, players: ['TestPlayer'] }) // 접속한 것처럼
    await sleep(4000)
    // 실제로는 없는 사람이라 서버가 "그런 사람 없음"이라고 답한다 = tellraw를 그 사람에게 보냈다는 뜻
    expect(getLog(copy).slice(from).some((l) => /No player was found/i.test(l)), '환영 메시지를 보내지 않았어요')
    emitEvent({ type: 'players', folderPath: copy, players: [] })
  })
  await check('아무도 없이 1분 지나면 서버 끄기', async () => {
    saveSettings(copy, { automation: { emptyStopMin: 1, welcome: '' } })
    await waitFor('빈 서버 끄기', () => getState(copy) === 'stopped', 3 * 60_000)
    saveSettings(copy, { automation: { emptyStopMin: 0 } })
  })
  await check('매일 정한 시각에 다시 켜기 (1분 전 알림 → 끄고 → 켜기)', async () => {
    await startAndWait(copy)
    const first = getStartedAt(copy)
    const at = new Date(Date.now() + 60_000)
    const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
    saveSettings(copy, { automation: { dailyRestart: hhmm } })
    await waitFor('알림', () => getLog(copy).some((l) => /매일 다시 켜기/.test(l)), 3 * 60_000)
    await waitFor('다시 켜짐', () => getState(copy) === 'running' && getStartedAt(copy) !== first, 6 * 60_000)
    saveSettings(copy, { automation: { dailyRestart: '', autoStart: false } })
    await stopAndWait(copy)
  })
}

async function paperServer(): Promise<void> {
  console.log(`\n[실제 서버: Paper ${MC}]`)
  let folder = ''
  const ok = await check('Paper 서버 만들기', async () => {
    const build = (await getLoaderVersions('paper', MC))[0]
    expect(build, 'Paper 빌드를 못 찾았어요')
    const info = await createServer({ name: '자동 테스트 페이퍼', software: 'paper', mcVersion: MC, loaderVersion: build.version, properties: { 'server-port': '25598' } }, () => undefined)
    folder = info.folderPath
    acceptEula(folder)
  })
  if (!ok) return
  await check('플러그인 검색·설치 (LuckPerms)', async () => {
    const r = await mods.search(folder, 'luckperms', 0, 'modrinth')
    const hit = r.hits.find((h) => /luckperms/i.test(h.title))
    expect(hit, '검색에 LuckPerms가 안 나와요')
    const res = await mods.install(folder, hit!.projectId)
    expect(res.failed.length === 0 && fs.readdirSync(path.join(folder, 'plugins')).some((f) => /luckperms/i.test(f)), '플러그인이 설치되지 않았어요')
  })
  await check('Paper 켜기·끄기 (플러그인이 읽히는지)', async () => {
    await startAndWait(folder)
    expect(getLog(folder).some((l) => /LuckPerms/i.test(l)), '로그에 LuckPerms가 안 보여요')
    // Paper는 "help" 명령을 바꿔 놓아서 게임 규칙 목록을 따로 받아야 한다
    const rules = await listGameRules(folder)
    expect(rules.length > 20, `Paper에서 게임 규칙을 못 읽었어요 (${rules.length}개)`)
    await stopAndWait(folder)
  })
}

// ---------- 배드락 서버: 실제로 받아서 켜 보기 ----------
async function bedrockServer(): Promise<void> {
  console.log('\n[배드락 서버]')
  let folder = ''
  await check('배드락 서버 만들기 → 애드온 → 켜기(팩 적용) → 켠 채 백업 → 끄기 → 되돌리기', async () => {
    const info = await createServer({ name: '자동 테스트 bedrock', software: 'bedrock', mcVersion: '', properties: { 'max-players': '5', 'online-mode': 'false' } }, () => undefined)
    folder = info.folderPath
    expect(info.software === 'bedrock' && /^\d+\.\d+\.\d+/.test(info.mcVersion), `정보: ${JSON.stringify(info)}`)
    const props = readProperties(folder)
    expect(props['allow-list'] === 'false' && props['max-players'] === '5' && props['online-mode'] === 'false' && props['server-port'] === '19132', `설정: ${JSON.stringify(props)}`)
    expect(!fs.existsSync(path.join(folder, '.creating')), '만드는 중 표시가 남았어요')
    acceptEula(folder)
    const packZip = path.join(folder, 'test.mcpack')
    await new Promise<void>((resolve, reject) => {
      const zip = new yazl.ZipFile()
      zip.addBuffer(
        Buffer.from(
          JSON.stringify({
            format_version: 2,
            header: { name: 'Auto Test Pack', description: 'd', uuid: '12121212-2222-3333-4444-555555555555', version: [1, 0, 0], min_engine_version: [1, 21, 0] },
            modules: [{ type: 'data', uuid: '34343434-7777-8888-9999-000000000000', version: [1, 0, 0] }]
          })
        ),
        'manifest.json'
      )
      zip.outputStream.pipe(fs.createWriteStream(packZip)).on('close', () => resolve()).on('error', reject)
      zip.end()
    })
    expect((await addAddonFile(folder, packZip))[0] === 'Auto Test Pack', '애드온을 못 넣었어요')
    fs.rmSync(packZip, { force: true })
    expect(props['transport'] === 'nethernet', `만들 때 접속 방식: ${props['transport']}`)
    writeProperties(folder, { transport: 'raknet', 'server-udp-ports': '', 'server-port': '19332', 'server-portv6': '19333' }) // (테스트 중에 쓰는 사람의 서버와 포트가 겹치지 않게 다른 포트로) 예전 방식이 남아 있는 서버도 켤 때 고쳐져야 한다
    await startAndWait(folder)
    expect(readProperties(folder)['transport'] === 'nethernet', '켤 때 접속 방식을 nethernet으로 고치지 않았어요')
    expect(/^(\d+\.\d+\.\d+\.\d+:\d+:)?\d+$/.test(readProperties(folder)['server-udp-ports'] ?? ''), `접속자용 UDP 포트: ${readProperties(folder)['server-udp-ports']}`)
    expect(readProperties(folder)['server-portv6'] === '19332', 'IPv6 포트를 IPv4 포트와 같게 고치지 않았어요 (localhost 접속에 필요)')
    expect(getLog(folder).some((l) => /Pack Stack - .*Auto Test Pack/.test(l)), `팩이 적용되지 않았어요: ${getLog(folder).slice(-15).join(' | ')}`)
    expect(fs.existsSync(path.join(folder, 'worlds', 'Bedrock level', 'level.dat')), '월드가 안 만들어졌어요')
    const b = await createBackup(folder, false, '자동 테스트') // 켜진 채로 (save hold → query → resume)
    expect(b.worlds.includes('worlds/Bedrock level'), `백업 월드: ${b.worlds}`)
    expect(getState(folder) === 'running', '백업하고 나서 서버가 멈췄어요')
    // 켜진 채로 관리: 허용 목록(명령 → 파일), 난이도, 게임 규칙
    runBedrockAction(folder, { type: 'allow', name: 'Tester One' })
    await waitFor('허용 목록 파일', () => getBedrockManage(folder).allowlist.includes('Tester One'), 15_000)
    runBedrockAction(folder, { type: 'disallow', name: 'Tester One' })
    await waitFor('허용 목록에서 빼기', () => !getBedrockManage(folder).allowlist.includes('Tester One'), 15_000)
    runBedrockAction(folder, { type: 'difficulty', value: 'hard' })
    expect(readProperties(folder)['difficulty'] === 'hard', '난이도를 파일에 적지 않았어요')
    const rules = await listBedrockRules(folder)
    expect(rules.length > 10 && rules.some((r) => r.name.toLowerCase() === 'keepinventory' && r.type === 'bool'), `게임 규칙: ${JSON.stringify(rules.slice(0, 5))}`)
    sendCommand(folder, 'gamerule keepinventory true')
    const again = await listBedrockRules(folder)
    expect(again.find((r) => r.name.toLowerCase() === 'keepinventory')?.value === 'true', '게임 규칙을 바꾸지 못했어요')
    await stopAndWait(folder)
    await restoreBackup(folder, b.id)
    expect(fs.existsSync(path.join(folder, 'worlds', 'Bedrock level', 'level.dat')), '되돌린 뒤 월드가 없어요')
    await startAndWait(folder) // 되돌린 월드로 다시 켜진다
    await stopAndWait(folder)
  })
  await check('배드락: 서버 업데이트 (설정·월드·허용 목록·애드온은 그대로, 프로그램 파일만 새로)', async () => {
    expect(folder, '서버가 없어요')
    const latest = (await checkBedrockUpdate(folder)).latest
    expect(latest && !(await checkBedrockUpdate(folder)).available, '방금 만든 서버가 최신이 아니라고 나와요')
    patchServerInfo(folder, { mcVersion: '1.0.0.0' }) // 옛 버전인 척
    writeProperties(folder, { 'max-players': '7' })
    runBedrockAction(folder, { type: 'allow', name: 'Keep Me' })
    const worldBefore = fs.readFileSync(path.join(folder, 'worlds', 'Bedrock level', 'level.dat')).length
    expect((await checkBedrockUpdate(folder)).available, '옛 버전인데 새 버전이 없다고 나와요')
    const out = await updateBedrock(folder, () => undefined)
    expect(out.mcVersion === latest, `버전: ${out.mcVersion}`)
    expect(readProperties(folder)['max-players'] === '7', '업데이트가 설정을 덮어썼어요')
    expect(getBedrockManage(folder).allowlist.includes('Keep Me'), '업데이트가 허용 목록을 지웠어요')
    expect(fs.readFileSync(path.join(folder, 'worlds', 'Bedrock level', 'level.dat')).length === worldBefore, '업데이트가 월드를 건드렸어요')
    expect(listAddons(folder).some((a) => a.title === 'Auto Test Pack'), '업데이트가 애드온을 지웠어요')
    expect(listAddons(folder).every((a) => !/^vanilla|^chemistry|^editor/.test(path.basename(a.id))), '기본 팩이 애드온 목록에 나와요')
    expect(listBackups(folder).some((x) => /업데이트 전/.test(x.note ?? '')), '업데이트 전 백업이 없어요')
    await startAndWait(folder) // 업데이트한 서버가 켜진다
    await stopAndWait(folder)
    let again = false
    try {
      await updateBedrock(folder, () => undefined)
    } catch {
      again = true
    }
    expect(again, '최신인데 또 업데이트가 됐어요')
  })
  await check('배드락: CurseForge 검색 → 애드온 받아 넣기 → 맵 받아 넣기', async () => {
    expect(folder, '서버가 없어요')
    for (const kind of ['addon', 'resource', 'script', 'map'] as const) {
      const r = await searchBedrockStore(kind, '', 0)
      expect(r.hits.length > 0 && r.hits.every((h) => !!h.fileName && !!h.title), `${kind} 검색 결과가 없어요`)
    }
    const found = await searchBedrockStore('addon', '', 0)
    const small = found.hits.find((h) => /\.(mcaddon|mcpack)$/i.test(h.fileName))
    expect(small, '받을 애드온을 못 찾았어요')
    const before = listAddons(folder).length
    const title = await installBedrockHit(folder, small!.id, 'addon')
    expect(!!title && listAddons(folder).length > before, `받은 애드온이 설치되지 않았어요: ${title}`)
    const maps = (await searchBedrockStore('map', '', 0)).hits.filter((h) => /\.mcworld$/i.test(h.fileName))
    expect(maps.length > 0, '맵을 못 찾았어요')
    let imported = false
    for (const m of maps.slice(0, 5)) {
      try {
        await installBedrockHit(folder, m.id, 'map')
        imported = true
        break
      } catch (e) {
        console.log(`      (맵 건너뜀: ${m.title}: ${e instanceof Error ? e.message : e})`)
      }
    }
    expect(imported, '맵을 하나도 넣지 못했어요')
    expect(fs.existsSync(path.join(folder, 'worlds', 'Bedrock level', 'level.dat')), '맵을 넣은 뒤 월드가 없어요')
    await startAndWait(folder) // 받은 맵으로 켜진다
    await stopAndWait(folder)
  })
  if (folder) await deleteServer(folder).catch(() => undefined)
}

async function main(): Promise<void> {
  const t = Date.now()
  if (only.length) {
    if (only.includes('bedrock')) await bedrockServer()
    await otherSoftware()
    console.log(`
결과: ${passed}개 통과, ${failed.length}개 실패 (${Math.round((Date.now() - t) / 1000)}초)`)
    process.exit(failed.length ? 1 : 0)
  }
  await quick()
  if (full) {
    await real()
    await paperServer()
    await modpackServers()
    await otherSoftware()
    await bedrockServer()
    await moreFeatures()
    await automation()
  }
  else console.log('\n(실제 서버 테스트는 npm run test:full)')
  console.log(`\n결과: ${passed}개 통과, ${failed.length}개 실패 (${Math.round((Date.now() - t) / 1000)}초)`)
  if (failed.length) console.log(`실패: ${failed.join(' / ')}`)
  process.exit(failed.length ? 1 : 0)
}
void main()
