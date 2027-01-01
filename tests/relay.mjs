// 자체 중계(주소 나눠 주기·티켓·사용량) 시험: 실제 SQL(node:sqlite)로 저장소까지 확인한다
// 실행: node tests/relay.mjs  (npm test가 같이 돌린다)
import { DatabaseSync } from 'node:sqlite'
import { d1RelayStore, handleRelay } from '../relay/relay.mjs'
import { PORT_MAX, PORT_MIN, signReport, signTicket, verifyTicket } from '../relay/ticket.mjs'

let failed = 0
let n = 0
const expect = (ok, msg) => {
  n++
  if (!ok) {
    failed++
    console.log('  ✗ ' + msg)
  }
}
function fakeD1() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('CREATE TABLE names (name TEXT PRIMARY KEY, owner TEXT NOT NULL, ip TEXT, port INTEGER, bedrock INTEGER, target TEXT, online INTEGER, last_seen INTEGER, created INTEGER)') // 사이트 DB에는 이름 주소 표도 있다 (많이 쓴 서버를 이름 주소로 보여 줄 때 씀)
  return {
    prepare(sql) {
      let params = []
      const st = {
        bind(...p) {
          params = p
          return st
        },
        first: async () => sqlite.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
        run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } })
      }
      return st
    },
    batch: async (list) => Promise.all(list.map((s) => s.run())),
    raw: sqlite
  }
}
const SECRET = 'test-secret-0123456789'
const key = (i) => i.toString(16).padStart(32, '0')
const call = (body, env, headers = {}) => handleRelay(new Request('https://x/api/relay', { method: 'POST', headers: { 'cf-connecting-ip': '1.2.3.4', ...headers }, body: JSON.stringify(body) }), env)
const lease = async (env, k, kinds = ['java'], ip = '1.2.3.4') => (await call({ action: 'lease', key: key(k), kinds }, env, { 'cf-connecting-ip': ip })).json()

try {
  // 서울 서버 에이전트가 쓰는 ticket.mjs는 relay/ticket.mjs의 복사본이다. 다르면 티켓 검증이 어긋난다 (npm run relay:sync)
  const { readFileSync } = await import('node:fs')
  expect(readFileSync(new URL('../relay/ticket.mjs', import.meta.url), 'utf8') === readFileSync(new URL('../relay-vps/ticket.mjs', import.meta.url), 'utf8'), 'relay-vps/ticket.mjs가 relay/ticket.mjs와 달라요 (npm run relay:sync)')
  // 티켓
  const t = await signTicket(SECRET, { o: 'a'.repeat(24), p: [30001], e: Date.now() + 1000 })
  expect((await verifyTicket(SECRET, t))?.p[0] === 30001, '정상 티켓이 거절됐어요')
  expect((await verifyTicket('other-secret', t)) === null, '다른 비밀로 만든 티켓을 받아 줬어요')
  expect((await verifyTicket(SECRET, t.slice(0, -2) + 'xx')) === null, '변조된 티켓을 받아 줬어요')
  expect((await verifyTicket(SECRET, t, Date.now() + 5000)) === null, '만료된 티켓을 받아 줬어요')
  expect((await verifyTicket(SECRET, '')) === null && (await verifyTicket(SECRET, undefined)) === null && (await verifyTicket(SECRET, 'a.b')) === null, '이상한 티켓을 받아 줬어요')

  const db = fakeD1()
  const env = { DB: db, RELAY_SECRET: SECRET, RELAY_HOST: 'relay.example.kr' }

  // 설정이 없으면 / 상태 확인
  expect((await call({ action: 'lease', key: key(1), kinds: ['java'] }, {})).status === 503, '설정 없이 열렸어요')
  expect((await (await handleRelay(new Request('https://x/api/relay'), env)).json()).enabled === true, '상태가 켜짐으로 안 나와요')
  expect((await (await handleRelay(new Request('https://x/api/relay'), { ...env, RELAY_ENABLED: '0' })).json()).enabled === false, '끄기 스위치가 상태에 안 나와요')

  // 배정: 범위, 티켓, 같은 열쇠는 같은 포트
  const a = await lease(env, 1, ['java', 'voice', 'geyser'])
  expect(a.ok && a.host === 'relay.example.kr', `배정 실패: ${JSON.stringify(a)}`)
  const ports = Object.values(a.ports ?? {})
  expect(ports.length === 3 && new Set(ports).size === 3 && ports.every((p) => p >= PORT_MIN && p <= PORT_MAX), `포트가 이상해요: ${ports}`)
  const tk = await verifyTicket(SECRET, a.ticket)
  expect(tk?.o === a.owner && tk.p.length === 3 && ports.every((p) => tk.p.includes(p)), '티켓에 포트가 안 들어 있어요')
  expect(/^[0-9a-f]{24}$/.test(a.owner), '소유자 표시 모양이 이상해요')
  const again = await lease(env, 1, ['java', 'bedrock'])
  expect(again.ports.java === a.ports.java && again.ports.bedrock != null && !Object.values(a.ports).includes(again.ports.bedrock), '같은 열쇠가 다른 포트를 받았어요 (이름 주소 SRV가 바뀌면 안 돼요)')
  expect(JSON.stringify(await (await call({ action: 'lease', key: key(1), kinds: ['java'] }, env)).json()).includes(a.owner), '같은 소유자가 아니에요')
  const only = await lease(env, 1, ['java'])
  expect(JSON.stringify((await verifyTicket(SECRET, only.ticket)).p) === JSON.stringify([a.ports.java]), '티켓은 요청한 종류의 포트만 담아야 해요 (최소 권한)')

  // 다른 열쇠는 다른 포트
  const b = await lease(env, 2, ['java'])
  expect(b.ports.java !== a.ports.java && b.owner !== a.owner, '다른 열쇠가 같은 포트를 받았어요')

  // 이상한 요청
  expect((await call({ action: 'lease', key: 'zz', kinds: ['java'] }, env)).status === 400, '이상한 열쇠를 받아 줬어요')
  expect((await call({ action: 'lease', key: key(3), kinds: ['ssh'] }, env)).status === 400, '없는 종류를 받아 줬어요')
  expect((await call({ action: 'lease', key: key(3), kinds: [] }, env)).status === 400, '빈 종류를 받아 줬어요')
  expect((await call({ action: 'nope', key: key(3) }, env)).status === 400, '없는 동작을 받아 줬어요')
  expect((await handleRelay(new Request('https://x/api/relay', { method: 'POST', body: 'x'.repeat(30_000) }), env)).status === 413, '큰 요청을 받아 줬어요')

  // 끄기 스위치
  expect((await lease({ ...env, RELAY_ENABLED: '0' }, 4)).error === 'disabled', '끄기 스위치가 안 먹어요')

  // 같은 인터넷 주소로 서버 수 제한 (이미 가진 서버는 계속 쓸 수 있다)
  for (let i = 10; i < 19; i++) await lease(env, i, ['java'], '9.9.9.9')
  const lastOk = await lease(env, 19, ['java'], '9.9.9.9') // 10번째
  const over = await lease(env, 20, ['java'], '9.9.9.9') // 11번째
  expect(lastOk.ok && over.error === 'limit', `주소당 제한: ${JSON.stringify(over)}`)
  expect((await lease(env, 10, ['java'], '9.9.9.9')).ok, '이미 가진 서버가 막혔어요')
  // 어제보다 전에 켠 서버는 세지 않는다 (지운 서버가 자리를 차지해서 새 서버가 막히던 문제)
  db.raw.prepare('UPDATE relay_leases SET last_seen = ? WHERE owner = ?').run(Date.now() - 25 * 3600_000, lastOk.owner)
  expect((await lease(env, 20, ['java'], '9.9.9.9')).ok, '안 쓰는 서버가 자리를 차지해서 새 서버가 막혔어요')
  expect((await lease(env, 21, ['java'], '9.9.9.9')).error === 'limit', '최근에 켠 서버가 10개인데 더 받아 줬어요')

  // 전체 동시 상한
  const env2 = { DB: fakeD1(), RELAY_SECRET: SECRET, RELAY_MAX_ACTIVE: '2' }
  await lease(env2, 1, ['java'], '5.5.5.1')
  await lease(env2, 2, ['java'], '5.5.5.2')
  expect((await lease(env2, 3, ['java'], '5.5.5.3')).error === 'full', '전체 상한이 안 먹어요')
  expect((await lease(env2, 1, ['java'], '5.5.5.1')).ok, '이미 쓰던 서버가 막혔어요')

  // 반납
  await call({ action: 'release', key: key(2) }, env)
  const s = d1RelayStore(db)
  expect((await s.leasesOf(b.owner)).length === 0, '반납했는데 남아 있어요')

  // 안 쓰는 배정 회수: 14일 넘게 안 쓰면 다음 요청 때 치운다
  const old = Date.now() - 20 * 86400_000
  db.raw.prepare('UPDATE relay_leases SET last_seen = ? WHERE owner = ?').run(old, a.owner)
  await lease(env, 30, ['java'], '7.7.7.7')
  expect((await s.leasesOf(a.owner)).length === 0, '오래 안 쓴 배정이 안 치워져요')

  // 사용량 보고: 서명이 맞아야 받는다
  const report = (rows, at = Date.now()) => JSON.stringify({ at, rows })
  const send = async (payload, sig) => call({ action: 'usage', payload, sig }, env)
  const p1 = report([{ o: a.owner, up: 100, down: 900 }, { o: 'b'.repeat(24), up: 1, down: 2 }, { o: 'bad', up: 1, down: 1 }])
  expect((await send(p1, 'x')).status === 403, '서명 없이 사용량이 들어갔어요')
  expect((await send(p1, await signReport('other', p1))).status === 403, '다른 비밀로 서명한 사용량이 들어갔어요')
  const okRes = await (await send(p1, await signReport(SECRET, p1))).json()
  expect(okRes.ok && okRes.n === 2, `정상 사용량이 거절됐어요: ${JSON.stringify(okRes)} (모양이 이상한 줄은 빠져야 해요)`)
  const stale = report([{ o: a.owner, up: 5, down: 5 }], Date.now() - 3600_000)
  expect((await send(stale, await signReport(SECRET, stale))).status === 400, '옛 보고(되돌려 보내기)를 받아 줬어요')
  const p2 = report([{ o: a.owner, up: 50, down: 50 }])
  await send(p2, await signReport(SECRET, p2))
  const sum = await s.usageSummary('2000-01-01')
  expect(sum.days.length === 1 && sum.days[0].up === 151 && sum.days[0].down === 952 && sum.days[0].owners === 2, `합계가 이상해요: ${JSON.stringify(sum.days)}`)
  expect(sum.top[0].owner === a.owner && sum.top[0].bytes === 1100, `상위가 이상해요: ${JSON.stringify(sum.top)}`)
} catch (e) {
  failed++
  console.log('  ✗ 예외: ' + (e?.stack ?? e))
}
console.log(failed ? `중계: ${failed}개 실패` : `중계: ${n}개 확인`)
process.exit(failed ? 1 : 0)
