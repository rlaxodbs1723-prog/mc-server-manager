// 통계 보기: 내 컴퓨터에서만 도는 작은 대시보드. 켜면 브라우저가 열리고 모든 통계를 한 번에 모아 보여 준다.
// 실행: node build-tools/stats-app.mjs  (바탕화면 CubePanel 폴더의 "통계 보기.bat")
//   - 다운로드: GitHub 릴리스 (지운 릴리스의 횟수는 stats/downloads.csv 기록에서 이어 센다)
//   - 계정: 로그인 중계의 관리자 통계 (열쇠는 ~/.cubepanel-admin-key, 저장소에는 넣지 않는다)
//   - 앱 사용: GoatCounter의 익명 사용 통계 (앱 켜기·서버 만들기·서버 켜기 횟수. 토큰은 ~/.cubepanel-goatcounter-token)
//     통계 보내기를 끈 사용자와 개발용 앱은 세지 않는다
//   - 켜진 서버: 이름 주소 DB(D1)를 이 컴퓨터의 wrangler 로그인으로 읽는다 (이름 주소를 쓰는 서버만)
// 127.0.0.1에서만 열린다 (같은 와이파이의 다른 기기도 못 본다)
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { exec, execFile } from 'child_process'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const keyFile = path.join(os.homedir(), '.cubepanel-admin-key')
const goatFile = path.join(os.homedir(), '.cubepanel-goatcounter-token')

import { downloads as dl, accounts as acc, usage as use, buildInsights } from '../relay/stats.mjs'
import { PAGE } from '../relay/stats-page.mjs'

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '')
const downloads = () => dl(read(path.join(root, 'stats', 'downloads.csv')))
const accounts = () => acc(read(keyFile))
const usage = () => use(read(goatFile))

// npx가 받아 둔 wrangler 중 가장 최근 것 (여기서 새로 내려받지는 않는다)
function findWrangler() {
  const cache = path.join(process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'npm-cache') : path.join(os.homedir(), '.npm'), '_npx')
  if (!fs.existsSync(cache)) return null
  return fs
    .readdirSync(cache)
    .map((d) => path.join(cache, d, 'node_modules', 'wrangler', 'bin', 'wrangler.js'))
    .filter((f) => fs.existsSync(f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
}

// 앱은 켜져 있는 동안 15분마다 신호를 남기므로, 30분 안에 신호가 있으면 켜진 것으로 본다
// 누적 다운로드 그래프: 매일 기록(stats-snapshot)의 날짜별 합계 + 오늘 값. 예전 stats/downloads.csv는 10월에 멈춰서 쓰지 않는다
const dailyDownloads = (series, today, total) => {
  const m = { ...(series?.downloads_total ?? {}) }
  if (typeof total === 'number') m[today] = total
  return Object.entries(m).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-30).map(([date, n]) => ({ date, total: n }))
}

async function onlineServers() {
  const wrangler = findWrangler()
  if (!wrangler) throw new Error('wrangler가 없어요. 터미널에서 npx wrangler login을 한 번 해 주세요')
  const now = Date.now()
  const live = `online = 1 AND last_seen > ${now - 30 * 60_000}`
  const sql = `SELECT SUM(${live}) AS online, SUM(CASE WHEN ${live} THEN (CASE WHEN bedrock = 0 AND target = '' AND port <> 25565 THEN 2 ELSE 1 END) ELSE 0 END) AS records, SUM(last_seen > ${now - 86400_000}) AS day, SUM(last_seen > ${now - 7 * 86400_000}) AS week FROM names`
  const out = await new Promise((resolve, reject) =>
    execFile(process.execPath, [wrangler, 'd1', 'execute', 'cubepanel-names', '--remote', '--json', '--command', sql], { cwd: root, timeout: 60_000, windowsHide: true }, (err, stdout) =>
      err ? reject(new Error('이름 주소 DB를 못 읽었어요. 터미널에서 npx wrangler login을 해 주세요')) : resolve(stdout)
    )
  )
  const row = JSON.parse(out.slice(out.indexOf('[')))[0].results[0]
  return { online: row.online ?? 0, records: row.records ?? 0, day: row.day ?? 0, week: row.week ?? 0 }
}

// 자체 중계 사용량 (사이트 통계의 out.relay와 같은 모양): 이름 주소처럼 wrangler로 D1을 읽는다
async function d1(sql) {
  const wrangler = findWrangler()
  if (!wrangler) throw new Error('wrangler가 없어요. 터미널에서 npx wrangler login을 한 번 해 주세요')
  const out = await new Promise((resolve, reject) =>
    execFile(process.execPath, [wrangler, 'd1', 'execute', 'cubepanel-names', '--remote', '--json', '--command', sql], { cwd: root, timeout: 60_000, windowsHide: true }, (err, stdout) =>
      err ? reject(new Error('중계 자료를 못 읽었어요. 터미널에서 npx wrangler login을 해 주세요')) : resolve(stdout)
    )
  )
  return JSON.parse(out.slice(out.indexOf('[')))[0].results ?? []
}
async function relayUsage() {
  const since = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error('날짜 오류')
  // 표가 아직 없으면(중계를 아무도 안 썼으면) 빈 자료로 본다
  const safe = (sql) => d1(sql).catch((e) => (/no such table/i.test(String(e?.message)) ? [] : Promise.reject(e)))
  const [days, top, leases] = await Promise.all([
    safe(`SELECT day, SUM(up) AS up, SUM(down) AS down, COUNT(*) AS owners FROM relay_usage WHERE day >= '${since}' GROUP BY day ORDER BY day`),
    safe(`SELECT t.owner, (SELECT coalesce((SELECT n.name || '.cubepanel.kr' FROM names n WHERE n.port = l.port AND n.target = 'relay.cubepanel.kr' ORDER BY n.last_seen DESC LIMIT 1), 'relay.cubepanel.kr:' || l.port) FROM relay_leases l WHERE l.owner = t.owner ORDER BY kind = 'java' DESC, port LIMIT 1) AS addr, t.bytes FROM (SELECT owner, SUM(up) + SUM(down) AS bytes FROM relay_usage WHERE day >= '${since}' GROUP BY owner ORDER BY bytes DESC LIMIT 30) t ORDER BY t.bytes DESC`),
    safe('SELECT COUNT(DISTINCT owner) AS owners, COUNT(*) AS ports FROM relay_leases')
  ])
  return { days, top, leases: leases[0] ?? { owners: 0, ports: 0 } }
}

async function collect() {
  const [d, a, u, o, r] = await Promise.allSettled([downloads(), accounts(), usage(), onlineServers(), relayUsage()])
  // 매일 기록(GitHub Actions)이 쌓은 날짜별 숫자: 있으면 30일을 넘는 비교와 이상 징후에 쓴다
  const stored = await fetch('https://raw.githubusercontent.com/rlaxodbs1723-prog/mc-server-manager/stats-data/daily.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
  const at = new Date().toISOString()
  const out = {
    at,
    downloads: d.status === 'fulfilled' ? d.value : { error: String(d.reason?.message ?? d.reason) },
    accounts: a.status === 'fulfilled' ? a.value : { error: String(a.reason?.message ?? a.reason) },
    usage: u.status === 'fulfilled' ? u.value : { error: String(u.reason?.message ?? u.reason) },
    servers: o.status === 'fulfilled' ? o.value : { error: String(o.reason?.message ?? o.reason) },
    relay: r.status === 'fulfilled' ? r.value : { error: String(r.reason?.message ?? r.reason) }
  }
  if (out.downloads && !out.downloads.error) out.downloads.history = dailyDownloads(stored.series, at.slice(0, 10), out.downloads.total)
  if (!out.usage.error) out.insights = buildInsights(out.usage, stored.series ?? {}, at.slice(0, 10))
  return out
}


const server = http.createServer(async (req, res) => {
  if (req.url === '/data') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    return res.end(JSON.stringify(await collect()))
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(PAGE)
})
server.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}`
  console.log(`CubePanel 통계: ${url}  (이 창을 닫으면 꺼져요)`)
  if (!process.env.STATS_NO_OPEN) exec(process.platform === 'win32' ? `start "" "${url}"` : `open "${url}"`)
})
