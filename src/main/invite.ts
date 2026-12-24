// 플레이어 초대: 서버가 켜지면 공유기 포트를 열고 접속 주소를 알려 주고, 꺼지면 포트를 닫는다.
import type { InviteStatus, ServerEvent } from '../shared-types'
import { appLog, getState, onServerEvent, sendQuiet, serverPort } from './runner'
import { notify } from './notify'
import { HEADERS } from './download'
import { closePort, isPrivate, localIPv4, openPort, publicIpFromWeb } from './upnp'
import { isBedrockFolder } from './bedrock'
import { crossplayOn, crossplayPort, setGeyserAdvertise } from './crossplay'
import { readProperties } from './properties'
import fs from 'fs'
import path from 'path'
import { domainProblem, refreshDomain, setDomainOffline } from './domain'
import { originalPort } from './tempport'
import { track, trackOnce } from './usage'
import { closeAllTunnels, closeTunnel, linkTunnel, markManualUsed, markPlayitOffered, markTunnelUsed, wasManualUsed, playitOfferDue, onTunnelHealth, openTunnel, tunnelLinked, wasTunnelUsed } from './tunnel'
import { closeAllRelays, closeRelay, killLeftoverRelays, markRelayUsed, markVoiceRefused, onRelayHealth, openRelay, relayEnabled, RelayError, wasRelayUsed, wasVoiceRefused, lastRelayWay, type RelayKind } from './relay'

const status = new Map<string, InviteStatus>() // 서버 폴더 -> 초대 상태
const openedPorts = new Map<string, number>() // 서버 폴더 -> 열어 둔 포트
const renewTimers = new Map<string, ReturnType<typeof setInterval>>() // 서버 폴더 -> 포트 기간 늘리기 타이머
const openedUdp = new Map<string, number[]>() // 서버 폴더 -> 배드락(nethernet) 접속자용으로 더 열어 둔 UDP 포트
const RENEW_MS = 20 * 60 * 1000

// 배드락은 server-port를 TCP로 열고, 접속자가 쓰는 UDP 포트도 연다. server.properties의 server-udp-ports(`[IP:]밖포트[:안포트]`, 포트는 하나 또는 범위)에서 읽는다
function udpPortsOf(folderPath: string, serverPort: number): number[] {
  if (!isBedrockFolder(folderPath)) return [...voicechatPort(folderPath, serverPort), ...(crossplayOn(folderPath) ? [crossplayPort(folderPath)] : [])]
  const value = (readProperties(folderPath)['server-udp-ports'] ?? '').replace(/^(\[[^\]]*\]|\d+\.\d+\.\d+\.\d+):/, '')
  const m = /^(\d+)(?:-(\d+))?/.exec(value)
  if (!m) return []
  const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])]
  return Array.from({ length: Math.max(0, Math.min(b - a + 1, 20)) }, (_, i) => a + i)
}
// Simple Voice Chat 모드는 서버 포트와 별개로 UDP 포트(기본 24454)를 쓴다. 설정 파일의 port가 -1이면 서버 포트를 같이 쓴다.
// 서버를 처음 켤 때는 모드가 설정 파일을 아직 안 만들었을 수 있어서, 모드 파일이 있으면 기본 포트로 본다
function voicechatPort(folderPath: string, serverPort: number): number[] {
  try {
    for (const rel of ['config/voicechat/voicechat-server.properties', 'plugins/voicechat/voicechat-server.properties']) {
      const file = path.join(folderPath, rel)
      if (!fs.existsSync(file)) continue
      const m = /^\s*port\s*=\s*(-?\d+)/m.exec(fs.readFileSync(file, 'utf8'))
      const p = m ? Number(m[1]) : 24454
      return p === -1 ? [serverPort] : p > 0 && p < 65536 ? [p] : []
    }
    for (const dir of ['mods', 'plugins']) {
      const d = path.join(folderPath, dir)
      if (fs.existsSync(d) && fs.readdirSync(d).some((n) => /voicechat/i.test(n) && /\.jar$/i.test(n))) return [24454]
    }
  } catch {
    // 읽지 못하면 열지 않는다
  }
  return []
}
// 보이스챗 음성은 UDP라 게임 터널(TCP)로는 친구에게 닿지 않는다. 터널을 연결해 둔 사람은 서버를 켜기 전에
// 보이스챗 포트용 UDP 터널을 만들고, 모드 설정의 voice_host를 그 터널 주소로 맞춘다 (모드는 켤 때 설정을 읽어서 켜기 전에 해야 한다).
// 터널을 안 쓰게 되면 예전에 넣은 터널 주소(voice_host)를 지운다. 사용자가 직접 넣은 다른 주소는 건드리지 않는다
const VOICE_FILES = ['config/voicechat/voicechat-server.properties', 'plugins/voicechat/voicechat-server.properties']
const isTunnelHost = (v: string): boolean => /\.(ply\.gg|playit\.gg|joinmc\.link)(:\d+)?$/i.test(v) || /^relay\.cubepanel\.kr(:\d+)?$/i.test(v)

// 자체 중계로 열 포트들: 자바(TCP), 보이스챗(UDP), Geyser(UDP)
function relayLocals(folderPath: string, port: number): Partial<Record<RelayKind, number>> {
  const out: Partial<Record<RelayKind, number>> = { java: port }
  const voice = voicechatPort(folderPath, port)[0]
  if (voice) out.voice = voice
  if (crossplayOn(folderPath)) out.geyser = crossplayPort(folderPath)
  return out
}
const VOICE_HOST_RE = /^[ \t]*voice_host[ \t]*=([^\r\n]*)/m
function setVoiceHost(folderPath: string, host: string | null): void {
  for (const rel of VOICE_FILES) {
    const file = path.join(folderPath, rel)
    if (!fs.existsSync(file)) continue
    const raw = fs.readFileSync(file, 'utf8')
    // 예전 버전이 CRLF 파일에서 줄바꿈을 지워 voice_host가 주석 줄 끝에 붙은 것(…doing\rvoice_host=)을 다시 떼어 낸다 (주석으로 읽혀서 음성 주소가 안 먹었다)
    const text = raw.replace(/\r(?!\n)(?=[ \t]*voice_host[ \t]*=)/g, '\n')
    const cur = VOICE_HOST_RE.exec(text)?.[1].trim() ?? ''
    if (host == null && !isTunnelHost(cur)) return text !== raw ? fs.writeFileSync(file, text) : undefined
    if (cur === (host ?? '') && text === raw) return
    const line = `voice_host=${host ?? ''}`
    // [ \t]만 쓴다: \s는 줄바꿈까지 먹어서 CRLF 파일에서 앞 줄과 붙어 버렸다
    fs.writeFileSync(file, VOICE_HOST_RE.test(text) ? text.replace(VOICE_HOST_RE, line) : `${text.replace(/\s*$/, '')}\n${line}\n`)
    return
  }
  // 보이스챗 모드를 넣고 처음 켜는 서버: 설정 파일이 아직 없다. 주소만 적은 파일을 만들어 두면 모드가 나머지 기본값을 채운다
  if (host == null) return
  for (const dir of ['mods', 'plugins']) {
    const d = path.join(folderPath, dir)
    if (!fs.existsSync(d) || !fs.readdirSync(d).some((n) => /voicechat/i.test(n) && /\.jar$/i.test(n))) continue
    const file = path.join(folderPath, dir === 'mods' ? 'config' : 'plugins', 'voicechat', 'voicechat-server.properties')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `voice_host=${host}\n`)
    return
  }
}
// 음성 주소가 자체 중계면, 게임을 다른 길(공유기·playit)로 열어도 중계는 끄지 않는다 (모드가 켤 때 읽은 음성 주소가 그대로라서)
function closeRelayUnlessVoice(folderPath: string): void {
  for (const rel of VOICE_FILES) {
    try {
      const m = VOICE_HOST_RE.exec(fs.readFileSync(path.join(folderPath, rel), 'utf8'))
      if (m && /^relay\.cubepanel\.kr(:\d+)?$/i.test(m[1].trim())) return
    } catch {
      // 파일 없음
    }
  }
  closeRelay(folderPath)
}
function voiceHostIsRelay(folderPath: string): boolean {
  for (const rel of VOICE_FILES) {
    try {
      const m = VOICE_HOST_RE.exec(fs.readFileSync(path.join(folderPath, rel), 'utf8'))
      if (m) return /^relay\.cubepanel\.kr(:\d+)?$/i.test(m[1].trim())
    } catch {
      // 파일 없음
    }
  }
  return false
}
function voiceHostIsTunnel(folderPath: string): boolean {
  for (const rel of VOICE_FILES) {
    try {
      const m = VOICE_HOST_RE.exec(fs.readFileSync(path.join(folderPath, rel), 'utf8').replace(/\r(?!\n)(?=[ \t]*voice_host[ \t]*=)/g, '\n'))
      if (m) return isTunnelHost(m[1].trim())
    } catch {
      // 파일 없음
    }
  }
  return false
}
export async function prepareVoiceTunnel(folderPath: string): Promise<void> {
  try {
    // 지난번에 자체 중계로 열었던 서버: 보이스챗 포트도 중계로 미리 열고 음성 주소를 맞춘다 (자바·Geyser 포트도 같이 열려서 서버가 켜질 때 그대로 이어 쓴다)
    // Geyser도 같은 까닭으로 배드락 친구에게 알릴 주소(중계 주소)를 켜기 전에 정한다
    // playit으로 열 보이스챗 서버도 음성 포트만 중계로 연다 (playit UDP로는 음성이 안 붙는다)
    // 공유기가 지난번에 음성 포트를 거절한 서버도 음성 포트만 중계로 연다 (게임은 그대로 공유기로)
    const voiceOnly = !isBedrockFolder(folderPath) && relayEnabled() && !wasRelayUsed(folderPath) && ((tunnelLinked() && playitFits(folderPath, 0)) || wasVoiceRefused(folderPath))
    if (!isBedrockFolder(folderPath) && relayEnabled() && (wasRelayUsed(folderPath) || voiceOnly)) {
      const all = relayLocals(folderPath, serverPort(folderPath))
      const locals: Partial<Record<RelayKind, number>> = voiceOnly ? (all.voice ? { voice: all.voice } : {}) : all
      if (locals.voice || locals.geyser) {
        const r = await Promise.race([openRelay(folderPath, locals).catch(() => null), new Promise<null>((res) => setTimeout(() => res(null), 20_000))])
        if (locals.geyser) setGeyserAdvertise(folderPath, r?.ports.geyser ? `${r.host}:${r.ports.geyser}` : null)
        if (locals.voice) {
          setVoiceHost(folderPath, r?.ports.voice ? `${r.host}:${r.ports.voice}` : null)
          console.log(`[voice] relay ${locals.voice}: ${r?.ports.voice ?? 'failed'}`)
          return
        }
      }
    } else setGeyserAdvertise(folderPath, null) // 중계를 안 쓰면 예전에 넣은 중계 주소를 지운다
    const port = !isBedrockFolder(folderPath) && tunnelLinked() && wasTunnelUsed(folderPath) ? voicechatPort(folderPath, serverPort(folderPath))[0] : undefined
    if (!port) return setVoiceHost(folderPath, null)
    const address = await Promise.race([openTunnel(folderPath, port, 'voice'), new Promise<null>((r) => setTimeout(() => r(null), 20_000))])
    setVoiceHost(folderPath, address)
    console.log(`[voice] tunnel ${port}: ${address ?? 'timeout'}`)
  } catch (e) {
    console.log(`[voice] tunnel failed: ${(e as Error).message}`)
    setVoiceHost(folderPath, null)
  }
}

let emitEvent: (e: ServerEvent) => void = () => {}

// 기본 포트면 주소 뒤에 :25565를 붙이지 않는다 (배드락은 19132)
const withPort = (host: string, port: number, bedrock = false): string => (port === (bedrock ? 19132 : 25565) ? host : `${host}:${port}`)
// 이름 주소: 자바는 포트가 담긴 SRV 기록이 있어서 주소만 써도 접속된다. 배드락만 SRV를 못 읽어서 포트를 붙인다
const domainAddress = (host: string, port: number, bedrock = false): string => (bedrock ? withPort(host, port, true) : host)

function set(folderPath: string, invite: InviteStatus): void {
  // 같은 포트의 다른 서버 때문에 이번에만 다른 포트로 켰으면, 주소 옆에 알리려고 원래 포트를 같이 담는다
  if (invite.state === 'open') {
    const { movedFrom: _m, ...rest } = invite
    void _m
    const original = originalPort(folderPath)
    invite = original != null && original !== invite.port ? { ...rest, movedFrom: original } : rest
  }
  status.set(folderPath, invite)
  emitEvent({ type: 'invite', folderPath, invite })
}

export const getInvite = (folderPath: string): InviteStatus => status.get(folderPath) ?? { state: 'off' }

// 열 때마다 번호를 올려서, 서버를 껐다 켜거나 다시 열면 앞서 시작한 바깥 확인이 결과를 덮어쓰지 않게 한다
const openSeq = new Map<string, number>()

async function open(folderPath: string, name: string): Promise<void> {
  const seq = (openSeq.get(folderPath) ?? 0) + 1
  openSeq.set(folderPath, seq)
  const port = serverPort(folderPath)
  const bedrock = isBedrockFolder(folderPath) // 배드락은 UDP로 접속한다
  const proto = 'TCP' // 배드락도 server-port는 TCP (접속자용 UDP 포트는 따로 연다)
  const udp = udpPortsOf(folderPath, port)
  const lan = localIPv4().map((ip) => withPort(ip, port, bedrock))
  set(folderPath, { state: 'opening', lan })
  // 시험용: MCSM_FAKE_INVITE=double-nat 처럼 주고 켜면 그 원인으로 실패한 척한다 (빨간 표시 확인용)
  const fake = process.env.MCSM_FAKE_INVITE
  const result: Awaited<ReturnType<typeof openPort>> =
    fake === 'double-nat' || fake === 'no-upnp' || fake === 'error'
      ? { ok: false, reason: fake, message: `Test failure (${fake})` }
      : await openPort(port, `MC CubePanel - ${name}`, proto)
  if (status.get(folderPath)?.state !== 'opening') {
    if (result.ok) closePort(port, proto).catch(() => {}) // 여는 사이에 서버가 꺼졌다
    return
  }
  if (!result.ok) {
    // 자동으로 못 열었어도 공유기에서 직접 포트를 열어 둔 사람이면 밖에서 접속된다. 확인되면 그 IP로 연다 (공유기가 두 겹이면 소용없다)
    // 확인은 서버가 켜질 때까지 기다려야 해서, 터널을 연결해 둔 사람은 기다리지 않고 바로 터널로 연다
    // 자체 중계를 켜 둔 사람은 직접 연 포트 확인(서버가 다 켜질 때까지 기다린다)을 기다리지 않고 바로 중계로 연다. 나중에 직접 연 포트가 확인되면 그쪽으로 갈아탄다
    // 단, playit을 연결해 둔 자바 서버(Geyser 없음)는 playit 먼저 (중계 서버 트래픽 비용을 아낀다). 안 되면 아래 중계로
    // playit은 한 번만 시도한다 (승인 직후 실패했으면 또 하지 않고, 아래 중계가 안 돼도 다시 하지 않는다)
    let triedPlayit = false
    let triedManual = false
    const manualPossible = result.reason !== 'double-nat' // 공유기가 두 겹이면 직접 연 포트도 소용없다
    // 지난번에 직접 열어 둔 포트로 접속된 서버는 playit 승인·중계보다 그 포트부터 확인한다 (서버가 다 켜질 때까지 기다린다)
    if (manualPossible && wasManualUsed(folderPath)) {
      triedManual = true
      appLog(folderPath, '[앱] 공유기에서 직접 열어 둔 포트로 접속되는지 확인하고 있어요.')
      const ip = await manualAddress(folderPath, port, bedrock)
      if (openSeq.get(folderPath) !== seq || status.get(folderPath)?.state !== 'opening') return
      if (ip) return openManual(folderPath, ip, port, lan, bedrock)
      if (getState(folderPath) === 'running') markManualUsed(folderPath, false) // 서버가 켜졌는데도 안 됐으면 포트포워딩을 지운 것
    }
    if (!bedrock) {
      const asked = await askPlayitFirst(folderPath, port, lan, seq, result.message, manualPossible && !triedManual)
      if (asked === 'open') return
      triedPlayit = asked === 'failed'
    }
    if (openSeq.get(folderPath) !== seq) return
    if (!triedPlayit && playitFirst(folderPath, port)) {
      track('net-playit-first')
      triedPlayit = true
      if (await openViaTunnel(folderPath, port, lan, result.message, true)) return
      if (openSeq.get(folderPath) !== seq) return
      set(folderPath, { state: 'opening', lan })
    }
    if (relayEnabled() && !bedrock && (await openViaRelay(folderPath, port, lan, seq, result.reason !== 'double-nat'))) return
    if (status.get(folderPath)?.state !== 'opening') return
    const useTunnelNow = tunnelLinked() && !bedrock && !triedPlayit // 배드락(새 방식)은 터널로 열 수 없다. 위에서 이미 해 봤으면 또 안 한다
    const manualIp = !manualPossible || useTunnelNow || triedManual ? null : await manualAddress(folderPath, port, bedrock)
    if (status.get(folderPath)?.state !== 'opening') return
    if (manualIp) return openManual(folderPath, manualIp, port, lan, bedrock)
    // 공유기로 못 열면, playit을 연결해 둔 사람은 터널로 연다
    if (useTunnelNow) return void (await openViaTunnel(folderPath, port, lan, result.message))
    track(`net-fail-${String(result.reason ?? 'unknown').replace(/[^a-z-]/g, '') || 'unknown'}`) // 공유기로 못 열고 터널도 못 쓴 이유 (double-nat 등)
    return set(folderPath, { state: 'failed', message: result.message, lan, port })
  }
  openedPorts.set(folderPath, port)
  openedUdp.set(folderPath, udp)
  const geyserTcp = !bedrock && crossplayOn(folderPath) ? crossplayPort(folderPath) : null
  if (geyserTcp != null) openPort(geyserTcp, `MC CubePanel - ${name}`, 'TCP').catch(() => {})
  const udpFailed: number[] = []
  const voice = bedrock ? undefined : voicechatPort(folderPath, port)[0]
  const voiceOnRelay = voiceHostIsRelay(folderPath) // 이번 판은 음성을 이미 중계로 열었다 (거절돼도 알릴 필요 없다)
  await Promise.all(
    udp.map((p) =>
      openPort(p, `MC CubePanel - ${name}`, 'UDP')
        .then((r) => {
          console.log(`[port] UDP ${p} open: ${r.ok ? 'ok' : 'failed - ' + r.message}`)
          if (p === voice && voice !== port) markVoiceRefused(folderPath, !r.ok)
          if (!r.ok && !(p === voice && voiceOnRelay)) udpFailed.push(p)
        })
        .catch(() => {
          if (p === voice && voice !== port) markVoiceRefused(folderPath, true)
          if (!(p === voice && voiceOnRelay)) udpFailed.push(p)
        })
    )
  )
  // 포트는 1시간짜리라, 서버가 켜져 있는 동안 20분마다 다시 요청해 늘린다
  clearInterval(renewTimers.get(folderPath))
  renewTimers.set(
    folderPath,
    setInterval(() => {
      openPort(port, `MC CubePanel - ${name}`, proto).catch(() => {})
      for (const p of udp) openPort(p, `MC CubePanel - ${name}`, 'UDP').catch(() => {})
      if (geyserTcp != null) openPort(geyserTcp, `MC CubePanel - ${name}`, 'TCP').catch(() => {})
    }, RENEW_MS)
  )
  if (!result.externalIp) {
    const message = '포트는 열었지만 외부 주소를 알아내지 못했어요.'
    if (!((relayEnabled() || tunnelLinked()) && !bedrock)) track('net-fail-noip')
    // 주소를 모르면 열어 둔 포트는 쓸 수 없으니 닫고, 자체 중계나 터널이 있으면 그쪽으로 연다
    if ((relayEnabled() || tunnelLinked()) && !bedrock) {
      clearInterval(renewTimers.get(folderPath))
      renewTimers.delete(folderPath)
      openedPorts.delete(folderPath)
      closePort(port, proto).catch(() => {})
      for (const p of openedUdp.get(folderPath) ?? []) closePort(p, 'UDP').catch(() => {})
      openedUdp.delete(folderPath)
      return fallback(folderPath, port, lan, message, seq)
    }
    return set(folderPath, { state: 'failed', message, lan, port })
  }
  markTunnelUsed(folderPath, false)
  markRelayUsed(folderPath, false)
  closeRelayUnlessVoice(folderPath) // 지난번에 미리 열어 둔 중계는 이번엔 필요 없다 (공유기가 열어 줬다). 음성만은 켤 때 정한 대로 중계로 둔다
  void dropRelayAdvertise(folderPath)
  // 공유기가 포트를 열어 줬다고 해도 윈도우 방화벽이나 통신사가 막으면 밖에서 못 들어온다. 서버가 다 켜지면 바깥에서 한 번 확인한다 (그동안 "확인 중" 표시)
  track('net-upnp') // 공유기가 자동으로 포트를 열어 줬다 (밖에서 정말 되는지는 아래 확인에서 net-reach / net-blocked)
  set(folderPath, { state: 'open', address: withPort(result.externalIp, port, bedrock), lan, port, ...(udpFailed.length && { udpFailed }), checking: true })
  // 이름 주소를 만들어 뒀으면 지금 IP로 갱신하고, 끝나면 접속 주소를 이름 주소로 보여 준다 (실패해도 IP 주소가 그대로 쓰인다)
  void refreshDomain(folderPath).then((host) => setInviteDomain(folderPath, host ? domainAddress(host, port, bedrock) : undefined))
  void verifyOpened(folderPath, result.externalIp, port, bedrock, seq)
}

// UPnP로 연 포트가 정말 밖에서 접속되는지, 서버가 다 켜진 뒤 바깥 서비스로 한 번 확인한다.
// 막혀 있으면 "확인" 버튼을 눌렀을 때처럼 터널로 넘기거나(터널 연결된 자바) 빨간 표시로 바꾼다. 확인 서비스에 못 닿으면 초록 그대로 둔다
const VERIFY_WAIT_MS = 10 * 60 * 1000 // 모드 서버는 다 켜지는 데 오래 걸린다
async function verifyOpened(folderPath: string, ip: string, port: number, bedrock: boolean, seq: number): Promise<void> {
  const still = (): boolean => openSeq.get(folderPath) === seq && getInvite(folderPath).state === 'open'
  const done = (): void => {
    const cur = getInvite(folderPath)
    if (!still() || cur.state !== 'open' || !cur.checking) return
    const { checking: _c, ...rest } = cur
    void _c
    set(folderPath, rest)
  }
  const deadline = Date.now() + VERIFY_WAIT_MS
  while (getState(folderPath) !== 'running') {
    if (!still() || getState(folderPath) === 'stopped') return
    if (Date.now() > deadline) return done() // 너무 오래 걸리면 확인하지 않고 둔다 (버튼으로 직접 확인할 수 있다)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  // 시험용: MCSM_FAKE_INVITE=blocked 이면 포트는 열렸지만 밖에서 막힌 척한다
  const probe = (): Promise<boolean> =>
    process.env.MCSM_FAKE_INVITE === 'blocked' ? Promise.resolve(false) : bedrock ? tcpOpenFromOutside(ip, port) : mcstatusOnline(withPort(ip, port, false), false)
  let reachable: boolean
  try {
    reachable = await probe()
    // 다 켜진 직전이라 바깥 확인이 한 번 빗나갈 수 있어서, 안 되면 잠깐 뒤에 한 번 더 본다
    if (!reachable && still()) {
      await new Promise((resolve) => setTimeout(resolve, 10_000))
      if (!still()) return
      reachable = await probe()
    }
  } catch (e) {
    console.log(`[invite] outside check unavailable: ${(e as Error)?.message ?? e}`)
    return done() // 확인 서비스에 못 닿았다: 열렸다고 본다
  }
  if (!still()) return
  console.log(`[invite] outside check ${ip}:${port}: ${reachable ? 'reachable' : 'blocked'}`)
  track(reachable ? 'net-reach' : 'net-blocked') // 공유기는 열렸는데 밖에서 실제로 되는지
  if (reachable) trackOnce('reach')
  if (reachable) {
    appLog(folderPath, '[앱] 밖에서도 접속되는 것을 확인했어요.')
    return done()
  }
  const cur = getInvite(folderPath)
  if (cur.state === 'open') markUnreachable(folderPath, cur, bedrock)
}

// 밖에서 접속되지 않을 때의 안내. 어느 포트가 막혔는지 같이 알려 준다 (서버를 여러 개 쓰면 25565만 열어 두고 다른 포트는 안 연 경우가 많다)
function unreachableMessage(folderPath: string, tunnel: boolean, bedrock: boolean): string {
  const p = serverPort(folderPath)
  return tunnel
    ? '밖에서 접속되지 않아요. 터널 연결이 끊겼을 수 있어요. 서버를 껐다 켜 보세요.'
    : bedrock
      ? `밖에서 ${p}번 포트로 접속되지 않아요. 공유기에서 TCP와 UDP ${p}번 포트를 둘 다 이 컴퓨터로 열어야 해요. 윈도우 방화벽이 배드락 서버를 막고 있거나, 공유기가 두 개(공유기 뒤에 또 공유기)이거나, 통신사가 포트를 막았을 수도 있어요.`
      : `밖에서 ${p}번 포트로 접속되지 않아요. 공유기에서 TCP ${p}번 포트가 이 컴퓨터로 열려 있는지 확인해 주세요.${p !== 25565 ? ' 다른 서버용으로 연 25565번 포트는 이 서버에 쓰이지 않아요.' : ''} 윈도우 방화벽이 Java를 막고 있거나, 공유기가 두 개(공유기 뒤에 또 공유기)이거나, 통신사가 포트를 막았을 수도 있어요.`
}

// 공유기 포트는 열렸는데 실제로는 막힌 경우: 빨간 표시로 바꿔서 터널로 열 수 있게 한다 (터널을 연결해 둔 사람은 바로 터널로)
function markUnreachable(folderPath: string, invite: Extract<InviteStatus, { state: 'open' }>, bedrock: boolean): string {
  const message = unreachableMessage(folderPath, !!invite.tunnel, bedrock)
  if (!invite.tunnel) {
    const port = serverPort(folderPath)
    if ((relayEnabled() || tunnelLinked()) && !bedrock) void fallback(folderPath, port, invite.lan, message, openSeq.get(folderPath) ?? 0)
    else set(folderPath, { state: 'failed', message, lan: invite.lan, port })
  }
  return message
}

// 직접 연 포트 확인: 내 공인 IP를 알아내고, 서버가 켜지면 바깥 인터넷에서 그 주소로 접속되는지 본다. 접속되면 IP, 아니면 null
const MANUAL_WAIT_MS = 3 * 60 * 1000
// 공유기에서 직접 열어 둔 포트로 밖에서 접속되는 게 확인됐을 때: 그 IP로 열고, 다음에 켤 때 playit 승인을 권하지 않게 기억한다
function openManual(folderPath: string, ip: string, port: number, lan: string[], bedrock: boolean): void {
  track('net-manual') // 공유기에서 직접 열어 둔 포트로 밖에서 접속됨
  trackOnce('reach')
  markManualUsed(folderPath, true)
  markTunnelUsed(folderPath, false)
  markRelayUsed(folderPath, false)
  closeRelayUnlessVoice(folderPath)
  set(folderPath, { state: 'open', address: withPort(ip, port, bedrock), lan, port })
  void refreshDomain(folderPath).then((host) => setInviteDomain(folderPath, host ? domainAddress(host, port, bedrock) : undefined))
}

async function manualAddress(folderPath: string, port: number, bedrock: boolean, waiting: () => boolean = () => status.get(folderPath)?.state === 'opening'): Promise<string | null> {
  const ip = await publicIpFromWeb()
  if (!ip || isPrivate(ip)) return null
  const deadline = Date.now() + MANUAL_WAIT_MS
  while (getState(folderPath) !== 'running') {
    if (!waiting() || Date.now() > deadline) return null
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  const open = bedrock ? await tcpOpenFromOutside(ip, port).catch(() => false) : await mcstatusOnline(withPort(ip, port, false), false).catch(() => false)
  return open ? ip : null
}

// 배드락(NetherNet)은 TCP 포트로 먼저 인사하므로, 바깥 인터넷(check-host.net)에서 그 TCP 포트에 연결되는지 본다. UDP는 이렇게 확인할 수 없다
// (mcstatus.io는 예전 방식 신호로만 찾아서 새 방식 서버를 못 찾는다)
async function tcpOpenFromOutside(host: string, port: number): Promise<boolean> {
  const head = { Accept: 'application/json' }
  const start = (await (await fetch(`https://check-host.net/check-tcp?host=${encodeURIComponent(`${host}:${port}`)}&max_nodes=3`, { headers: head, signal: AbortSignal.timeout(10000) })).json()) as { request_id?: string }
  if (!start.request_id) throw new Error()
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const res = (await (await fetch(`https://check-host.net/check-result/${start.request_id}`, { headers: head, signal: AbortSignal.timeout(10000) })).json()) as Record<string, { time?: number }[] | null>
    const done = Object.values(res)
    if (done.some((r) => r?.some((x) => typeof x?.time === 'number'))) return true // 한 곳이라도 연결되면 열린 것
    if (done.length && done.every((r) => r !== null)) return false // 모두 답했는데 연결된 곳이 없다
  }
  return false
}

// 바깥 인터넷(mcstatus.io)에서 이 주소의 서버에 접속되는지 묻는다
// 이 컴퓨터에서 바로 마인크래프트 상태 묻기 (터널·중계 주소 확인용: 바깥 playit·중계 서버를 거쳐 돌아오므로 바깥 접속과 같은 길이다)
// 바깥 확인 서비스(mcstatus)는 결과를 1분쯤 저장해 둬서, 막 생긴 playit 주소는 한동안 '꺼짐'으로 나온다
async function directJavaPing(target: string): Promise<boolean> {
  const net = await import('net')
  const dns = await import('dns')
  let host = target
  let port = 25565
  const m = /^(.*):(\d+)$/.exec(target)
  if (m) {
    host = m[1]
    port = Number(m[2])
  } else {
    const srv = await dns.promises.resolveSrv(`_minecraft._tcp.${host}`).catch(() => [])
    if (srv[0]) {
      host = srv[0].name
      port = srv[0].port
    }
  }
  const varint = (n: number): Buffer => {
    const out: number[] = []
    do {
      let b = n & 127
      n >>>= 7
      if (n) b |= 128
      out.push(b)
    } while (n)
    return Buffer.from(out)
  }
  const packet = (...parts: Buffer[]): Buffer => {
    const body = Buffer.concat(parts)
    return Buffer.concat([varint(body.length), body])
  }
  const hs = packet(varint(0), varint(769), varint(Buffer.byteLength(host)), Buffer.from(host), Buffer.from([port >> 8, port & 255]), varint(1))
  return new Promise<boolean>((resolve) => {
    const sock = net.connect(port, host, () => sock.write(Buffer.concat([hs, packet(varint(0))])))
    const finish = (ok: boolean): void => {
      sock.destroy()
      resolve(ok)
    }
    sock.setTimeout(8000, () => finish(false))
    // 상태 JSON이 오면 서버까지 닿은 것. 단 playit은 서버가 없는 주소에도 'Offline' 가짜 답을 주므로 그건 안 친다
    let got = Buffer.alloc(0)
    sock.on('data', (d: Buffer) => {
      got = Buffer.concat([got, d])
      const text = got.toString('utf8')
      const at = text.indexOf('{')
      if (at < 0) return
      try {
        const j = JSON.parse(text.slice(at)) as { version?: { name?: string } }
        finish(j.version?.name !== 'Offline')
      } catch {
        // 아직 다 안 왔다
      }
    })
    sock.on('error', () => finish(false))
  })
}

async function mcstatusOnline(target: string, bedrock: boolean): Promise<boolean> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 20000)
  try {
    const res = await fetch(`https://api.mcstatus.io/v2/status/${bedrock ? 'bedrock' : 'java'}/${encodeURIComponent(target).replace('%3A', ':')}?timeout=8`, {
      headers: HEADERS,
      signal: ctrl.signal
    })
    if (!res.ok) throw new Error()
    return !!((await res.json()) as { online?: boolean }).online
  } finally {
    clearTimeout(timer)
  }
}

// 접속 주소를 이름 주소로 바꿔 보여 준다 (열린 상태일 때만. host가 없으면 IP 주소로 되돌린다)
export function setInviteDomain(folderPath: string, host: string | undefined): void {
  const cur = status.get(folderPath)
  if (cur?.state !== 'open') return
  const { domain: _old, ...rest } = cur
  void _old
  const problem = host ? undefined : domainProblem(folderPath) // 이름 주소가 있는데 못 갱신했으면 이유를 같이 보여 준다
  set(folderPath, host ? { ...rest, domain: host } : problem ? { ...rest, domainError: problem } : rest)
  if (host) {
    startDomainBeat(folderPath)
    const r = domainRetries.get(folderPath)
    if (r) clearTimeout(r.timer)
    domainRetries.delete(folderPath)
  } else if (problem) retryDomainLater(folderPath)
}

// 이름 주소를 못 이었으면(주로 DNS 칸이 꽉 참: 꺼진 서버의 기록이 치워지면 자리가 난다) 켜져 있는 동안 몇 분마다 다시 해 본다
const DOMAIN_RETRY_MS = 3 * 60 * 1000
const DOMAIN_RETRY_MAX = 20 // 1시간
const domainRetries = new Map<string, { timer: ReturnType<typeof setTimeout>; n: number }>()
function retryDomainLater(folderPath: string): void {
  const prev = domainRetries.get(folderPath)
  if (prev) clearTimeout(prev.timer)
  const n = (prev?.n ?? 0) + 1
  if (n > DOMAIN_RETRY_MAX) return void domainRetries.delete(folderPath)
  const timer = setTimeout(() => {
    if (status.get(folderPath)?.state !== 'open') return void domainRetries.delete(folderPath)
    applyDomain(folderPath)
  }, DOMAIN_RETRY_MS)
  timer.unref()
  domainRetries.set(folderPath, { timer, n })
}

// 이름 주소를 정하거나 바꾼 직후: 열려 있는 서버의 접속 주소를 바로 이름 주소로 바꿔 보여 준다 (없앴으면 IP 주소로 되돌린다)
// 중계로 연 Geyser 서버인지 (이름 주소에 배드락용 기록도 같이 둬야 한다)
const relayGeyserOf = (cur: InviteStatus): boolean => !!(cur as { relay?: boolean }).relay && !!(cur as { bedrockJoin?: unknown }).bedrockJoin

export function applyDomain(folderPath: string): void {
  const cur = status.get(folderPath)
  if (cur?.state !== 'open') return
  const bedrock = isBedrockFolder(folderPath)
  void refreshDomain(folderPath, cur.tunnel ? cur.address : undefined, { geyser: relayGeyserOf(cur) }).then((host) =>
    // 터널·중계 주소는 이름만 보여 준다 (포트는 SRV가 알려 준다). openViaRelay와 같게
    setInviteDomain(folderPath, host ? (cur.tunnel ? host : domainAddress(host, cur.port, bedrock)) : undefined)
  )
}

// 켜져 있는 동안 주기적으로 "아직 켜져 있다"고 알린다. 그래야 소식이 끊긴 기록과 구별되고, 지워졌더라도 다시 만들어진다
const DOMAIN_BEAT_MS = 20 * 60 * 1000
const domainBeats = new Map<string, ReturnType<typeof setInterval>>()
function startDomainBeat(folderPath: string): void {
  if (domainBeats.has(folderPath)) return
  const timer = setInterval(() => {
    const cur = status.get(folderPath)
    if (cur?.state !== 'open') return
    void refreshDomain(folderPath, cur.tunnel ? cur.address : undefined, { geyser: relayGeyserOf(cur) }) // Geyser 표시를 빼면 배드락용 기록이 지워진다
  }, DOMAIN_BEAT_MS)
  timer.unref()
  domainBeats.set(folderPath, timer)
}

// 공유기로 못 연 원인. 터널을 다시 시도할 때 터널 에러가 겹겹이 붙지 않게 따로 둔다
const upnpCause = new Map<string, string>()

// soft: 실패해도 '실패' 표시를 하지 않고 false만 돌려준다 (다음 방법으로 넘어갈 때). 열렸거나 그사이 서버가 꺼졌으면 true
async function openViaTunnel(folderPath: string, port: number, lan: string[], upnpMessage: string, soft = false): Promise<boolean> {
  upnpCause.set(folderPath, upnpMessage)
  set(folderPath, { state: 'opening', lan })
  try {
    const address = await openTunnel(folderPath, port, isBedrockFolder(folderPath) ? 'bedrock' : 'java')
    if (status.get(folderPath)?.state !== 'opening') {
      closeTunnel(folderPath) // 그사이 서버가 꺼졌다
      return true
    }
    set(folderPath, { state: 'open', address, lan, port, tunnel: true })
    track('net-tunnel')
    trackOnce('reach')
    markTunnelUsed(folderPath, true)
    markRelayUsed(folderPath, false) // 다음에 켤 때 보이스챗을 중계로 미리 열지 않게
    // 이번에 처음 터널로 열었으면 보이스챗 음성은 아직 터널을 안 탄다 (모드가 켤 때 설정을 읽는다)
    if (!isBedrockFolder(folderPath) && voicechatPort(folderPath, port).length && !voiceHostIsTunnel(folderPath))
      appLog(folderPath, '[앱] 보이스챗은 서버를 한 번 껐다 켜면 터널로 이어져요.')
    // 이름 주소가 있으면 터널로 이어 주고, 끝나면 접속 주소를 이름 주소로 보여 준다
    void refreshDomain(folderPath, address).then((host) => setInviteDomain(folderPath, host ?? undefined))
    if (!isBedrockFolder(folderPath)) void verifyTunnel(folderPath, address, port, lan, openSeq.get(folderPath) ?? 0)
    return true
  } catch (e) {
    closeTunnel(folderPath)
    track('net-tunnel-fail')
    if (soft) {
      console.log(`[tunnel] failed, trying relay: ${(e as Error).message}`)
      if (/연결된 컴퓨터가 너무 많아요/.test((e as Error).message)) appLog(folderPath, '[앱] playit 계정에 연결된 컴퓨터가 너무 많아서 CubePanel 중계로 열었어요. playit.gg에서 안 쓰는 에이전트를 지우면 다음부터 playit으로 열어요.')
      if (/터널\(포트\)이 너무 많아요/.test((e as Error).message)) appLog(folderPath, '[앱] playit 계정에 터널이 너무 많아서 CubePanel 중계로 열었어요. playit.gg에서 안 쓰는 터널을 지우면 다음부터 playit으로 열어요.')
      return false
    }
    set(folderPath, { state: 'failed', message: `${upnpMessage} (터널: ${(e as Error).message})`, lan, port })
    return false
  }
}

// playit으로 연 뒤, 서버가 다 켜지면 밖에서 정말 접속되는지 확인한다 (주소를 받았어도 백신이 playit 프로그램을 막는 등으로 못 들어올 수 있다).
// 안 되면 자체 중계로 넘긴다. 확인 서비스에 못 닿으면 그대로 둔다
async function verifyTunnel(folderPath: string, address: string, port: number, lan: string[], seq: number): Promise<void> {
  const still = (): boolean => {
    const cur = getInvite(folderPath) as { state: string; tunnel?: boolean; relay?: boolean; address?: string }
    return openSeq.get(folderPath) === seq && cur.state === 'open' && !!cur.tunnel && !cur.relay && cur.address === address
  }
  const deadline = Date.now() + VERIFY_WAIT_MS
  while (getState(folderPath) !== 'running') {
    if (!still() || getState(folderPath) === 'stopped' || Date.now() > deadline) return
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  // 이 컴퓨터에서 playit 주소로 직접 물어본다 (playit 서버를 거쳐 돌아오는 길). 새 터널은 퍼지는 데 조금 걸려서 몇 번 다시 본다
  let reachable = false
  for (let i = 0; i < 4 && !reachable; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 15_000))
    if (!still()) return
    reachable = await directJavaPing(address).catch(() => false)
  }
  // 이 컴퓨터에서 주소를 못 찾는 경우(DNS가 SRV를 못 줌 등)도 있어서, 바깥 확인 서비스에도 한 번 묻는다. 서비스에 못 닿으면 그대로 둔다
  if (!reachable && still()) {
    try {
      reachable = await mcstatusOnline(address, false)
    } catch {
      return
    }
  }
  if (!still()) return
  console.log(`[invite] tunnel outside check ${address}: ${reachable ? 'reachable' : 'blocked'}`)
  track(reachable ? 'net-tunnel-reach' : 'net-tunnel-blocked')
  if (reachable) return
  closeTunnel(folderPath)
  markTunnelUsed(folderPath, false)
  appLog(folderPath, '[앱] playit 터널 주소로 밖에서 접속되지 않아서 CubePanel 중계로 바꿔요. 접속 주소가 바뀌어요.')
  set(folderPath, { state: 'opening', lan })
  if (relayEnabled() && (await openViaRelay(folderPath, port, lan, seq, false))) return
  if (status.get(folderPath)?.state === 'opening') set(folderPath, { state: 'failed', message: 'playit 터널로 열었는데 밖에서 접속되지 않아요.', lan, port })
}

// 자체 중계로 연다. 열렸으면 true (서버가 그사이 꺼졌어도 true: 더 할 일이 없다), 못 열었으면 false
async function advertiseWhenReady(folderPath: string, address: string, seq: number): Promise<void> {
  for (let i = 0; i < 150 && getState(folderPath) === 'starting'; i++) await new Promise((r) => setTimeout(r, 2000))
  if (getState(folderPath) !== 'running' || geyserAdvertised(folderPath, address)) return
  if (openSeq.get(folderPath) !== seq || !(getInvite(folderPath) as { relay?: boolean }).relay) return // 기다리는 사이 중계를 닫고 공유기로 갈아탔다
  setGeyserAdvertise(folderPath, address)
  if (geyserAdvertised(folderPath, address)) sendQuiet(folderPath, 'geyser reload')
}

// 중계를 닫고 공유기로 열게 됐을 때: Geyser가 아직 중계 주소를 알리고 있으면 빼고 다시 읽힌다 (안 그러면 배드락 친구가 닫힌 중계로 보내져서 못 들어온다)
async function dropRelayAdvertise(folderPath: string): Promise<void> {
  const f = path.join(folderPath, 'plugins', 'Geyser-Spigot', 'config.yml')
  const ours = (): boolean => {
    try {
      return /advertise-addresses:[^\r\n]*relay\.cubepanel\.kr/.test(fs.readFileSync(f, 'utf8'))
    } catch {
      return false
    }
  }
  if (!ours()) return
  for (let i = 0; i < 150 && getState(folderPath) === 'starting'; i++) await new Promise((r) => setTimeout(r, 2000))
  if (!ours()) return
  setGeyserAdvertise(folderPath, null)
  if (getState(folderPath) === 'running') sendQuiet(folderPath, 'geyser reload')
}

// Geyser 설정에 이 중계 주소가 이미 들어가 있는지 (켜기 전에 넣었으면 이번에 바로 배드락 친구가 들어올 수 있다)
function geyserAdvertised(folderPath: string, address: string): boolean {
  try {
    return fs.readFileSync(path.join(folderPath, 'plugins', 'Geyser-Spigot', 'config.yml'), 'utf8').includes(`'${address}'`) // 따옴표까지 봐서 :3702와 :37024를 헷갈리지 않는다
  } catch {
    return false
  }
}

async function openViaRelay(folderPath: string, port: number, lan: string[], seq: number, upgrade = true): Promise<boolean> {
  try {
    const { host, ports } = await openRelay(folderPath, relayLocals(folderPath, port))
    if (openSeq.get(folderPath) !== seq || status.get(folderPath)?.state !== 'opening') {
      closeRelay(folderPath) // 그사이 서버가 꺼졌거나 다시 열렸다
      return true
    }
    const address = `${host}:${ports.java}`
    const bedrockJoin = ports.geyser ? { host, port: ports.geyser } : undefined
    set(folderPath, { state: 'open', address, lan, port, tunnel: true, relay: true, checking: true, ...(bedrockJoin && { bedrockJoin }) })
    track('net-relay')
    track(`net-relay-via-${lastRelayWay()}`) // 새 중계(tunnel)로 열었는지, frp로 넘어갔는지
    markRelayUsed(folderPath, true)
    markTunnelUsed(folderPath, false)
    if (voicechatPort(folderPath, port).length && !voiceHostIsTunnel(folderPath)) appLog(folderPath, '[앱] 보이스챗은 서버를 한 번 껐다 켜면 중계로 이어져요.')
    // 켜기 전에 중계 주소를 못 넣었으면(이 서버에서 중계를 처음 쓸 때) 서버가 다 켜진 뒤에 넣고 Geyser만 다시 읽힌다 (서버는 끄지 않는다)
    // 다 켜지기 전에는 Geyser가 설정 파일을 새로 써서 넣은 값이 지워지고, 명령도 오류가 난다
    if (ports.geyser) void advertiseWhenReady(folderPath, `${host}:${ports.geyser}`, seq)
    void refreshDomain(folderPath, address, { geyser: !!ports.geyser }).then((h) => setInviteDomain(folderPath, h ?? undefined))
    void verifyRelay(folderPath, address, port, lan, seq)
    if (upgrade) void upgradeFromRelay(folderPath, port, lan, seq)
    return true
  } catch (e) {
    closeRelay(folderPath)
    const code = e instanceof RelayError ? e.code : 'error'
    track(`net-relay-fail-${code}`)
    console.log(`[relay] failed: ${(e as Error).message}`)
    return false
  }
}

// playit을 먼저 쓰는 서버: Windows의 자바 서버 중 Geyser(배드락 같이)가 없는 것. 맥·배드락·Geyser 서버는 늘 자체 중계 먼저 (playit은 맥에서 안 돈다)
// 보이스챗 서버는 게임만 playit, 음성(UDP)은 자체 중계 (prepareVoiceTunnel). 2026-12-22 시험: playit UDP 터널로 voice_host를 맞추면 서버 PC에서 음성이 안 붙었다
function playitFits(folderPath: string, _port: number): boolean {
  return process.platform === 'win32' && !isBedrockFolder(folderPath) && !crossplayOn(folderPath)
}
const playitFirst = (folderPath: string, port: number): boolean => tunnelLinked() && playitFits(folderPath, port)

// 공유기로 못 연 사람 중 playit을 아직 연결 안 한 사람에게, 주소를 주기 전에 먼저 브라우저로 playit 승인을 권한다 (중계 서버 트래픽 비용을 아끼려고).
// 화면에는 "playit 승인 기다리는 중"이 뜬다. 승인하면 playit 터널, 3분이 지나면 CubePanel 중계로 연다. 7일에 한 번만 권한다
const OFFER_WAIT_MS = 3 * 60 * 1000
// 'skip': 권하지 않았거나 승인 안 함 · 'open': 열렸거나 그사이 서버가 꺼짐 · 'failed': 승인했는데 playit으로 못 엶
// manual이면 승인을 기다리는 동안 직접 열어 둔 포트도 같이 확인해서, 접속되면 승인을 기다리지 않고 그 포트로 연다
async function askPlayitFirst(folderPath: string, port: number, lan: string[], seq: number, cause: string, manual: boolean): Promise<'skip' | 'open' | 'failed'> {
  if (!playitOfferDue() || !playitFits(folderPath, port)) return 'skip'
  markPlayitOffered()
  track('net-playit-offer')
  set(folderPath, { state: 'opening', lan, playitWait: true })
  appLog(folderPath, '[앱] 공유기로 서버를 열지 못했어요. 브라우저에 뜬 playit 승인을 해 주면 playit 터널로 열어요. 3분 안에 승인하지 않으면 CubePanel 중계로 열어요.')
  const stop = new AbortController()
  const linked = linkTunnel(OFFER_WAIT_MS, stop.signal).then(
    () => 'ok' as const,
    () => 'no' as const
  )
  const waiting = (): boolean => !stop.signal.aborted && openSeq.get(folderPath) === seq && status.get(folderPath)?.state === 'opening'
  const direct = manual ? manualAddress(folderPath, port, false, waiting).catch(() => null) : Promise.resolve(null)
  const viaManual = direct.then(async (ip): Promise<'ok' | 'no' | { ip: string }> => (ip ? { ip } : await linked))
  const r = await Promise.race([linked, viaManual])
  stop.abort() // 승인 기다리기와 직접 연 포트 확인 중 남은 쪽을 그만둔다
  if (openSeq.get(folderPath) !== seq || status.get(folderPath)?.state !== 'opening') return 'open' // 그사이 서버가 꺼졌다
  if (typeof r === 'object') {
    track('net-playit-offer-manual')
    appLog(folderPath, '[앱] 공유기에서 직접 열어 둔 포트로 접속돼서 playit 없이 열었어요. 브라우저의 playit 창은 닫아도 돼요.')
    openManual(folderPath, r.ip, port, lan, false)
    return 'open'
  }
  track(r === 'ok' ? 'net-playit-offer-yes' : 'net-playit-offer-no')
  set(folderPath, { state: 'opening', lan })
  if (r !== 'ok') return 'skip'
  return (await openViaTunnel(folderPath, port, lan, cause, true)) ? 'open' : 'failed'
}

// playit을 연결해 둔 자바 서버는 playit 터널 먼저 (중계 서버 트래픽 비용을 아낀다) → 안 되면 자체 중계 → 안 되면 실패 표시
// playit을 연결 안 한 사람·배드락 서버·Geyser 서버는 자체 중계 먼저 (playit은 승인이 필요하고 배드락 UDP가 잘 안 됨)
async function fallback(folderPath: string, port: number, lan: string[], message: string, seq: number): Promise<void> {
  set(folderPath, { state: 'opening', lan })
  if (playitFirst(folderPath, port)) {
    track('net-playit-first')
    if (await openViaTunnel(folderPath, port, lan, message, true)) return
    if (relayEnabled() && openSeq.get(folderPath) === seq && (await openViaRelay(folderPath, port, lan, seq))) return
    if (status.get(folderPath)?.state === 'opening') set(folderPath, { state: 'failed', message, lan, port })
    return
  }
  if (relayEnabled() && (await openViaRelay(folderPath, port, lan, seq))) return
  if (tunnelLinked()) return void (await openViaTunnel(folderPath, port, lan, message))
  if (status.get(folderPath)?.state === 'opening') set(folderPath, { state: 'failed', message, lan, port })
}

// 중계로 연 뒤, 서버가 다 켜지면 밖에서 정말 접속되는지 한 번 확인한다. 안 되면 playit(연결해 둔 사람)으로 넘기거나 실패로 알린다. 확인 서비스에 못 닿으면 그대로 둔다
async function verifyRelay(folderPath: string, address: string, port: number, lan: string[], seq: number): Promise<void> {
  const still = (): boolean => openSeq.get(folderPath) === seq && getInvite(folderPath).state === 'open' && !!(getInvite(folderPath) as { relay?: boolean }).relay
  const done = (): void => {
    const cur = getInvite(folderPath)
    if (!still() || cur.state !== 'open' || !cur.checking) return
    const { checking: _c, ...rest } = cur
    void _c
    set(folderPath, rest)
  }
  const deadline = Date.now() + VERIFY_WAIT_MS
  while (getState(folderPath) !== 'running') {
    if (!still() || getState(folderPath) === 'stopped') return
    if (Date.now() > deadline) return done()
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  let reachable: boolean
  try {
    reachable = await mcstatusOnline(address, false)
    if (!reachable && still()) {
      await new Promise((resolve) => setTimeout(resolve, 10_000))
      if (!still()) return
      reachable = await mcstatusOnline(address, false)
    }
  } catch {
    return done()
  }
  if (!still()) return
  console.log(`[invite] relay outside check ${address}: ${reachable ? 'reachable' : 'blocked'}`)
  track(reachable ? 'net-relay-reach' : 'net-relay-blocked')
  if (reachable) {
    trackOnce('reach')
    appLog(folderPath, '[앱] 자체 중계로 밖에서도 접속되는 것을 확인했어요.')
    return done()
  }
  const message = '자체 중계 서버로 연결했는데 밖에서 접속되지 않아요.'
  closeRelay(folderPath)
  void dropRelayAdvertise(folderPath)
  markRelayUsed(folderPath, false)
  if (tunnelLinked()) void openViaTunnel(folderPath, port, lan, message)
  else set(folderPath, { state: 'failed', message, lan, port })
}

// 중계로 먼저 열었어도, 서버를 켠 직후(몇 분 안에) 직접 연 포트가 밖에서 접속되는 게 확인되면 그쪽이 더 빠르고 중계 비용도 안 들어서 갈아탄다
async function upgradeFromRelay(folderPath: string, port: number, lan: string[], seq: number): Promise<void> {
  const isRelay = (): boolean => openSeq.get(folderPath) === seq && !!(getInvite(folderPath) as { relay?: boolean }).relay
  const ip = await manualAddress(folderPath, port, false, isRelay).catch(() => null)
  if (!ip || !isRelay()) return
  closeRelay(folderPath)
  void dropRelayAdvertise(folderPath)
  markRelayUsed(folderPath, false)
  markManualUsed(folderPath, true)
  track('net-manual')
  set(folderPath, { state: 'open', address: withPort(ip, port), lan, port })
  void refreshDomain(folderPath).then((h) => setInviteDomain(folderPath, h ? domainAddress(h, port) : undefined))
}

// 빨간 표시 도움말의 "터널로 열기": 처음이면 브라우저에서 playit 승인을 받고, 터널로 연다
export async function useTunnel(folderPath: string): Promise<void> {
  const invite = getInvite(folderPath)
  if (invite.state !== 'failed') return
  if (isBedrockFolder(folderPath)) throw new Error('배드락 서버는 터널로 열 수 없어요. 공유기에서 포트를 직접 열어 주세요.')
  await linkTunnel()
  if (getInvite(folderPath).state !== 'failed') return // 승인을 기다리는 사이 서버가 꺼졌거나 이미 열렸다
  await openViaTunnel(folderPath, invite.port, invite.lan, upnpCause.get(folderPath) ?? invite.message)
  // 저장된 키가 무효라 연결이 풀렸으면(키는 지워졌다) 승인부터 다시 받아 한 번 더 시도한다
  if (getInvite(folderPath).state === 'failed' && !tunnelLinked()) {
    await linkTunnel()
    if (getInvite(folderPath).state !== 'failed') return
    await openViaTunnel(folderPath, invite.port, invite.lan, upnpCause.get(folderPath) ?? invite.message)
  }
}

async function close(folderPath: string): Promise<void> {
  openSeq.set(folderPath, (openSeq.get(folderPath) ?? 0) + 1) // 진행 중인 바깥 확인을 그만두게 한다
  clearInterval(domainBeats.get(folderPath))
  domainBeats.delete(folderPath)
  void setDomainOffline(folderPath) // 서버가 꺼졌으니 이름 주소의 DNS 기록을 치운다 (이름은 남는다)
  closeTunnel(folderPath)
  closeRelay(folderPath)
  upnpCause.delete(folderPath)
  clearInterval(renewTimers.get(folderPath))
  renewTimers.delete(folderPath)
  status.delete(folderPath)
  emitEvent({ type: 'invite', folderPath, invite: { state: 'off' } })
  const port = openedPorts.get(folderPath)
  openedPorts.delete(folderPath)
  const udp = openedUdp.get(folderPath) ?? []
  openedUdp.delete(folderPath)
  const geyserTcp = !isBedrockFolder(folderPath) && crossplayOn(folderPath) ? [crossplayPort(folderPath)] : []
  if (port != null) await Promise.all([closePort(port, 'TCP'), ...udp.map((p) => closePort(p, 'UDP')), ...geyserTcp.map((p) => closePort(p, 'TCP'))].map((c) => c.catch(() => false)))
}

// 앱을 닫을 때 남은 포트를 모두 닫는다
export async function closeAllPorts(): Promise<void> {
  closeAllTunnels()
  closeAllRelays()
  // 터널로 열린 서버는 openedPorts에 없으므로, 켜져 있던 서버 모두의 이름 주소 기록을 치운다
  const offline = [...status.keys()].map((f) => setDomainOffline(f))
  await Promise.all([...openedPorts.keys()].map(close).concat(offline))
}

// 서버가 켜질 때 부르는 쪽(servers.ts)에서 이름을 넘겨주고, 꺼지는 건 이벤트로 감지한다
const inviteNames = new Map<string, string>() // 다시 확인할 때 쓰려고 서버 이름을 기억해 둔다
export function startInvite(folderPath: string, name: string): void {
  inviteNames.set(folderPath, name)
  open(folderPath, name).catch((e) =>
    set(folderPath, { state: 'failed', message: String(e?.message ?? e), lan: [], port: serverPort(folderPath) })
  )
}

// 빨간 "밖에서 접속할 수 없어요" 상태에서 접속 주소를 처음부터 다시 만든다 (공유기에서 포트를 직접 연 사람이 서버를 껐다 켜지 않고 확인)
export function recheckInvite(folderPath: string): void {
  if (getInvite(folderPath).state !== 'failed') return
  if (getState(folderPath) !== 'running') throw new Error('서버가 완전히 켜진 다음에 확인할 수 있어요.')
  const name = inviteNames.get(folderPath)
  if (name) startInvite(folderPath, name)
}

export function initInvite(send: (e: ServerEvent) => void): void {
  emitEvent = send
  killLeftoverRelays()
  // 자체 중계가 끊기면: playit을 연결해 둔 자바 서버는 그쪽으로 넘기고, 아니면 끊겼다고만 알린다 (frpc가 스스로 다시 연결을 시도한다)
  onRelayHealth((state, f) => {
    if (state === 'up') {
      appLog(f, '[앱] 자체 중계가 다시 연결됐어요. 친구들이 다시 들어올 수 있어요.')
      return notify('중계가 다시 연결됐어요', '친구들이 다시 들어올 수 있어요.')
    }
    const cur = getInvite(f)
    if (tunnelLinked() && !isBedrockFolder(f) && cur.state === 'open' && cur.relay) {
      appLog(f, '[앱] 자체 중계가 끊겨서 playit 터널로 바꿔요. 접속 주소가 바뀔 수 있어요.')
      track('net-relay-failover')
      closeRelay(f)
      markRelayUsed(f, false)
      void openViaTunnel(f, cur.port, cur.lan, '자체 중계가 끊겼어요')
      return
    }
    // 게임은 다른 길(playit·공유기)로 열고 음성만 중계로 연 서버: 게임 접속은 그대로다
    if (cur.state === 'open' && !cur.relay) return appLog(f, '[앱] 보이스챗 음성 중계가 끊겼어요. 다시 연결하는 중이에요… (게임 접속은 그대로예요)')
    appLog(f, '[앱] 자체 중계 연결이 끊겼어요. 접속해 있던 친구들이 나가질 수 있어요. 다시 연결하는 중이에요…')
    notify('중계 연결이 끊겼어요', '친구들이 나가질 수 있어요. 다시 연결을 시도하고 있어요.')
  })
  // 터널 연결이 끊기면 접속자가 한꺼번에 나가므로 콘솔과 알림으로 알린다
  onTunnelHealth((state, folders) => {
    for (const f of folders) {
      appLog(f, state === 'down' ? '[앱] 터널 연결이 끊겼어요. 접속해 있던 친구들이 나가질 수 있어요. 다시 연결하는 중이에요…' : '[앱] 터널이 다시 연결됐어요. 친구들이 다시 들어올 수 있어요.')
    }
    if (folders.length)
      notify(state === 'down' ? '터널 연결이 끊겼어요' : '터널이 다시 연결됐어요', state === 'down' ? '친구들이 나가질 수 있어요. 인터넷 연결을 확인해 주세요. 다시 연결을 시도하고 있어요.' : '친구들이 다시 들어올 수 있어요.')
  })
  onServerEvent((e) => {
    if (e.type === 'status' && e.state === 'stopped') close(e.folderPath)
  })
}

// 플레이어 접속 확인: 바깥 인터넷(mcstatus.io)에서 이 주소로 서버에 접속되는지 물어본다.
// 같은 집 안에서 확인하면 공유기가 되돌려 주지 않는 경우가 많아서 바깥 서비스를 쓴다.
export async function checkReachable(folderPath: string): Promise<{ ok: boolean; message: string }> {
  const invite = getInvite(folderPath)
  if (invite.state !== 'open') throw new Error('접속 주소가 준비된 다음에 확인할 수 있어요.')
  if (getState(folderPath) !== 'running') throw new Error('서버가 완전히 켜진 다음에 확인할 수 있어요.')
  // 터널 주소는 playit이 정한 포트를 쓰므로 주소 그대로 묻는다
  const target = invite.tunnel ? invite.address : `${invite.address.replace(/:\d+$/, '')}:${serverPort(folderPath)}`
  const bedrock = isBedrockFolder(folderPath)
  if (bedrock && invite.tunnel) throw new Error('터널로 연 배드락 서버는 접속을 확인할 수 없어요.')
  let ok: boolean
  try {
    ok = bedrock ? await tcpOpenFromOutside(invite.address.replace(/:\d+$/, ''), serverPort(folderPath)) : await mcstatusOnline(target, false)
  } catch {
    throw new Error('확인 서비스에 연결하지 못했어요. 잠시 뒤에 다시 해 보세요.')
  }
  if (ok) {
    // 자동 확인이 아직 도는 중이면 결과가 나왔으니 "확인 중" 표시를 내린다
    const cur = getInvite(folderPath)
    if (cur.state === 'open' && cur.checking) {
      openSeq.set(folderPath, (openSeq.get(folderPath) ?? 0) + 1)
      const { checking: _c, ...rest } = cur
      void _c
      set(folderPath, rest)
    }
    return { ok: true, message: bedrock ? '밖에서도 접속돼요! (TCP 포트만 확인할 수 있어서, UDP 포트도 같이 열려 있어야 해요.) 플레이어에게 주소를 보내 주세요.' : '밖에서도 접속돼요! 플레이어에게 주소를 보내 주세요.' }
  }
  const cur = getInvite(folderPath)
  if (cur.state === 'open' && !cur.tunnel) {
    openSeq.set(folderPath, (openSeq.get(folderPath) ?? 0) + 1) // 자동 확인이 돌고 있으면 그만두게 한다 (이미 결과가 나왔다)
    return { ok: false, message: markUnreachable(folderPath, cur, bedrock) }
  }
  return { ok: false, message: unreachableMessage(folderPath, !!invite.tunnel, bedrock) }
}
