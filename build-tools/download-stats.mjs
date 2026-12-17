// 매일 다운로드 수 기록: GitHub Releases의 설치 파일(.exe) 받은 횟수를 stats/downloads.csv에 한 줄씩 남긴다.
// GitHub은 누적 횟수만 알려 줘서, 날마다 적어 두고 어제와 빼서 "하루 동안 늘어난 수"를 본다.
// 실행: node build-tools/download-stats.mjs  (GitHub Actions가 매일 한 번 실행한다: .github/workflows/stats-snapshot.yml. 예전에는 윈도우 작업 스케줄러였는데 2026-10-12 뒤로 멈춰 있었다)
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const file = process.env.DOWNLOADS_CSV || path.join(root, 'stats', 'downloads.csv') // 환경 변수로 다른 곳에 쓸 수 있다 (GitHub Actions는 stats-data 가지에 둔다)
const res = await fetch('https://api.github.com/repos/rlaxodbs1723-prog/mc-server-manager/releases', {
  headers: { 'User-Agent': 'mc-cubepanel-stats', ...(process.env.GITHUB_TOKEN && { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }) }
})
if (!res.ok) throw new Error(`GitHub 응답 ${res.status}`)
const releases = await res.json()
const now = {}
for (const r of releases) for (const a of r.assets) if (/\.exe$/i.test(a.name)) now[r.tag_name] = (now[r.tag_name] ?? 0) + a.download_count

const today = new Date().toLocaleDateString('sv-SE') // 2026-10-09
fs.mkdirSync(path.dirname(file), { recursive: true })
const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : ['date,total,today,versions']

// 예전 릴리즈를 지우면 GitHub에서 그 횟수도 사라진다. 기록에 남은 가장 큰 횟수를 그대로 이어서 센다
const seen = {}
for (const line of old.slice(1))
  for (const kv of (line.split(',')[3] ?? '').split(' ').filter(Boolean)) {
    const [tag, n] = kv.replace('(지움)', '').split('=')
    seen[tag] = Math.max(seen[tag] ?? 0, Number(n) || 0)
  }
for (const [tag, n] of Object.entries(now)) seen[tag] = Math.max(seen[tag] ?? 0, n)
const tags = Object.keys(seen).sort((x, y) => y.localeCompare(x, undefined, { numeric: true }))
const total = tags.reduce((sum, t) => sum + seen[t], 0)
const per = tags.map((t) => `${t}=${seen[t]}${t in now ? '' : '(지움)'}`)

const rows = old.filter((l, i) => i === 0 || !l.startsWith(today + ',')) // 같은 날 두 번 돌면 마지막 것만
const prev = rows.length > 1 ? Number(rows[rows.length - 1].split(',')[1]) : total
rows.push(`${today},${total},${total - prev},${per.join(' ')}`)
fs.writeFileSync(file, rows.join('\n') + '\n')
console.log(`${today} 누적 ${total} (오늘 +${total - prev})`)
