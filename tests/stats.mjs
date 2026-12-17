// 통계 해석 함수 시험 (relay/insights.mjs). 실행: node tests/stats.mjs
import assert from 'assert'
import { adoption, cfgFromRows, conversion, detectAnomalies, funnel, groupRefSlugs, healthAlerts, healthByVersion, insightSentences, mergeDaily, netFromRows, netSummary, refSlug, toSeries, weekOverWeek, weekly } from '../relay/insights.mjs'

let n = 0
const check = (name, fn) => {
  try {
    fn()
    n++
    console.log('  ✓', name)
  } catch (e) {
    console.log('  ✗', name, '\n    ', e.message)
    process.exitCode = 1
  }
}
const days = (from, count, f) => Array.from({ length: count }, (_, i) => [new Date(Date.parse(from + 'T00:00:00Z') + i * 86400_000).toISOString().slice(0, 10), f(i)])

check('유입 경로 이름: 같은 곳은 하나로, 모르면 기타·없으면 직접', () => {
  assert.equal(refSlug('m.search.naver.com'), 'naver')
  assert.equal(refSlug('m2pc'), 'naver')
  assert.equal(refSlug('l.instagram.com'), 'instagram')
  assert.equal(refSlug('insta'), 'instagram') // ?ref=insta
  assert.equal(refSlug('www.google.com'), 'google')
  assert.equal(refSlug('youtu.be'), 'youtube')
  assert.equal(refSlug(''), 'direct')
  assert.equal(refSlug('example.org'), 'other')
  assert.deepEqual(groupRefSlugs([['m.search.naver.com', 3], ['m2pc', 2], ['x.org', 1]]), { naver: 5, other: 1 })
})

check('방문 → 다운로드 전환: 방문이 없는 경로는 비율 없음', () => {
  const r = conversion({ naver: 100, google: 20 }, { naver: 10, discord: 2 })
  assert.equal(r[0].slug, 'naver')
  assert.equal(r[0].rate, 0.1)
  assert.equal(r.find((x) => x.slug === 'discord').rate, null)
})

check('버전 점유율: 최신 버전이 절반·90%에 닿기까지 며칠', () => {
  const v = {
    '1.4.0': Object.fromEntries(days('2026-12-01', 10, (i) => [i < 2 ? 0 : 20 - i * 2]).map(([d, n]) => [d, Math.max(0, n)])),
    '1.4.1': Object.fromEntries(days('2026-12-01', 10, (i) => (i < 2 ? 0 : i * 3)))
  }
  const a = adoption(v)
  assert.equal(a.latest, '1.4.1')
  assert.equal(a.latestSince, '2026-12-03')
  assert.ok(a.daysTo50 >= 0 && a.daysTo50 <= 5, `daysTo50=${a.daysTo50}`)
  assert.ok(a.weekShare[0].ver === '1.4.1')
  assert.equal(adoption({}), null)
})

check('버전 점유율: 숫자 순서로 정렬 (1.10이 1.9보다 새 것)', () => {
  const a = adoption({ '1.9.0': { '2026-12-01': 5 }, '1.10.0': { '2026-12-01': 5 } })
  assert.equal(a.latest, '1.10.0')
})

check('버전별 켜기 성공·실패·튕김 비율', () => {
  const rows = healthByVersion([['1.4.0', 90], ['1.4.1', 40]], [['1.4.0', 10], ['1.4.1', 20]], [['1.4.1', 8]])
  assert.equal(rows[0].ver, '1.4.1')
  assert.equal(rows[0].failRate, 20 / 60)
  assert.equal(rows[0].crashRate, 8 / 40)
  assert.equal(rows[1].failRate, 0.1)
})

check('릴리스 경고: 새 버전만 크게 나쁠 때만, 표본이 적으면 말하지 않는다', () => {
  const bad = healthByVersion([['1.4.0', 190], ['1.4.1', 40]], [['1.4.0', 10], ['1.4.1', 20]], [])
  assert.equal(healthAlerts(bad)[0].kind, 'fail')
  const same = healthByVersion([['1.4.0', 190], ['1.4.1', 190]], [['1.4.0', 10], ['1.4.1', 10]], [])
  assert.equal(healthAlerts(same).length, 0)
  const small = healthByVersion([['1.4.0', 190], ['1.4.1', 3]], [['1.4.0', 10], ['1.4.1', 5]], [])
  assert.equal(healthAlerts(small).length, 0)
})

check('첫 실행 퍼널: 앞 단계 대비·처음 대비 비율', () => {
  const f = funnel({ open: 100, create: 60, start: 45, reach: 20 })
  assert.equal(f[1].ofPrev, 0.6)
  assert.equal(f[3].ofFirst, 0.2)
  assert.equal(funnel({})[0].ofFirst, null)
})

check('접속 성공률: 직접 연 포트·터널은 성공, 막힘·실패는 실패', () => {
  const s = netSummary({ upnp: 80, reach: 60, blocked: 20, manual: 5, tunnel: 10, tunnelFail: 5, fail: { 'double-nat': 15, 'no-upnp': 5 } })
  assert.equal(s.good, 75)
  assert.equal(s.attempts, 75 + 20 + 5 + 20)
  assert.equal(s.reachRate, 0.75)
  assert.equal(s.failBy[0][0], 'double-nat')
  assert.equal(netSummary({}).goodRate, null)
})

check('전주 대비·주 단위 합계 (끝난 날만)', () => {
  const s = days('2026-12-01', 15, (i) => (i < 7 ? 10 : i < 14 ? 15 : 999))
  const w = weekOverWeek(s, '2026-12-15') // 15번째 날(12-15)은 아직 안 끝남
  assert.equal(w.thisWeek, 105)
  assert.equal(w.prevWeek, 70)
  assert.equal(Math.round(w.pct * 100), 50)
  assert.equal(weekOverWeek(s.slice(0, 5), '2026-12-15'), null)
  const wk = weekly(s, 3, '2026-12-15')
  assert.equal(wk.length, 2)
  assert.deepEqual(wk.map((x) => x.n), [70, 105])
})

check('이상 징후: 평소보다 확 다르면 알리고, 평소 흔들림·작은 숫자는 무시', () => {
  const calm = days('2026-12-01', 10, (i) => 100 + (i % 2) * 4)
  assert.equal(detectAnomalies({ opens: calm }, '2026-12-11').length, 0)
  const drop = [...calm.slice(0, 9), ['2026-12-10', 30]]
  const a = detectAnomalies({ opens: drop }, '2026-12-11')
  assert.equal(a.length, 1)
  assert.equal(a[0].dir, 'down')
  assert.equal(a[0].day, '2026-12-10')
  const tiny = days('2026-12-01', 10, (i) => (i === 9 ? 3 : 1))
  assert.equal(detectAnomalies({ fail: tiny }, '2026-12-11').length, 0)
  assert.equal(detectAnomalies({ opens: calm.slice(0, 5) }, '2026-12-06').length, 0) // 날이 모자라면 말하지 않는다
  const up = [...calm.slice(0, 9), ['2026-12-10', 400]]
  assert.equal(detectAnomalies({ opens: up }, '2026-12-11')[0].dir, 'up')
  assert.equal(detectAnomalies({ opens: up }, '2026-12-10').length, 0) // 오늘 값은 아직 안 끝나서 보지 않는다
})

check('매일 기록 합치기: 새 값이 덮어쓰고, 없던 날은 채운다, 오래된 건 지운다', () => {
  const old = { opens: { '2026-12-01': 5, '2026-12-02': 6 } }
  const m = mergeDaily(old, { opens: [['2026-12-02', 9], ['2026-12-03', 7]], starts: [['2026-12-03', 2]] })
  assert.deepEqual(m.opens, { '2026-12-01': 5, '2026-12-02': 9, '2026-12-03': 7 })
  assert.deepEqual(m.starts, { '2026-12-03': 2 })
  assert.deepEqual(old.opens, { '2026-12-01': 5, '2026-12-02': 6 }) // 원래 것은 안 바뀐다
  assert.deepEqual(toSeries(m).opens.map((x) => x[0]), ['2026-12-01', '2026-12-02', '2026-12-03'])
  const old2 = mergeDaily({ opens: { '2020-01-01': 1 } }, { opens: [['2099-01-01', 1]] }, 800)
  assert.ok(!('2020-01-01' in old2.opens))
})

check('문장: 의미 있는 변화만, 표본이 작으면 조용히', () => {
  const series = { opens: days('2026-12-01', 15, (i) => (i < 7 ? 10 : 20)), starts: days('2026-12-01', 15, () => 1) }
  const t = insightSentences({ series, today: '2026-12-15' })
  assert.ok(t.some((x) => /앱 켠 횟수: 지난주보다 \+/.test(x)), t.join('|'))
  assert.ok(!t.some((x) => /서버 켠 횟수/.test(x))) // 변화 없음
  assert.deepEqual(insightSentences({}), [])
})

check('접속·설정 목록 풀기: 이유별 실패, 종류별 분포', () => {
  const net = netFromRows([['upnp', 5], ['fail-double-nat', 3], ['fail-no-upnp', 1], ['tunnel-fail', 2], ['tunnel', 4]])
  assert.deepEqual(net.fail, { 'double-nat': 3, 'no-upnp': 1 })
  assert.equal(net.tunnelFail, 2)
  assert.equal(net.tunnel, 4)
  const cfg = cfgFromRows([['mem-3-4', 10], ['mem-5-6', 20], ['mc-1.21', 9], ['pack-plain', 3]])
  assert.deepEqual(cfg.mem, [['5-6', 20], ['3-4', 10]])
  assert.deepEqual(cfg.mc, [['1.21', 9]])
})

console.log(`\n${n}개 확인`)
