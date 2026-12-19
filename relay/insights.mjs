// 통계에서 뽑아내는 "해석" 모음 (순수 함수만 있다: 시험은 tests/stats.mjs).
// relay/stats.mjs(클라우드 /stats)와 build-tools/stats-snapshot.mjs(매일 기록·알림)가 같이 쓴다.
// 입력은 전부 "날짜별 숫자"(series: { 이름: [[ '2026-12-16', 12 ], ...] }) 아니면 [이름, 횟수] 목록이다.

const DAY = 86400_000
const dayMs = (d) => Date.parse(d + 'T00:00:00Z')
const sum = (a) => a.reduce((n, x) => n + x, 0)

// ---------- 유입 경로 이름 정리 (앱·사이트가 같은 이름을 쓴다) ----------
export const SRC_LABEL = {
  naver: '네이버',
  google: 'Google',
  bing: 'Bing',
  youtube: 'YouTube',
  instagram: '인스타그램',
  discord: 'Discord',
  chatgpt: 'ChatGPT',
  direct: '직접·알 수 없음',
  other: '기타'
}

// 유입 경로(주소 또는 ?ref= 꼬리표)를 짧은 이름으로. 사이트의 다운로드 버튼(docs/index.html)도 같은 규칙으로 센다
export function refSlug(name) {
  const x = String(name ?? '').toLowerCase()
  if (!x) return 'direct'
  if (/naver|^m2pc$/.test(x)) return 'naver'
  if (/instagram|insta/.test(x)) return 'instagram'
  if (/google/.test(x)) return 'google'
  if (/bing/.test(x)) return 'bing'
  if (/youtube|youtu[.]be|^yt$/.test(x)) return 'youtube'
  if (/chatgpt|openai/.test(x)) return 'chatgpt'
  if (/discord/.test(x)) return 'discord'
  return 'other'
}

// 방문 경로 목록 [[이름, 횟수]] → { slug: 횟수 }
export function groupRefSlugs(rows) {
  const m = {}
  for (const [n, c] of rows ?? []) {
    const s = refSlug(n)
    m[s] = (m[s] ?? 0) + (c ?? 0)
  }
  return m
}

// 경로별 방문 → 다운로드 버튼 전환. visits: { slug: 방문 }, clicks: { slug: 버튼 클릭 }
export function conversion(visits, clicks) {
  const slugs = [...new Set([...Object.keys(visits), ...Object.keys(clicks)])]
  return slugs
    .map((s) => ({ slug: s, label: SRC_LABEL[s] ?? s, visits: visits[s] ?? 0, clicks: clicks[s] ?? 0, rate: visits[s] > 0 ? (clicks[s] ?? 0) / visits[s] : null }))
    .filter((r) => r.visits > 0 || r.clicks > 0)
    .sort((a, b) => b.visits + b.clicks - (a.visits + a.clicks))
}

// ---------- 버전 ----------
const cmpVer = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true })

// 버전별 날짜별 앱 켠 횟수 { 버전: { 날짜: n } } → 최신 버전 점유율과 도달 속도
export function adoption(verDaily) {
  const vers = Object.keys(verDaily ?? {}).sort(cmpVer)
  if (!vers.length) return null
  const days = [...new Set(vers.flatMap((v) => Object.keys(verDaily[v])))].sort()
  const total = (d) => sum(vers.map((v) => verDaily[v][d] ?? 0))
  const latest = vers[vers.length - 1]
  const first = days.find((d) => (verDaily[latest][d] ?? 0) > 0)
  const share = (d) => (total(d) > 0 ? (verDaily[latest][d] ?? 0) / total(d) : 0)
  // 출시 첫날처럼 앱을 켠 횟수가 적은 날은 비율이 들쭉날쭉해서 빼고, 평소 하루 규모의 30% 이상인 날부터 본다
  const sorted = days.map(total).sort((a, b) => a - b)
  const minTotal = Math.max(5, Math.round((sorted[Math.floor(sorted.length / 2)] ?? 0) * 0.3))
  const reach = (p) => {
    if (!first) return null
    const d = days.find((x) => x >= first && total(x) >= minTotal && share(x) >= p)
    return d ? Math.round((dayMs(d) - dayMs(first)) / DAY) : null
  }
  const last7 = days.slice(-7)
  const week = {}
  for (const v of vers) week[v] = sum(last7.map((d) => verDaily[v][d] ?? 0))
  const weekTotal = sum(Object.values(week))
  return {
    latest,
    latestSince: first ?? null,
    latestShareLast: days.length ? share(days[days.length - 1]) : 0,
    daysTo50: reach(0.5),
    daysTo90: reach(0.9),
    weekShare: vers
      .slice()
      .reverse()
      .map((v) => ({ ver: v, n: week[v], share: weekTotal ? week[v] / weekTotal : 0 }))
      .filter((r) => r.n > 0)
  }
}

// 버전별 켜기 성공·실패·튕김. 각각 [[버전, 횟수]]
export function healthByVersion(ok, fail, crash) {
  const m = {}
  const add = (rows, key) => {
    for (const [v, n] of rows ?? []) (m[v] ??= { ver: v, ok: 0, fail: 0, crash: 0 })[key] += n
  }
  add(ok, 'ok')
  add(fail, 'fail')
  add(crash, 'crash')
  return Object.values(m)
    .map((r) => {
      const starts = r.ok + r.fail
      return { ...r, starts, failRate: starts > 0 ? r.fail / starts : null, crashRate: r.ok > 0 ? r.crash / r.ok : null }
    })
    .sort((a, b) => cmpVer(b.ver, a.ver))
}

// app-net-* 횟수 목록 [[이름, 횟수]] → netSummary 입력. fail-<이유>는 이유별로 모은다
export function netFromRows(rows) {
  const net = { fail: {} }
  for (const [k, n] of rows ?? []) {
    if (k.startsWith('fail-')) net.fail[k.slice(5)] = n
    else if (k === 'tunnel-fail') net.tunnelFail = n
    else net[k] = n
  }
  return net
}

// app-cfg-<종류>-<값> 목록 → { 종류: [[값, 횟수], ...] } (많은 순)
export function cfgFromRows(rows) {
  const out = {}
  for (const [k, n] of rows ?? []) {
    const i = k.indexOf('-')
    if (i < 1) continue
    ;(out[k.slice(0, i)] ??= []).push([k.slice(i + 1), n])
  }
  for (const v of Object.values(out)) v.sort((a, b) => b[1] - a[1])
  return out
}

// ---------- 첫 실행 퍼널 ----------
// counts: { open, create, start, reach } (기간 안에 "처음 한 번"을 보낸 설치 수)
export function funnel(counts) {
  const steps = [
    ['open', '앱을 처음 켬'],
    ['create', '서버를 처음 만듦'],
    ['start', '서버를 처음 켬'],
    ['reach', '밖에서 접속되는 주소를 처음 얻음']
  ]
  const first = counts.open ?? 0
  let prev = null
  return steps.map(([key, label]) => {
    const n = counts[key] ?? 0
    const row = { key, label, n, ofFirst: first > 0 ? n / first : null, ofPrev: prev != null && prev > 0 ? n / prev : null }
    prev = n
    return row
  })
}

// ---------- 접속 성공률 ----------
// net: { upnp, manual, reach, blocked, tunnel, tunnelFail, relay, 'relay-reach', 'relay-blocked', 'relay-failover', fail: {이유: n} }
// 자체 중계(1.4.2~): relay는 중계로 연 횟수, relay-reach/relay-blocked는 그 뒤 밖에서 확인한 결과
// 공유기가 열어 준 뒤 밖에서 확인(reach/blocked)한 결과와, 직접 열어 둔 포트·터널까지 합쳐 "주소가 실제로 쓸 수 있었는지"를 센다.
// (공유기 → 막힘 → 터널로 넘어간 사람은 막힘과 터널에 둘 다 들어가서 시도 수가 조금 부풀 수 있다)
export function netSummary(net) {
  const n = (k) => net[k] ?? 0
  const failTotal = sum(Object.values(net.fail ?? {}))
  const good = n('reach') + n('manual') + n('tunnel') + n('relay-reach')
  const attempts = good + n('blocked') + n('tunnelFail') + n('relay-blocked') + failTotal
  const relayChecked = n('relay-reach') + n('relay-blocked')
  const checked = n('reach') + n('blocked')
  return {
    attempts,
    good,
    goodRate: attempts > 0 ? good / attempts : null,
    upnpOpened: n('upnp'),
    checked,
    reachRate: checked > 0 ? n('reach') / checked : null,
    tunnel: n('tunnel'),
    relay: n('relay'),
    relayReachRate: relayChecked > 0 ? n('relay-reach') / relayChecked : null,
    relayFailover: n('relay-failover'),
    failTotal,
    failBy: Object.entries(net.fail ?? {}).sort((a, b) => b[1] - a[1])
  }
}

// ---------- 기간 비교 ----------
// series: [[날짜, n], ...] (날짜 오름차순). 마지막 날은 아직 안 끝났을 수 있어서 어제까지 7일 vs 그 앞 7일
export function weekOverWeek(series, today = new Date().toISOString().slice(0, 10)) {
  const done = series.filter(([d]) => d < today)
  if (done.length < 14) return null
  const a = sum(done.slice(-7).map((x) => x[1]))
  const b = sum(done.slice(-14, -7).map((x) => x[1]))
  return { thisWeek: a, prevWeek: b, pct: b > 0 ? (a - b) / b : null }
}

// 주 단위 합계 (월~일이 아니라 "어제까지 7일씩 거꾸로"), 최근 weeks주. 오래된 것부터
export function weekly(series, weeks = 8, today = new Date().toISOString().slice(0, 10)) {
  const done = series.filter(([d]) => d < today)
  const out = []
  for (let i = 0; i < weeks; i++) {
    const end = done.length - i * 7
    const part = done.slice(Math.max(0, end - 7), end)
    if (part.length < 7) break
    out.unshift({ from: part[0][0], to: part[part.length - 1][0], n: sum(part.map((x) => x[1])) })
  }
  return out
}

// ---------- 이상 징후 ----------
// 어제(끝난 마지막 날) 값이 그 앞 7일의 평소와 많이 다르면 알린다.
// 평균이 너무 작으면(하루 몇 건) 흔들림이라 무시한다.
export function detectAnomalies(seriesMap, today = new Date().toISOString().slice(0, 10), opts = {}) {
  const { minMean = 5, minPct = 0.4, z = 2.5 } = opts
  const out = []
  for (const [name, points] of Object.entries(seriesMap)) {
    const done = points.filter(([d]) => d < today)
    if (done.length < 9) continue
    const [day, value] = done[done.length - 1]
    const base = done.slice(-8, -1).map((x) => x[1])
    const mean = sum(base) / base.length
    if (mean < minMean) continue
    const sd = Math.sqrt(sum(base.map((x) => (x - mean) ** 2)) / base.length)
    const pct = (value - mean) / mean
    if (Math.abs(pct) < minPct) continue
    if (sd > 0 && Math.abs(value - mean) / sd < z) continue
    out.push({ name, day, value, mean: Math.round(mean * 10) / 10, pct, dir: pct > 0 ? 'up' : 'down' })
  }
  return out
}

// 새 버전이 평소보다 더 자주 실패하는지 (버전별 켜기 실패율). 표본이 모자라면 말하지 않는다
export function healthAlerts(rows) {
  if (!rows?.length) return []
  const [latest, ...others] = rows
  if (!latest || latest.starts < 20) return []
  const base = others.filter((r) => r.starts >= 20)
  const baseStarts = sum(base.map((r) => r.starts))
  const baseRate = baseStarts > 0 ? sum(base.map((r) => r.fail)) / baseStarts : 0
  const out = []
  if (latest.failRate >= 0.1 && latest.failRate >= Math.max(0.05, baseRate * 2))
    out.push({ ver: latest.ver, kind: 'fail', rate: latest.failRate, baseRate, n: latest.starts })
  const baseOk = sum(base.map((r) => r.ok))
  const baseCrashRate = baseOk > 0 ? sum(base.map((r) => r.crash)) / baseOk : 0
  if (latest.ok >= 20 && latest.crashRate >= 0.1 && latest.crashRate >= Math.max(0.05, baseCrashRate * 2))
    out.push({ ver: latest.ver, kind: 'crash', rate: latest.crashRate, baseRate: baseCrashRate, n: latest.ok })
  return out
}

// ---------- 매일 기록 합치기 ----------
// existing: { 이름: { 날짜: n } } 에 새로 받은 series를 덮어쓴다 (같은 날은 새 값이 맞다: 마지막 실행 때 하루가 덜 끝났을 수 있어서)
export function mergeDaily(existing, series, keepDays = 800) {
  const out = {}
  for (const k of new Set([...Object.keys(existing ?? {}), ...Object.keys(series ?? {})])) out[k] = { ...(existing?.[k] ?? {}) }
  for (const [k, points] of Object.entries(series ?? {})) for (const [d, n] of points) out[k][d] = n
  const cutoff = new Date(Date.now() - keepDays * DAY).toISOString().slice(0, 10)
  for (const k of Object.keys(out)) for (const d of Object.keys(out[k])) if (d < cutoff) delete out[k][d]
  return out
}

// { 이름: { 날짜: n } } → { 이름: [[날짜, n], ...] } (날짜 오름차순)
export const toSeries = (m) => Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, Object.entries(v).sort((a, b) => (a[0] < b[0] ? -1 : 1))]))

// ---------- 말로 풀어 쓰기 ----------
const pct = (x) => (x >= 0 ? '+' : '') + Math.round(x * 100) + '%'
const NAMES = { opens: '앱 켠 횟수', starts: '서버 켠 횟수', creates: '서버 만든 횟수', visits: '사이트 방문', ok: '서버 켜기 성공', fail: '서버 켜기 실패', crash: '서버 튕김' }

// 숫자에서 바로 읽히는 문장들. 의미 있는 것만 (표본이 작으면 말하지 않는다)
export function insightSentences({ series, health, net, adoption: ad, funnel: fn, ages, today }) {
  const out = []
  for (const key of ['opens', 'starts', 'creates', 'visits']) {
    const w = weekOverWeek(series?.[key] ?? [], today)
    if (w && w.pct != null && w.prevWeek >= 10 && Math.abs(w.pct) >= 0.2)
      out.push(`${NAMES[key]}: 지난주보다 ${pct(w.pct)} (${w.prevWeek} → ${w.thisWeek})`)
  }
  if (ad?.latest && ad.latestSince) {
    const days = ad.daysTo50
    out.push(`최신 버전 v${ad.latest}: 지난 7일 앱 켠 횟수의 ${Math.round((ad.weekShare.find((r) => r.ver === ad.latest)?.share ?? 0) * 100)}%` + (days != null ? `, 절반을 넘기까지 ${days}일 걸림` : ', 아직 절반 전'))
  }
  const ns = net ? netSummary(net) : null
  if (ns && ns.attempts >= 10) {
    out.push(`주소 열기 성공률 ${Math.round(ns.goodRate * 100)}% (${ns.good}/${ns.attempts})` + (ns.failBy[0] ? `, 가장 흔한 실패는 ${ns.failBy[0][0]} ${ns.failBy[0][1]}건` : ''))
    if (ns.checked >= 10 && ns.reachRate < 0.8) out.push(`공유기가 열어 줬어도 밖에서 막힌 경우가 ${Math.round((1 - ns.reachRate) * 100)}%`)
  }
  for (const a of healthAlerts(health ?? [])) out.push(`v${a.ver}의 서버 ${a.kind === 'fail' ? '켜기 실패' : '튕김'}이 ${Math.round(a.rate * 100)}% (이전 버전 ${Math.round(a.baseRate * 100)}%, ${a.n}건)`)
  const f = fn ? fn.find((r) => r.key === 'start') : null
  if (f && fn[0].n >= 10 && f.ofFirst != null) out.push(`처음 켠 사람 중 서버를 켜 본 사람은 ${Math.round(f.ofFirst * 100)}%`)
  const r = fn ? fn.find((x) => x.key === 'reach') : null
  const s = fn ? fn.find((x) => x.key === 'start') : null
  if (r && s && s.n >= 10 && r.n / s.n < 0.7) out.push(`서버를 켠 사람 중 밖에서 접속되는 주소까지 얻은 사람은 ${Math.round((r.n / s.n) * 100)}% (접속 문제가 이탈 지점일 수 있음)`)
  if (ages) {
    const fresh = ages.d0 ?? 0
    const known = fresh + (ages['d1-7'] ?? 0) + (ages['d8-30'] ?? 0) + (ages.d31p ?? 0)
    if (known >= 20) out.push(`앱을 켠 횟수 중 설치 첫날 ${Math.round((fresh / known) * 100)}%, 8일 넘은 사용자 ${Math.round((((ages['d8-30'] ?? 0) + (ages.d31p ?? 0)) / known) * 100)}%`)
  }
  return out
}

export const FEATURE_NAMES = NAMES
