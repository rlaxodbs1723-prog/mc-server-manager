import { ArrowDown, CopyPlus, FolderOpen, Pencil, Play, Search, Send, Settings, Share2, Square, Trash2, X, Zap } from 'lucide-react'
import DiscordLogo from './DiscordLogo'
import { DiscordDialog } from './DiscordHook'
import ShareDialog from './ShareDialog'
import { PERM_INFO, PermsContext, permsLabel } from './perms'
import { hasColor, plain, segments, type Seg } from './ansi'
import LoginGate, { useAccount } from './LoginGate'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SOFTWARE_INFO, type BedrockUpdateInfo, type ModKindInfo, type PreflightResult, type Progress, type ServerListItem, type SharePerm } from '../../shared-types'
import { suggest, usageOf } from './consoleHelp'
import EulaDialog from './EulaDialog'
import DomainStartDialog from './DomainStartDialog'
import InviteBox from './InviteBox'
import FirstRunGuide from './FirstRunGuide'
import ManageTab from './ManageTab'
import MapTab from './MapTab'
import ChatLogTab from './ChatLogTab'
import BackupTab from './BackupTab'
import FilesTab from './FilesTab'
import DatapacksTab from './DatapacksTab'
import ModsTab from './ModsTab'
import { versionLabel } from './VersionSection'
import AddonsTab from './AddonsTab'
import BedrockWorldTab from './BedrockWorldTab'
import BedrockLoopbackNotice from './BedrockLoopbackNotice'
import BedrockManageTab from './BedrockManageTab'
import BedrockSettingsDialog from './BedrockSettingsDialog'
import SettingsDialog from './SettingsDialog'
import StatsBar from './StatsBar'
import CrashRestartNotice from './CrashRestartNotice'
import { Confirm, Modal, SoftwareBadge, useToast } from './ui'
import { bootStage, cleanError, progressPercent, progressText, readStored, STATE_LABEL, useStored, writeStored } from './util'
import { useTasks } from './tasks'
import OffSuggestDialog, { checkOffSuggestions } from './OffSuggestDialog'
import PreflightDialog from './PreflightDialog'
import { flushPendingRemovals } from './undo'

const LOG_LIMIT = 1500

// 켜기 전 점검 결과를 비교하는 열쇠 (메모리는 숫자가 매번 달라서 종류만 본다)
function preflightKey(r: PreflightResult): string {
  const mem = !r.memory ? '' : r.memory.startsWith('서버에') ? 'total' : 'free'
  return JSON.stringify([r.missing.map((m) => [m.mod, [...m.needs].sort()]).sort(), r.duplicates.map((d) => [...d.files].sort()).sort(), mem, ...(r.wrong?.length ? [r.wrong.map((w) => [w.mod, w.id, w.have]).sort()] : [])])
}

// 옆 목록의 우클릭 메뉴에서 고른 동작 (n이 바뀔 때마다 한 번 실행)
export type PanelAction = 'start' | 'stop' | 'settings' | 'rename' | 'duplicate' | 'delete'

interface Props {
  server: ServerListItem
  onChanged: () => void
  onDeleted: () => void
  request?: { action: PanelAction; n: number } | null
  onRequestDone?: () => void
}

// 줄 종류에 따라 색을 다르게 (경고·오류·입력한 명령·앱 메시지)
function lineClass(raw: string): string | undefined {
  const line = plain(raw)
  if (line.startsWith('> ')) return 'l-cmd'
  if (line.startsWith('[앱]')) return 'l-app'
  // 서버를 멈추는 진짜 문제(예외, 치명 오류, 오류가 난 곳 표시)만 빨강. 모드가 평소에 찍는 [.../ERROR] 줄은 흔하고 대부분 서버가 계속 돌아서 노랑
  if (/\bFATAL\b|Exception|^\s+at /.test(line)) return 'l-error'
  if (/\bERROR\b|\bWARN\b/.test(line)) return 'l-warn'
  return undefined
}

// 검색어가 있으면 그 부분을 강조한다
function highlight(line: string, q: string) {
  if (!q) return line
  const out: React.ReactNode[] = []
  const lower = line.toLowerCase()
  let from = 0
  for (let at = lower.indexOf(q, from); at !== -1; at = lower.indexOf(q, from)) {
    out.push(line.slice(from, at), <mark key={at}>{line.slice(at, at + q.length)}</mark>)
    from = at + q.length
  }
  out.push(line.slice(from))
  return out
}

// 같은 줄이 여러 번 나오면 한 줄로 묶고 뒤에 x2, x3… 로 보여 준다 (화면에만 적용, 로그 파일과 검색은 그대로)
// 경고·오류 줄은 사이에 다른 줄이 끼어 있어도 최근 60줄 안에서 같은 줄이면 묶고, 그 밖의 줄은 바로 앞 줄과 같을 때만 묶는다
// 오류가 난 곳 목록(at ...)은 같은 줄이 많아도 흐름이 깨지지 않게 묶지 않는다
// 줄 맨 앞의 시간 표시([18:34:35] 또는 [12Oct2026 18:34:35.365])를 뺀다
const stripTime = (l: string): string => plain(l).replace(/^\[[^\]]*\d{2}:\d{2}:\d{2}(?:\.\d+)?\]\s*/, '').trim()

function collapseLines(log: string[]): { line: string; count: number }[] {
  const out: { line: string; count: number }[] = []
  const recent = new Map<string, number>() // 줄 내용(시간 뺀 것) → out에서의 위치
  for (const line of log) {
    const key = stripTime(line)
    const cls = lineClass(line)
    const problem = (cls === 'l-warn' || cls === 'l-error') && !/^\s+at /.test(line)
    const last = out[out.length - 1]
    if (key && last && stripTime(last.line) === key) {
      last.count++
      continue
    }
    if (problem && key) {
      const at = recent.get(key)
      if (at !== undefined && out.length - at <= 60) {
        out[at].count++
        continue
      }
      recent.set(key, out.length)
    }
    out.push({ line, count: 1 })
  }
  return out
}

// 색이 든 줄의 한 조각. 색은 서버가 보낸 대로 두고, 검색어는 그 위에 강조한다
function ColorSpan({ seg, query }: { seg: Seg; query: string }): React.ReactElement {
  const style: React.CSSProperties = { color: seg.color, fontWeight: seg.bold ? 700 : undefined, fontStyle: seg.italic ? 'italic' : undefined, textDecoration: seg.underline ? 'underline' : undefined }
  return <span style={style}>{highlight(seg.text, query)}</span>
}

// 줄마다 따로 기억해 둔다: 서버가 켜질 때처럼 줄이 쏟아져도, 바뀌지 않은 줄(최대 1500개)은 다시 그리지 않는다
const ConsoleRow = memo(function ConsoleRow({ line, count, query }: { line: string; count: number; query: string }) {
  return (
    <div className={lineClass(line)}>
      {hasColor(line) ? segments(line).map((g, i) => <ColorSpan key={i} seg={g} query={query} />) : highlight(line, query)}
      {count > 1 && <span className="l-count">x{count}</span>}
    </div>
  )
})

const ConsoleLines = memo(function ConsoleLines({ log, query }: { log: string[]; query: string }) {
  const rows = useMemo(() => collapseLines(log), [log])
  return (
    <>
      {rows.map((r, i) => (
        <ConsoleRow key={i} line={r.line} count={r.count} query={query} />
      ))}
    </>
  )
})

export default function ServerPanel({ server, onChanged, onDeleted, request, onRequestDone }: Props) {
  const toast = useToast()
  const { runJob, busyOf } = useTasks() // 오래 걸리는 작업은 타이틀바 작업 목록에도 보여 준다
  const { folderPath, state } = server
  const software = server.software ?? 'vanilla'
  const [log, setLog] = useState<string[]>([])
  const [command, setCommand] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [showEula, setShowEula] = useState(false)
  const [askDelete, setAskDelete] = useState(false)
  const [askForce, setAskForce] = useState(false) // 끄는 중에 강제 종료를 눌렀을 때 확인
  const [askStop, setAskStop] = useState(false) // 접속한 사람이 있을 때 끌지 묻기
  const [naming, setNaming] = useState<'rename' | 'duplicate' | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useStored<'console' | 'manage' | 'chat' | 'mods' | 'plugins' | 'datapacks' | 'addons' | 'resources' | 'scripts' | 'maps' | 'backup' | 'files'>(`tab:${folderPath}`, 'console') // 서버마다 마지막 탭을 기억한다
  const [bedrockUpdate, setBedrockUpdate] = useState<BedrockUpdateInfo | null>(null)
  const [crossplayOn, setCrossplayOn] = useState(false) // Java + Bedrock(Geyser)가 켜져 있다: 같은 PC의 스토어 배드락도 접속할 수 있어야 한다
  useEffect(() => {
    if (software === 'bedrock' || folderPath.startsWith('remote:')) return
    window.api.getCrossplay(folderPath).then((c) => setCrossplayOn(c.on), () => undefined)
  }, [folderPath, software, showSettings])
  const bedrock = software === 'bedrock' // 배드락은 관리·채팅·데이터팩·모드 탭 대신 애드온 탭을 쓴다
  // 친구가 공유해 준 서버: 서버는 방장 컴퓨터에서 돈다. 방장이 준 권한(항목별)만큼만 버튼이 켜진다
  const remote = server.remote
  const can = (p: SharePerm): boolean => !remote || (remote.hostOnline && remote.perms.includes(p))
  const noPermTitle = (p: SharePerm): string | undefined => (can(p) ? undefined : !remote?.hostOnline ? '방장 컴퓨터가 꺼져 있어요' : `"${PERM_INFO[p].title}" 권한이 없어요`)
  const guard = (p: SharePerm, node: React.ReactNode): React.ReactNode =>
    !can(p) ? (
      <fieldset disabled className="ro-fieldset">
        {node}
      </fieldset>
    ) : (
      node
    )
  const [showShare, setShowShare] = useState(false)
  const [showDiscord, setShowDiscord] = useState(false)
  const [discordOn, setDiscordOn] = useState(false) // 디스코드 알림이 연결돼 있는지 (버튼 색)
  useEffect(() => {
    if (!showDiscord) window.api.getDiscordHook(folderPath).then((v) => setDiscordOn(v.configured)).catch(() => undefined)
  }, [folderPath, showDiscord])
  const [sharing, setSharing] = useState(false) // 이 서버를 공유하고 있는지 (버튼 색)
  useEffect(() => {
    if (remote || showShare) return
    window.api.shareStatus(folderPath).then((s) => setSharing(s.sharing)).catch(() => undefined)
  }, [folderPath, showShare, remote])
  const account = useAccount()
  const [askLogin, setAskLogin] = useState(false)
  const [askLeave, setAskLeave] = useState(false)
  const BEDROCK_PACK_TABS = ['addons', 'resources', 'scripts', 'maps'] // 배드락: 애드온·리소스 팩·스크립트·맵을 탭으로 나눈다
  const shownTab = bedrock ? (['console', 'manage', ...BEDROCK_PACK_TABS, 'backup', 'files'].includes(tab) ? tab : 'console') : ['addons', 'resources', 'scripts'].includes(tab) ? 'console' : tab
  const [modKinds, setModKinds] = useState<ModKindInfo[]>([]) // 바닐라면 비어 있음 → 모드 탭 없음. 하이브리드(Arclight)는 모드·플러그인 둘
  const modKind = modKinds[0] ?? null
  const consoleRef = useRef<HTMLPreElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [search, setSearch] = useState('')
  const [onlyProblems, setOnlyProblems] = useState(false)
  const [players, setPlayers] = useState<string[]>([])
  const [sugIndex, setSugIndex] = useState(0)
  const [sugHidden, setSugHidden] = useState(false)
  const stickToBottom = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const [checking, setChecking] = useState(false) // 켜기 전 점검 중
  const [preflight, setPreflight] = useState<PreflightResult | null>(null)
  const resumeStart = useRef(false) // 켜기 전 점검에서 끌지 묻는 창을 띄웠으면, 답한 뒤 이어서 켠다

  useEffect(() => {
    if (remote) return setModKinds([]) // 공유받은 서버는 모드 탭이 없다
    window.api.modKinds(folderPath).then(setModKinds)
  }, [folderPath]) // eslint-disable-line react-hooks/exhaustive-deps

  // 배드락은 게임이 먼저 올라가면 접속이 안 되므로 새 서버 버전이 있는지 알아 둔다 (서버가 바뀌거나 업데이트되면 다시 본다)
  useEffect(() => {
    setBedrockUpdate(null)
    if (software !== 'bedrock' || remote) return
    let alive = true
    window.api
      .checkBedrockUpdate(folderPath)
      .then((u) => alive && setBedrockUpdate(u))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [folderPath, software, server.mcVersion])

  // 서버를 바꾸면 그 서버의 로그를 새로 불러오고, 이후 줄은 이벤트로 받는다
  useEffect(() => {
    setLog([])
    setError('')
    stickToBottom.current = true
    setAtBottom(true)
    window.api.getLog(folderPath).then(setLog)
    // 로그가 한꺼번에 쏟아질 때(모드 서버 켤 때 등) 줄마다 다시 그리면 느려서, 한 화면(프레임)에 한 번만 모아서 붙인다
    let pending: string[] = []
    let frame = 0
    const flush = (): void => {
      frame = 0
      const add = pending
      pending = []
      setLog((l) => {
        const next = l.concat(add)
        return next.length > LOG_LIMIT ? next.slice(-LOG_LIMIT) : next
      })
    }
    const off = window.api.onServerEvent((e) => {
      if (e.folderPath !== folderPath) return
      // 서버를 새로 켜면 전에 쌓인 콘솔을 비운다 (전 실행의 오류가 섞여 헷갈리지 않게)
      if (e.type === 'status' && e.state === 'starting') {
        pending = []
        setLog([])
        return
      }
      if (e.type !== 'log') return
      pending.push(e.line)
      if (!frame) frame = requestAnimationFrame(flush)
    })
    return () => {
      off()
      cancelAnimationFrame(frame)
    }
  }, [folderPath])

  // 자동완성에 쓸 접속 중인 사람
  useEffect(() => {
    setPlayers([])
    window.api.getManageInfo(folderPath).then((i) => setPlayers(i.players.map((p) => p.name))).catch(() => undefined)
    return window.api.onServerEvent((e) => {
      if (e.type === 'players' && e.folderPath === folderPath) setPlayers(e.players)
    })
  }, [folderPath])

  const query = search.trim().toLowerCase()
  const shownLog = useMemo(
    () =>
      query || onlyProblems
        ? log.filter((l) => (!onlyProblems || /l-(error|warn)/.test(lineClass(l) ?? '')) && (!query || plain(l).toLowerCase().includes(query)))
        : log,
    [log, query, onlyProblems]
  )
  const suggestions = sugHidden ? [] : suggest(command, players)
  const usage = usageOf(command)

  // 콘솔 탭에서 Ctrl+F를 누르면 로그 검색 칸으로 간다
  useEffect(() => {
    if (tab !== 'console') return
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && searchRef.current) {
        e.preventDefault()
        searchRef.current.focus()
        searchRef.current.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tab])

  // 맨 아래를 보고 있을 때만 새 줄을 따라 내려간다 (위로 올려 읽는 중이면 그대로)
  const jumpOnce = useRef(true) // 서버를 열거나 탭을 바꾼 직후에는 따라가기와 상관없이 맨 아래(최신 로그)를 보여 준다
  useLayoutEffect(() => {
    jumpOnce.current = true // 아래 스크롤 계산보다 먼저 돌아야 해서 layout effect로 둔다
  }, [folderPath, tab])
  useLayoutEffect(() => {
    const el = consoleRef.current
    if (!el) return
    if (jumpOnce.current || stickToBottom.current) el.scrollTop = el.scrollHeight
    if (log.length) jumpOnce.current = false
  }, [log, tab])

  const scrollToBottom = (): void => {
    const el = consoleRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    stickToBottom.current = true
    setAtBottom(true)
  }

  // 켜기 전 점검: 서버에 맞지 않는 모드가 새로 있으면 끌지 묻는 창을 띄우고 멈춘다.
  // 빠진 필수 모드·메모리 부족이 있으면 확인 창을 띄운다. 아무것도 없으면 바로 켠다
  const startBusy = useRef(false) // 점검·켜는 중 (버튼 말고 우클릭 메뉴로도 두 번 켜지지 않게)
  const [askDomain, setAskDomain] = useState(false)
  const domainSkipped = useRef(false)
  // skipAskOff: 끌지 묻는 창에서 "나중에"를 골랐으면 이번에는 묻지 않고 켠다
  async function start(skipAskOff = false) {
    if (startBusy.current) return
    setError('')
    if (remote) {
      startBusy.current = true
      try {
        await window.api.startServer(folderPath)
      } catch (e) {
        setError(cleanError(e))
      } finally {
        startBusy.current = false
      }
      return
    }
    if (!server.eulaAccepted) return setShowEula(true)
    // 이름 주소가 없는 서버(기능이 생기기 전에 만든 서버)는 켜기 전에 정하는 창을 띄운다. 건너뛰면 이 서버는 다시 묻지 않는다
    if (!domainSkipped.current && readStored<string>(`domainSkip:${folderPath}`, '') !== '1') {
      const d = await window.api.getDomain(folderPath).catch(() => ({ name: '', host: '' }))
      if (!d) return setAskDomain(true)
    }
    startBusy.current = true
    setChecking(true)
    let result: PreflightResult | null = null
    try {
      await flushPendingRemovals() // 되돌리기를 기다리던 지우기를 먼저 끝낸다
      result = await window.api.preflight(folderPath)
    } catch {
      result = null // 점검이 안 되면 그냥 켠다
    } finally {
      setChecking(false)
      startBusy.current = false
    }
    if (result?.askOff && !skipAskOff) {
      resumeStart.current = true
      return checkOffSuggestions()
    }
    if (result && (result.missing.length || result.duplicates.length || result.wrong?.length || result.memory) && readStored(`preflightOk:${folderPath}`, '') !== preflightKey(result)) return setPreflight(result)
    await launch()
  }

  async function launch() {
    if (startBusy.current) return
    startBusy.current = true
    if (preflight) writeStored(`preflightOk:${folderPath}`, preflightKey(preflight)) // "그래도 켜기": 같은 내용이면 다음엔 묻지 않는다
    setPreflight(null)
    setStarting(true)
    setTab('console')
    const off = window.api.onProgress((p) => p.folderPath === folderPath && setProgress(p)) // 다른 서버의 진행 상황은 무시
    try {
      await window.api.startServer(folderPath)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      off()
      domainSkipped.current = false
      setProgress(null)
      setStarting(false)
      startBusy.current = false
      onChanged()
    }
  }

  async function confirmDelete() {
    setAskDelete(false)
    try {
      await window.api.deleteServer(folderPath)
      try {
        localStorage.removeItem(`tab:${folderPath}`)
        localStorage.removeItem(`preflightOk:${folderPath}`)
      } catch {
        // 못 지워도 해는 없다
      }
      toast(`${server.name} 서버를 휴지통으로 옮겼어요`)
      onDeleted()
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  async function acceptAndStart() {
    setShowEula(false)
    await window.api.acceptEula(folderPath)
    server.eulaAccepted = true // 목록 새로고침 전에 바로 시작할 수 있도록
    await start()
  }

  async function submitCommand(e: React.FormEvent) {
    e.preventDefault()
    if (!command.trim()) return
    try {
      await window.api.sendCommand(folderPath, command)
      setHistory((h) => [command, ...h.filter((x) => x !== command)].slice(0, 50))
      setHistoryIndex(-1)
      setCommand('')
      stickToBottom.current = true
    } catch (err) {
      toast(cleanError(err), 'error')
    }
  }

  // Tab: 자동완성 / ↑↓: 추천이 있으면 고르기, 없으면 이전에 친 명령어 불러오기
  function onCommandKey(e: React.KeyboardEvent) {
    if (suggestions.length && (e.key === 'Tab' || e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Escape')) {
      e.preventDefault()
      if (e.key === 'Escape') return setSugHidden(true)
      if (e.key === 'Tab') {
        setCommand(suggestions[Math.min(sugIndex, suggestions.length - 1)].text)
        setSugIndex(0)
        return
      }
      const n = suggestions.length
      setSugIndex((i) => (e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n))
      return
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const next = e.key === 'ArrowUp' ? Math.min(historyIndex + 1, history.length - 1) : Math.max(historyIndex - 1, -1)
    setHistoryIndex(next)
    setCommand(next === -1 ? '' : history[next])
  }

  const on = state !== 'stopped'

  // 접속한 사람이 있으면 한 번 묻고 끈다
  function stop(sure = false) {
    if (!sure && players.length > 0) return setAskStop(true)
    setAskStop(false)
    window.api.stopServer(folderPath)
  }
  const busy = busyOf(folderPath) // 버전 바꾸기 같은 작업 중이면 그 이름

  // 우클릭 메뉴에서 온 요청
  const handled = useRef(0)
  useEffect(() => {
    if (!request || request.n === handled.current) return
    handled.current = request.n
    onRequestDone?.() // 한 번만 실행되게 비운다 (다시 이 서버를 열 때 또 실행되지 않게)
    if (request.action === 'start' && !on) start()
    if (request.action === 'stop' && on) stop()
    if (request.action === 'settings') setShowSettings(true)
    if (request.action === 'rename') setNaming('rename')
    if (request.action === 'duplicate' && !on) setNaming('duplicate')
    if (request.action === 'delete' && !on) setAskDelete(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request])

  return (
    <PermsContext.Provider value={can}>
    <div className="server">
      <header className="server-head">
        {remote || bedrock ? (
          <SoftwareBadge software={software} size={52} name={server.name} icon={server.icon} />
        ) : (
          // 마우스를 올리면 연필이 떠서, 눌러서 서버 아이콘을 바꿀 수 있다 (설정 → 게임 탭의 "서버 아이콘"과 같다)
          <button
            className="icon-edit"
            title="눌러서 서버 아이콘 바꾸기"
            onClick={async () => {
              try {
                const url = await window.api.pickServerIcon(folderPath)
                if (url) {
                  window.dispatchEvent(new Event('servers-changed'))
                  toast('서버 아이콘을 바꿨어요. 서버를 껐다 켜야 보여요')
                }
              } catch (e) {
                toast(cleanError(e), 'error')
              }
            }}
          >
            <SoftwareBadge software={software} size={52} name={server.name} icon={server.icon} />
            <span className="icon-edit-pen">
              <Pencil size={20} />
            </span>
          </button>
        )}
        <div className="title">
          <h1 className={remote ? '' : 'editable'} onClick={() => !remote && setNaming('rename')} title={remote ? undefined : '눌러서 이름 바꾸기'}>
            <span className="n">{server.name}</span>
            {!remote && <Pencil size={16} className="edit-icon" />}
          </h1>
          <div className="subline">
            <span className={`pill ${state}`}>
              <span className={`dot ${state}`} />
              {STATE_LABEL[state]}
            </span>
            {/* 자리가 모자라면 이 글자가 줄어든다 (접속 주소 칸은 안 줄어든다). 전체는 마우스를 올리면 보인다 */}
            <span className="sw-ver" title={`${(SOFTWARE_INFO[software]?.label ?? String(software))} ${server.mcVersion}${server.loaderVersion ? ` · ${versionLabel(software, server.loaderVersion)}` : ''}`}>
              {(SOFTWARE_INFO[software]?.label ?? String(software))} {server.mcVersion}
              {server.loaderVersion ? ` · ${versionLabel(software, server.loaderVersion)}` : ''}
            </span>
            <InviteBox folderPath={folderPath} bedrock={bedrock} />
            {bedrock && bedrockUpdate?.available && (
              <button className="pill update-pill" onClick={() => setShowSettings(true)} title="배드락 게임이 먼저 업데이트되면 서버에 접속할 수 없어요. 눌러서 업데이트하기">
                새 버전 {bedrockUpdate.latest}
              </button>
            )}
          </div>
        </div>
        <div className="head-actions">
          {remote ? (
            <>
              <span className="pill" title={remote.perms.length ? `할 수 있는 일: ${remote.perms.map((p) => PERM_INFO[p].title).join(', ')}` : '보기만 할 수 있어요'}>{`공유받음 · ${permsLabel(remote.perms, true)}`}</span>
              {/* 로그아웃하면 공유받은 서버에 연결하지 못한다 */}
              {account === null && (
                <button className="btn sm primary" onClick={() => setAskLogin(true)}>
                  로그인해야 연결돼요
                </button>
              )}
              <button className="btn icon ghost icon-danger" onClick={() => setAskLeave(true)} title="내 목록에서 빼기 (방장 서버는 그대로예요)">
                <Trash2 size={19} />
              </button>
              {on ? (
                <button className="btn lg" onClick={() => stop()} disabled={!can('stop') || state === 'stopping'} title={noPermTitle('stop')}>
                  <Square size={16} fill="currentColor" />
                  {state === 'stopping' ? '끄는 중…' : '서버 끄기'}
                </button>
              ) : (
                <button className="btn primary lg" onClick={() => start()} disabled={!can('start')} title={noPermTitle('start')}>
                  <Play size={17} fill="currentColor" />
                  서버 켜기
                </button>
              )}
            </>
          ) : (
          <>
          <button className={`btn icon ghost ${sharing ? 'icon-on' : ''}`} onClick={() => setShowShare(true)} title={sharing ? '서버 공유: 공유하는 중' : '서버 공유: 친구 CubePanel에서도 이 서버를 보고 관리하게 해요'}>
            <Share2 size={19} />
          </button>
          <button
            className={`btn icon ghost ${discordOn ? 'icon-on' : ''}`}
            onClick={() => setShowDiscord(true)}
            title={discordOn ? '디스코드 알림: 연결됨' : '디스코드 알림: 서버가 켜지고 꺼질 때, 접속자가 들어올 때 내 디스코드 채널에 알려 줘요'}
          >
            <DiscordLogo size={19} bare />
          </button>
          <button className="btn icon ghost" onClick={() => setShowSettings(true)} title="서버 설정">
            <Settings size={19} />
          </button>
          <button
            className="btn icon ghost"
            onClick={() => setNaming('duplicate')}
            disabled={on || starting || !!busy}
            title={busy ? `${busy} 중이라 복제할 수 없어요` : on || starting ? '서버를 끈 다음에 복제할 수 있어요' : '서버 복제'}
          >
            <CopyPlus size={19} />
          </button>
          <button className="btn icon ghost" onClick={() => window.api.openFolder(folderPath)} title="서버 폴더 열기">
            <FolderOpen size={19} />
          </button>
          <button
            className="btn icon ghost icon-danger"
            onClick={() => setAskDelete(true)}
            disabled={on || starting || !!busy}
            title={busy ? `${busy} 중이라 삭제할 수 없어요` : on || starting ? '서버를 끈 다음에 삭제할 수 있어요' : '서버 삭제'}
          >
            <Trash2 size={19} />
          </button>
          {state === 'stopping' && (
            <button className="btn danger" onClick={() => setAskForce(true)} title="저장하지 않고 바로 꺼요">
              <Zap size={16} />
              강제 종료
            </button>
          )}
          {on ? (
            <button className="btn lg" onClick={() => stop()} disabled={state === 'stopping'}>
              <Square size={16} fill="currentColor" />
              {state === 'stopping' ? '끄는 중…' : '서버 끄기'}
            </button>
          ) : (
            <button className="btn primary lg" onClick={() => start()} disabled={starting || checking || !!busy} title={busy ? `${busy} 중이에요. 끝나면 켤 수 있어요` : undefined}>
              {starting || checking || busy ? <span className="spinner" /> : <Play size={17} fill="currentColor" />}
              {checking ? '점검 중…' : starting ? '준비 중…' : busy ? `${busy} 중…` : '서버 켜기'}
            </button>
          )}
          </>
          )}
        </div>
      </header>
      {remote?.versionError && <p className="error-text" style={{ margin: '0 0 10px' }}>{remote.versionError}</p>}
      {remote && !remote.hostOnline && <p className="hint" style={{ margin: '0 0 10px' }}>방장 컴퓨터가 꺼져 있거나 CubePanel이 닫혀 있어요. 방장이 켜면 자동으로 다시 연결돼요.</p>}

      {/* 켜기 전 준비(파일 받기·점검)도 켜는 중과 같은 납작한 게이지로 (글은 마우스를 올리면 보인다) */}
      {starting && progress && (
        <div className="progress-card boot-slim">
          <div className={`bar ${progressPercent(progress) == null ? 'indeterminate' : ''}`}>
            <i style={progressPercent(progress) == null ? undefined : { width: `${progressPercent(progress)}%` }} />
          </div>
          <span className="boot-msg">{progressText(progress)}</span>
        </div>
      )}
      {/* 자바가 실행된 뒤 다 켜질 때까지: 로그로 단계를 짐작해 보여 준다 */}
      {!starting && state === 'starting' && <BootProgress log={log} />}
      {error && <p className="error-text">{error}</p>}

      {(bedrock || crossplayOn) && !remote && <BedrockLoopbackNotice />}

      {!remote && <CrashRestartNotice folderPath={folderPath} name={server.name} />}

      <StatsBar folderPath={folderPath} on={on} />

      {remote ? (
        // 공유받은 서버: 콘솔·관리·월드·채팅 (모드·백업·설정 파일은 방장만)
        <nav className="tabs">
          <button className={tab === 'console' ? 'active' : ''} onClick={() => setTab('console')}>
            콘솔
          </button>
          <button className={shownTab === 'manage' ? 'active' : ''} onClick={() => setTab('manage')}>
            관리
          </button>
          <button className={shownTab === 'maps' ? 'active' : ''} onClick={() => setTab('maps')}>
            월드
          </button>
          {!bedrock && (
            <button className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}>
              채팅
            </button>
          )}
          {/* 백업 탭은 "백업 관리" 권한을 받은 친구에게만 */}
          {remote.perms.includes('backup') && (
            <button className={tab === 'backup' ? 'active' : ''} onClick={() => setTab('backup')}>
              백업
            </button>
          )}
        </nav>
      ) : (
      <nav className="tabs">
        <button className={tab === 'console' ? 'active' : ''} onClick={() => setTab('console')}>
          콘솔
        </button>
        <button className={shownTab === 'manage' ? 'active' : ''} onClick={() => setTab('manage')}>
          관리
        </button>
        <button className={shownTab === 'maps' ? 'active' : ''} onClick={() => setTab('maps')}>
          월드
        </button>
        {!bedrock && (
          <button className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}>
            채팅
          </button>
        )}
        {bedrock &&
          (
            [
              ['addons', '애드온'],
              ['resources', '리소스 팩'],
              ['scripts', '스크립트']
            ] as const
          ).map(([id, label]) => (
            <button key={id} className={shownTab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        {/* 첫째 탭은 늘 'mods' (플러그인 서버도 이 탭이 플러그인 탭이다). 하이브리드의 둘째(플러그인)는 'plugins' */}
        {modKinds.map((k, i) => {
          const id = i === 0 ? 'mods' : 'plugins'
          return (
            <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
              {k.kind}
            </button>
          )
        })}
        {!bedrock && (
          <button className={tab === 'datapacks' ? 'active' : ''} onClick={() => setTab('datapacks')}>
            데이터팩
          </button>
        )}
        <button className={tab === 'backup' ? 'active' : ''} onClick={() => setTab('backup')}>
          백업
        </button>
        <button className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>
          설정 파일
        </button>
      </nav>
      )}

      {bedrock && shownTab === 'maps' ? (
        guard('world', <BedrockWorldTab folderPath={folderPath} serverOn={on} />)
      ) : bedrock && BEDROCK_PACK_TABS.includes(shownTab) ? (
        <AddonsTab key={shownTab} folderPath={folderPath} serverOn={on} kind={shownTab === 'resources' ? 'resource' : shownTab === 'scripts' ? 'script' : 'addon'} />
      ) : shownTab === 'maps' ? (
        guard('world', <MapTab folderPath={folderPath} serverOn={on} mcVersion={server.mcVersion} />)
      ) : shownTab === 'datapacks' ? (
        <DatapacksTab folderPath={folderPath} serverOn={on} />
      ) : tab === 'backup' ? (
        guard('backup', <BackupTab folderPath={folderPath} serverOn={on} />)
      ) : tab === 'files' ? (
        <FilesTab folderPath={folderPath} serverOn={on} />
      ) : tab === 'chat' ? (
        <ChatLogTab folderPath={folderPath} readOnly={!can('chat')} />
      ) : shownTab === 'manage' ? (
        // 관리 탭은 칸마다 권한이 달라서 탭 안에서 막는다 (perms.tsx의 Perm)
        bedrock ? <BedrockManageTab folderPath={folderPath} running={state === 'running'} /> : <ManageTab folderPath={folderPath} running={state === 'running'} />
      ) : tab === 'mods' && modKind ? (
        <ModsTab key="mods" folderPath={folderPath} kind={modKind} serverOn={on} />
      ) : tab === 'plugins' && modKinds[1] ? (
        <ModsTab key="plugins" folderPath={folderPath} kind={modKinds[1]} serverOn={on} />
      ) : (
        <div className="console-card">
          {log.length > 0 && (
            <div className="console-tools">
              <div className="console-search">
                <Search size={14} />
                <input ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="로그 검색 (Ctrl+F)" />
                {search && (
                  <button onClick={() => setSearch('')} aria-label="검색 지우기">
                    <X size={14} />
                  </button>
                )}
              </div>
              <button className={`console-chip ${onlyProblems ? 'on' : ''}`} onClick={() => setOnlyProblems((v) => !v)}>
                경고·오류만
              </button>
              {(query || onlyProblems) && <span className="hint">{shownLog.length}줄</span>}
            </div>
          )}
          {log.length ? (
            <pre
              className="console"
              ref={consoleRef}
              onScroll={(e) => {
                const el = e.currentTarget
                stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30
                if (stickToBottom.current !== atBottom) setAtBottom(stickToBottom.current)
              }}
            >
              <ConsoleLines log={shownLog} query={query} />
            </pre>
          ) : null}
          {log.length > 0 && !atBottom && (
            <button className="console-jump" onClick={scrollToBottom}>
              <ArrowDown size={14} />
              맨 아래로
            </button>
          )}
          {log.length || remote ? null : (
            // 한 번도 켜지 않은 서버(남은 로그가 없음)에는 시작 안내를 보여 준다 (공유받은 서버는 방장 서버라 빼요)
            <FirstRunGuide software={software} onStart={() => start()} startDisabled={starting || checking || !!busy} busyText={checking ? '점검 중…' : starting ? '준비 중…' : undefined} />
          )}
          {/* 공유받은 서버는 "콘솔" 권한일 때만 명령을 보낸다. 권한이 없어도 입력칸은 두고 막아 둔다 (없애면 로그 칸 모양이 무너진다) */}
          <form className="command" onSubmit={submitCommand}>
            {on && can('console') && (suggestions.length > 0 || usage) && (
              <div className="suggest">
                {suggestions.length ? (
                  suggestions.map((sg, i) => (
                    <button
                      type="button"
                      key={sg.text}
                      className={i === Math.min(sugIndex, suggestions.length - 1) ? 'active' : ''}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        setCommand(sg.text)
                        setSugIndex(0)
                      }}
                    >
                      <span className="sg-label">{sg.label}</span>
                      <span className="sg-desc">{sg.desc}</span>
                    </button>
                  ))
                ) : (
                  <div className="sg-usage">{usage}</div>
                )}
                {suggestions.length > 0 && <div className="sg-foot">Tab으로 고르기 · ↑↓ 이동 · Esc 닫기</div>}
              </div>
            )}
            <input
              className="input"
              value={command}
              onChange={(e) => {
                setCommand(e.target.value)
                setSugIndex(0)
                setSugHidden(false)
              }}
              onKeyDown={onCommandKey}
              placeholder={!can('console') ? (noPermTitle('console') ?? '') : on ? '명령어를 입력해 주세요 (예: say 안녕, op 닉네임, list)' : '서버가 켜져 있을 때 명령어를 쓸 수 있어요'}
              disabled={!on || !can('console')}
            />
            <button type="submit" className="btn primary icon" style={{ height: 42, width: 42 }} disabled={!on || !can('console') || !command.trim()} aria-label="보내기">
              <Send size={17} />
            </button>
          </form>
        </div>
      )}

      {showSettings && bedrock && <BedrockSettingsDialog folderPath={folderPath} serverOn={on} onChanged={onChanged} onClose={() => setShowSettings(false)} />}
      {showSettings && !bedrock && <SettingsDialog folderPath={folderPath} serverOn={on} mcVersion={server.mcVersion} software={software} loaderVersion={server.loaderVersion} onVersionChanged={onChanged} onClose={() => setShowSettings(false)} />}
      {modKind?.kind === '모드' && (
        <OffSuggestDialog
          folderPath={folderPath}
          serverOn={on}
          onAnswered={(autoStarted) => {
            if (!resumeStart.current) return
            resumeStart.current = false
            if (autoStarted) return // 앱이 이미 켜기 시작했다
            void start()
          }}
          onLater={() => {
            if (!resumeStart.current) return
            resumeStart.current = false
            void start(true)
          }}
        />
      )}
      {preflight && (
        <PreflightDialog
          folderPath={folderPath}
          result={preflight}
          onResult={setPreflight}
          onStart={launch}
          onCancel={() => setPreflight(null)}
          onFind={(id) => {
            setPreflight(null)
            setTab('mods')
            // 모드 탭이 이미 열려 있으면 이벤트로, 새로 열리면 저장해 둔 값으로 검색한다
            sessionStorage.setItem('modsSearch', id)
            window.dispatchEvent(new Event('mods-search'))
          }}
        />
      )}
      {showEula && <EulaDialog onAccept={acceptAndStart} onCancel={() => setShowEula(false)} />}
      {askDomain && (
        <DomainStartDialog
          folderPath={folderPath}
          onDone={() => {
            setAskDomain(false)
            void start()
          }}
          onSkip={() => {
            domainSkipped.current = true
            writeStored(`domainSkip:${folderPath}`, '1') // 한 번 건너뛰면 이 서버는 다시 묻지 않는다
            setAskDomain(false)
            void start()
          }}
          onCancel={() => setAskDomain(false)}
        />
      )}
      {askLogin && (
        <LoginGate onClose={() => setAskLogin(false)}>
          <AutoClose onClose={() => setAskLogin(false)} />
        </LoginGate>
      )}
      {showDiscord && (
        <LoginGate onClose={() => setShowDiscord(false)}>
          <DiscordDialog folderPath={folderPath} onClose={() => setShowDiscord(false)} />
        </LoginGate>
      )}
      {showShare && (
        <LoginGate onClose={() => setShowShare(false)}>
          <ShareDialog folderPath={folderPath} onClose={() => setShowShare(false)} />
        </LoginGate>
      )}
      {askLeave && (
        <Confirm
          title="내 목록에서 뺄까요?"
          body="이 컴퓨터의 목록에서만 빠져요. 방장의 서버는 그대로예요. 다시 보려면 방장에게 새 초대 코드를 받아야 해요."
          confirmText="목록에서 빼기"
          danger
          onConfirm={async () => {
            setAskLeave(false)
            await window.api.leaveShare(folderPath)
            onDeleted()
          }}
          onCancel={() => setAskLeave(false)}
        />
      )}
      {naming && (
        <NameDialog
          title={naming === 'rename' ? '서버 이름 바꾸기' : '서버 복제'}
          body={naming === 'rename' ? '앱에 보이는 이름만 바뀌어요.' : '월드, 모드, 설정을 모두 복사해서 새 서버를 만들어요.'}
          initial={naming === 'rename' ? server.name : `${server.name} 복사본`}
          confirmText={naming === 'rename' ? '바꾸기' : '복제하기'}
          onCancel={() => setNaming(null)}
          onConfirm={async (name) => {
            if (naming === 'rename') await window.api.renameServer(folderPath, name)
            else await runJob(folderPath, '서버 복제', `${name} 서버를 만들었어요`, () => window.api.duplicateServer(folderPath, name))
            toast(naming === 'rename' ? '이름을 바꿨어요' : `${name} 서버를 만들었어요`)
            setNaming(null)
            onChanged()
          }}
        />
      )}
      {askStop && (
        <Confirm
          title={`${players.length}명이 접속해 있어요`}
          body="서버를 끄면 모두 나가져요. 월드는 저장하고 꺼요."
          confirmText="서버 끄기"
          danger
          onCancel={() => setAskStop(false)}
          onConfirm={() => stop(true)}
        />
      )}
      {askForce && state === 'stopping' && (
        <Confirm
          title="강제로 끌까요?"
          body="지금은 월드를 저장하면서 끄는 중이에요. 강제로 끄면 저장하다 멈춰서 월드나 플레이어 파일이 깨질 수 있어요. 큰 월드는 저장에 시간이 걸리니, 가능하면 조금만 더 기다려 주세요."
          confirmText="강제로 끄기"
          cancelText="더 기다리기"
          danger
          onCancel={() => setAskForce(false)}
          onConfirm={() => {
            setAskForce(false)
            window.api.stopServer(folderPath, true)
          }}
        />
      )}
      {askDelete && (
        <Confirm
          title={`${server.name} 서버를 삭제할까요?`}
          body="월드, 설정, 모드가 모두 휴지통으로 옮겨져요. 필요하면 휴지통에서 되살릴 수 있어요."
          confirmText="삭제하기"
          danger
          onCancel={() => setAskDelete(false)}
          onConfirm={confirmDelete}
        />
      )}
    </div>
    </PermsContext.Provider>
  )
}

function NameDialog(props: {
  title: string
  body: string
  initial: string
  confirmText: string
  onCancel: () => void
  onConfirm: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(props.initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await props.onConfirm(name.trim())
    } catch (err) {
      setError(cleanError(err))
      setBusy(false)
    }
  }
  return (
    <Modal onClose={busy ? undefined : props.onCancel}>
      <form onSubmit={submit}>
        <h2>{props.title}</h2>
        <div className="body">{props.body}</div>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="서버 이름" autoFocus onFocus={(e) => e.target.select()} />
        {!name.trim() && <p className="error-text">서버 이름을 입력해 주세요.</p>}
        {error && <p className="error-text">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" onClick={props.onCancel} disabled={busy}>
            취소
          </button>
          <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
            {busy && <span className="spinner" />}
            {props.confirmText}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function BootProgress({ log }: { log: string[] }) {
  const { message, percent } = bootStage(log)
  const [since] = useState(() => Date.now())
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])
  const sec = Math.floor((Date.now() - since) / 1000)
  return (
    // 납작하게: 게이지와 걸린 시간만 (지금 단계 글은 마우스를 올리면 보인다)
    <div className="progress-card boot-slim">
      <div className="bar">
        <i style={{ width: `${percent}%` }} />
      </div>
      <span className="boot-msg">{message}</span>
      <span className="hint">{sec < 60 ? `${sec}초` : `${Math.floor(sec / 60)}분 ${sec % 60}초`}</span>
    </div>
  )
}

// 로그인만 하고 닫는 창: 로그인되면 바로 닫는다
function AutoClose({ onClose }: { onClose: () => void }) {
  useEffect(() => onClose(), [onClose])
  return null
}
