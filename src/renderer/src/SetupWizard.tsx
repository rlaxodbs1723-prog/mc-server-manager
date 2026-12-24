import { AlertCircle, FolderInput, ImagePlus } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMouseBack } from './mouseback'
import { arclightLabel, SOFTWARE_INFO, type LoaderVersion, type McVersion, type SaveWorld, type Software } from '../../shared-types'
import Select from './Select'
import { DomainField, MemoryField } from './AddressMemory'
import { WorldSource } from './ImportWorldDialog'
import { useTasks } from './tasks'
import { Modal, SoftwareBadge } from './ui'
import { cleanError } from './util'

interface Props {
  software: Software
  crossplay?: boolean // Paper + 배드락 같이 접속 (Geyser가 맞는 버전만 고른다)
  existingNames: string[] // 이름이 겹치지 않게
  onClose: () => void
}

const LEVEL_TYPES = [
  { value: 'minecraft:normal', label: '기본' },
  { value: 'minecraft:flat', label: '평지' },
  { value: 'minecraft:large_biomes', label: '큰 바이옴' },
  { value: 'minecraft:amplified', label: '증폭 (높은 산)' }
]

// 폴더 이름으로 쓸 때 겹치는지 보기 위해 대소문자·앞뒤 공백을 무시한다
const norm = (s: string) => s.trim().toLowerCase()

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <label className="reset-row">
      <span>
        <b>{title}</b>
        {hint && <span className="hint">{hint}</span>}
      </span>
      {children}
    </label>
  )
}

function Switch({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <span className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
      <span />
    </span>
  )
}

// 서버 종류를 고르면 뜨는 창. 기본 정보 → 게임 방식 → 월드 → 접속 순서로 정하고 서버를 만든다.
export default function SetupWizard({ software, crossplay, existingNames, onClose }: Props) {
  const info = SOFTWARE_INFO[software]
  const isBuild = software === 'paper' || software === 'purpur'
  const bedrock = software === 'bedrock' // 배드락: 최신 버전 하나만, 로더·메모리·월드 가져오기 없음
  const rootRef = useRef<HTMLDivElement>(null)
  // 마우스 뒤로 버튼: 이전 단계로, 첫 단계면 닫기
  useMouseBack(rootRef, onClose)

  // 1단계: 기본 정보
  const [versions, setVersions] = useState<McVersion[]>([])
  const [arclightPreview, setArclightPreview] = useState<Set<string>>(new Set()) // Arclight: 시험판 빌드만 있는 마인크래프트 버전
  const [includeSnapshots, setIncludeSnapshots] = useState(false)
  const [version, setVersion] = useState('')
  const [loaderVersions, setLoaderVersions] = useState<LoaderVersion[] | null>(null) // null이면 불러오는 중
  const [loaderVersion, setLoaderVersion] = useState('')
  const [name, setName] = useState('')
  const [nameTouched, setNameTouched] = useState(false) // 직접 고쳤으면 버전을 바꿔도 이름을 덮어쓰지 않는다
  const [loadError, setLoadError] = useState('')
  const [icon, setIcon] = useState<{ path: string; preview: string } | null>(null) // 고른 서버 아이콘

  // 2~4단계
  const [levelType, setLevelType] = useState('minecraft:normal')
  const [structures, setStructures] = useState(true)
  const [seed, setSeed] = useState('')
  const [maxPlayers, setMaxPlayers] = useState('10')
  const [motd, setMotd] = useState('')
  const [onlineMode, setOnlineMode] = useState(true)
  const [hardcore, setHardcore] = useState(false)
  const [difficulty, setDifficulty] = useState('easy') // 배드락
  const [bedrockWorld, setBedrockWorld] = useState<string | null>(null) // 배드락: 가져올 .mcworld 파일
  const [domain, setDomain] = useState<{ domainName?: string; blocked: boolean }>({ blocked: false }) // 서버 주소 이름 (비워 두면 숫자 주소만)
  const [memoryMb, setMemoryMb] = useState<number | undefined>(undefined)

  const { tasks, startCreate } = useTasks()
  const [importWorld, setImportWorld] = useState<SaveWorld | null>(null)
  const [worldWaiting, setWorldWaiting] = useState(false) // 맵·월드를 고르는 중

  const taken = new Set([...existingNames, ...tasks.filter((t) => t.status === 'running').map((t) => t.options?.name ?? '')].map(norm))
  const uniqueName = (base: string) => {
    if (!taken.has(norm(base))) return base
    for (let i = 2; ; i++) if (!taken.has(norm(`${base} (${i})`))) return `${base} (${i})`
  }

  useEffect(() => {
    setLoadError('')
    if (bedrock) {
      window.api
        .getBedrockVersion()
        .then(setVersion)
        .catch((e) => setLoadError(cleanError(e)))
      return
    }
    Promise.all([window.api.getVersions(includeSnapshots), software === 'arclight' ? window.api.arclightMcVersions() : null, software === 'vanilla' ? null : window.api.loaderMcVersions(software)])
      .then(([all, arclight, supported]) => {
        // Arclight는 만든 버전만 고를 수 있다 (목록에 없는 새 버전이면 그대로 넣는다)
        const list = arclight ? arclight.map(({ id }) => all.find((v) => v.id === id) ?? { id, type: 'release' as const, url: '', releaseTime: '' }) : all
        // 이 구동기가 지원하지 않는 버전은 아예 보여 주지 않는다
        const ok = supported ? new Set(supported) : null
        const filtered = ok ? list.filter((v) => ok.has(v.id)) : list
        const listed = filtered.length ? filtered : list // 걸러서 하나도 안 남으면(목록이 이상할 때) 거르지 않는다
        const shown = crossplay ? listed.filter((v) => /^1\.(1[4-9]|[2-9]\d)/.test(v.id) || /^26\.[0-3](\D|$)/.test(v.id)) : listed
        setVersions(shown)
        setArclightPreview(new Set((arclight ?? []).filter((a) => !a.stable).map((a) => a.id)))
        // Arclight는 정식 빌드가 있는 가장 최신 버전을 먼저 고른다 (최신 마인크래프트는 시험판만 있을 때가 많다)
        const first = arclight?.find((a) => a.stable)?.id ?? shown[0]?.id ?? ''
        setVersion((v) => (shown.some((x) => x.id === v) ? v : first))
      })
      .catch((e) => setLoadError(`버전 목록을 불러오지 못했어요. 인터넷 연결을 확인해 주세요. (${cleanError(e)})`))
  }, [includeSnapshots])

  // 버전이 바뀌면 이름을 따라 바꾸고, 그 버전의 로더/빌드 목록을 불러온다
  useEffect(() => {
    if (!version) return
    if (!nameTouched) setName(uniqueName(`${info.label} ${version}`))
    if (software === 'vanilla' || bedrock) return
    let alive = true
    setLoaderVersions(null)
    setLoaderVersion('')
    window.api
      .getLoaderVersions(software, version)
      .then((list) => {
        if (!alive) return
        setLoaderVersions(list)
        setLoaderVersion(list[0]?.version ?? '')
      })
      .catch((e) => {
        if (!alive) return
        setLoaderVersions([])
        setLoadError(`${info.label} 정보를 불러오지 못했어요. (${cleanError(e)})`)
      })
    return () => {
      alive = false
    }
  }, [software, version]) // eslint-disable-line react-hooks/exhaustive-deps

  const unsupported = software !== 'vanilla' && loaderVersions !== null && loaderVersions.length === 0
  const nameTaken = taken.has(norm(name))
  const step1Ok = !!name.trim() && !nameTaken && !!version && !unsupported && (software === 'vanilla' || bedrock || !!loaderVersion)

  async function pickIcon() {
    const picked = await window.api.pickIconImage().catch(() => null)
    if (picked) setIcon(picked)
  }

  // 서버 만들기는 뒤에서 진행하고(오른쪽 위 팝업), 이 창은 바로 닫는다
  function create() {
    const serverName = name.trim()
    if (bedrock) {
      startCreate({
        name: serverName,
        software,
        mcVersion: version,
        iconFrom: icon?.path,
        properties: {
          gamemode: 'survival',
          difficulty,
          'level-seed': seed.trim(),
          'max-players': String(Math.min(200, Math.max(1, Math.round(Number(maxPlayers) || 10)))),
          'online-mode': String(onlineMode)
        },
        importWorldFrom: bedrockWorld ?? undefined,
        domainName: domain.domainName
      })
      return onClose()
    }
    startCreate({
      name: serverName,
      software,
      mcVersion: version,
      loaderVersion: software === 'vanilla' ? undefined : loaderVersion,
      iconFrom: icon?.path,
      properties: {
        gamemode: 'survival', // 게임 모드 선택은 없애고 서바이벌로 고정
        difficulty: hardcore && !importWorld ? 'hard' : 'easy', // 난이도는 서버를 만든 뒤 관리 탭에서 바꾼다. 하드코어는 어려움으로 고정된다
        hardcore: String(hardcore && !importWorld), // 하드코어는 새 월드를 만들 때만 (가져온 월드는 그 월드의 설정을 따른다)
        'level-type': levelType,
        'generate-structures': String(structures),
        'level-seed': seed.trim(),
        'max-players': String(Math.min(500, Math.max(1, Math.round(Number(maxPlayers) || 10)))),
        motd: motd.trim() || serverName,
        'online-mode': String(onlineMode)
      },
      importWorldFrom: importWorld?.path,
      crossplay: crossplay || undefined,
      memoryMb,
      domainName: domain.domainName
    })
    onClose()
  }

  return (
    <Modal onClose={onClose}>
      <div ref={rootRef} style={{ display: 'contents' }}>
        <div className="wizard-cols">
          <div className="wizard-col">
            <div className="wizard-title">
              {/* 눌러서 서버 아이콘(멀티플레이 목록에 보이는 그림) 고르기 */}
              <button
                type="button"
                className="wizard-icon"
                title={icon ? '아이콘 바꾸기 (오른쪽 클릭: 지우기)' : '서버 아이콘 고르기'}
                onClick={pickIcon}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setIcon(null)
                }}
              >
                <SoftwareBadge software={software} size={104} name={name} icon={icon?.preview} />
                <span className="wizard-icon-edit">
                  <ImagePlus size={16} />
                </span>
              </button>
              <div>
                {/* 입력하는 이름을 바로 보여 준다. 비어 있으면 종류 이름으로 */}
                <h2 className="wizard-name">{name.trim() || `${info.label} 서버`}</h2>
                <div className="wizard-image-actions">
                  <button type="button" className="btn sm" onClick={pickIcon}>
                    <ImagePlus size={16} />
                    {icon ? '이미지 변경' : '이미지 추가'}
                  </button>
                  {icon && (
                    <button type="button" className="btn sm ghost" onClick={() => setIcon(null)}>
                      삭제
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className="reset-fields">
              <div>
                <div className="label">서버 이름</div>
                <input
                  className="input"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value)
                    setNameTouched(true)
                  }}
                  maxLength={60}
                  autoFocus
                />
                {/* 같은 이름이 있어서 버튼이 안 눌리는 이유만 보여 준다 */}
                {nameTaken && (
                  <p className="error-text" style={{ marginTop: 6 }}>
                    같은 이름의 서버가 이미 있음. 다른 이름 입력 필요
                  </p>
                )}
              </div>
              <div>
                <div className="label">서버 설명</div>
                <input
                  className="input"
                  style={{ height: 42 }}
                  value={motd}
                  placeholder={name.trim()}
                  onChange={(e) => setMotd(e.target.value)}
                  maxLength={60}
                />
              </div>
              {bedrock && (
                <div>
                  <div className="label">버전</div>
                  <input className="input" style={{ userSelect: 'none', pointerEvents: 'none' }} tabIndex={-1} readOnly value={version ? `${version} (최신)` : '불러오는 중…'} />
                </div>
              )}
              {!bedrock && (
                <div>
                  <div className="label">마인크래프트 버전</div>
                  <Select
                    value={version}
                    onChange={setVersion}
                    disabled={!versions.length}
                    placeholder="불러오는 중…"
                    searchPlaceholder="버전 검색"
                    options={versions.map((v, i) => ({
                      value: v.id,
                      label: v.id,
                      tag: arclightPreview.has(v.id) ? '시험판만' : v.type === 'snapshot' ? '스냅샷' : i === 0 ? '최신' : undefined
                    }))}
                  />
                </div>
              )}
              {software !== 'vanilla' && !bedrock && (
                <div>
                  <div className="label">{isBuild ? `${info.label} 빌드` : `${info.label} 버전`}</div>
                  <Select
                    value={loaderVersion}
                    onChange={setLoaderVersion}
                    disabled={!loaderVersions?.length}
                    placeholder={loaderVersions === null ? '불러오는 중…' : '지원하는 버전 없음'}
                    searchPlaceholder="버전 검색"
                    options={(loaderVersions ?? []).map((l, i) => ({
                      value: l.version,
                      label: isBuild ? `#${l.version}` : software === 'arclight' ? arclightLabel(l.version) : l.version,
                      tag: !l.stable ? (software === 'arclight' ? '시험판' : '베타') : i === 0 ? '추천' : undefined
                    }))}
                  />
                </div>
              )}
              {!bedrock && (
                <label className="check-row">
                  <span className="switch">
                    <input type="checkbox" checked={includeSnapshots} onChange={(e) => setIncludeSnapshots(e.target.checked)} />
                    <span />
                  </span>
                  스냅샷도 보여 주기
                </label>
              )}
              {unsupported && (
                <div className="notice-box">
                  <AlertCircle size={18} />
                  {info.label}은(는) 마인크래프트 {version}을(를) 지원하지 않음. 다른 버전 선택 필요
                </div>
              )}
              {loadError && <p className="error-text">{loadError}</p>}
              <DomainField onChange={setDomain} />
              <div>
                <div className="label">
                  최대 인원 <span className="muted">{bedrock ? '1 ~ 200' : '1 ~ 500'}</span>
                </div>
                <div className="num-input">
                  <input
                    type="number"
                    className="input"
                    style={{ width: '100%' }}
                    value={maxPlayers}
                    min={1}
                    max={500}
                    onChange={(e) => setMaxPlayers(e.target.value)}
                    onBlur={() => setMaxPlayers(String(Math.min(500, Math.max(1, Math.round(Number(maxPlayers) || 10)))))}
                  />
                  <span>명</span>
                </div>
              </div>
            </div>
          </div>
          <div className="wizard-col">
            {bedrock ? (
              <div className="wizard-section">
                <div className="reset-fields">
                  <div>
                    <div className="label">난이도</div>
                    <Select
                      value={difficulty}
                      onChange={setDifficulty}
                      options={[
                        { value: 'peaceful', label: '평화로움' },
                        { value: 'easy', label: '쉬움' },
                        { value: 'normal', label: '보통' },
                        { value: 'hard', label: '어려움' }
                      ]}
                    />
                  </div>
                  <div>
                    <div className="label">시드</div>
                    <input className="input" value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="비우면 무작위" maxLength={64} disabled={!!bedrockWorld} />
                  </div>
                  <div>
                    <div className="label">내 월드 가져오기</div>
                    <div className="wizard-image-actions">
                      <button
                        type="button"
                        className="btn sm"
                        onClick={async () => {
                          const file = await window.api.pickBedrockWorld().catch(() => null)
                          if (file) setBedrockWorld(file)
                        }}
                      >
                        <FolderInput size={16} />
                        {bedrockWorld ? '다른 파일 고르기' : '.mcworld 고르기'}
                      </button>
                      {bedrockWorld && (
                        <button type="button" className="btn sm ghost" onClick={() => setBedrockWorld(null)}>
                          삭제
                        </button>
                      )}
                    </div>
                    {bedrockWorld && (
                      <p className="hint" title={bedrockWorld} style={{ marginTop: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {bedrockWorld.split(/[\\/]/).pop()}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="wizard-world">
                <WorldSource serverVersion={version} picked={importWorld} onChange={setImportWorld} onWaiting={setWorldWaiting}>
                  <div className="reset-fields">
                    <div>
                      <div className="label">월드 종류</div>
                      <Select value={levelType} onChange={setLevelType} options={LEVEL_TYPES} />
                    </div>
                    <Row title="구조물 만들기">
                      <Switch checked={structures} onChange={setStructures} />
                    </Row>
                    <Row title="하드코어" hint="죽으면 부활 불가">
                      <Switch checked={hardcore} onChange={setHardcore} />
                    </Row>
                    <div>
                      <div className="label">시드</div>
                      <input className="input" value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="비우면 무작위" maxLength={64} />
                    </div>
                  </div>
                </WorldSource>
              </div>
            )}
            <div className="wizard-section">
              <div className="reset-fields">
                <Row
                  title={bedrock ? 'Xbox 로그인 필요' : '정품 인증'}
                  hint={bedrock ? '켜면 Xbox 계정으로 로그인한 사람만 입장 가능' : '켜면 정품 계정만 입장 가능, 끄면 스킨 비활성화'}
                >
                  <Switch checked={onlineMode} onChange={setOnlineMode} />
                </Row>
                {!bedrock && <MemoryField onChange={setMemoryMb} />}
              </div>
            </div>
          </div>
        </div>

        <div className="actions">
          <button className="btn" onClick={onClose}>
            취소
          </button>
          <button
            className="btn primary"
            onClick={create}
            disabled={!step1Ok || domain.blocked || (!bedrock && worldWaiting)}
            title={!bedrock && worldWaiting ? '가져올 월드를 고르거나 맵을 다 받은 뒤에 만들 수 있어요' : undefined}
          >
            서버 만들기
          </button>
        </div>
      </div>
    </Modal>
  )
}
