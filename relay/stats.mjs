// 통계 모으기: 내 컴퓨터 통계 앱(build-tools/stats-app.mjs)과 클라우드 /stats가 같이 쓴다. 열쇠·토큰은 인자로 받는다 (저장소에는 넣지 않는다)
import { d1RelayStore } from './relay.mjs'
import { adoption, cfgFromRows, conversion, detectAnomalies, funnel, groupRefSlugs, healthAlerts, healthByVersion, insightSentences, mergeDaily, netFromRows, netSummary, refSlug, toSeries, weekOverWeek, weekly } from './insights.mjs'

const REPO = 'rlaxodbs1723-prog/mc-server-manager'

// githubToken: 있으면 GitHub 요청 한도가 훨씬 넉넉하다 (없으면 클라우드 서버 주소를 여럿이 나눠 써서 403이 자주 난다)
// 누적 다운로드 그래프: 매일 기록(stats-snapshot)의 날짜별 합계 + 오늘 값. 예전 stats/downloads.csv는 10월에 멈춰서 쓰지 않는다
const dailyDownloads = (series, today, total) => {
  const m = { ...(series?.downloads_total ?? {}) }
  if (typeof total === 'number') m[today] = total
  return Object.entries(m).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-30).map(([date, n]) => ({ date, total: n }))
}

export async function downloads(csvText, githubToken = '') {
  const headers = { 'User-Agent': 'mc-cubepanel-stats', ...(githubToken && { Authorization: `Bearer ${githubToken}` }) }
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, { headers })
  if (!res.ok) throw new Error(`GitHub 응답 ${res.status}` + (res.status === 403 && !githubToken ? ' (요청 한도. 클라우드에 GITHUB_TOKEN을 넣으면 풀려요)' : ''))
  const releases = await res.json()
  const live = {}
  for (const r of releases) {
    const v = { tag: r.tag_name, date: r.published_at, win: 0, mac: 0 }
    for (const a of r.assets) {
      if (/\.exe$/i.test(a.name)) v.win += a.download_count
      if (/\.dmg$/i.test(a.name)) v.mac += a.download_count
    }
    live[r.tag_name] = v
  }
  // 지운 릴리스: 매일 기록(csv)에 남은 가장 큰 횟수
  const history = []
  const gone = {}
  if (csvText) {
    for (const line of csvText.trim().split('\n').slice(1)) {
      const [date, total, , vers] = line.split(',')
      history.push({ date, total: Number(total) })
      for (const kv of (vers ?? '').split(' ').filter(Boolean)) {
        const [tag, n] = kv.replace('(지움)', '').split('=')
        if (!live[tag]) gone[tag] = Math.max(gone[tag] ?? 0, Number(n) || 0)
      }
    }
  }
  const versions = Object.values(live).sort((a, b) => b.tag.localeCompare(a.tag, undefined, { numeric: true }))
  const win = versions.reduce((s, v) => s + v.win, 0)
  const mac = versions.reduce((s, v) => s + v.mac, 0)
  const removed = Object.values(gone).reduce((s, n) => s + n, 0)
  return { total: win + mac + removed, win, mac, removed, latest: versions[0] ?? null, versions, history }
}

// authService: 클라우드(Pages)에서는 같은 사이트 주소로 부르면 로그인 중계를 건너뛰어서, 서비스 연결(AUTH_SERVICE)로 직접 부른다. 없으면 주소로 부른다
export async function accounts(key, authService) {
  if (!key) throw new Error('관리자 열쇠가 없어요')
  const url = `https://cubepanel.kr/api/auth/stats?t=${Date.now()}`
  const init = { headers: { Authorization: `Bearer ${key}` } }
  const res = authService ? await authService.fetch(url, init) : await fetch(url, init)
  if (!res.ok) throw new Error(`로그인 중계 응답 ${res.status}`)
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('로그인 중계 대신 사이트 화면이 돌아왔어요 (Pages 설정에 AUTH_SERVICE 서비스 연결이 필요해요)')
  }
}

// 앱이 보내는 사용 기록: app-open(앱 켜기) · app-ver-<버전> · app-create-<종류>(서버 만들기) · app-start-<종류>(서버 켜기) · app-feature-<기능>
// 사이트 방문(/, /download 등)과 유입 경로·나라도 같이 받는다
export async function usage(token) {
  if (!token) throw new Error('GoatCounter 토큰이 없어요')
  // GoatCounter는 초당 요청 수를 제한해서(429), 하나씩 보내고 막히면 잠깐 기다렸다 다시 보낸다
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const api = async (p, q) => {
    for (let tryNo = 0; ; tryNo++) {
      const res = await fetch(`https://cubepanel.goatcounter.com/api/v0/${p}?${q}`, { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } })
      if (res.status === 429 && tryNo < 5) {
        const after = Number(res.headers.get('Retry-After'))
        await wait(after > 0 ? Math.min(after, 10) * 1000 : 1500 * (tryNo + 1))
        continue
      }
      if (!res.ok) throw new Error(`GoatCounter 응답 ${res.status}`)
      await wait(300)
      return res.json()
    }
  }
  const range = (start, end, extra = {}) => new URLSearchParams({ start: start.toISOString(), end: end.toISOString(), ...extra })
  const hits = async (start, end) => {
    const out = []
    let exclude = []
    // 한 번에 100개까지라, 더 있으면 받은 것을 빼고 이어서 받는다
    for (let i = 0; i < 8; i++) {
      const q = range(start, end, { limit: '100', daily: 'true' })
      for (const id of exclude) q.append('exclude_paths', String(id))
      const j = await api('stats/hits', q)
      // 같은 쪽이 다시 오면 겹쳐 세지 않게 이미 받은 경로는 뺀다
      const seen = new Set(out.map((h) => h.path_id))
      const fresh = (j.hits ?? []).filter((h) => !seen.has(h.path_id))
      out.push(...fresh)
      if (!j.more || fresh.length === 0) break
      exclude = out.map((h) => h.path_id)
    }
    return out
  }
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const from30 = new Date(midnight - 29 * 86400_000)
  const today = await hits(midnight, now)
  const all = await hits(from30, now)
  const refs = await api('stats/toprefs', range(from30, now, { limit: '20' }))
  const locs = await api('stats/locations', range(from30, now, { limit: '10' }))
  const app = all.filter((h) => String(h.path).startsWith('app-'))
  const site = all.filter((h) => String(h.path).startsWith('/'))
  const sum = (list, prefix) => list.filter((h) => h.path.startsWith(prefix)).reduce((n, h) => n + (h.count ?? 0), 0)
  // 날짜별 (30일)
  const perDay = (list, prefix) => {
    const m = {}
    for (let t = from30.getTime(); t <= midnight.getTime(); t += 86400_000) {
      const d = new Date(t)
      m[`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`] = 0
    }
    for (const h of list.filter((x) => x.path === prefix || x.path.startsWith(prefix))) for (const st of h.stats ?? []) if (st.day in m) m[st.day] += st.daily ?? 0
    return Object.entries(m)
  }
  const group = (prefix) =>
    app
      .filter((h) => h.path.startsWith(prefix) && h.count)
      .map((h) => [h.path.slice(prefix.length), h.count])
      .sort((a, b) => b[1] - a[1])
  // 정확히 그 이름인 것만 (app-net-tunnel이 app-net-tunnel-fail까지 먹지 않게)
  const exact = (name) => app.filter((h) => h.path === name)
  const series = (name, exactName = false) => perDay(exactName ? exact(name) : app, name)
  // 날짜별 숫자 모음: 매일 기록(build-tools/stats-snapshot.mjs)이 이걸 저장해서 30일을 넘는 비교를 한다
  const daily = {
    opens: series('app-open', true),
    starts: series('app-start-'),
    creates: series('app-create-'),
    visits: perDay(site, '/'),
    ok: series('app-ok-'),
    fail: series('app-fail-'),
    crash: series('app-crash-'),
    ...Object.fromEntries(['d0', 'd1-7', 'd8-30', 'd31p', 'old'].map((b) => [`age_${b}`, series(`app-age-${b}`, true)])),
    ...Object.fromEntries(['upnp', 'manual', 'reach', 'blocked', 'tunnel', 'tunnel-fail', 'relay', 'relay-reach', 'relay-blocked', 'relay-failover'].map((k) => [`net_${k}`, series(`app-net-${k}`, true)])),
    net_fail: series('app-net-fail-'),
    ...Object.fromEntries(['open', 'create', 'start', 'reach'].map((k) => [`fun_${k}`, series(`app-fun-${k}`, true)]))
  }
  // 버전별 날짜별 앱 켠 횟수 (업데이트 추이)
  const verDaily = {}
  const dayKeys = new Set(daily.opens.map((x) => x[0]))
  for (const h of app.filter((x) => x.path.startsWith('app-ver-'))) {
    const v = h.path.slice('app-ver-'.length)
    for (const st of h.stats ?? []) if (dayKeys.has(st.day) && st.daily) (verDaily[v] ??= {})[st.day] = (verDaily[v][st.day] ?? 0) + st.daily
  }
  // 사이트의 다운로드 버튼 클릭을 유입 경로별로 센 것 (docs/index.html이 download-<경로>로 보낸다)
  const dlClicks = {}
  for (const h of all.filter((x) => /^download(-|$)/.test(x.path) && x.count)) {
    const slug = h.path === 'download' ? 'direct' : h.path.slice('download-'.length)
    dlClicks[slug] = (dlClicks[slug] ?? 0) + h.count
  }
  // 유입 경로: 이름이 있는 것(네이버·구글 등)을 이름별로 모으고, 나머지는 사이트 방문 전체에서 뺀 "직접·알 수 없음"으로 둔다
  // (toprefs에는 앱이 보낸 신호도 섞여 있어서, 이름 없는 항목을 그대로 직접 방문으로 세면 크게 부풀어 오른다)
  const named = (refs.stats ?? []).filter((r) => r.name && !/cubepanel\.(kr|netlify)/.test(r.name)).map((r) => [r.name, r.count ?? 0])
  const refSlugs = groupRefSlugs(named)
  const siteTotal = site.reduce((n, h) => n + (h.count ?? 0), 0)
  refSlugs.direct = Math.max(0, siteTotal - named.reduce((n, r) => n + r[1], 0))
  return {
    daily,
    verDaily,
    ageNow: Object.fromEntries(group('app-age-')),
    funnelNow: Object.fromEntries(group('app-fun-')),
    netRows: group('app-net-'),
    healthOk: group('app-ok-'),
    healthFail: group('app-fail-'),
    healthCrash: group('app-crash-'),
    errRows: group('app-err-'),
    mkfailRows: group('app-mkfail-'), // 서버 만들기 실패: <단계>-<원인>
    cfgRows: group('app-cfg-'),
    refSlugs: refSlugs, // 방문 경로 이름별 횟수 (아래에서 계산)
    dlClicks,
    startsToday: sum(today.filter((h) => h.path.startsWith('app-')), 'app-start-'),
    opensToday: sum(today.filter((h) => h.path.startsWith('app-')), 'app-open'),
    createsToday: sum(today.filter((h) => h.path.startsWith('app-')), 'app-create-'),
    starts30d: sum(app, 'app-start-'),
    opens30d: sum(app, 'app-open'),
    creates30d: sum(app, 'app-create-'),
    visits30d: site.reduce((n, h) => n + (h.count ?? 0), 0),
    opensDaily: perDay(app, 'app-open'),
    startsDaily: perDay(app, 'app-start-'),
    visitsDaily: perDay(site, '/'),
    startsBy: group('app-start-'),
    createsBy: group('app-create-'),
    versions: group('app-ver-').sort((a, b) => b[0].localeCompare(a[0], undefined, { numeric: true })),
    features: group('app-feature-'),
    pages: site.filter((h) => h.count).map((h) => [h.path, h.count]).sort((a, b) => b[1] - a[1]).slice(0, 12),
    refs: (refs.stats ?? []).filter((r) => r.name && !/cubepanel\.(kr|netlify)/.test(r.name)).map((r) => [r.name, r.count]).slice(0, 12),
    countries: (locs.stats ?? []).map((r) => [r.name, r.count])
  }
}

// ── 클라우드 /stats (폰에서 보기) ──
// 환경 변수(Cloudflare Pages 비밀값): STATS_PASSWORD(보기 비밀번호), ADMIN_KEY(로그인 중계 관리자 열쇠), GOATCOUNTER_TOKEN
// 이름 주소 DB는 이미 연결된 env.DB를 읽는다
async function sameText(a, b) {
  const h = (t) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)).then((x) => new Uint8Array(x))
  const [x, y] = await Promise.all([h(a), h(b)])
  let d = 0
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]
  return d === 0
}

async function serversFromDb(db) {
  const now = Date.now()
  const live = `online = 1 AND last_seen > ${now - 30 * 60_000}`
  const row = await db
    .prepare(`SELECT SUM(${live}) AS online, SUM(CASE WHEN ${live} THEN (CASE WHEN bedrock = 0 AND target = '' AND port <> 25565 THEN 2 ELSE 1 END) ELSE 0 END) AS records, SUM(last_seen > ${now - 86400_000}) AS day, SUM(last_seen > ${now - 7 * 86400_000}) AS week FROM names`)
    .first()
  // 이름 주소 쓰는 서버의 구성과 오래 쓰는 정도 (삭제된 이름은 빠져 있어서 유지율은 실제보다 높게 나온다)
  const w7 = now - 7 * 86400_000
  const w30 = now - 30 * 86400_000
  const mix = await db
    .prepare(`SELECT COUNT(*) AS total, SUM(target <> '' AND target <> 'relay.cubepanel.kr') AS tunnel, SUM(target = 'relay.cubepanel.kr') AS relay, SUM(bedrock = 1) AS bedrock, SUM(port <> 25565 AND port <> 19132) AS custom, COUNT(DISTINCT owner) AS owners, SUM(created < ${w7}) AS old7, SUM(created < ${w7} AND last_seen >= created + 7 * 86400000) AS kept7, SUM(created < ${w30}) AS old30, SUM(created < ${w30} AND last_seen >= created + 30 * 86400000) AS kept30 FROM names`)
    .first()
    .catch(() => null)
  return { online: row?.online ?? 0, records: row?.records ?? 0, day: row?.day ?? 0, week: row?.week ?? 0, mix: mix && { total: mix.total ?? 0, tunnel: mix.tunnel ?? 0, relay: mix.relay ?? 0, bedrock: mix.bedrock ?? 0, custom: mix.custom ?? 0, owners: mix.owners ?? 0, old7: mix.old7 ?? 0, kept7: mix.kept7 ?? 0, old30: mix.old30 ?? 0, kept30: mix.kept30 ?? 0 } }
}

// 이 시각까지만 비밀번호 없이 볼 수 있다 (운영자가 잠시 열어 둔 것). 지나면 저절로 다시 잠긴다
const OPEN_UNTIL = Date.parse('2026-12-24T18:12:00Z')

export async function handleStatsData(req, env) {
  const pw = String(env.STATS_PASSWORD ?? '').trim()
  const given = req.headers.get('x-stats-key') ?? ''
  const open = Date.now() < OPEN_UNTIL
  if (!open && (!pw || !given || !(await sameText(given, pw)))) return new Response('unauthorized', { status: 401, headers: { 'Cache-Control': 'no-store' } })
  // 매일 기록(GitHub Actions, stats-data 가지): 다운로드 기록과 날짜별 숫자 모음. 없으면 옛 위치(main)의 다운로드 기록만 쓴다
  const raw = (branch, file) => fetch(`https://raw.githubusercontent.com/${REPO}/${branch}/${file}`).then((r) => (r.ok ? r.text() : '')).catch(() => '')
  const [csvNew, csvOld, dailyText] = await Promise.all([raw('stats-data', 'downloads.csv'), raw('main', 'stats/downloads.csv'), raw('stats-data', 'daily.json')])
  const csv = csvNew || csvOld
  const [d, a, u, o] = await Promise.allSettled([downloads(csv, String(env.GITHUB_TOKEN ?? '').trim()), accounts(String(env.ADMIN_KEY ?? '').trim(), env.AUTH_SERVICE), usage(String(env.GOATCOUNTER_TOKEN ?? '').trim()), serversFromDb(env.DB)])
  const pick = (r) => (r.status === 'fulfilled' ? r.value : { error: String(r.reason?.message ?? r.reason) })
  const usageData = pick(u)
  let stored = {}
  try {
    stored = JSON.parse(dailyText || '{}')
  } catch {
    // 기록 파일이 깨졌으면 지금 받은 것만 쓴다
  }
  const out = { at: new Date().toISOString(), downloads: pick(d), accounts: pick(a), usage: usageData, servers: pick(o) }
  // 자체 중계 사용량(서울 서버 에이전트가 5분마다 보낸다): 날짜별 합계, 서버별 상위(해시 표시), 지금 배정된 수
  if (env.DB) {
    try {
      out.relay = await d1RelayStore(env.DB).usageSummary(new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10))
    } catch (e) {
      out.relay = { error: String(e?.message ?? e) }
    }
  }
  if (out.downloads && !out.downloads.error) out.downloads.history = dailyDownloads(stored.series, out.at.slice(0, 10), out.downloads.total)
  if (!usageData.error) out.insights = buildInsights(usageData, stored.series ?? {}, out.at.slice(0, 10))
  return Response.json(out, { headers: { 'Cache-Control': 'no-store' } })
}


// 날짜별 숫자(저장해 둔 것 + 지금 받은 것)와 이번에 센 것들에서 해석을 뽑는다. 화면(/stats)과 매일 알림(build-tools/stats-snapshot.mjs)이 같이 쓴다
export function buildInsights(usage, storedSeries, today) {
  const merged = mergeDaily(storedSeries, usage.daily)
  const series = toSeries(merged)
  const alertKeys = ['opens', 'starts', 'creates', 'visits', 'ok', 'fail', 'crash']
  const anomalies = detectAnomalies(Object.fromEntries(alertKeys.map((k) => [k, series[k] ?? []])), today)
  const health = healthByVersion(usage.healthOk, usage.healthFail, usage.healthCrash)
  const net = netFromRows(usage.netRows)
  const ad = adoption(usage.verDaily)
  const fn = funnel({ open: usage.funnelNow['open'], create: usage.funnelNow['create'], start: usage.funnelNow['start'], reach: usage.funnelNow['reach'] })
  const ages = usage.ageNow
  const wow = {}
  const weeks = {}
  for (const k of ['opens', 'starts', 'creates', 'visits']) {
    wow[k] = weekOverWeek(series[k] ?? [], today)
    weeks[k] = weekly(series[k] ?? [], 8, today)
  }
  return {
    today,
    historyDays: Math.max(0, ...Object.values(merged).map((m) => Object.keys(m).length)),
    series, // 저장해 둔 것까지 합친 날짜별 숫자 (화면에서 8주 막대 등에 쓴다)
    anomalies,
    healthAlerts: healthAlerts(health),
    health,
    net: { ...netSummary(net), raw: net },
    adoption: ad,
    funnel: fn,
    ages,
    cfg: cfgFromRows(usage.cfgRows),
    wow,
    weeks,
    conversion: conversion(usage.refSlugs, usage.dlClicks),
    sentences: insightSentences({ series, health, net, adoption: ad, funnel: fn, ages, today })
  }
}
