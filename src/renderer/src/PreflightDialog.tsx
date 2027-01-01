import { AlertTriangle, CheckCircle2, Download, Power, RefreshCw, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PreflightResult } from '../../shared-types'
import { Modal, useToast } from './ui'
import { cleanError } from './util'

const LOADER_NAME: Record<string, string> = { fabricloader: 'Fabric Loader', forge: 'Forge', neoforge: 'NeoForge' }

// 서버를 켜기 전 점검에서 걸린 것을 보여 주고, 그래도 켤지 묻는다
export default function PreflightDialog({ folderPath, result, onResult, onStart, onCancel, onFind }: { folderPath: string; result: PreflightResult; onResult: (r: PreflightResult) => void; onStart: () => void; onCancel: () => void; onFind: (modId: string) => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null) // 고치는 중인 항목
  const [missed, setMissed] = useState<string[]>([]) // 자동으로 못 고친 것 (찾기 버튼으로 바꾼다)
  const alive = useRef(true) // 고치는 중에 창을 닫았으면, 끝났을 때 다시 띄우지 않는다
  useEffect(() => {
    alive.current = true
    return () => void (alive.current = false)
  }, [])
  const wrong = result.wrong ?? []
  const clean = !result.missing.length && !result.duplicates.length && !wrong.length && !result.memory

  // 하나를 고치고 다시 점검한다 (설치한 모드가 또 다른 모드를 필요로 할 수 있다)
  async function fix(key: string, run: () => Promise<unknown>, stillBad: (r: PreflightResult) => boolean, badText = '이 서버에 맞는 버전을 찾지 못했어요. 직접 찾아서 넣어 주세요.') {
    setBusy(key)
    try {
      await run()
      if (!alive.current) return
      const r = await window.api.preflight(folderPath)
      if (!alive.current) return
      if (stillBad(r)) {
        setMissed((m) => [...m, key])
        toast(badText, 'error')
      }
      onResult(r)
    } catch (e) {
      setMissed((m) => [...m, key])
      toast(cleanError(e), 'error')
    } finally {
      setBusy(null)
    }
  }
  const needsIt = (r: PreflightResult, need: string): boolean => r.missing.some((m) => m.needs.includes(need))

  // 필요한 모드별로 묶는다: fabric-api ← Architectury, Balm 외 3개
  const byNeed = new Map<string, string[]>()
  for (const m of result.missing) for (const n of m.needs) byNeed.set(n, [...(byNeed.get(n) ?? []), m.mod])
  const addon = !!result.kind // 배드락은 애드온, 자바는 모드
  const names = (list: string[]): string => (list.length > 3 ? `${list.slice(0, 3).join(', ')} 외 ${list.length - 3}개` : list.join(', '))

  return (
    <Modal onClose={onCancel}>
      <h2>{clean ? '이제 켜도 돼요' : '켜기 전에 확인해 주세요'}</h2>
      <div className="body">{clean ? '찾은 문제를 모두 고쳤어요.' : '이대로 켜면 서버가 튕기거나 느릴 수 있어요.'}</div>
      <div className="preflight-list">
        {clean && (
          <div className="preflight-item ok">
            <CheckCircle2 size={16} />
            <div className="pf-text">
              <b>문제가 없어요</b>
            </div>
          </div>
        )}
        {[...byNeed].map(([need, by]) => {
          const off = need.endsWith(' (꺼져 있음)')
          const id = need.replace(' (꺼져 있음)', '')
          return (
            <div className="preflight-item" key={need}>
              <AlertTriangle size={16} />
              <div className="pf-text">
                <b>{addon ? (off ? `꺼 둔 애드온 "${id}"이(가) 필요해요` : `"${id}" 애드온이 없어요`) : off ? `꺼 둔 모드 "${id}"이(가) 필요해요` : `"${id}" 모드가 없어요`}</b>
                <span className="hint">{names(by)}에 필요해요.</span>
              </div>
              {!addon && !missed.includes(need) && (!off || result.offFiles?.[id]) && (
                <button
                  className="btn sm primary"
                  disabled={!!busy}
                  onClick={() => void fix(need, () => (off ? window.api.setModEnabled(folderPath, result.offFiles![id], true) : window.api.installModById(folderPath, id)), (r) => needsIt(r, need), '설치했지만 필요한 모드가 아니었어요. 모드 탭에서 확인하고 직접 찾아서 넣어 주세요.')}
                >
                  {busy === need ? <span className="spinner" /> : off ? <Power size={14} /> : <Download size={14} />}
                  {off ? '켜기' : '설치'}
                </button>
              )}
              {!addon && missed.includes(need) && (
                <button className="btn sm" onClick={() => onFind(id)} title="모드 탭에서 찾아요">
                  <Search size={14} />
                  찾기
                </button>
              )}
            </div>
          )
        })}
        {wrong.map((w) => {
          const key = `${w.mod}|${w.id}`
          const server = w.id === 'minecraft' ? '마인크래프트' : LOADER_NAME[w.id]
          return (
            <div className="preflight-item" key={key}>
              <AlertTriangle size={16} />
              <div className="pf-text">
                <b>{w.id === 'minecraft' ? `"${w.mod}"은(는) 다른 마인크래프트 버전용이에요` : server ? `"${w.mod}"에 맞는 ${server} 버전이 아니에요` : `"${w.id}" 모드의 버전이 안 맞아요`}</b>
                <span className="hint">{server ? `지금 서버: ${w.have} · 필요한 버전: ${w.range}` : `${w.mod}에 필요한 버전: ${w.range} · 지금: ${w.have}`}</span>
                {server && w.id !== 'minecraft' && <span className="hint">설정 → 버전에서 바꿀 수 있어요.</span>}
              </div>
              {w.file &&
                (missed.includes(key) ? (
                  <button className="btn sm" onClick={() => onFind(w.id === 'minecraft' ? w.mod : w.id)} title="모드 탭에서 찾아요">
                    <Search size={14} />
                    찾기
                  </button>
                ) : (
                  <button className="btn sm primary" disabled={!!busy} onClick={() => void fix(key, () => window.api.updateMods(folderPath, [w.file!]).then((u) => {
                    if (u.failed.length) throw new Error(u.failed.join(' / '))
                  }), (r) => !!r.wrong?.some((x) => `${x.mod}|${x.id}` === key))}>
                    {busy === key ? <span className="spinner" /> : <RefreshCw size={14} />}
                    맞는 버전 받기
                  </button>
                ))}
            </div>
          )
        })}
        {result.duplicates.map((d) => (
          <div className="preflight-item" key={d.files.join('|')}>
            <AlertTriangle size={16} />
            <div className="pf-text">
              <b>{addon ? `"${d.mod}" 애드온이 ${d.files.length}개 들어 있어요` : `"${d.mod}" 모드가 ${d.files.length}개 들어 있어요`}</b>
              <span className="hint">{addon ? `같은 애드온이 두 개 이상 있으면 서버가 켜지지 않을 수 있어요: ${d.files.join(', ')}` : `같은 모드가 두 개 이상 있으면 서버가 켜지지 않아요: ${d.files.join(', ')}`}</span>
            </div>
          </div>
        ))}
        {result.memory && (
          <div className="preflight-item">
            <AlertTriangle size={16} />
            <div className="pf-text">
              <b>메모리가 모자라요</b>
              <span className="hint">{result.memory}</span>
            </div>
          </div>
        )}
      </div>
      <div className="actions">
        <button className="btn" onClick={onCancel}>
          취소
        </button>
        <button className="btn primary" onClick={onStart} disabled={!!busy}>
          {clean ? '서버 켜기' : '그래도 켜기'}
        </button>
      </div>
    </Modal>
  )
}
