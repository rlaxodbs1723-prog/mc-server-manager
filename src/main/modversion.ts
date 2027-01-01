// 모드 정보 파일의 버전 범위 비교 (Forge의 [1.2,2.0) 와 Fabric의 >=1.2 <2).
// 확실할 때만 답한다: 모르는 모양이면 null (멀쩡한 모드를 "안 맞는다"고 하면 안 된다)
const PURE = /^\d+(?:\.\d+)*$/

// 숫자와 점으로만 된 버전. "+빌드"는 비교에 쓰지 않아서 뗀다
export const pureVersion = (v: string | undefined | null): string | null => {
  const s = String(v ?? '').trim().replace(/\+.*$/, '')
  return PURE.test(s) ? s : null
}

export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

// Forge·NeoForge: "[1.20,1.21)", "[47,)", "[1.0]", 여러 개는 쉼표로. 괄호가 없으면 "추천 버전"이라 무엇이든 된다
export function inMavenRange(version: string, range: string): boolean | null {
  const v = pureVersion(version)
  const r = range.replace(/\s+/g, '')
  if (!r || r === '*' || !/^[[(]/.test(r)) return true
  if (!v) return null
  const parts = r.match(/[[(][^\])]*[\])]/g) ?? []
  if (parts.join(',') !== r) return null
  for (const p of parts) {
    const body = p.slice(1, -1)
    const at = body.indexOf(',')
    const [lo, hi] = at === -1 ? [body, body] : [body.slice(0, at), body.slice(at + 1)]
    const clean = (s: string): string | null => pureVersion(s.replace(/-(?:beta|alpha|0)?$/i, ''))
    const l = lo && clean(lo)
    const h = hi && clean(hi)
    if (l === null || h === null) return null
    if (l && (p[0] === '[' ? compareVersions(v, l) < 0 : compareVersions(v, l) <= 0)) continue
    if (h && (p.endsWith(']') ? compareVersions(v, h) > 0 : compareVersions(v, h) >= 0)) continue
    return true
  }
  return false
}

// Fabric: 글자 하나 또는 배열(그중 하나). 한 글자 안의 띄어쓰기는 "모두 만족"
export function inFabricRange(version: string, range: string | string[]): boolean | null {
  const v = pureVersion(version)
  let unknown = false
  for (const one of Array.isArray(range) ? range : [range]) {
    if (typeof one !== 'string') return null
    let ok: boolean | null = true
    for (const t of one.replace(/([<>=~^])\s+/g, '$1').trim().split(/\s+/).filter(Boolean)) {
      const r = t === '*' ? true : v ? fabricTerm(v, t) : null
      if (r === false) {
        ok = false
        break
      }
      if (r === null) ok = null
    }
    if (ok) return true
    if (ok === null) unknown = true
  }
  return unknown ? null : false
}

function fabricTerm(v: string, term: string): boolean | null {
  const m = /^(>=|<=|>|<|=|~|\^)?v?(.+)$/.exec(term)
  if (!m) return null
  const op = m[1] ?? '='
  const wild = /^(\d+(?:\.\d+)*)\.[xX*]$/.exec(m[2])
  if (wild) return op === '=' ? `${v}.`.startsWith(`${wild[1]}.`) : null
  const t = pureVersion(m[2].replace(/-$/, '')) // ">=1.21-"처럼 끝의 -는 "미리 보기 버전부터"라는 뜻
  if (!t) return null
  const c = compareVersions(v, t)
  const same = (n: number): boolean => Array.from({ length: n }, (_, i) => i).every((i) => (Number(v.split('.')[i]) || 0) === (Number(t.split('.')[i]) || 0))
  if (op === '>=') return c >= 0
  if (op === '<=') return c <= 0
  if (op === '>') return c > 0
  if (op === '<') return c < 0
  if (op === '~') return c >= 0 && same(2)
  if (op === '^') return c >= 0 && same(1)
  return c === 0
}
