import { useEffect, useState } from 'react'
import { SOFTWARE_INFO, type DetectedServer, type Software } from '../../shared-types'
import DiscordLogo from './DiscordLogo'
import ImportServerDialog from './ImportServerDialog'
import ModpackDialog from './ModpackDialog'
import SetupWizard from './SetupWizard'
import { FolderInput, Monitor, Package, Smartphone, Users } from 'lucide-react'
import JoinShareDialog from './JoinShareDialog'
import LoginGate from './LoginGate'
import { Modal, SoftwareBadge, useToast } from './ui'
import { cleanError, IS_MAC } from './util'

// 만들기 화면에서 묶어 보여 줄 순서
const GROUPS: { label: string; items: Software[] }[] = [
  { label: '기본', items: IS_MAC ? ['vanilla'] : ['vanilla', 'bedrock'] }, // 배드락 서버 프로그램은 맥용이 없다
  { label: '플러그인 서버', items: ['paper', 'purpur'] },
  { label: '모드 서버', items: ['fabric', 'quilt', 'forge', 'neoforge'] },
  { label: '하이브리드 (모드+플러그인)', items: ['arclight'] }
]

interface Props {
  existingNames: string[]
}

// 서버 종류를 고르면 설정 창(SetupWizard)이 떠서 나머지를 정한다
export default function CreateServer({ existingNames }: Props) {
  const [picked, setPicked] = useState<Software | null>(null)
  const [crossplay, setCrossplay] = useState(false) // Paper·Purpur + 배드락 같이 접속
  const [choosing, setChoosing] = useState(false) // Java + Bedrock: Paper·Purpur 고르는 창
  const [tunnel, setTunnel] = useState(false) // playit 터널을 연결해 둠 (배드락은 UDP라 터널로 못 열린다)
  useEffect(() => {
    if (choosing) window.api.getAppInfo().then((i) => setTunnel(i.tunnelLinked)).catch(() => undefined)
  }, [choosing])
  const [modpack, setModpack] = useState(false)
  const [joining, setJoining] = useState(false)
  const toast = useToast()
  const [importing, setImporting] = useState<{ folder: string; detected: DetectedServer } | null>(null)

  // 폴더를 고르면 안을 살펴 종류·버전을 알아내고 가져오기 창을 연다
  async function pickImport() {
    const folder = await window.api.pickServerFolder().catch(() => null)
    if (!folder) return
    try {
      setImporting({ folder, detected: await window.api.detectServer(folder) })
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  return (
    <div className="create">
      <div className="beta-note">
        <div>
          <b>아직 초기 버전이라 버그가 있을 수 있어요</b>
          <span>쓰다가 이상한 점이 있으면 버그 제보를 많이 해 주세요. 보내 주신 제보로 빨리 고칠게요!</span>
        </div>
        <div className="beta-actions">
          <button className="btn sm" onClick={() => window.api.openExternal('https://discord.gg/Z6EdhRP9Ep')}>
            <DiscordLogo />
            디스코드 서버 가입
          </button>
          <button className="btn sm primary" onClick={() => window.dispatchEvent(new Event('open-bug-report'))}>
            버그 제보하기
          </button>
        </div>
      </div>

      <div>
        <h1 className="page-title">새 서버 만들기</h1>
        <p className="page-sub">어떤 서버를 만들지 골라 주세요. 나머지는 차근차근 안내해 드릴게요.</p>
      </div>

      <section>
        {GROUPS.map((g) => (
          <div className="sw-group" key={g.label}>
            <div className="sw-group-label">{g.label}</div>
            <div className="sw-grid">
              {g.items.map((s) => (
                <button key={s} className="sw-tile" onClick={() => { setCrossplay(false); setPicked(s) }}>
                  <SoftwareBadge software={s} size={40} />
                  <div>
                    <div className="t">{(SOFTWARE_INFO[s]?.label ?? String(s))}</div>
                  </div>
                </button>
              ))}
              {g.items.includes('paper') && (
                <button className="sw-tile" onClick={() => setChoosing(true)}>
                  <span className="sw-badge" style={{ width: 40, height: 40, borderRadius: 12, color: '#4ade80', background: '#4ade8024' }}>
                    <span style={{ position: 'relative', width: 32, height: 28, display: 'block' }}>
                      <Smartphone size={14} style={{ position: 'absolute', left: -1, top: 1 }} />
                      <svg width="32" height="28" viewBox="0 0 32 28" style={{ position: 'absolute', left: 0, top: 0 }} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                        <line x1="18" y1="4" x2="14" y2="24" />
                      </svg>
                      <Monitor size={14} style={{ position: 'absolute', right: -1, bottom: 2 }} />
                    </span>
                  </span>
                  <div>
                    <div className="t">Java + Bedrock</div>
                  </div>
                </button>
              )}
            </div>
          </div>
        ))}
        <div className="sw-group">
          <div className="sw-group-label">모드팩 · 가져오기</div>
          <div className="sw-grid">
            <button className="sw-tile" onClick={() => setModpack(true)}>
              <span className="sw-badge" style={{ width: 40, height: 40, borderRadius: 12, color: '#1bd96a', background: '#1bd96a24' }}>
                <Package size={22} />
              </span>
              <div>
                <div className="t">Modpack</div>
              </div>
            </button>
            <button className="sw-tile" onClick={pickImport}>
              <span className="sw-badge" style={{ width: 40, height: 40, borderRadius: 12, color: '#f5a524', background: '#f5a52424' }}>
                <FolderInput size={22} />
              </span>
              <div>
                <div className="t">기존 서버</div>
              </div>
            </button>
            {/* 친구가 공유해 준 서버를 초대 코드로 내 목록에 넣는다 */}
            <button className="sw-tile" onClick={() => setJoining(true)}>
              <span className="sw-badge" style={{ width: 40, height: 40, borderRadius: 12, color: '#5ab0ff', background: '#5ab0ff24' }}>
                <Users size={22} />
              </span>
              <div>
                <div className="t">공유받은 서버</div>
              </div>
            </button>
          </div>
        </div>
      </section>
      {joining && (
        <LoginGate onClose={() => setJoining(false)}>
          <JoinShareDialog onClose={() => setJoining(false)} />
        </LoginGate>
      )}
      {modpack && <ModpackDialog existingNames={existingNames} onClose={() => setModpack(false)} />}
      {importing && <ImportServerDialog folder={importing.folder} detected={importing.detected} existingNames={existingNames} onClose={() => setImporting(null)} />}

      {choosing && (
        <Modal onClose={() => setChoosing(false)}>
          <h2>어떤 서버로 만들까요?</h2>
          <div className="body">
            <p className="hint">배드락 에디션과 자바 에디션이 같이 들어올 수 있는 서버예요.</p>
            {tunnel && (
              <p className="error-text" style={{ fontWeight: 700, fontSize: 14.5, lineHeight: 1.5, marginTop: 10 }}>
                터널(playit)을 쓰면 배드락 에디션에서 못 들어와요. 공유기에서 19132 포트포워딩(TCP·UDP)을 해야 해요.
              </p>
            )}
            <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
              {(['paper', 'purpur'] as const).map((s) => (
                <button
                  key={s}
                  className="sw-tile"
                  style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap' }}
                  onClick={() => {
                    setChoosing(false)
                    setCrossplay(true)
                    setPicked(s)
                  }}
                >
                  <SoftwareBadge software={s} size={40} />
                  <div>
                    <div className="t">{SOFTWARE_INFO[s].label}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </Modal>
      )}
      {picked && (
        <SetupWizard
          key={`${picked}${crossplay}`}
          software={picked}
          crossplay={crossplay}
          existingNames={existingNames}
          onClose={() => setPicked(null)}
        />
      )}
    </div>
  )
}
