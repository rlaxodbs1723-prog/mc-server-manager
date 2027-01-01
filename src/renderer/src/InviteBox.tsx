import { AlertTriangle, Check, Copy, Info, Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { InviteStatus } from '../../shared-types'
import BedrockJoinHelp from './BedrockJoinHelp'
import DomainDialog from './DomainDialog'
import { Modal, useToast } from './ui'
import { cleanError, IS_MAC } from './util'

// playit 연결 안내 창은 앱을 켠 동안 한 번만 저절로 띄운다 (혼자 하는 사람에게 서버를 켤 때마다 뜨면 귀찮다. 빨간 표시를 누르면 언제든 뜬다)
let playitShown = false

// 서버 이름 아래 줄에 접속 주소를 작게 보여 준다 (복사·접속 확인 버튼 포함)
export default function InviteBox({ folderPath, bedrock = false }: { folderPath: string; bedrock?: boolean }) {
  const toast = useToast()
  const [invite, setInvite] = useState<InviteStatus>({ state: 'off' })
  const [help, setHelp] = useState(false)
  const [showJoin, setShowJoin] = useState(false) // 배드락 접속 방법 안내
  const [showDomain, setShowDomain] = useState(false) // 이름 주소 변경

  useEffect(() => {
    window.api.getInvite(folderPath).then(setInvite)
    return window.api.onServerEvent((e) => {
      if (e.type === 'invite' && e.folderPath === folderPath) setInvite(e.invite)
    })
  }, [folderPath])

  // 주소를 만들다가("준비 중") 빨간 "밖에서 접속할 수 없어요"로 바뀌면 누르지 않아도 원인과 해결법 창을 바로 띄운다.
  // 이미 빨간 상태인 서버 화면을 열 때는 띄우지 않는다 (화면을 열 때마다 창이 뜨면 귀찮다)
  // 서버가 켜진 뒤 저절로 하는 바깥 접속 확인("확인 중")에서 막힌 게 드러나 빨간 표시로 바뀔 때도 같다
  const prevState = useRef(invite.state)
  const prevChecking = useRef(false)
  const nowChecking = invite.state === 'open' && !!invite.checking
  useEffect(() => {
    if ((prevState.current === 'opening' || prevChecking.current) && invite.state === 'failed' && !folderPath.startsWith('remote:') && !(invite.needPlayit && playitShown)) {
      if (invite.needPlayit) playitShown = true
      setHelp(true)
    }
    prevState.current = invite.state
    prevChecking.current = nowChecking
  }, [invite.state, nowChecking])

  // "준비 중"이 오래 걸리면(공유기가 자동으로 안 열려서 직접 연 포트인지 확인하는 중) 이유를 알려 준다
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (invite.state !== 'opening') return
    const t = setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(t)
  }, [invite.state])

  if (invite.state === 'off') return null
  // 친구가 공유해 준 서버: 주소 보기·복사만 (주소 바꾸기·포트 확인·이 컴퓨터용 주소는 방장 쪽 일이다)
  const remote = folderPath.startsWith('remote:')
  // 서버 포트가 기본(25565)이 아니면 주소 뒤에 :포트를 붙여야 접속된다
  const defaultPort = bedrock ? 19132 : 25565
  const port = 'port' in invite ? invite.port : defaultPort
  const suffix = port === defaultPort ? '' : `:${port}`
  const localAddr = `${bedrock ? '127.0.0.1' : 'localhost'}${suffix}` // 배드락은 localhost 이름이 안 받아들여지는 경우가 있어 127.0.0.1을 쓴다
  const lanHint = invite.lan.length ? `같은 와이파이에서는 ${invite.lan.map((ip) => ip + suffix).join(', ')} · 이 컴퓨터에서는 ${localAddr}` : `이 컴퓨터에서는 ${localAddr}`

  if (invite.state === 'failed')
    return (
      <>
        <button className="invite-inline failed" onClick={() => !remote && setHelp(true)} title={invite.needPlayit ? (remote ? '방장 컴퓨터에서 playit을 연결해야 밖에서 들어올 수 있어요' : '눌러서 playit 연결하기. 연결해야 친구가 밖에서 들어올 수 있어요') : remote ? '방장 컴퓨터에서 밖으로 서버를 열지 못했어요' : '눌러서 원인과 해결법 보기'}>
          <AlertTriangle size={14} />
          {invite.needPlayit ? 'playit 연결 필요' : '밖에서 접속할 수 없어요'}
        </button>
        {help && <InviteHelp folderPath={folderPath} invite={invite} bedrock={bedrock} onClose={() => setHelp(false)} />}
      </>
    )
  if (invite.state === 'opening')
    return (
      <span className="invite-inline muted" title={lanHint}>
        <span className="spinner" />
        {slow ? '공유기에서 포트가 열려 있는지 확인하는 중이에요…' : '접속 주소 준비 중…'}
      </span>
    )

  const shown = invite.domain ?? invite.address
  const shownHost = bedrock ? shown.replace(/:\d+$/, '') : shown // 배드락은 주소와 포트를 나눠서 보여 준다
  const joinPort = Number(/:(\d+)$/.exec(shown)?.[1]) || port
  return (
    <span className={`invite-stack${!remote || (!bedrock && invite.bedrockJoin) ? ' has-sub' : ''}`}>
    <span className="invite-inline" title={`접속 주소${invite.domain ? ` (숫자 주소: ${invite.address})` : ''}\n${lanHint}`}>
      <b>{shownHost}</b>
      {invite.udpFailed?.length ? (
        <span
          className="name-bad"
          title={`공유기가 보이스챗 음성 포트(UDP ${invite.udpFailed.join(', ')})를 열어 주지 않았어요. 게임 접속은 되지만 이번에는 음성이 다른 집에서 안 될 수 있어요. 서버를 다시 켜면 음성은 CubePanel 중계로 연결돼요.`}
        >
          음성 포트 안 열림
        </span>
      ) : null}
      {invite.movedFrom != null && (
        <span
          className="name-bad"
          title={`같은 포트(${invite.movedFrom})를 쓰는 다른 서버가 이미 켜져 있어서, 이번에만 ${invite.port}번 포트로 켰어요. 서버를 끄면 원래 포트로 돌아가요. 공유기에서 포트포워딩을 직접 해 뒀다면 ${invite.port}번 포트도 열어야 다른 집 친구가 들어올 수 있어요.`}
        >
          {`임시 포트 ${invite.port}`}
        </span>
      )}
      {/* 밖에서 접속 확인은 뒤에서 조용히 한다 (안 되면 그때만 알린다). 확인 중에는 레이더 버튼만 잠근다 */}
      {invite.domainError && (
        <span className="name-bad" title={invite.domainError}>
          이름 주소 연결 안 됨
        </span>
      )}
      <button
        onClick={async () => {
          await window.api.copyText(shownHost)
          toast('주소를 복사했어요. 플레이어에게 보내 주세요!')
        }}
        title="주소 복사"
      >
        <Copy size={14} />
      </button>
      {!remote && (
        <button onClick={() => setShowDomain(true)} title="주소 변경: 이름.cubepanel.kr 같은 외우기 쉬운 주소를 정하거나 바꿔요">
          <Pencil size={13} />
        </button>
      )}
      {/* 배드락은 게임에서 주소와 포트를 따로 넣어야 해서, 포트를 주소 옆에 따로 보여 준다 */}
      {bedrock && (
        <>
          <span>포트 : {joinPort}</span>
          <button
            onClick={async () => {
              await window.api.copyText(String(joinPort))
              toast('포트를 복사했어요. 플레이어에게 보내 주세요!')
            }}
            title="포트 복사"
          >
            <Copy size={14} />
          </button>
        </>
      )}
      {/* 방장이 바깥 주소로 들어가면 공유기에 따라 타임아웃이 나서, 이 컴퓨터용 주소를 따로 보여 준다 */}
      {!remote && (
      <>
      {/* 배드락 서버는 접속 방법(주소·포트 따로 넣기)이 헷갈려서 안내 버튼을 둔다. 자바는 ⓘ·접속 확인 버튼 없이 주소만 (밖에서 접속 확인은 켤 때 앱이 알아서 한다) */}
      {bedrock && (
        <button onClick={() => setShowJoin(true)} title="배드락으로 접속하는 방법">
          <Info size={14} />
        </button>
      )}
      </>
      )}
      {/* 접속 주소 줄 안에 그리면 줄의 파란 글씨·작은 버튼 모양이 창에 묻어서, 화면 맨 바깥에 그린다 */}
      {showDomain && createPortal(<DomainDialog folderPath={folderPath} onClose={() => setShowDomain(false)} />, document.body)}
      {showJoin && <BedrockJoinHelp address={invite.domain ?? invite.address} port={port} lan={invite.lan.map((ip) => ip.replace(/:\d+$/, ''))} tunnel={!!invite.tunnel} onClose={() => setShowJoin(false)} />}
    </span>
    {/* 두 번째 줄: 배드락 친구용 포트와 이 컴퓨터용 주소 (한 줄에 다 넣으면 주소가 잘린다) */}
    {!remote || (!bedrock && invite.bedrockJoin) ? (
      <span className="invite-sub">
        {/* 자바 서버 + Geyser를 중계로 열었으면 배드락 친구는 중계 주소와 다른 포트로 들어온다 (이름 주소의 자동 포트 찾기를 배드락은 못 쓴다) */}
        {/* 이름 주소가 있으면 배드락 친구도 그 이름 + 이 포트로 들어온다 (이름이 중계 서버 IP를 가리킨다) */}
        {!bedrock && invite.bedrockJoin && (() => {
          const bHost = invite.domain ?? invite.bedrockJoin.host
          const bPort = invite.bedrockJoin.port
          return (
            <button
              onClick={async () => {
                await window.api.copyText(String(bPort))
                toast(`포트 ${bPort}를 복사했어요. 배드락 친구는 서버 주소에 ${bHost}, 포트에 ${bPort}를 넣으면 돼요.`)
              }}
              title={`배드락 친구는 서버 추가에서 주소 ${bHost}, 포트 ${bPort}를 넣어요. 자바 친구는 포트 없이 주소만 넣으면 돼요. (눌러서 포트 복사)`}
            >
              배드락 포트 : {bPort}
            </button>
          )
        })()}
        {!remote && (
          <button
            className="invite-self"
            onClick={async () => {
              await window.api.copyText(localAddr)
              toast(`${localAddr}를 복사했어요. 이 컴퓨터에서 접속할 때 쓰세요!`)
            }}
            title={`이 컴퓨터에서 접속할 때는 이 주소를 쓰세요 (눌러서 복사) · ${lanHint}`}
          >
            이 PC 접속 : {localAddr}
          </button>
        )}
      </span>
    ) : null}
    </span>
  )
}

// playit을 연결하는 순서를 그림으로 보여 준다. 실제 화면과 똑같지는 않아서 눌러야 할 것만 크게 그린다
function PlayitSteps({ waiting, first }: { waiting: boolean; first: string }) {
  const steps = [
    { title: '아래 버튼 누르기', desc: '브라우저에 playit.gg가 열려요.', art: <span className="ps-btn">{first}</span> },
    {
      title: '로그인하기',
      desc: '계정이 없으면 회원가입해요.',
      art: (
        <span className="ps-win">
          <i>playit.gg</i>
          <em />
          <em />
        </span>
      )
    },
    {
      title: '승인 누르기',
      desc: '"Claim Agent" 화면의 승인 버튼이에요.',
      art: (
        <span className="ps-win">
          <i>Claim Agent</i>
          <b>
            <Check size={12} />
          </b>
        </span>
      )
    }
  ]
  return (
    <ol className="playit-steps">
      {steps.map((s, i) => (
        <li key={i} className={waiting ? (i === 0 ? 'done' : 'now') : i === 0 ? 'now' : ''}>
          <div className="ps-art" aria-hidden="true">
            {s.art}
          </div>
          <strong>
            {i + 1}. {s.title}
          </strong>
          <span>{s.desc}</span>
        </li>
      ))}
    </ol>
  )
}

// 빨간 "밖에서 접속할 수 없어요"를 누르면 뜨는 창: 원인과, playit 터널로 여는 순서
function InviteHelp({
  folderPath,
  invite,
  bedrock,
  onClose
}: {
  folderPath: string
  invite: Extract<InviteStatus, { state: 'failed' }>
  bedrock: boolean
  onClose: () => void
}) {
  const toast = useToast()
  const [linking, setLinking] = useState(false)
  const [claimUrl, setClaimUrl] = useState<string | null>(null)

  // 창이 열리자마자 승인 링크를 보여 주려고 승인 코드를 미리 만든다 (playit에 못 닿으면 링크 없이 둔다)
  useEffect(() => {
    if (bedrock || IS_MAC) return
    window.api.prepareClaim().then((u) => u && setClaimUrl(u)).catch(() => undefined)
  }, [bedrock])

  // 승인을 기다리는 동안 주소가 바뀌었는지 확인한다 (키가 무효라 승인부터 다시 받을 때 새 주소가 생긴다)
  useEffect(() => {
    if (!linking) return
    const t = setInterval(() => window.api.getClaimUrl().then((u) => u && setClaimUrl(u)).catch(() => undefined), 1000)
    return () => clearInterval(t)
  }, [linking])

  async function recheck() {
    try {
      await window.api.recheckInvite(folderPath)
      onClose() // 다시 실패하면 창이 저절로 다시 뜬다
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  async function tunnel() {
    setLinking(true)
    try {
      await window.api.useTunnel(folderPath)
      onClose()
    } catch (e) {
      toast(cleanError(e), 'error')
    } finally {
      setLinking(false)
    }
  }

  // 배드락(새 방식)과 맥은 터널로 열 수 없어서, 공유기에서 직접 포트를 열도록 안내한다
  if (bedrock || IS_MAC) {
    const lanIps = invite.lan.length ? `(${invite.lan.map((ip) => ip.replace(/:\d+$/, '')).join(' 또는 ')})` : ''
    return (
      <Modal onClose={onClose}>
        <h2>밖에서 접속할 수 없어요</h2>
        <div className="invite-help">
          <h3>원인</h3>
          <p>{invite.message}</p>
          <h3>해결법: 공유기에서 포트 직접 열기</h3>
          <p className="hint">{bedrock ? '배드락 서버는 터널로 열 수 없어요. 쓰는 통신사(KT, SK브로드밴드, LG U+ 등)의 공유기 관리 화면에서 포트포워딩을 직접 해 주세요.' : '맥에서는 터널을 쓸 수 없어요. 쓰는 통신사(KT, SK브로드밴드, LG U+ 등)의 공유기 관리 화면에서 포트포워딩을 직접 해 주세요.'}</p>
          <ol className="invite-steps">
            <li>인터넷 주소창에 공유기 주소(보통 192.168.0.1 또는 192.168.1.1)를 입력해서 공유기 관리 화면에 들어가요. 주소와 비밀번호는 공유기 뒷면 스티커에 적혀 있어요.</li>
            <li>{'"포트포워딩", "포트 포워드", "가상 서버" 같은 메뉴를 찾아요. 이름은 통신사와 공유기 모델마다 달라요.'}</li>
            <li>{bedrock ? `TCP와 UDP를 둘 다, 포트 ${invite.port}번을 이 컴퓨터의 내부 주소${lanIps}로 연결해요.` : `TCP로 포트 ${invite.port}번을 이 컴퓨터의 내부 주소${lanIps}로 연결해요.`}</li>
            <li>{'저장한 뒤 아래 "다시 확인"을 눌러요.'}</li>
          </ol>
          <p className="hint">{'메뉴를 못 찾겠으면 "통신사 이름 + 공유기 모델명 + 포트포워딩"으로 검색하거나, 통신사 고객센터에 "포트포워딩을 열어 달라"고 요청하면 돼요.'}</p>
          <p className="hint">공유기가 두 개(통신사 공유기 뒤에 또 공유기)이면 두 공유기 모두에서 열어야 해요. 뒤쪽 공유기를 AP(브리지) 모드로 바꾸면 한 번만 하면 돼요.</p>
          {invite.lan.length > 0 && <p className="hint">{`같은 와이파이의 플레이어는 지금도 ${invite.lan.join(', ')}(으)로 접속할 수 있어요.`}</p>}
          <p className="hint">이 컴퓨터에서는 지금도 {bedrock ? (invite.port === 19132 ? '127.0.0.1' : `127.0.0.1:${invite.port}`) : invite.port === 25565 ? 'localhost' : `localhost:${invite.port}`}로 접속할 수 있어요.</p>
        </div>
        <div className="actions">
          <button className="btn primary" onClick={recheck}>
            다시 확인
          </button>
          <button className="btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal onClose={onClose}>
      <h2>{invite.needPlayit ? '친구가 들어오려면 playit을 연결해 주세요' : '밖에서 접속할 수 없어요'}</h2>
      <div className="invite-help">
        {invite.needPlayit ? (
          <p>공유기가 포트를 열어 주지 않아서, 친구가 들어올 주소를 playit(무료)으로 만들어야 해요. 처음 한 번만 연결하면 다음부터는 알아서 열려요.</p>
        ) : (
          <>
            <h3>원인</h3>
            <p>{invite.message}</p>
          </>
        )}
        <div className="playit-badges">
          <span>무료</span>
          <span>처음 한 번만</span>
        </div>
        <PlayitSteps waiting={linking} first={invite.needPlayit ? 'playit 연결하기' : '터널로 열기'} />
        {linking && (
          <p className="playit-wait">
            <span className="spinner" />
            승인하면 저절로 넘어가요. 브라우저 창을 닫았으면
            <button className="link-btn" onClick={() => void window.api.openClaimPage()}>
              다시 열기
            </button>
          </p>
        )}
        {invite.lan.length > 0 && <p className="hint">{`같은 와이파이의 플레이어는 지금도 ${invite.lan.join(', ')}(으)로 접속할 수 있어요.`}</p>}
        <p className="hint">이 컴퓨터에서는 지금도 {invite.port === 25565 ? 'localhost' : `localhost:${invite.port}`}로 접속할 수 있어요.</p>
      </div>
      {claimUrl && (
        <div className="invite-help">
          <p className="hint">{'터널이 열리지 않으면 아래 링크를 클릭해 주세요.'}</p>
          <p className="hint" style={{ wordBreak: 'break-all', userSelect: 'text' }}>
            <a className="claim-link" href={claimUrl} onClick={(e) => (e.preventDefault(), window.api.openClaimPage())}>
              {claimUrl}
            </a>
          </p>
        </div>
      )}
      <div className="actions">
        <button className="btn primary" onClick={tunnel} disabled={linking}>
          {linking ? <span className="spinner" /> : null}
          {invite.needPlayit ? 'playit 연결하기' : '터널로 열기'}
        </button>
        <button className="btn" onClick={recheck} disabled={linking}>
          다시 확인
        </button>
        <button className="btn" onClick={onClose}>
          확인
        </button>
      </div>
    </Modal>
  )
}
