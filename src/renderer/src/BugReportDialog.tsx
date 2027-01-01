import { Paperclip, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { BugFile, MyBugReport, ServerListItem } from '../../shared-types'
import DiscordLogo from './DiscordLogo'
import DropZone from './DropZone'
import { Confirm, Modal, useToast } from './ui'
import { cleanError, readStored } from './util'

const MAX_FILES = 10
const mb = (n: number) => (n / 1024 / 1024).toFixed(1)

// 튕김 창에서 넘어올 때 미리 채울 값 (한 번 쓰고 지운다)
const takeOnce = (key: string): string => {
  const v = sessionStorage.getItem(key) ?? ''
  if (v) setTimeout(() => sessionStorage.removeItem(key), 1000) // 개발 모드에서는 화면을 두 번 그려서 바로 지우면 두 번째가 비어 버린다
  return v
}

// 버그 제보: 앱 안에서 바로 보낸다 (사진·영상 첨부 가능, 앱 버전·윈도우 정보는 자동)
export default function BugReportDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast()
  const [title, setTitle] = useState(() => takeOnce('bugTitle'))
  const [details, setDetails] = useState('')
  const [files, setFiles] = useState<BugFile[]>([])
  const [sending, setSending] = useState(false)
  const [mine, setMine] = useState<MyBugReport[]>([])
  const [tab, setTab] = useState<'new' | 'mine'>('new')
  const [openId, setOpenId] = useState<string | null>(null) // 눌러서 자세히 보는 제보
  const open = mine.find((r) => r.id === openId) ?? null
  // 서버 로그 첨부: 마지막으로 본 서버의 로그를 같이 보낸다 (처음부터 켜 두고, 원하지 않으면 끈다. 보내기 전에 내용을 볼 수 있다)
  const [servers, setServers] = useState<ServerListItem[]>([])
  const [logOn, setLogOn] = useState(true)
  const [logServer, setLogServer] = useState('')
  const [logPreview, setLogPreview] = useState<{ text: string; lines: number } | null>(null)
  const [logError, setLogError] = useState('')
  useEffect(() => {
    window.api.listServers().then((list) => {
      const mine = list.filter((s) => !s.remote)
      setServers(mine)
      const last = takeOnce('bugServer') || readStored<string | null>('lastServer', null)
      setLogServer(mine.find((s) => s.folderPath === last)?.folderPath ?? mine[0]?.folderPath ?? '')
    })
  }, [])
  useEffect(() => {
    setLogPreview(null)
    setLogError('')
    if (!logOn || !logServer) return
    let on = true
    window.api
      .bugLogPreview(logServer)
      .then((p) => on && setLogPreview(p))
      .catch((e) => on && setLogError(cleanError(e)))
    return () => {
      on = false
    }
  }, [logOn, logServer])

  // 내가 보낸 제보와 답장. 답장이 안 읽은 게 있으면 처음부터 그쪽을 보여 준다
  useEffect(() => {
    const load = () =>
      window.api.getMyBugReports().then((list) => {
        setMine(list)
        if (list.some((r) => r.replies.length > r.seen)) setTab('mine')
      })
    load()
    return window.api.onBugReplies(load)
  }, [])
  useEffect(() => {
    if (tab === 'mine') void window.api.markBugRepliesSeen()
  }, [tab, mine])

  const add = (more: BugFile[]) =>
    setFiles((cur) => {
      const next = [...cur]
      for (const f of more) if (!next.some((x) => x.path === f.path)) next.push(f)
      if (next.length > MAX_FILES) toast(`파일은 ${MAX_FILES}개까지 넣을 수 있어요`, 'error')
      return next.slice(0, MAX_FILES)
    })

  async function pick() {
    try {
      add(await window.api.pickBugFiles())
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  async function dropped(list: FileList) {
    const ok: BugFile[] = []
    for (const f of Array.from(list)) {
      try {
        ok.push(await window.api.bugFileInfo(f))
      } catch (e) {
        toast(cleanError(e), 'error')
      }
    }
    add(ok)
  }

  async function send() {
    setSending(true)
    try {
      await window.api.sendBugReport(
        title,
        details,
        files.map((f) => f.path),
        logOn && logServer && !logError ? logServer : undefined // 로그를 못 읽으면 로그 없이 보낸다
      )
      toast('제보를 보냈어요. 고마워요!')
      onClose()
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setSending(false)
    }
  }

  // 내 제보 목록·자세히 보기 창을 새 제보 창과 같은 크기로 보여 주려고, 새 제보 창의 높이를 기억해 둔다
  const titleRef = useRef<HTMLHeadingElement>(null)
  const rememberNewHeight = () => {
    if (tab !== 'new') return
    const h = titleRef.current?.closest('.modal')?.getBoundingClientRect().height
    if (h) document.documentElement.style.setProperty('--bug-h', `${Math.round(h)}px`)
  }

  return (
    <Modal onClose={sending ? undefined : onClose}>
      <h2 ref={titleRef}>문의/버그 제보</h2>
      {mine.length > 0 && (
        <div className="seg bug-tabs">
          <button className={tab === 'new' ? 'active' : ''} onClick={() => setTab('new')}>
            새 제보
          </button>
          <button className={tab === 'mine' ? 'active' : ''} onClick={() => (rememberNewHeight(), setTab('mine'))}>
            {`내 제보 (${mine.length})`}
          </button>
        </div>
      )}
      {tab === 'mine' ? (
        <>
          <div className="bug-mine">
            {mine.map((r) => (
              <button key={r.id} className="bug-mine-item" onClick={() => {
                setOpenId(r.id)
                void window.api.refreshBugReplies() // 첨부 파일 주소가 막혔을 수 있어서 새로 받는다
              }}>
                <div className="bug-mine-head">
                  <b>{r.title}</b>
                  <span className="hint">{new Date(r.sentAt).toLocaleDateString()}</span>
                </div>
                {r.replies.length ? (
                  r.replies.map((x, i) => (
                    <div key={x.id} className={`bug-reply ${i >= r.seen ? 'new' : ''}`}>
                      <span className="bug-reply-from">{'개발자 답장'}</span>
                      {x.text}
                    </div>
                  ))
                ) : (
                  <p className="hint">{'아직 답장이 없어요. 답장이 오면 알려 드려요.'}</p>
                )}
              </button>
            ))}
          </div>
          <div className="actions">
            <button className="btn primary" onClick={onClose}>
              닫기
            </button>
          </div>
        </>
      ) : (
        <>
      <DropZone label="놓으면 첨부해요 (사진·영상)" onFiles={dropped} disabled={sending}>
        <div className="bug-report">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="한 줄 요약 (예: 모드 설치가 안 돼요)" autoFocus maxLength={200} />
          <span className="hint bug-count">{`${title.length}/200`}</span>
          <textarea
            className="input"
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            rows={7}
            maxLength={4000}
            placeholder={'무엇을 하다가 어떻게 됐는지 적어 주세요.\n예: Fabric 1.21 서버에서 모드를 설치하니 서버가 켜지지 않아요.'}
          />
          <span className="hint bug-count">{details.trim().length < 10 ? '어떤 상황인지 10자 이상 적어 주세요. 자세할수록 빨리 고칠 수 있어요.' : `${details.length}/4000`}</span>
          <div className="bug-files">
            {files.map((f) => (
              <span key={f.path} className="bug-file">
                <span className="name">{f.name}</span>
                <span className="size">{mb(f.size)}MB</span>
                <button onClick={() => setFiles((cur) => cur.filter((x) => x.path !== f.path))} aria-label="빼기" disabled={sending}>
                  <X size={13} />
                </button>
              </span>
            ))}
            <button className="btn sm ghost" onClick={pick} disabled={sending || files.length >= MAX_FILES}>
              <Paperclip size={14} />
              사진·영상 첨부
            </button>
          </div>
          {servers.length > 0 && (
            <div className="bug-log">
              <label className="mp-check">
                <input type="checkbox" checked={logOn} onChange={(e) => setLogOn(e.target.checked)} disabled={sending} />
                <span>서버 로그도 함께 보내기</span>
              </label>
              {logOn && (
                <>
                  <div className="bug-log-label">오류가 난 서버</div>
                  <select className="input" value={logServer} onChange={(e) => setLogServer(e.target.value)} disabled={sending}>
                    {servers.map((s) => (
                      <option key={s.folderPath} value={s.folderPath}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  {logError && <p className="error-text">{logError}</p>}
                  {logPreview && (
                    <details>
                      <summary>{`보낼 내용 보기 (${logPreview.lines}줄)`}</summary>
                      <textarea className="input bug-log-preview" readOnly value={logPreview.text} rows={8} />
                    </details>
                  )}
                </>
              )}
            </div>
          )}
          <p className="hint bug-foot">앱 버전과 윈도우 정보가 같이 보내져요. 사진·영상은 파일당 4MB까지예요. 답장이 오면 알려 드려요.</p>
          <div className="bug-discord">
            <span>디스코드 서버에 가입하면 더 빨리 답변을 받을 수 있어요.</span>
            <button className="btn sm" onClick={() => window.api.openExternal('https://discord.gg/Z6EdhRP9Ep')}>
              <DiscordLogo />
              디스코드 서버 가입
            </button>
          </div>
        </div>
      </DropZone>
      <div className="actions">
        <button className="btn" onClick={onClose} disabled={sending}>
          취소
        </button>
        <button className="btn primary" onClick={send} disabled={sending || details.trim().length < 10}>
          {sending && <span className="spinner" />}
          {sending ? '보내는 중…' : '보내기'}
        </button>
      </div>
        </>
      )}
      {open && <ReportDetail report={open} onClose={() => setOpenId(null)} />}
    </Modal>
  )
}

// 내가 보낸 제보 하나: 왼쪽 질문, 오른쪽 답장 (버그 제보 창과 알림함이 같이 쓴다)
export function ReportDetail({ report, onClose }: { report: MyBugReport; onClose: () => void }) {
  const toast = useToast()
  const [ask, setAsk] = useState(false)
  const [deleting, setDeleting] = useState(false)
  async function remove() {
    setDeleting(true)
    try {
      await window.api.deleteBugReport(report.id)
      toast('제보를 지웠어요')
      onClose()
    } catch (e) {
      toast(cleanError(e), 'error')
      setDeleting(false)
    }
  }
  return (
    <Modal onClose={onClose}>
      <div className="bug-detail">
        {/* 왼쪽: 내가 보낸 질문 / 오른쪽: 개발자 답장 */}
        <section>
          <h3>{'내 질문'}</h3>
          <div className="bug-scroll">
            <b className="bug-detail-title">{report.title}</b>
            <span className="hint">{new Date(report.sentAt).toLocaleString()}</span>
            {report.details && <div className="bug-question">{report.details}</div>}
          </div>
        </section>
        <section>
          <h3>{'답장'}</h3>
          <div className="bug-scroll">
            {report.replies.length ? (
              report.replies.map((x) => (
                <div key={x.id} className="bug-reply">
                  <span className="bug-reply-from">{new Date(x.at).toLocaleString()}</span>
                  {x.text}
                  {!!x.files?.length && <AttachedFiles files={x.files} />}
                </div>
              ))
            ) : (
              <p className="hint">{'아직 답장이 없어요. 답장이 오면 알려 드려요.'}</p>
            )}
          </div>
        </section>
      </div>
      <div className="actions">
        <button className="btn danger" onClick={() => setAsk(true)} disabled={deleting}>
          {deleting ? <span className="spinner" /> : null}
          삭제
        </button>
        <button className="btn primary" onClick={onClose}>
          닫기
        </button>
      </div>
      {ask && (
        <Confirm
          title="이 제보를 지울까요?"
          body="내 제보 목록에서 빠지고, 더 이상 답장을 받을 수 없어요."
          confirmText="삭제"
          danger
          onConfirm={() => (setAsk(false), void remove())}
          onCancel={() => setAsk(false)}
        />
      )}
    </Modal>
  )
}

// 디스코드 첨부 파일: 사진은 바로 보이고(누르면 크게), 영상은 재생, 그 밖의 파일은 눌러서 연다
export function AttachedFiles({ files }: { files: { url: string; name: string; type: string }[] }) {
  return (
    <div className="bug-files-in">
      {files.map((f) =>
        f.type.startsWith('image/') ? (
          <img key={f.url} src={f.url} alt={f.name} title={`${f.name} (눌러서 크게 보기)`} onClick={() => window.api.openExternal(f.url)} />
        ) : f.type.startsWith('video/') ? (
          <video key={f.url} src={f.url} controls />
        ) : (
          <button key={f.url} className="btn sm ghost" onClick={() => window.api.openExternal(f.url)}>
            <Paperclip size={13} />
            {f.name}
          </button>
        )
      )}
    </div>
  )
}
