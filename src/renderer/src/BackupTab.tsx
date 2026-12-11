import { Archive, FolderOpen, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { BackupItem, BackupSettings } from '../../shared-types'
import Select from './Select'
import { Confirm, Empty, Modal, Skeleton, useToast } from './ui'
import { cleanError } from './util'
import { useTasks } from './tasks'

const size = (b: number): string =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)}GB` : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(0)}MB` : `${Math.max(1, Math.round(b / 1024))}KB`

const when = (t: number): string =>
  new Date(t).toLocaleString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' })

export default function BackupTab({ folderPath, serverOn }: { folderPath: string; serverOn: boolean }) {
  const toast = useToast()
  const { runJob, busyOf } = useTasks()
  const busy = busyOf(folderPath) // 오래 걸리는 작업은 타이틀바 작업 목록에도 보여 준다
  const [list, setList] = useState<BackupItem[] | null>(null)
  const [making, setMaking] = useState(false)
  const [restoring, setRestoring] = useState<BackupItem | null>(null)
  const [removing, setRemoving] = useState<BackupItem | null>(null)
  const [settings, setSettings] = useState<BackupSettings | null>(null)
  const [where, setWhere] = useState<{ now: string; custom: boolean; missing: boolean } | null>(null) // 백업이 저장되는 폴더 (모든 서버 공통)
  const [moving, setMoving] = useState(false)
  const loadWhere = () => window.api.getAppInfo().then((i) => setWhere({ now: i.backupFolderNow, custom: !!i.settings.backupFolder, missing: i.backupFolderMissing }), () => undefined)
  useEffect(() => {
    if (!folderPath.startsWith('remote:')) loadWhere()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderPath])
  const [pending, setPending] = useState<string | null>(null) // 고른 새 폴더 ('' 이면 기본 위치): 기존 백업을 옮길지 물어보는 중
  // 위치를 바꾼다. 옮기기를 고르면 모든 서버의 지금 백업이 새 위치로 가고, 진행 상황은 작업 목록에 보인다 (큰 백업은 시간이 걸린다)
  async function applyLocation(folder: string, moveExisting: boolean) {
    setPending(null)
    setMoving(true)
    try {
      await runJob(folderPath, moveExisting ? '백업 옮기기' : '백업 위치 바꾸기', moveExisting ? '옮겼어요' : '바꿨어요', async (report) => {
        const off = window.api.onServerEvent((e) => {
          if (e.type === 'backupMove') report({ message: e.message, done: e.done, total: e.total, unit: 'bytes' })
        })
        try {
          await window.api.changeBackupFolder(folder, moveExisting)
        } finally {
          off()
        }
      })
      toast(folder ? '백업 위치를 바꿨어요' : '백업 위치를 기본으로 되돌렸어요')
      await loadWhere()
      await load()
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setMoving(false)
    }
  }
  async function pickBackups() {
    const folder = await window.api.pickBackupFolder().catch(() => null)
    if (folder) setPending(folder)
  }
  const [startBackup, setStartBackup] = useState<boolean | null>(null) // 켜기 전에 자동 백업 (서버 설정의 자동 탭과 같은 값)
  useEffect(() => {
    window.api.getBackupSettings(folderPath).then(setSettings)
    window.api.getSettings(folderPath).then((s) => setStartBackup(s.automation.startBackup), () => setStartBackup(null))
  }, [folderPath])
  async function saveStartBackup(on: boolean) {
    setStartBackup(on)
    try {
      await window.api.saveSettings(folderPath, { automation: { startBackup: on } })
    } catch (e) {
      setStartBackup(!on)
      toast(cleanError(e), 'error')
    }
  }
  async function saveSettings(next: BackupSettings) {
    setSettings(next)
    try {
      await window.api.setBackupSettings(folderPath, next)
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  const load = () => window.api.listBackups(folderPath).then(setList).catch(() => setList([]))
  useEffect(() => {
    setList(null)
    load()
    // 켤 때 자동 백업·정기 백업처럼 이 화면 밖에서 백업이 생기거나 지워져도 목록을 다시 읽는다
    return window.api.onServerEvent((e) => {
      if (e.type === 'backups' && e.folderPath === folderPath) load()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderPath])

  async function make() {
    setMaking(true)
    try {
      await runJob(folderPath, '백업 만들기', '백업했어요', () => window.api.createBackup(folderPath))
      toast('백업했어요')
      load()
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setMaking(false)
    }
  }

  async function restore(b: BackupItem) {
    setRestoring(null)
    try {
      await runJob(folderPath, '백업으로 되돌리기', '되돌렸어요', () => window.api.restoreBackup(folderPath, b.id))
      toast(`${when(b.createdAt)} 월드로 되돌렸어요`)
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  async function remove(b: BackupItem) {
    setRemoving(null)
    try {
      await window.api.deleteBackup(folderPath, b.id)
      toast('백업을 휴지통으로 옮겼어요')
      load()
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  return (
    <div className="manage">
      <section className="manage-card">
        <header>
          <h3>
            <Archive size={18} />
            월드 백업
            {!!list?.length && <span className="hint">{`${list.length} · ${size(list.reduce((n, b) => n + b.sizeBytes, 0))}`}</span>}
          </h3>
          {where && !folderPath.startsWith('remote:') && (
            <div className="backup-where">
              <span className="where-path" title={where.now}>
                {where.now}
                {!where.custom && <span className="hint"> (기본)</span>}
              </span>
              <button className="btn sm ghost" disabled={moving || !!busy} onClick={pickBackups}>
                <FolderOpen size={15} />
                {moving ? '옮기는 중…' : '위치 바꾸기'}
              </button>
              {where.custom && (
                <button className="btn sm ghost" disabled={moving || !!busy} onClick={() => setPending('')}>
                  기본으로
                </button>
              )}
            </div>
          )}
          <div className="backup-actions">
            {/* 공유받은 서버의 백업 폴더는 방장 컴퓨터에 있어서 열 수 없다 */}
            {!folderPath.startsWith('remote:') && (
              <button className="btn icon ghost" onClick={() => window.api.openBackupFolder(folderPath)} title="백업 폴더 열기">
                <FolderOpen size={18} />
              </button>
            )}
            <button className="btn primary" onClick={make} disabled={making || !!busy} title={busy ? `${busy} 중이에요. 끝나면 할 수 있어요` : undefined}>
              {making ? <span className="spinner" /> : null}
              {making ? '백업하는 중…' : '지금 백업하기'}
            </button>
          </div>
        </header>
        {where?.missing && !folderPath.startsWith('remote:') && <p className="error-text">백업 폴더가 있는 드라이브를 찾을 수 없어요. 외장 드라이브를 다시 연결하거나 위치를 바꿔 주세요. 그동안은 백업이 저장되지 않아요.</p>}
        {settings && (
          <div className="backup-settings">
            <div>
              <div className="label">정기 백업</div>
              <Select
                value={String(settings.everyMin)}
                onChange={(v) => saveSettings({ ...settings, everyMin: Number(v) })}
                options={[
                  { value: '0', label: '안 함' },
                  { value: '10', label: '10분마다' },
                  { value: '30', label: '30분마다' },
                  { value: '60', label: '1시간마다' },
                  { value: '180', label: '3시간마다' },
                  { value: '360', label: '6시간마다' },
                  { value: '720', label: '12시간마다' },
                  { value: '1440', label: '하루마다' }
                ]}
              />
            </div>
            <div>
              <div className="label">자동 백업 남기는 개수</div>
              <Select
                value={String(settings.keep)}
                onChange={(v) => saveSettings({ ...settings, keep: Number(v) })}
                options={['5', '10', '20', '50', '100'].map((n) => ({ value: n, label: `최근 ${n}개` }))}
              />
            </div>
          </div>
        )}
        {startBackup !== null && (
          <label className="reset-row">
            <span>
              <b>켜기 전에 자동 백업</b>
              <span className="hint">월드가 커서 켜는 데 오래 걸리면 끌 수 있어요. 끄면 월드가 깨졌을 때 되돌릴 백업이 없을 수 있어요.</span>
            </span>
            <span className="switch">
              <input type="checkbox" checked={startBackup} onChange={(e) => saveStartBackup(e.target.checked)} />
              <span />
            </span>
          </label>
        )}
      </section>


      <section className="manage-card">
        {list === null ? (
          <Skeleton small count={3} />
        ) : !list.length ? (
          <Empty icon={<Archive size={22} />} title="아직 백업이 없어요" hint="서버를 켜면 자동으로 백업돼요. 지금 바로 만들 수도 있어요." />
        ) : (
          <div className="player-list">
            {list.map((b) => (
              <div className="player" key={b.id}>
                <div className="player-name">
                  <span className="n">{when(b.createdAt)}</span>
                  <span className="chip">{b.auto ? '자동' : '직접'}</span>
                  {b.note && <span className="hint">{b.note}</span>}
                  <span className="hint">{size(b.sizeBytes)}</span>
                </div>
                <button
                  className="btn"
                  onClick={() => setRestoring(b)}
                  disabled={serverOn || !!busy}
                  title={busy ? `${busy} 중이에요. 끝나면 할 수 있어요` : serverOn ? '서버를 끈 다음에 복원할 수 있어요' : '이 시점으로 되돌리기'}
                >
                  <RotateCcw size={15} />
                  복원
                </button>
                <button className="btn icon ghost" onClick={() => setRemoving(b)} disabled={!!busy} title={busy ? `${busy} 중이에요. 끝나면 할 수 있어요` : '백업 삭제'}>
                  <Trash2 size={17} />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {pending !== null && (
        <Modal onClose={() => setPending(null)}>
          <h2>{pending ? '백업 위치를 바꿀까요?' : '백업 위치를 기본으로 되돌릴까요?'}</h2>
          <div className="body">
            {pending && <p style={{ wordBreak: 'break-all' }}>{pending}</p>}
            <p>지금 있는 백업을 새 위치로 옮길까요? 백업이 많으면 오래 걸려요. 진행 상황은 위쪽 작업 목록에서 볼 수 있어요.</p>
            <p className="hint">"그냥 바꾸기"를 고르면 옛 백업은 옛 위치에 두고 앞으로 만드는 백업만 새 위치에 저장해요. (옛 백업은 목록에서 안 보여요)</p>
          </div>
          <div className="actions">
            <button className="btn" onClick={() => setPending(null)}>
              취소
            </button>
            <button className="btn" onClick={() => applyLocation(pending, false)}>
              그냥 바꾸기
            </button>
            <button className="btn primary" onClick={() => applyLocation(pending, true)} autoFocus>
              기존 백업 옮기기
            </button>
          </div>
        </Modal>
      )}
      {restoring && (
        <Confirm
          title="이 백업으로 되돌릴까요?"
          body={`${when(restoring.createdAt)} 월드로 되돌려요. 지금 월드는 휴지통으로 옮겨요.`}
          confirmText="되돌리기"
          danger
          onConfirm={() => restore(restoring)}
          onCancel={() => setRestoring(null)}
        />
      )}
      {removing && (
        <Confirm
          title="백업을 지울까요?"
          body={`${when(removing.createdAt)} 백업을 휴지통으로 옮겨요.`}
          confirmText="삭제"
          danger
          onConfirm={() => remove(removing)}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  )
}
