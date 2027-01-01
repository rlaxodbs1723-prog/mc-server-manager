// 접속 여는 순서 시험: 공유기로 못 열었을 때 자체 중계는 playit이 안 되는 경우에만 쓴다 (중계 서버 트래픽 비용)
// invite.ts만 진짜로 쓰고, 공유기·playit·중계·실행기는 가짜로 바꿔 끼운다. tunnel.ts의 승인 받기는 가짜 playit 답으로 따로 본다
import { build } from 'esbuild'
import fs from 'fs'
import { createRequire } from 'module'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsm-invite-'))
process.env.TEST_HOME = tmp
delete process.env.MCSM_FAKE_INVITE
delete process.env.MCSM_FAKE_LINK
Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })

// invite.ts가 가져다 쓰는 이름을 읽어, 부르면 globalThis.S[이름]으로 가는 가짜 모듈을 만든다
const src = fs.readFileSync(path.join(root, 'src/main/invite.ts'), 'utf8')
const fakes = {}
for (const m of src.matchAll(/^import \{([^}]+)\} from '(\.\/[^']+)'/gm))
  fakes[m[2]] = m[1]
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith('type '))
    .map((n) => (/^(PlayitDown|RelayError)$/.test(n) ? `export const ${n} = globalThis.S.${n}` : `export const ${n} = (...a) => globalThis.S.${n}(...a)`))
    .join('\n')
const out = path.join(tmp, 'invite.cjs')
await build({
  entryPoints: [path.join(root, 'src/main/invite.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'warning',
  plugins: [{ name: 'fakes', setup(b) {
    b.onResolve({ filter: /^\.\// }, (a) => (fakes[a.path] != null ? { path: a.path, namespace: 'fake' } : undefined))
    b.onLoad({ filter: /.*/, namespace: 'fake' }, (a) => ({ contents: fakes[a.path], loader: 'js' }))
  } }]
})

class PlayitDown extends Error {}
class RelayError extends Error {}
let pass = 0
let fail = 0
const check = (name, ok, extra = '') => {
  ok ? pass++ : fail++
  if (!ok) console.log(`  ✗ ${name} ${extra}`)
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// w: 이번 시험의 세상
function world(w = {}) {
  const calls = []
  const noop = () => undefined
  const S = {
    PlayitDown, RelayError, calls,
    appLog: noop, notify: (t) => calls.push(`notify:${t}`), track: (x) => calls.push(`track:${x}`), trackOnce: noop, sendQuiet: noop, onServerEvent: (f) => (S.serverEvent = f),
    getState: () => w.state ?? 'starting', serverPort: () => 25565, HEADERS: {},
    closePort: async (p, proto) => (calls.push(`closePort:${proto}`), true), isPrivate: () => false, localIPv4: () => ['192.168.0.5'], publicIpFromWeb: async () => '1.2.3.4',
    openPort: async (_p, _n, proto) => ((w.upnp || (w.tcpOnly && proto !== 'UDP')) ? { ok: true, externalIp: '1.2.3.4' } : { ok: false, reason: w.reason ?? 'double-nat', message: '공유기 실패' }),
    isBedrockFolder: () => !!w.bedrock, crossplayOn: () => !!w.geyser, crossplayPort: () => 19132, setGeyserAdvertise: noop, readProperties: () => ({}),
    domainProblem: noop, refreshDomain: async (_f, addr, o) => (w.domain ? (calls.push(`domain:${addr}:${!!o?.relay}`), 'my.cubepanel.kr') : null), setDomainOffline: async () => undefined, originalPort: () => null,
    tunnelLinked: () => !!w.linked, wasTunnelUsed: () => false, markTunnelUsed: noop, wasManualUsed: () => !!w.manualUsed, markManualUsed: (_f, on) => (w.manualUsed = on),
    onTunnelHealth: noop, closeTunnel: noop, closeAllTunnels: noop,
    prepareClaim: async () => { if (w.playitDown) throw new Error('fetch failed'); return 'https://playit.gg/claim/x' },
    linkTunnel: async () => { calls.push('link'); if (w.link === 'reject') throw new Error('playit 승인을 거절했어요.'); if (w.link === 'down') throw new PlayitDown('x'); w.linked = true },
    openTunnel: async () => { calls.push('playit'); if (w.tunnel === 'badkey') { w.linked = false; throw new Error('playit 연결이 풀렸어요. 다시 연결해야 해요.') } if (w.tunnel === 'fail') throw new Error('터널 주소를 받지 못했어요.'); return 'abc.joinmc.link' },
    relayEnabled: () => true, openRelay: async (_f, locals) => { if (w.relayFail) throw new RelayError('full'); calls.push(`relay:${Object.keys(locals).join('+')}`); return { host: 'relay.cubepanel.kr', ports: { java: 30001, voice: 30002, geyser: 30003 } } },
    closeRelay: () => calls.push('closeRelay'), closeAllRelays: noop, killLeftoverRelays: noop, onRelayHealth: noop, lastRelayWay: () => 'tunnel',
    wasRelayUsed: () => !!w.relayUsed, markRelayUsed: (_f, on) => (w.relayUsed = on), wasVoiceRefused: () => false, markVoiceRefused: noop
  }
  globalThis.S = S
  globalThis.fetch = async (u) => ({ ok: true, json: async () => (/check-tcp/.test(u) ? { request_id: 'x' } : /check-result/.test(u) ? { n: w.reachable ? [{ time: 1 }] : [{ error: 'x' }] } : { online: !!w.reachable }) })
  delete require.cache[out]
  const inv = require(out)
  inv.initInvite(() => undefined)
  return { S, calls, inv, w, relays: () => calls.filter((c) => c.startsWith('relay:')) }
}
let n = 0
const folder = () => { const d = path.join(tmp, `s${n++}`); fs.mkdirSync(d); return d }
async function start(w) {
  const t = world(w)
  const f = folder()
  t.inv.startInvite(f, '시험')
  await wait(60)
  return { ...t, f, get: () => t.inv.getInvite(f) }
}

{
  const t = await start({})
  check('연결 안 함: 중계로 안 열고 연결하라고 알림', t.get().state === 'failed' && t.get().needPlayit === true && !t.relays().length, JSON.stringify(t.get()))
  check('연결 안 함: 알림을 보냄', t.calls.includes('notify:playit 연결이 필요해요'))
  await t.inv.useTunnel(t.f)
  check('연결하면 서버를 껐다 켜지 않고 바로 playit으로 열림', t.get().state === 'open' && t.get().address === 'abc.joinmc.link' && !t.relays().length, JSON.stringify(t.get()))
}
{
  const t = await start({ link: 'reject' })
  const e = await t.inv.useTunnel(t.f).catch((x) => x)
  check('승인을 거절하면 중계로 안 열림', e instanceof Error && t.get().needPlayit === true && !t.relays().length)
}
{
  const t = await start({ linked: true, tunnel: 'fail' })
  check('playit으로 해 봤는데 실패하면 중계', t.get().relay === true && t.calls.includes('playit'), JSON.stringify(t.get()))
}
{
  const t = await start({ tunnel: 'fail' })
  await t.inv.useTunnel(t.f)
  check('방금 승인했는데 실패해도 중계', t.get().relay === true, JSON.stringify(t.get()))
}
{
  const t = await start({ linked: true, tunnel: 'badkey' })
  check('저장된 키가 무효면 중계가 아니라 다시 연결', t.get().needPlayit === true && !t.relays().length, JSON.stringify(t.get()))
}
{
  const t = await start({ playitDown: true })
  check('playit이 고장이면 누르지 않아도 중계', t.get().relay === true, JSON.stringify(t.get()))
}
{
  const t = await start({ link: 'down' })
  await t.inv.useTunnel(t.f)
  check('승인을 기다리다 playit이 고장 나면 중계', t.get().relay === true, JSON.stringify(t.get()))
}
{
  const t = await start({ geyser: true })
  check('자바+배드락 서버는 바로 중계', t.get().relay === true && !t.calls.includes('playit'), JSON.stringify(t.get()))
}
{
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  const t = await start({})
  check('맥은 바로 중계', t.get().relay === true, JSON.stringify(t.get()))
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
}
{
  const t = await start({ reason: 'no-upnp', state: 'running', reachable: true })
  check('직접 포트포워딩한 사람은 playit 없이 열림', t.get().state === 'open' && t.get().address === '1.2.3.4' && !t.relays().length && !t.get().tunnel, JSON.stringify(t.get()))
}
{
  const t = await start({ reason: 'no-upnp', state: 'running', reachable: false })
  check('포트포워딩도 안 돼 있으면 연결하라고 알림', t.get().needPlayit === true && !t.relays().length, JSON.stringify(t.get()))
}
{
  const t = await start({ upnp: true })
  check('공유기로 열리면 그대로', t.get().state === 'open' && !t.get().tunnel && !t.relays().length, JSON.stringify(t.get()))
}
{
  // 서버 두 개가 기다릴 때 한쪽에서 연결하면 둘 다 열린다
  const t = await start({})
  const g = folder()
  t.inv.startInvite(g, '둘째')
  await wait(60)
  await t.inv.useTunnel(t.f)
  await wait(60)
  check('기다리던 다른 서버도 같이 열림', t.inv.getInvite(g).state === 'open' && !t.relays().length, JSON.stringify(t.inv.getInvite(g)))
}
{
  // 승인을 기다리는 사이 서버를 끄면 열지 않는다
  const t = await start({})
  let go
  t.S.linkTunnel = () => new Promise((r) => (go = r))
  const p = t.inv.useTunnel(t.f)
  t.S.serverEvent({ type: 'status', folderPath: t.f, state: 'stopped' })
  await wait(20)
  go()
  await p
  check('승인을 기다리는 사이 꺼진 서버는 안 엶', t.get().state === 'off' && !t.calls.includes('playit') && !t.relays().length)
}
// 보이스챗: 켜기 전에 미리 여는 중계는 음성만 (게임 포트까지 열면 playit 없이 중계로 들어올 수 있다)
for (const [name, w, want] of [
  ['지난번에 중계를 쓴 서버도 음성만', { relayUsed: true }, 'relay:voice'],
  ['playit 연결한 서버는 음성만', { linked: true }, 'relay:voice'],
  ['자바+배드락 서버는 전부', { relayUsed: true, geyser: true }, 'relay:java+voice+geyser']
]) {
  const t = world(w)
  const f = folder()
  fs.mkdirSync(path.join(f, 'mods'))
  fs.writeFileSync(path.join(f, 'mods', 'voicechat-fabric.jar'), '')
  await t.inv.prepareVoiceTunnel(f)
  check(`음성 미리 열기: ${name}`, t.relays().join() === want, t.relays().join())
}

// ---- 배드락 전용 서버: 켜기 전에 공유기를 보고, 안 되면 중계를 미리 연다
require('dns').promises.lookup = async () => ({ address: '9.9.9.9', family: 4 })
async function bedrock(w) {
  const t = world({ bedrock: true, ...w })
  const f = folder()
  const pre = await t.inv.prepareBedrockRelay(f, '시험', 19132)
  t.inv.startInvite(f, '시험')
  await wait(60)
  return { ...t, f, pre, get: () => t.inv.getInvite(f) }
}
const beds = await Promise.all([bedrock({ domain: true })]) // 아래 시험들은 가짜 세상(globalThis.S)을 같이 써서 하나씩 한다
{
  const t = beds[0]
  check('배드락: 공유기가 안 되면 중계 주소를 켜기 전에 정함', t.pre?.ip === '9.9.9.9' && t.pre?.port === 30003 && t.relays().join() === 'relay:geyser', JSON.stringify(t.pre))
  check('배드락: 중계로 열리고 이름 주소에 중계 포트가 붙음', t.get().relay === true && t.get().address === 'relay.cubepanel.kr:30003' && t.get().domain === 'my.cubepanel.kr:30003' && t.calls.includes('domain:relay.cubepanel.kr:30003:true'), JSON.stringify(t.get()))
  check('배드락: playit을 묻지 않음', !t.get().needPlayit && !t.calls.includes('playit'))
  t.S.serverEvent({ type: 'status', folderPath: t.f, state: 'stopped' })
  check('배드락: 끄면 중계도 닫음', t.calls.includes('closeRelay') && t.get().state === 'off')
}
{
  const t = await bedrock({ upnp: true })
  check('배드락: 공유기로 열리면 중계를 안 씀', t.pre === null && !t.relays().length && t.get().state === 'open' && !t.get().relay, JSON.stringify(t.get()))
}
{
  const t = await bedrock({ manualUsed: true, state: 'running', reachable: true, reason: 'no-upnp' })
  await wait(3300)
  check('배드락: 직접 포트포워딩한 서버는 중계를 안 씀', t.pre === null && !t.relays().length && t.get().address === '1.2.3.4:25565' && !t.get().relay, JSON.stringify(t.get()))
}
{
  const t = await bedrock({ manualUsed: true, state: 'running', reachable: false, reason: 'no-upnp' })
  await wait(3300)
  check('배드락: 포트포워딩을 지웠으면 껐다 켜라고 알림', t.get().state === 'failed' && /껐다 켜면/.test(t.get().message) && !t.w.manualUsed, JSON.stringify(t.get()))
  check('배드락: 그다음 켤 때는 중계', (await t.inv.prepareBedrockRelay(t.f, '시험', 19132))?.port === 30003)
}
{
  const t = await bedrock({ upnp: true, state: 'running', reachable: false })
  await wait(17_500) // 바깥 확인 두 번 (사이 10초)
  check('배드락: 공유기는 열렸는데 밖에서 막히면 다음에 켤 때 중계', t.get().state === 'failed' && t.w.relayUsed === true, JSON.stringify(t.get()))
}
{
  const t = await bedrock({ tcpOnly: true })
  check('배드락: TCP만 열리면 중계로 열고 반쯤 열린 포트는 닫음', t.pre?.port > 0 && t.get().relay === true && t.calls.includes('closePort:TCP') && !t.calls.includes('closePort:UDP'), JSON.stringify(t.calls))
}
{
  const t = await bedrock({ relayFail: true })
  check('배드락: 중계를 못 받으면 서버는 그냥 켜지고 안내가 뜸', t.pre === null && t.get().state === 'failed' && /중계도 열지 못했어요/.test(t.get().message) && !/껐다 켜면/.test(t.get().message), JSON.stringify(t.get()))
}
{
  const t = await bedrock({ state: 'running', reachable: true })
  await wait(3600)
  check('배드락: 중계 중에 직접 연 포트를 찾으면 다음부터 그 포트', t.get().relay === true && !t.get().checking && t.w.manualUsed === true, JSON.stringify(t.get()))
}

// ---- tunnel.ts의 승인 받기
const tout = path.join(tmp, 'tunnel.cjs')
await build({ entryPoints: [path.join(root, 'src/main/tunnel.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: tout, logLevel: 'warning', alias: { electron: path.join(root, 'tests/electron-stub/index.js') } })
const ok = (data) => ({ status: 200, json: async () => ({ status: 'success', data }) })
async function claim(answer) {
  delete require.cache[tout]
  const t = require(tout)
  t.unlinkTunnel()
  let exchanges = 0
  let setups = 0
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/claim/exchange')) return exchanges++, answer.exchange ?? ok({ secret_key: 'test-key' })
    if (setups++ === 0 && !answer.down) return ok('WaitingForUserVisit')
    if (answer.down) throw new TypeError('fetch failed')
    return ok(answer.state)
  }
  const r = await Promise.all([t.linkTunnel(), t.linkTunnel()].map((p) => p.then(() => 'ok', (e) => (e instanceof t.PlayitDown ? 'down' : 'no'))))
  return { r: r.join(), exchanges, linked: t.tunnelLinked() }
}
const a = await claim({ state: 'UserAccepted' })
check('승인: 둘이 같이 눌러도 키는 한 번만 받음', a.r === 'ok,ok' && a.exchanges === 1 && a.linked, JSON.stringify(a))
const b = await claim({ state: 'UserRejected' })
check('거절은 고장으로 안 봄', b.r === 'no,no' && !b.linked, JSON.stringify(b))
const c = await claim({ down: true })
check('playit에 못 닿으면 고장으로 봄', c.r === 'down,down', JSON.stringify(c))

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`접속 여는 순서: ${pass}/${pass + fail} 통과`)
process.exit(fail ? 1 : 0)
