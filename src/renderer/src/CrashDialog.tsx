import { AlertOctagon, FileText, Send } from 'lucide-react'
import { useState } from 'react'
import type { CrashAnalysis } from '../../shared-types'
import { Modal } from './ui'

interface Props {
  name: string
  folderPath: string
  analysis: CrashAnalysis
  onClose: () => void
}

// 튕긴 원인만 알려 준다. 고치는 것은 사용자가 직접 한다
export default function CrashDialog({ name, folderPath, analysis, onClose }: Props) {
  const a = analysis
  const canReport = !!a.unknown && !folderPath.startsWith('remote:') // 친구가 공유해 준 서버는 로그가 이 컴퓨터에 없다
  const [showDetail, setShowDetail] = useState(false)

  // 제보 창을 이 서버의 로그가 골라진 채로 연다 (보내기 전에 내용을 볼 수 있다)
  const report = (): void => {
    sessionStorage.setItem('bugServer', folderPath)
    sessionStorage.setItem('bugTitle', `서버가 튕겼어요 (${name})`)
    onClose()
    window.dispatchEvent(new Event('open-bug-report'))
  }

  return (
    <Modal onClose={onClose}>
      <div className="crash">
        <div className="crash-head">
          <div className="crash-icon">
            <AlertOctagon size={24} />
          </div>
          <div>
            <span className="hint">{name} 서버가 튕겼어요</span>
            <h2>{a.title}</h2>
          </div>
        </div>

        <section>
          <div className="label">원인</div>
          {/* 줄마다 따로 그려야 번역도 줄마다 된다 */}
          {a.cause.split('\n').map((line, i) => (
            <p className="crash-cause" key={i}>
              {line}
            </p>
          ))}
        </section>

        {canReport && <p className="hint">앱이 원인을 찾지 못했어요. 제보해 주면 이 서버의 로그가 같이 가서 원인을 찾을 수 있어요.</p>}

        {a.excerpt && (
          <section>
            <button className="btn ghost sm" onClick={() => setShowDetail((v) => !v)}>
              {showDetail ? '오류 내용 숨기기' : '오류 내용 보기'}
            </button>
            {showDetail && <pre className="crash-excerpt">{a.excerpt}</pre>}
          </section>
        )}

        <div className="actions">
          {a.reportPath && (
            <button className="btn" onClick={() => window.api.openCrashReport(folderPath, a.reportPath!)}>
              <FileText size={16} />
              크래시 보고서
            </button>
          )}
          {canReport ? (
            <>
              <button className="btn" onClick={onClose}>
                닫기
              </button>
              <button className="btn primary" onClick={report} autoFocus>
                <Send size={16} />
                제보하기
              </button>
            </>
          ) : (
            <button className="btn primary" onClick={onClose} autoFocus>
              확인
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
