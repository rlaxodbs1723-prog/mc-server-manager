// 중계 티켓: Worker(발급)와 서울 서버의 중계 에이전트(검증)가 같이 쓴다. 비밀 값은 앱에 없다.
// 티켓 = base64url({o: 소유자, p: [허용 포트], e: 만료 ms}) + "." + HMAC. 앱은 이 문자열을 frpc 설정(metadatas.ticket)에 넣기만 한다.
const enc = new TextEncoder()
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

export const KINDS = ['java', 'bedrock', 'voice', 'geyser'] // 터널 종류: 자바(TCP), 배드락(UDP), 보이스챗(UDP), 자바+배드락 같이 접속(Geyser, UDP)
export const PORT_MIN = 30000
export const PORT_MAX = 39999
export const TICKET_TTL_MS = 7 * 86400_000

async function hmac(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(text))).slice(0, 27)
}
const same = (a, b) => {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

// 서버(열쇠)의 주인 표시: 열쇠 해시 앞 24자리. 열쇠 원래 값은 저장하지 않는다
export async function ownerOf(key) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(`cubepanel-relay:${key}`))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24)
}

export async function signTicket(secret, { o, p, e }) {
  const body = b64u(enc.encode(JSON.stringify({ o, p, e })))
  return `${body}.${await hmac(secret, 't:' + body)}`
}

// 맞으면 {o, p, e}, 아니면(없음·변조·만료) null
export async function verifyTicket(secret, ticket, now = Date.now()) {
  try {
    const [body, sig] = String(ticket ?? '').split('.')
    if (!body || !sig || !same(await hmac(secret, 't:' + body), sig)) return null
    const t = JSON.parse(new TextDecoder().decode(fromB64u(body)))
    if (typeof t.o !== 'string' || !Array.isArray(t.p) || !(t.e > now)) return null
    return t
  } catch {
    return null
  }
}

// 에이전트가 Worker로 보내는 사용량 보고의 서명 (티켓과 섞이지 않게 접두어가 다르다)
export const signReport = (secret, text) => hmac(secret, 'u:' + text)
export async function verifyReport(secret, text, sig) {
  return same(await signReport(secret, text), String(sig ?? ''))
}
