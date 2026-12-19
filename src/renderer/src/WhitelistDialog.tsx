import McHead from './McHead'
import { List, UserPlus } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { WhitelistInfo } from '../../shared-types'
import { Empty, Modal, useToast } from './ui'
import { cleanError } from './util'

// 화이트리스트 켜기/끄기와 목록 관리. 바꾸는 즉시 저장되고, 켜진 서버에는 바로 적용된다.
// 관리 탭에서 쓴다.
export function WhitelistPanel({ folderPath, autoFocus }: { folderPath: string; autoFocus?: boolean }) {
  const toast = useToast()
  const [info, setInfo] = useState<WhitelistInfo | null>(null)
  const [showList, setShowList] = useState(false) // 목록은 창으로만 본다
  const [name, setName] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')

  const load = () => window.api.getWhitelist(folderPath).then(setInfo)
  useEffect(() => {
    load()
  }, [folderPath]) // eslint-disable-line react-hooks/exhaustive-deps

  async function toggle(enabled: boolean) {
    try {
      await window.api.setWhitelistEnabled(folderPath, enabled)
      await load()
      toast(enabled ? '화이트리스트를 켰어요' : '화이트리스트를 껐어요')
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setAdding(true)
    setError('')
    try {
      const p = await window.api.addWhitelist(folderPath, name)
      setName('')
      await load()
      toast(`${p.name}님을 추가했어요`)
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setAdding(false)
    }
  }

  async function remove(player: string) {
    try {
      await window.api.removeWhitelist(folderPath, player)
      await load()
      toast(`${player}님을 뺐어요`)
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  if (!info) return <p className="hint">불러오고 있어요…</p>
  return (
    <>
      <label className="check-row agree" style={{ marginTop: 4, justifyContent: 'space-between' }}>
        <span>
          <b style={{ color: 'var(--text)' }}>화이트리스트 사용</b>
          <br />
          <span className="hint">켜면 목록에 있는 사람만 들어올 수 있어요.</span>
        </span>
        <span className="switch">
          <input type="checkbox" checked={info.enabled} onChange={(e) => toggle(e.target.checked)} />
          <span />
        </span>
      </label>

      <form className="wl-add" onSubmit={add}>
        <input
          className="input"
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setError('')
          }}
          placeholder="마인크래프트 닉네임"
          maxLength={16}
          autoFocus={autoFocus}
        />
        <button className="btn primary" style={{ height: 48 }} disabled={adding || !name.trim()}>
          {adding ? <span className="spinner" /> : <UserPlus size={16} />}
          추가
        </button>
      </form>
      {error && (
        <p className="error-text" style={{ marginTop: 8 }}>
          {error}
        </p>
      )}
      {!info.onlineMode && (
        <p className="hint" style={{ marginTop: 8 }}>
          정품 인증이 꺼져 있어서 닉네임만으로 추가돼요.
        </p>
      )}


      <button type="button" className="btn block wl-open" onClick={() => setShowList(true)}>
        <List size={16} />
        {`목록 보기 (${info.players.length}명)`}
      </button>

      {showList && (
      <Modal onClose={() => setShowList(false)}>
      <h2>{`화이트리스트 ${info.players.length}명`}</h2>
      <div className="wl-list">
        {info.players.length === 0 ? (
          <Empty title="아직 아무도 없어요" hint="닉네임을 넣어 허락할 플레이어를 추가해요." />
        ) : (
          info.players.map((p) => (
            <div className="wl-item" key={p.uuid}>
              <McHead name={p.name} size={32} />
              <span className="wl-name">{p.name}</span>
              <button className="btn sm ghost" onClick={() => remove(p.name)}>
                빼기
              </button>
            </div>
          ))
        )}
      </div>
      <div className="actions">
        <button className="btn" onClick={() => setShowList(false)}>
          닫기
        </button>
      </div>
      </Modal>
      )}
    </>
  )
}
