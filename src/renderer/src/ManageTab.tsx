import McHead from './McHead'
import type { SharePerm } from '../../shared-types'
import { Perm, useCan } from './perms'
import { Ban, Users, CloudLightning, Gamepad2, ShieldCheck, CloudRain, Crown, LogOut, Megaphone, Moon, Send, Sun, Sunrise } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { Difficulty, GameMode, ManageAction, ManageInfo, PlayerRecord } from '../../shared-types'
import PlayerDialog, { ago } from './PlayerDialog'
import Select from './Select'
import { Confirm, Empty, Loading, Modal, useToast } from './ui'
import { cleanError } from './util'
import { plain } from './ansi'
import WelcomeBox from './WelcomeBox'
import { WhitelistPanel } from './WhitelistDialog'

const DIFFICULTY: { value: Difficulty; label: string }[] = [
  { value: 'peaceful', label: '평화로움' },
  { value: 'easy', label: '쉬움' },
  { value: 'normal', label: '보통' },
  { value: 'hard', label: '어려움' }
]
const GAMEMODE: { value: GameMode; label: string; emoji: string; desc: string }[] = [
  { value: 'survival', label: '서바이벌', emoji: '⛏️', desc: '자원을 모으고 살아남아요' },
  { value: 'creative', label: '크리에이티브', emoji: '🧱', desc: '블록 무한, 날 수 있어요' },
  { value: 'adventure', label: '모험', emoji: '🗺️', desc: '블록을 부술 수 없어요' },
  { value: 'spectator', label: '관전', emoji: '👻', desc: '벽을 통과하며 구경만 해요' }
]

function Segmented<T extends string>({ value, options, onChange, disabled }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="seg">
      {options.map((o) => (
        <button key={o.value} className={o.value === value ? 'active' : ''} onClick={() => o.value !== value && onChange(o.value)} disabled={disabled}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Card({ title, icon, children, extra, perm }: { title: string; icon: ReactNode; children: ReactNode; extra?: ReactNode; perm?: SharePerm }) {
  const wrap = (n: ReactNode): ReactNode => (perm ? <Perm p={perm}>{n}</Perm> : n)
  return (
    <section className="manage-card">
      <header>
        <h3>
          {icon}
          {title}
        </h3>
        {extra && wrap(extra)}
      </header>
      {wrap(children)}
    </section>
  )
}

// 관리 탭에 보이는 것이 바뀌었다고 서버가 남기는 줄 (로그 머리 "]: " 바로 뒤에서만 찾는다. 채팅으로 흉내 낼 수 없게)
// 난이도 · 기본 게임 모드 · OP · 차단·차단 풀기
const MANAGE_CHANGED = /\]: (?:System chat: )?(?:The difficulty has been set to |The default game mode is now |Made \S+ (?:a|no longer a) server operator|Banned |Unbanned )/

export default function ManageTab({ folderPath, running }: { folderPath: string; running: boolean }) {
  const toast = useToast()
  const [info, setInfo] = useState<ManageInfo | null>(null)
  const [message, setMessage] = useState('')
  const [askBan, setAskBan] = useState<string | null>(null)
  const [picked, setPicked] = useState<string[]>([]) // 체크한 플레이어 (한꺼번에 바꾸기)
  const [askBanMany, setAskBanMany] = useState(false)
  const [history, setHistory] = useState<PlayerRecord[]>([])
  const [openPlayer, setOpenPlayer] = useState<string | null>(null)
  const [findPlayer, setFindPlayer] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const [showOnline, setShowOnline] = useState(false) // 접속 중인 사람 모두 보기 (카드 창)

  const can = useCan()
  const load = useCallback(() => {
    window.api.getPlayerHistory(folderPath).then(setHistory).catch(() => undefined)
    return window.api.getManageInfo(folderPath).then(setInfo)
  }, [folderPath])

  // 접속자가 바뀌거나 서버가 켜지고 꺼질 때 새로 읽는다.
  // 콘솔·게임 안·다른 기기에서 난이도·OP·차단을 바꿔도 서버가 남기는 줄을 보고 바로 다시 읽는다 (여러 줄이 한꺼번에 와도 한 번만)
  useEffect(() => {
    load()
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = window.api.onServerEvent((e) => {
      if (e.folderPath !== folderPath) return
      if (e.type === 'players' || e.type === 'status') load()
      else if (e.type === 'log' && MANAGE_CHANGED.test(plain(e.line)) && !timer) timer = setTimeout(() => ((timer = null), load()), 500)
    })
    return () => {
      off()
      if (timer) clearTimeout(timer)
    }
  }, [folderPath, load])

  async function act(action: ManageAction, done?: string) {
    try {
      await window.api.manage(folderPath, action)
      if (done) toast(done)
      setTimeout(load, 700) // 서버가 ops.json 같은 파일을 고칠 시간을 준다
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  if (!info) return <Loading />
  // 나간 사람은 선택에서 뺀다
  const online = info.players.map((p) => p.name)
  const sel = picked.filter((n) => online.includes(n))
  const allPicked = online.length > 0 && sel.length === online.length
  const togglePick = (n: string) => setPicked(sel.includes(n) ? sel.filter((x) => x !== n) : [...sel, n])
  // 전체 선택 + 고른 사람에게 한꺼번에 (목록 제목 줄과 모두 보기 창 제목 줄에서 같이 쓴다)
  const bulkBar = (
                <div className="player-bulk">
                <label className="check-row player-all">
                  <input type="checkbox" className="pick-box" checked={allPicked} onChange={() => setPicked(allPicked ? [] : online)} />
                  {sel.length ? `${sel.length}명 선택` : '전체 선택'}
                </label>
                {/* 고른 사람에게 한꺼번에: 제목 줄 오른쪽 */}
                {sel.length > 0 && (
                  <>
                      <div className="player-mode">
                        <Select
                          value=""
                          placeholder="게임 모드"
                          options={GAMEMODE}
                          onChange={(v) => actMany((name) => ({ type: 'gamemode', name, value: v as GameMode }), `${sel.length}명을 ${GAMEMODE.find((g) => g.value === v)?.label} 모드로 바꿨어요`)}
                        />
                      </div>
                      {/* 노란 왕관: 관리자 주기, 회색 왕관: 관리자 빼기 */}
                      <button className="btn icon sm op-on" title="관리자로 만들기" onClick={() => actMany((name) => ({ type: 'op', name }), `${sel.length}명을 관리자로 만들었어요`)}>
                        <Crown size={16} />
                      </button>
                      <button className="btn icon sm ghost" title="관리자 권한 빼기" onClick={() => actMany((name) => ({ type: 'deop', name }), `${sel.length}명의 관리자 권한을 뺐어요`)}>
                        <Crown size={16} />
                      </button>
                      <button className="btn icon sm ghost" title="내보내기" onClick={() => actMany((name) => ({ type: 'kick', name }), `${sel.length}명을 내보냈어요`)}>
                        <LogOut size={16} />
                      </button>
                      <button className="btn icon sm ghost danger-hover" title="차단" onClick={() => setAskBanMany(true)}>
                        <Ban size={16} />
                      </button>
                                      </>
                )}
                </div>
  )
  // 접속 중인 사람 한 줄 (목록과 모두 보기 창에서 같이 쓴다)
  const playerRow = (p: ManageInfo['players'][number]): ReactNode => (
    <div
      className={`player ${can('players') ? 'pickable' : ''} ${sel.includes(p.name) ? 'picked' : ''}`}
      key={p.name}
      // 줄의 빈 곳을 누르면 고르기/풀기 (버튼·이름·게임 모드 상자를 누른 건 빼고). 고른 줄은 파랗게
      onClick={(e) => {
        if (!can('players') || (e.target as HTMLElement).closest('button, input, .dropdown')) return
        togglePick(p.name)
      }}
    >
      {can('players') && <input type="checkbox" className="pick-box" checked={sel.includes(p.name)} onChange={() => togglePick(p.name)} aria-label={`${p.name} 선택`} />}
      <McHead name={p.name} />
      <button className="player-name linkish" title={`${p.name} 정보 보기`} onClick={() => setOpenPlayer(p.name)}>
        <span className="n">{p.name}</span>
        {p.op && <span className="chip blue">관리자</span>}
      </button>
      <Perm p="players">
      <div className="player-mode">
        <Select
          value=""
          placeholder="게임 모드"
          options={GAMEMODE}
          onChange={(v) => act({ type: 'gamemode', name: p.name, value: v as GameMode }, `${p.name}님을 ${GAMEMODE.find((g) => g.value === v)?.label} 모드로 바꿨어요`)}
        />
      </div>
      <button
        className={`btn icon sm ${p.op ? 'op-on' : 'ghost'}`}
        title={p.op ? '관리자 권한 빼기' : '관리자로 만들기'}
        onClick={() => act({ type: p.op ? 'deop' : 'op', name: p.name }, p.op ? `${p.name}님의 관리자 권한을 뺐어요` : `${p.name}님을 관리자로 만들었어요`)}
      >
        <Crown size={16} />
      </button>
      <button className="btn icon sm ghost" title="내보내기" onClick={() => act({ type: 'kick', name: p.name }, `${p.name}님을 내보냈어요`)}>
        <LogOut size={16} />
      </button>
      <button className="btn icon sm ghost danger-hover" title="차단" onClick={() => setAskBan(p.name)}>
        <Ban size={16} />
      </button>
      </Perm>
    </div>
  )
  // 고른 사람 모두에게 같은 동작을 하고, 알림은 한 번만
  async function actMany(make: (name: string) => ManageAction, done: string) {
    const names = sel
    for (const n of names) await act(make(n))
    toast(done)
  }

  return (
    <div className="manage">
      {!running && <div className="banner">서버가 켜져 있을 때 관리할 수 있어요.</div>}

      <div className="manage-grid">
        <div className="manage-col">
          <Card title="공지 보내기" icon={<Megaphone size={18} />} perm="announce">
            <form
              className="say-form"
              onSubmit={(e) => {
                e.preventDefault()
                if (!message.trim()) return
                act({ type: 'say', text: message }, '공지를 보냈어요')
                setMessage('')
              }}
            >
              <input
                className="input"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={running ? '모두에게 보낼 메시지' : '서버가 켜져 있을 때 보낼 수 있어요'}
                disabled={!running}
                maxLength={200}
              />
              {message.length > 150 && <span className="hint say-count">{`${message.length}/200`}</span>}
              <button className="btn primary icon" style={{ height: 48, width: 48 }} disabled={!running || !message.trim()} aria-label="보내기">
                <Send size={18} />
              </button>
            </form>
          </Card>

          <Card
            title={`접속 중 ${info.players.length}명`}
            icon={<span className={`dot ${info.players.length ? 'running' : ''}`} />}
            extra={
              online.length > 0 ? (
                <>
                {can('players') && bulkBar}
                {!sel.length && (
                  <button className="btn sm ghost online-all" onClick={() => { setFindPlayer(''); setShowOnline(true) }}>
                    모두 보기
                  </button>
                )}
                </>
              ) : undefined
            }
          >
            {info.players.length === 0 ? (
              <Empty title={running ? '아직 아무도 없어요' : '서버가 꺼져 있어요'} hint={running ? '플레이어가 들어오면 여기에 보여요.' : undefined} />
            ) : (
              <>
              <div className="player-list scroll">
                {info.players.map(playerRow)}
              </div>
              </>
            )}
          </Card>

          {info.banned.length > 0 && (
            <Card title={`차단한 사람 ${info.banned.length}명`} icon={<Ban size={18} />} perm="players">
              <div className="player-list scroll">
                {info.banned.map((name) => (
                  <div className="player" key={name}>
                    <McHead name={name} />
                    <div className="player-name" title={name}>
                      <span className="n">{name}</span>
                    </div>
                    <button className="btn sm" onClick={() => act({ type: 'pardon', name }, `${name}님의 차단을 풀었어요`)}>
                      차단 풀기
                    </button>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {history.length > 0 && (
            <button className="btn block mode-button" onClick={() => { setFindPlayer(''); setShowHistory(true) }}>
              <span className="mode-button-label">
                <Users size={18} />
                {`들어왔던 플레이어 ${history.length}명`}
              </span>
              <span className="mode-button-now">정보 · 인벤토리 보기</span>
            </button>
          )}

          <Card title="화이트리스트" icon={<ShieldCheck size={18} />} perm="whitelist">
            <WhitelistPanel folderPath={folderPath} />
          </Card>
        </div>

        <div className="manage-col">
          <Card title="환영 메시지" icon={<span className="card-emoji">👋</span>} perm="welcome">
            <WelcomeBox folderPath={folderPath} />
          </Card>

          <Card title="난이도" icon={<span className="card-emoji">⚔️</span>} perm="difficulty">
            <Segmented
              value={info.difficulty}
              options={DIFFICULTY}
              disabled={!running}
              onChange={(v) => {
                setInfo({ ...info, difficulty: v })
                act({ type: 'difficulty', value: v }, `난이도를 ${DIFFICULTY.find((d) => d.value === v)?.label}(으)로 바꿨어요`)
              }}
            />
          </Card>

          {/* 플레이어 게임 모드처럼 고르는 목록 (창을 띄우지 않는다) */}
          <Select
            className="mode-select-row"
            lead={<span className="mode-button-label"><Gamepad2 size={18} />기본 게임 모드</span>}
              value={info.gamemode}
              options={GAMEMODE}
              disabled={!running || !can('gamemodeAll')}
              onChange={(v) => {
                const g = GAMEMODE.find((x) => x.value === v)
                setInfo({ ...info, gamemode: v as GameMode })
                act({ type: 'gamemodeAll', value: v as GameMode }, `기본 게임 모드를 ${g?.label}(으)로 바꿨어요`)
              }}
          />

          <Card title="시간 · 날씨" icon={<span className="card-emoji">🌤️</span>} perm="timeWeather">
            <div className="quick-grid">
              <button className="quick" disabled={!running} onClick={() => act({ type: 'time', value: 'day' }, '아침으로 바꿨어요')}>
                <Sunrise size={20} />
                아침
              </button>
              <button className="quick" disabled={!running} onClick={() => act({ type: 'time', value: 'noon' }, '낮으로 바꿨어요')}>
                <Sun size={20} />
                낮
              </button>
              <button className="quick" disabled={!running} onClick={() => act({ type: 'time', value: 'midnight' }, '밤으로 바꿨어요')}>
                <Moon size={20} />
                밤
              </button>
              <button className="quick" disabled={!running} onClick={() => act({ type: 'weather', value: 'clear' }, '날씨를 맑게 했어요')}>
                <Sun size={20} />
                맑음
              </button>
              <button className="quick" disabled={!running} onClick={() => act({ type: 'weather', value: 'rain' }, '비가 내리게 했어요')}>
                <CloudRain size={20} />
                비
              </button>
              <button className="quick" disabled={!running} onClick={() => act({ type: 'weather', value: 'thunder' }, '천둥이 치게 했어요')}>
                <CloudLightning size={20} />
                천둥
              </button>
            </div>
          </Card>
        </div>
      </div>

      {showOnline && (
        <Modal onClose={() => setShowOnline(false)}>
          <div className="history">
            <div className="online-head">
              <h2>{`접속 중 ${info.players.length}명`}</h2>
              {can('players') && bulkBar}
            </div>
            <input className="input player-find" value={findPlayer} onChange={(e) => setFindPlayer(e.target.value)} placeholder="이름 찾기" autoFocus />
            <div className="player-list scroll online-grid">
              {info.players.filter((p) => p.name.toLowerCase().includes(findPlayer.trim().toLowerCase())).map(playerRow)}
            </div>
            <div className="actions">
              <button className="btn" onClick={() => setShowOnline(false)}>
                닫기
              </button>
            </div>
          </div>
        </Modal>
      )}
      {showHistory && (
        <Modal onClose={() => setShowHistory(false)}>
          <div className="history">
            <h2>{`들어왔던 플레이어 ${history.length}명`}</h2>
            <input className="input player-find" value={findPlayer} onChange={(e) => setFindPlayer(e.target.value)} placeholder="이름 찾기" autoFocus />
            <div className="history-grid">
              {history
                .filter((h) => h.name.toLowerCase().includes(findPlayer.trim().toLowerCase()))
                .map((h) => (
                  <button className="history-card" key={h.name} title={`${h.name} 정보 보기`} onClick={() => setOpenPlayer(h.name)}>
                    <McHead name={h.name} />
                    <span className="history-text">
                      <b>{h.name}</b>
                      <span className={h.online ? 'history-on' : 'hint'}>{h.online ? '접속 중' : ago(h.lastSeen)}</span>
                    </span>
                  </button>
                ))}
            </div>
            <div className="actions">
              <button className="btn" onClick={() => setShowHistory(false)}>
                닫기
              </button>
            </div>
          </div>
        </Modal>
      )}
      {askBanMany && (
        <Confirm
          title={`${sel.length}명을 차단할까요?`}
          body="차단하면 서버에서 내보내지고 다시 들어올 수 없어요. 나중에 차단 목록에서 풀 수 있어요."
          confirmText="차단하기"
          danger
          onCancel={() => setAskBanMany(false)}
          onConfirm={() => {
            setAskBanMany(false)
            void actMany((name) => ({ type: 'ban', name }), `${sel.length}명을 차단했어요`)
          }}
        />
      )}
      {askBan && (
        <Confirm
          title={`${askBan}님을 차단할까요?`}
          body="차단하면 서버에서 내보내지고 다시 들어올 수 없어요. 나중에 차단 목록에서 풀 수 있어요."
          confirmText="차단하기"
          danger
          onCancel={() => setAskBan(null)}
          onConfirm={() => {
            act({ type: 'ban', name: askBan }, `${askBan}님을 차단했어요`)
            setAskBan(null)
          }}
        />
      )}
      {openPlayer && (
        <PlayerDialog
          folderPath={folderPath}
          record={history.find((h) => h.name === openPlayer) ?? { name: openPlayer, online: info.players.some((p) => p.name === openPlayer), firstSeen: Date.now(), lastSeen: Date.now(), joins: 1, playMs: 0 }}
          running={running}
          act={act}
          onClose={() => setOpenPlayer(null)}
        />
      )}
    </div>
  )
}
