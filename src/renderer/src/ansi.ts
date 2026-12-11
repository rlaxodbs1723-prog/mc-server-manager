// 콘솔 색: 서버가 보내는 ANSI 색 코드(\x1b[33m)와 마인크래프트 색 코드(§a)를 글자 조각 + 색으로 바꾼다.
// 어두운 배경에서 잘 보이는 색만 쓴다. 배경색(40~47)은 무시한다.
export interface Seg {
  text: string
  color?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
}

const ANSI_16 = ['#6e7681', '#ff7b72', '#7ee787', '#e3b341', '#79c0ff', '#d2a8ff', '#76e3ea', '#e6edf3']
const ANSI_BRIGHT = ['#8b949e', '#ffa198', '#56d364', '#f2cc60', '#a5d6ff', '#e2c5ff', '#b3f0ff', '#ffffff']
const MC_COLORS: Record<string, string> = {
  '0': '#8b949e', '1': '#6e9bff', '2': '#3fb950', '3': '#39c5cf', '4': '#ff7b72', '5': '#d2a8ff', '6': '#ffb454', '7': '#c9d1d9',
  '8': '#8b949e', '9': '#79c0ff', a: '#7ee787', b: '#76e3ea', c: '#ffa198', d: '#f0abfc', e: '#f2cc60', f: '#ffffff'
}

// 모든 제어 코드(색이 아닌 것 포함)를 뺀 글자만. 검색·오류 감지·같은 줄 묶기는 이걸로 한다
export const plain = (s: string): string => (s.includes('\x1b') || s.includes('§') ? s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/§[0-9a-fk-orA-FK-OR]/g, '') : s)

export const hasColor = (s: string): boolean => s.includes('\x1b') || s.includes('§')

const xterm256 = (n: number): string | undefined => {
  if (n < 8) return ANSI_16[n]
  if (n < 16) return ANSI_BRIGHT[n - 8]
  if (n < 232) {
    const i = n - 16
    const lv = (v: number): number => (v === 0 ? 0 : 55 + v * 40)
    return `rgb(${lv(Math.floor(i / 36))},${lv(Math.floor((i % 36) / 6))},${lv(i % 6)})`
  }
  const g = 8 + (n - 232) * 10
  return `rgb(${g},${g},${g})`
}

export function segments(line: string): Seg[] {
  const out: Seg[] = []
  let st: Omit<Seg, 'text'> = {}
  let last = 0
  const re = /\x1b\[([0-9;?]*)([A-Za-z])|§([0-9a-fk-orA-FK-OR])/g
  const push = (text: string): void => {
    if (text) out.push({ text, ...st })
  }
  for (let m = re.exec(line); m; m = re.exec(line)) {
    push(line.slice(last, m.index))
    last = m.index + m[0].length
    if (m[3] !== undefined) {
      // § 색 코드: 색을 만나면 꾸밈이 풀린다
      const c = m[3].toLowerCase()
      if (MC_COLORS[c]) st = { color: MC_COLORS[c] }
      else if (c === 'l') st = { ...st, bold: true }
      else if (c === 'o') st = { ...st, italic: true }
      else if (c === 'n') st = { ...st, underline: true }
      else if (c === 'r') st = {}
      continue
    }
    if (m[2] !== 'm') continue // 색이 아닌 제어 코드(커서 이동 등)는 버린다
    const codes = m[1] === '' ? [0] : m[1].split(';').map((x) => Number(x) || 0)
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]
      if (c === 0) st = {}
      else if (c === 1) st = { ...st, bold: true }
      else if (c === 3) st = { ...st, italic: true }
      else if (c === 4) st = { ...st, underline: true }
      else if (c === 22) st = { ...st, bold: false }
      else if (c === 23) st = { ...st, italic: false }
      else if (c === 24) st = { ...st, underline: false }
      else if (c >= 30 && c <= 37) st = { ...st, color: ANSI_16[c - 30] }
      else if (c >= 90 && c <= 97) st = { ...st, color: ANSI_BRIGHT[c - 90] }
      else if (c === 39) st = { ...st, color: undefined }
      else if (c === 38 && codes[i + 1] === 5) {
        st = { ...st, color: xterm256(codes[i + 2] ?? 0) }
        i += 2
      } else if (c === 38 && codes[i + 1] === 2) {
        st = { ...st, color: `rgb(${codes[i + 2] ?? 0},${codes[i + 3] ?? 0},${codes[i + 4] ?? 0})` }
        i += 4
      }
    }
  }
  push(line.slice(last))
  return out
}
