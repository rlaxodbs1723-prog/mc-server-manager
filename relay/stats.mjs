// 통계 모으기: 내 컴퓨터 통계 앱(build-tools/stats-app.mjs)과 클라우드 /stats가 같이 쓴다. 열쇠·토큰은 인자로 받는다 (저장소에는 넣지 않는다)
const REPO = 'rlaxodbs1723-prog/mc-server-manager'

// githubToken: 있으면 GitHub 요청 한도가 훨씬 넉넉하다 (없으면 클라우드 서버 주소를 여럿이 나눠 써서 403이 자주 난다)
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
  const api = async (p, q) => {
    const res = await fetch(`https://cubepanel.goatcounter.com/api/v0/${p}?${q}`, { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } })
    if (!res.ok) throw new Error(`GoatCounter 응답 ${res.status}`)
    return res.json()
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
      out.push(...(j.hits ?? []))
      if (!j.more) break
      exclude = out.map((h) => h.path_id)
    }
    return out
  }
  const now = new Date()
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const from30 = new Date(midnight - 29 * 86400_000)
  const [today, all, refs, locs] = await Promise.all([
    hits(midnight, now),
    hits(from30, now),
    api('stats/toprefs', range(from30, now, { limit: '20' })),
    api('stats/locations', range(from30, now, { limit: '10' }))
  ])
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
  return {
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
  return { online: row?.online ?? 0, records: row?.records ?? 0, day: row?.day ?? 0, week: row?.week ?? 0 }
}

export async function handleStatsData(req, env) {
  const pw = String(env.STATS_PASSWORD ?? '').trim()
  const given = req.headers.get('x-stats-key') ?? ''
  if (!pw || !given || !(await sameText(given, pw))) return new Response('unauthorized', { status: 401, headers: { 'Cache-Control': 'no-store' } })
  const csv = await fetch(`https://raw.githubusercontent.com/${REPO}/main/stats/downloads.csv`).then((r) => (r.ok ? r.text() : '')).catch(() => '')
  const [d, a, u, o] = await Promise.allSettled([downloads(csv, String(env.GITHUB_TOKEN ?? '').trim()), accounts(String(env.ADMIN_KEY ?? '').trim(), env.AUTH_SERVICE), usage(String(env.GOATCOUNTER_TOKEN ?? '').trim()), serversFromDb(env.DB)])
  const pick = (r) => (r.status === 'fulfilled' ? r.value : { error: String(r.reason?.message ?? r.reason) })
  return Response.json({ at: new Date().toISOString(), downloads: pick(d), accounts: pick(a), usage: pick(u), servers: pick(o) }, { headers: { 'Cache-Control': 'no-store' } })
}
