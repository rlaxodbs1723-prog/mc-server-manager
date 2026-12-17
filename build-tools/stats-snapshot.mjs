// 매일 기록 + 이상 징후 알림 (GitHub Actions가 하루 한 번 실행한다: .github/workflows/stats-snapshot.yml)
// 클라우드 /api/stats에서 지금까지 센 것을 받아, "날짜별 숫자"를 stats-data 가지의 daily.json에 합쳐 둔다.
// 그러면 GoatCounter가 보여 주는 최근 30일을 넘는 기간도 비교할 수 있다 (같은 날은 새 값으로 덮어쓴다).
// 평소와 다른 점이 있으면 디스코드 웹후크(STATS_ALERT_WEBHOOK)로 알린다 (없으면 로그에만 남긴다).
// 실행: STATS_PASSWORD=… node build-tools/stats-snapshot.mjs <daily.json 경로>
import fs from 'fs'
import { mergeDaily, toSeries } from '../relay/insights.mjs'

const file = process.argv[2]
const pw = String(process.env.STATS_PASSWORD ?? '').trim()
if (!file || !pw) {
  console.error('사용법: STATS_PASSWORD=… node build-tools/stats-snapshot.mjs <daily.json>')
  process.exit(1)
}
const LABEL = { opens: '앱 켠 횟수', starts: '서버 켠 횟수', creates: '서버 만든 횟수', visits: '사이트 방문', ok: '서버 켜기 성공', fail: '서버 켜기 실패', crash: '서버 튕김' }
const url = process.env.STATS_URL || 'https://cubepanel.kr/api/stats'

const res = await fetch(url, { headers: { 'x-stats-key': pw } })
if (!res.ok) throw new Error(`통계 응답 ${res.status}`)
const data = await res.json()
if (data.usage?.error) throw new Error(`앱 사용 통계를 못 받았어요: ${data.usage.error}`)

let old = {}
try {
  old = JSON.parse(fs.readFileSync(file, 'utf8'))
} catch {
  // 처음이거나 깨졌으면 새로 시작한다
}
const today = String(data.at).slice(0, 10)
const extra = {}
if (data.downloads && !data.downloads.error) extra.downloads_total = [[today, data.downloads.total]]
if (data.accounts && !data.accounts.error) {
  extra.accounts_total = [[today, data.accounts.accounts]]
  extra.accounts_new = data.accounts.daily ?? []
}
if (data.servers && !data.servers.error) extra.names_online = [[today, data.servers.online]]
const series = mergeDaily(old.series ?? {}, { ...data.usage.daily, ...extra })

// 알림: 어제 기준 이상 징후와 새 버전 경고. 같은 것을 두 번 알리지 않는다
const alerts = []
const done = new Set(old.alerted ?? [])
for (const a of data.insights?.anomalies ?? []) alerts.push({ key: `${a.day}:${a.name}`, text: `${LABEL[a.name] ?? a.name} ${a.day.slice(5)}: ${a.value} (평소 ${a.mean}, ${a.pct >= 0 ? '+' : ''}${Math.round(a.pct * 100)}%)` })
for (const a of data.insights?.healthAlerts ?? []) alerts.push({ key: `${today}:health:${a.ver}:${a.kind}`, text: `v${a.ver} 서버 ${a.kind === 'fail' ? '켜기 실패' : '튕김'} ${Math.round(a.rate * 100)}% (이전 ${Math.round(a.baseRate * 100)}%, ${a.n}건)` })
const fresh = alerts.filter((a) => !done.has(a.key))

fs.writeFileSync(file, JSON.stringify({ updated: data.at, series, alerted: [...done, ...fresh.map((a) => a.key)].slice(-200) }))
console.log(`기록: ${Object.keys(series).length}개 항목, ${Math.max(0, ...Object.values(toSeries(series)).map((s) => s.length))}일치`)

if (fresh.length) {
  const text = ['**CubePanel 통계: 평소와 다른 점**', ...fresh.map((a) => '• ' + a.text)].join('\n')
  console.log(text)
  const hook = String(process.env.STATS_ALERT_WEBHOOK ?? '').trim()
  if (hook) {
    const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'CubePanel 통계', content: text.slice(0, 1900), allowed_mentions: { parse: [] } }) })
    if (!r.ok) console.log(`알림을 못 보냈어요 (${r.status})`)
  } else console.log('(STATS_ALERT_WEBHOOK이 없어서 알림은 보내지 않았어요)')
} else console.log('평소와 다른 점 없음')
