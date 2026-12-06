import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { CrashAnalysis } from '../../shared-types'
import CrashDialog from './CrashDialog'

// 서버가 튕겨서 앱이 자동으로 다시 켰을 때, 서버 화면 위에 남겨 두는 안내.
// 알림(토스트)은 금방 사라져서 "그냥 닫혔다 열렸다"로만 느끼기 쉽다. 원인을 바로 볼 수 있게 남겨 둔다
interface Restart {
  at: number
  count: number // 앱을 켠 뒤 이 서버가 튕겨서 다시 켜진 횟수
  analysis: CrashAnalysis
}

// 다른 서버를 보다가 돌아와도 1분 동안은 남아 있게 화면 바깥에 둔다
const restarts = new Map<string, Restart>()
const dismissed = new Set<string>()
let listening = false
const subscribers = new Set<() => void>()
function listen(): void {
  if (listening) return
  listening = true
  window.api.onServerEvent((e) => {
    if (e.type !== 'crashed' || !e.restarting) return
    restarts.set(e.folderPath, { at: Date.now(), count: (restarts.get(e.folderPath)?.count ?? 0) + 1, analysis: e.analysis })
    dismissed.delete(e.folderPath)
    subscribers.forEach((f) => f())
  })
}

const SHOW_MS = 60_000 // 1분 뒤에 알아서 사라진다

const timeOf = (t: number): string => new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })

export default function CrashRestartNotice({ folderPath, name }: { folderPath: string; name: string }) {
  const [, rerender] = useState(0)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    listen()
    const f = (): void => rerender((n) => n + 1)
    subscribers.add(f)
    return () => void subscribers.delete(f)
  }, [])
  const r = restarts.get(folderPath)
  const left = r ? r.at + SHOW_MS - Date.now() : 0
  // 사라질 때가 되면 다시 그려서 치운다
  useEffect(() => {
    if (left <= 0) return
    const t = setTimeout(() => rerender((n) => n + 1), left + 50)
    return () => clearTimeout(t)
  }, [left > 0, r?.at]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!r || (!open && (dismissed.has(folderPath) || left <= 0))) return null // 원인 창을 열어 둔 동안은 1분이 지나도 닫지 않는다
  const showBanner = !dismissed.has(folderPath) && left > 0
  return (
    <>
      {showBanner && (
      <div className="banner crash-restart-banner">
        <span style={{ flex: 1 }}>
          {r.count > 1 ? `${timeOf(r.at)}에 서버가 튕겨서 자동으로 다시 켰어요 (앱을 켠 뒤 ${r.count}번째)` : `${timeOf(r.at)}에 서버가 튕겨서 자동으로 다시 켰어요`} · {r.analysis.title}
        </span>
        <button className="btn sm" onClick={() => setOpen(true)}>
          원인 보기
        </button>
        <button
          className="btn sm ghost icon"
          aria-label="닫기"
          onClick={() => {
            dismissed.add(folderPath)
            rerender((n) => n + 1)
          }}
        >
          <X size={14} />
        </button>
      </div>
      )}
      {open && <CrashDialog name={name} folderPath={folderPath} analysis={r.analysis} onClose={() => setOpen(false)} />}
    </>
  )
}
