import { useEffect, useState } from 'react'
import { LogIn, LogOut, Play, RotateCcw, ShieldCheck, Skull, Square } from 'lucide-react'
import { DISCORD_KINDS, type DiscordHookView, type DiscordKind } from '../../shared-types'
import DiscordLogo from './DiscordLogo'
import { Modal, useToast } from './ui'
import { cleanError } from './util'

// 디스코드 알림: 바로 저장된다(저장하기 버튼과 따로). 웹후크 주소는 저장하면 화면에서 지우고 끝 네 글자만 보여 준다
export function DiscordRows({ folderPath }: { folderPath: string }) {
  const toast = useToast()
  const [view, setView] = useState<DiscordHookView | null>(null)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [changing, setChanging] = useState(false) // 연결된 주소를 다른 주소로 바꾸는 중

  useEffect(() => {
    window.api.getDiscordHook(folderPath).then(setView)
  }, [folderPath])

  async function apply(patch: { url?: string } & Partial<Record<DiscordKind, boolean>>, done?: string) {
    setBusy(true)
    try {
      setView(await window.api.setDiscordHook(folderPath, patch))
      if (patch.url !== undefined) {
        setUrl('')
        setChanging(false)
      }
      if (done) toast(done)
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  if (!view) return null
  const groups: { title: string; kinds: { key: DiscordKind; label: string; icon: typeof Play }[] }[] = [
    {
      title: '서버',
      kinds: [
        { key: 'start', label: '서버가 켜질 때', icon: Play },
        { key: 'stop', label: '서버가 꺼지거나 튕길 때', icon: Square },
        { key: 'restart', label: '자동 재시작·자동 고치기', icon: RotateCcw }
      ]
    },
    {
      title: '플레이어',
      kinds: [
        { key: 'join', label: '플레이어가 들어올 때', icon: LogIn },
        { key: 'leave', label: '플레이어가 나갈 때', icon: LogOut },
        { key: 'death', label: '플레이어가 죽었을 때', icon: Skull }
      ]
    },
    { title: '관리', kinds: [{ key: 'admin', label: '관리자 명령', icon: ShieldCheck }] }
  ]
  const every = (on: boolean) => apply(Object.fromEntries(DISCORD_KINDS.map((k) => [k, on])))
  return (
    <>
      <div className="setting-row" style={{ alignItems: 'flex-start' }}>
        <div className="setting-text">
          <div className="setting-label">디스코드 알림</div>
          <div className="setting-desc">
            서버가 켜지고 꺼질 때, 튕길 때, 플레이어가 들어오고 나갈 때 내 디스코드 채널에 알려 줘요. 디스코드에서 채널 설정 → 연동 → 웹후크 → 새 웹후크를 만들고 "웹후크 URL 복사"를 눌러 아래에 붙여 넣어요.
          </div>
          {/* 연결돼 있으면 주소 칸 대신 "연결됨"을 보여 준다. 다른 채널로 바꿀 때만 "변경"을 눌러 칸을 연다 */}
          {view.configured && !changing ? (
            <div className="discord-hook">
              <span className="discord-on-label">✅ 연결됨</span>
              <button className="btn sm" disabled={busy} onClick={() => setChanging(true)}>
                변경
              </button>
              <button className="btn sm ghost" disabled={busy} onClick={() => apply({ url: '' }, '디스코드 알림을 껐어요')}>
                해제
              </button>
            </div>
          ) : (
            <div className="discord-hook">
              <input
                className="input"
                type="password"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="웹후크 주소를 붙여 넣어요"
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
              />
              <button className="btn sm" disabled={busy || !url.trim()} onClick={() => apply({ url }, '디스코드 알림을 연결했어요')}>
                저장
              </button>
              {view.configured && (
                <button
                  className="btn sm ghost"
                  disabled={busy}
                  onClick={() => {
                    setChanging(false)
                    setUrl('')
                  }}
                >
                  취소
                </button>
              )}
            </div>
          )}
          {view.configured && (
            <div className="perm-editor discord-kinds">
              <div className="reset-row perm-every">
                <span>
                  <b>모든 알림</b>
                </span>
                <span className="perm-onoff">
                  <button className="btn sm" disabled={busy} onClick={() => every(true)}>
                    전체 켜기
                  </button>
                  <button className="btn sm ghost" disabled={busy} onClick={() => every(false)}>
                    전체 끄기
                  </button>
                </span>
              </div>
              {groups.map((g) => (
                <div className="perm-group" key={g.title}>
                  <div className="label">{g.title}</div>
                  <div className="discord-grid">
                  {g.kinds.map((k) => (
                    <label className="reset-row" key={k.key} title={k.key === 'admin' ? 'OP 주기·빼기, 밴, 화이트리스트, 추방, 게임 모드, 텔레포트, 아이템 주기' : undefined}>
                      <span>
                        <b>
                          <k.icon size={15} style={{ marginRight: 6, verticalAlign: -2 }} />
                          {k.label}
                        </b>
                      </span>
                      <span className="switch">
                        <input type="checkbox" checked={view[k.key]} disabled={busy} onChange={(e) => apply({ [k.key]: e.target.checked })} />
                        <span />
                      </span>
                    </label>
                  ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  )
}

// 서버 화면 위쪽의 디스코드 버튼을 누르면 뜨는 창 (설정 → 자동 탭 안의 같은 칸을 바로 열어 준다)
export function DiscordDialog({ folderPath, onClose }: { folderPath: string; onClose: () => void }) {
  return (
    <Modal onClose={onClose}>
      <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <DiscordLogo size={22} bare />
        디스코드 알림
      </h2>
      <DiscordRows folderPath={folderPath} />
      <div className="actions">
        <button className="btn primary" onClick={onClose}>
          닫기
        </button>
      </div>
    </Modal>
  )
}
