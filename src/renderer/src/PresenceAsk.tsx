import { useEffect, useState } from 'react'
import { Modal, useToast } from './ui'
import { cleanError } from './util'

// 디스코드가 켜져 있는 컴퓨터에서 서버가 처음 켜졌을 때, 프로필에 띄울지 한 번만 묻는다 (나중에 앱 설정에서 바꿀 수 있다)
export default function PresenceAsk() {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  useEffect(
    () =>
      window.api.onServerEvent((e) => {
        if (e.type === 'status' && e.state === 'running') window.api.shouldAskPresence().then((ask) => ask && setOpen(true), () => undefined)
      }),
    []
  )
  if (!open) return null
  const answer = (on: boolean) => {
    setOpen(false)
    window.api.setAppSettings({ discordPresence: on }).catch((e) => toast(cleanError(e), 'error'))
  }
  return (
    <Modal onClose={() => answer(false)}>
      <h2>디스코드에 "MC CubePanel 하는 중"을 띄울까요?</h2>
      <p className="body">내 디스코드 프로필에 서버 종류와 버전, 접속한 사람 수, 켠 시간이 보여요. 서버 이름과 주소는 보이지 않아요. 앱 설정에서 언제든 바꿀 수 있어요.</p>
      <div className="actions">
        <button className="btn" onClick={() => answer(false)}>
          괜찮아요
        </button>
        <button className="btn primary" onClick={() => answer(true)}>
          띄우기
        </button>
      </div>
    </Modal>
  )
}
