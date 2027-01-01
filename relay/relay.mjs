// 자체 중계 서버(frp)의 "주소 나눠 주기": 서버마다 중계 포트를 배정하고 티켓을 발급한다. (서울 서버의 에이전트가 티켓을 검증한다: relay-vps/)
// 앱이 /api/relay로 보내는 것:
//   {action:'lease', key, kinds:['java','voice',…]}  → 포트들과 티켓 (같은 열쇠는 항상 같은 포트를 받는다. 그래야 이름 주소가 안 바뀐다)
//   {action:'release', key}                          → 배정 반납
// 서울 서버의 에이전트가 보내는 것: {action:'usage', payload, sig}  → 서버별 사용량 (서명으로만 받는다)
// 앱에는 비밀 값이 없다: 열쇠는 앱이 만든 무작위 값이고, 여기서는 해시만 쓴다.
import { KINDS, PORT_MAX, PORT_MIN, TICKET_TTL_MS, ownerOf, signTicket, verifyReport } from './ticket.mjs'

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
const DEFAULT_HOST = 'relay.cubepanel.kr'
const MAX_OWNERS_PER_IP = 10 // 같은 인터넷 주소로 받을 수 있는 서버(열쇠) 수. 한 집에서 여러 명이 쓰는 경우를 생각해 넉넉히
const OWNER_WINDOW_MS = 24 * 3600_000 // 위 제한은 최근 하루 안에 켠 서버만 센다. 지웠거나 안 켜는 서버까지 세면 새 서버가 14일 동안 막힌다
const DEFAULT_MAX_ACTIVE = 60 // 최근 1시간 안에 쓴 서버 수 상한. 넘으면 새 서버는 'full' (앱은 playit으로 넘어간다)
const IDLE_DAYS = 14 // 이만큼 안 쓰면 포트를 돌려받는다
const PURGE_LIMIT = 20
const REPORT_SKEW_MS = 10 * 60_000
const DEFAULT_BW = '2MB' // 프록시 하나의 속도 상한 (서울 서버가 frps에 덮어쓴다)

export function d1RelayStore(db) {
  let ready
  const init = () =>
    (ready ??= db.batch
      ? db.batch([
          db.prepare('CREATE TABLE IF NOT EXISTS relay_leases (owner TEXT NOT NULL, kind TEXT NOT NULL, port INTEGER NOT NULL UNIQUE, ip TEXT, created INTEGER, last_seen INTEGER, PRIMARY KEY (owner, kind))'),
          db.prepare('CREATE TABLE IF NOT EXISTS relay_usage (day TEXT NOT NULL, owner TEXT NOT NULL, up INTEGER NOT NULL DEFAULT 0, down INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, owner))'),
          db.prepare('CREATE INDEX IF NOT EXISTS relay_leases_seen ON relay_leases (last_seen)'),
          db.prepare('CREATE INDEX IF NOT EXISTS relay_leases_ip ON relay_leases (ip)')
        ])
      : Promise.all([
          db.prepare('CREATE TABLE IF NOT EXISTS relay_leases (owner TEXT NOT NULL, kind TEXT NOT NULL, port INTEGER NOT NULL UNIQUE, ip TEXT, created INTEGER, last_seen INTEGER, PRIMARY KEY (owner, kind))').run(),
          db.prepare('CREATE TABLE IF NOT EXISTS relay_usage (day TEXT NOT NULL, owner TEXT NOT NULL, up INTEGER NOT NULL DEFAULT 0, down INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, owner))').run()
        ]).then(() => Promise.all([
          db.prepare('CREATE INDEX IF NOT EXISTS relay_leases_seen ON relay_leases (last_seen)').run(),
          db.prepare('CREATE INDEX IF NOT EXISTS relay_leases_ip ON relay_leases (ip)').run()
        ])))
  return {
    async leasesOf(owner) {
      await init()
      return (await db.prepare('SELECT kind, port FROM relay_leases WHERE owner = ?').bind(owner).all()).results ?? []
    },
    async ownersByIp(ip, since) {
      await init()
      return (await db.prepare('SELECT COUNT(DISTINCT owner) AS n FROM relay_leases WHERE ip = ? AND last_seen > ?').bind(ip, since).first())?.n ?? 0
    },
    async activeOwners(since) {
      await init()
      return (await db.prepare('SELECT COUNT(DISTINCT owner) AS n FROM relay_leases WHERE last_seen > ?').bind(since).first())?.n ?? 0
    },
    // 포트가 이미 쓰이고 있으면 false (UNIQUE)
    async insertLease(owner, kind, port, ip, now) {
      await init()
      try {
        await db.prepare('INSERT INTO relay_leases (owner, kind, port, ip, created, last_seen) VALUES (?, ?, ?, ?, ?, ?)').bind(owner, kind, port, ip, now, now).run()
        return true
      } catch {
        return false
      }
    },
    async touch(owner, ip, now) {
      await init()
      await db.prepare('UPDATE relay_leases SET last_seen = ?, ip = ? WHERE owner = ?').bind(now, ip, owner).run()
    },
    async deleteOwner(owner) {
      await init()
      await db.prepare('DELETE FROM relay_leases WHERE owner = ?').bind(owner).run()
    },
    async purgeIdle(before, limit) {
      await init()
      const res = await db.prepare('DELETE FROM relay_leases WHERE rowid IN (SELECT rowid FROM relay_leases WHERE last_seen < ? LIMIT ?)').bind(before, limit).run()
      return res?.meta?.changes ?? 0
    },
    async addUsage(day, rows) {
      await init()
      for (const r of rows)
        await db
          .prepare('INSERT INTO relay_usage (day, owner, up, down) VALUES (?, ?, ?, ?) ON CONFLICT(day, owner) DO UPDATE SET up = up + excluded.up, down = down + excluded.down')
          .bind(day, r.o, r.up, r.down)
          .run()
    },
    // 통계 화면용: 날짜별 합계와 서버별 합계 (소유자 표시는 해시라 누구인지 알 수 없다)
    async usageSummary(sinceDay) {
      await init()
      const days = (await db.prepare('SELECT day, SUM(up) AS up, SUM(down) AS down, COUNT(*) AS owners FROM relay_usage WHERE day >= ? GROUP BY day ORDER BY day').bind(sinceDay).all()).results ?? []
      const top = (await db.prepare("SELECT t.owner, (SELECT coalesce((SELECT n.name || '.cubepanel.kr' FROM names n WHERE n.port = l.port AND n.target = 'relay.cubepanel.kr' ORDER BY n.last_seen DESC LIMIT 1), 'relay.cubepanel.kr:' || l.port) FROM relay_leases l WHERE l.owner = t.owner ORDER BY kind = 'java' DESC, port LIMIT 1) AS addr, t.bytes FROM (SELECT owner, SUM(up) + SUM(down) AS bytes FROM relay_usage WHERE day >= ? GROUP BY owner ORDER BY bytes DESC LIMIT 30) t ORDER BY t.bytes DESC").bind(sinceDay).all()).results ?? []
      const leases = (await db.prepare('SELECT COUNT(DISTINCT owner) AS owners, COUNT(*) AS ports FROM relay_leases').first()) ?? { owners: 0, ports: 0 }
      return { days, top, leases }
    }
  }
}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10)

export async function handleRelay(req, env, storeOverride) {
  if (req.method === 'GET') return json({ ok: true, enabled: env.RELAY_ENABLED !== '0' && !!env.RELAY_SECRET })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const secret = env.RELAY_SECRET
  const store = storeOverride ?? (env.DB ? d1RelayStore(env.DB) : null)
  if (!secret || !store) return json({ error: 'not-configured' }, 503)

  let body
  try {
    const text = await req.text()
    if (text.length > 20_000) return json({ error: 'big' }, 413)
    body = JSON.parse(text)
  } catch {
    return json({ error: 'bad-request' }, 400)
  }
  const action = body?.action
  const now = Date.now()

  // 서울 서버의 에이전트가 보내는 사용량 (서명이 맞아야만 받는다)
  if (action === 'usage') {
    if (!(await verifyReport(secret, String(body.payload ?? ''), body.sig))) return json({ error: 'forbidden' }, 403)
    let p
    try {
      p = JSON.parse(body.payload)
    } catch {
      return json({ error: 'bad-request' }, 400)
    }
    if (!(Math.abs(now - p.at) < REPORT_SKEW_MS) || !Array.isArray(p.rows) || p.rows.length > 500) return json({ error: 'bad-request' }, 400)
    const rows = p.rows
      .filter((r) => /^[0-9a-f]{24}$/.test(r?.o) && Number.isFinite(r.up) && Number.isFinite(r.down) && r.up >= 0 && r.down >= 0)
      .map((r) => ({ o: r.o, up: Math.round(r.up), down: Math.round(r.down) }))
    await store.addUsage(dayOf(now), rows)
    return json({ ok: true, n: rows.length })
  }

  const key = String(body?.key ?? '')
  if (!/^[0-9a-f]{32}$/.test(key)) return json({ error: 'bad-request' }, 400)
  const owner = await ownerOf(key)

  if (action === 'release') {
    await store.deleteOwner(owner)
    return json({ ok: true })
  }
  if (action !== 'lease') return json({ error: 'bad-request' }, 400)

  // 끄기 스위치: 비용이 걱정되면 환경변수 RELAY_ENABLED=0 으로 바로 끈다 (앱은 playit으로 넘어간다)
  if (env.RELAY_ENABLED === '0') return json({ error: 'disabled' }, 200)

  const kinds = [...new Set(Array.isArray(body.kinds) ? body.kinds : [])]
  if (!kinds.length || kinds.length > KINDS.length || kinds.some((k) => !KINDS.includes(k))) return json({ error: 'bad-request' }, 400)
  const ip = req.headers.get('cf-connecting-ip') || ''

  const have = new Map((await store.leasesOf(owner)).map((r) => [r.kind, r.port]))
  if (!have.size) {
    // 처음 오는 서버: 같은 인터넷 주소로 너무 많거나, 전체가 꽉 찼으면 거절한다
    if ((await store.ownersByIp(ip, now - OWNER_WINDOW_MS)) >= MAX_OWNERS_PER_IP) return json({ error: 'limit' }, 200)
    if ((await store.activeOwners(now - 3600_000)) >= (Number(env.RELAY_MAX_ACTIVE) || DEFAULT_MAX_ACTIVE)) return json({ error: 'full' }, 200)
  }
  const ports = {}
  for (const kind of kinds) {
    if (have.has(kind)) {
      ports[kind] = have.get(kind)
      continue
    }
    let port = 0
    for (let i = 0; i < 30 && !port; i++) {
      const p = PORT_MIN + Math.floor(Math.random() * (PORT_MAX - PORT_MIN + 1))
      if (await store.insertLease(owner, kind, p, ip, now)) port = p
    }
    if (!port) return json({ error: 'full' }, 200)
    ports[kind] = port
  }
  await store.touch(owner, ip, now)
  await store.purgeIdle(now - IDLE_DAYS * 86400_000, PURGE_LIMIT) // 안 쓰는 배정은 이때 치운다
  const exp = now + TICKET_TTL_MS
  const ticket = await signTicket(secret, { o: owner, p: Object.values(ports), e: exp })
  return json({ ok: true, host: String(env.RELAY_HOST || DEFAULT_HOST).toLowerCase(), owner, ports, ticket, exp, bw: env.RELAY_BW || DEFAULT_BW })
}
