// 임시 포트: 같은 포트를 쓰는 다른 서버가 이미 켜져 있으면 이번에만 빈 포트로 켠다.
// 켤 때 server.properties에 임시 포트를 쓰고 원래 포트는 표시 파일에 적어 두며, 끄면(또는 갑자기 꺼진 뒤 다음에 앱을 켤 때) 되돌린다.
// 서버 포트를 읽는 다른 곳(공유기 포트 열기·이름 주소·초대 주소·바깥 확인)은 server.properties를 읽으므로 실제로 쓰는 포트를 그대로 쓴다
import fs from 'fs'
import path from 'path'
import { writeProperties } from './properties'

export const TEMP_PORT_FILE = '.server-manager-port.json'
const markOf = (folderPath: string): string => path.join(folderPath, TEMP_PORT_FILE)
const isBedrock = (folderPath: string): boolean => fs.existsSync(path.join(folderPath, 'bedrock_server.exe'))

// 배드락은 IPv6 포트·접속자 UDP 포트도 같은 번호를 쓴다 (bedrockProps와 같은 규칙)
function writePort(folderPath: string, port: number): void {
  const p = String(port)
  writeProperties(folderPath, isBedrock(folderPath) ? { 'server-port': p, 'server-portv6': p, 'server-udp-ports': p } : { 'server-port': p })
}

// 임시 포트로 켜져 있으면 원래 포트, 아니면 null
export function originalPort(folderPath: string): number | null {
  try {
    const n = Number((JSON.parse(fs.readFileSync(markOf(folderPath), 'utf8')) as { original?: unknown }).original)
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : null
  } catch {
    return null
  }
}

export function applyTempPort(folderPath: string, original: number, temp: number): void {
  fs.writeFileSync(markOf(folderPath), JSON.stringify({ original, temp }))
  writePort(folderPath, temp)
}

// 설정 창에서 임시 포트로 켜진 동안 서버 포트를 바꾸면, 끌 때 되돌릴 값을 바꾼다
export function setOriginalPort(folderPath: string, original: number): void {
  const temp = (() => {
    try {
      return (JSON.parse(fs.readFileSync(markOf(folderPath), 'utf8')) as { temp?: number }).temp
    } catch {
      return undefined
    }
  })()
  fs.writeFileSync(markOf(folderPath), JSON.stringify({ original, temp }))
}

// 원래 포트로 되돌린다. 되돌렸으면 그 포트
export function restorePort(folderPath: string): number | null {
  const original = originalPort(folderPath)
  if (original != null) {
    try {
      writePort(folderPath, original)
    } catch {
      return null // 다음에 다시 해 본다 (표시 파일을 남긴다)
    }
  }
  fs.rmSync(markOf(folderPath), { force: true })
  return original
}
