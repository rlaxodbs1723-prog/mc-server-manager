import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from './ui'
import donateQr from './donate-qr.svg'

// 왼쪽 아래 계정 옆 "후원하기": 카카오페이 송금 QR을 띄운다 (휴대폰으로 찍어서 송금)
export default function DonateButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="donate-btn" onClick={() => setOpen(true)} title="카카오페이로 개발자를 후원해요">
        후원하기
      </button>
      {open &&
        createPortal(
          <Modal onClose={() => setOpen(false)}>
            <div className="donate-modal">
              <h2>CubePanel 후원하기</h2>
              <p>휴대폰 카메라로 찍으면 카카오페이 송금 화면이 열려요. 후원은 앱 유지비에 큰 보탬이 돼요.</p>
              <img src={donateQr} alt="카카오페이 송금 QR" />
              <div className="actions">
                <button className="btn" onClick={() => setOpen(false)} autoFocus>
                  닫기
                </button>
              </div>
            </div>
          </Modal>,
          document.body
        )}
    </>
  )
}
