// 통계 화면(HTML). 내 컴퓨터용 통계 앱(build-tools/stats-app.mjs)과 클라우드 /stats가 같이 쓴다
// 데이터 주소(DATA_URL)와 비밀번호 입력은 화면이 알아서 맞춘다 (401이면 비밀번호를 물어본다)
export const PAGE = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CubePanel 통계</title>
<style>
  :root { --bg:#101013; --s1:#1b1d23; --s2:#23262e; --line:#2d313a; --t1:#f2f3f5; --t2:#b0b6c0; --t3:#7d8591; --blue:#3182f6; --green:#35d07f; --violet:#a78bfa; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--t1); font-family:'Pretendard Variable',Pretendard,system-ui,'Malgun Gothic',sans-serif; -webkit-font-smoothing:antialiased; }
  .wrap { max-width: 1100px; margin: 0 auto; padding: 28px 24px 48px; }
  header { display:flex; align-items:center; gap:12px; margin-bottom: 22px; }
  header h1 { font-size: 22px; margin:0; }
  header .at { color: var(--t3); font-size: 13px; }
  header button { margin-left:auto; white-space:nowrap; font:inherit; font-weight:700; font-size:14px; padding:9px 16px; border:0; border-radius:10px; background:var(--s2); color:var(--t1); cursor:pointer; }
  header button:hover { background:#2d313a; }
  h2 { font-size: 15px; color: var(--t2); margin: 26px 0 10px; font-weight: 600; }
  .tiles { display:grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
  .tile { background:var(--s1); border:1px solid var(--line); border-radius:16px; padding:16px 18px; }
  .tile .k { color:var(--t3); font-size:13px; }
  .tile .v { font-size:30px; font-weight:800; margin-top:4px; font-variant-numeric: tabular-nums; letter-spacing:-0.01em; }
  .tile .d { color:var(--t3); font-size:12.5px; margin-top:2px; }
  .tile.big .v { color: var(--blue); }
  .card { background:var(--s1); border:1px solid var(--line); border-radius:16px; padding:18px; }
  .row2 { display:grid; grid-template-columns: 1.4fr 1fr; gap:12px; }
  @media (max-width: 800px) { .row2 { grid-template-columns: 1fr; } }
  table { width:100%; border-collapse:collapse; font-size:13.5px; font-variant-numeric: tabular-nums; }
  th, td { text-align:left; padding:8px 6px; border-bottom:1px solid var(--line); }
  th { color:var(--t3); font-weight:600; }
  td.n { text-align:right; }
  .bar { height:8px; border-radius:4px; background:var(--blue); }
  .err { color:#f87171; font-size:14px; }
  .legend { display:flex; gap:14px; color:var(--t3); font-size:12.5px; margin-top:8px; }
  .legend i { display:inline-block; width:10px; height:10px; border-radius:3px; margin-right:5px; vertical-align:-1px; }
  svg text { fill: var(--t3); font-size: 11px; }
  .tabs { display:flex; gap:6px; margin:0 0 6px; overflow-x:auto; position:sticky; top:0; background:var(--bg); padding:8px 0; z-index:5; }
  .tabs button { font:inherit; font-weight:700; font-size:14px; padding:9px 16px; border:0; border-radius:999px; background:var(--s1); color:var(--t2); cursor:pointer; white-space:nowrap; }
  .tabs button.on { background:var(--blue); color:#fff; }
  .pane { display:none; } .pane.on { display:block; }
  .delta { font-size:12.5px; margin-top:2px; } .up { color:var(--green); } .down { color:#f87171; }
  .gate { max-width:320px; margin:18vh auto; text-align:center; } .gate input { width:100%; font:inherit; padding:12px; border-radius:10px; border:1px solid var(--line); background:var(--s1); color:var(--t1); margin:12px 0; }
  @media (max-width: 600px) { .wrap { padding:16px 12px 40px; } header h1 { font-size:19px; } .tile .v { font-size:25px; } .tiles { grid-template-columns: repeat(2, 1fr); gap:8px; } .tile { padding:12px 14px; } td .bar { display:none; } }
  .tip { position: fixed; pointer-events:none; background:#000c; border:1px solid var(--line); padding:6px 9px; border-radius:8px; font-size:12.5px; display:none; }
</style></head>
<body><div class="wrap">
  <header><h1>CubePanel 통계</h1><span class="at" id="at">불러오는 중…</span><button id="re">새로 고침</button></header>
  <div id="app"></div>
</div><div class="tip" id="tip"></div>
<script>
const $ = (s) => document.querySelector(s)
const fmt = (n) => (n ?? 0).toLocaleString('ko-KR')
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const tile = (k, v, d = '', big = false) => '<div class="tile' + (big ? ' big' : '') + '"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="d">' + d + '</div></div>'

// 막대그래프 (날짜별)
function bars(points, color) {
  if (!points.length) return '<p class="d" style="color:var(--t3)">아직 기록이 없어요.</p>'
  const W = 640, H = 170, P = 26
  const max = Math.max(1, ...points.map((p) => p[1]))
  const bw = (W - P * 2) / points.length
  let out = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%">'
  points.forEach(([label, n], i) => {
    const h = (n / max) * (H - P * 2)
    const x = P + i * bw + bw * 0.15
    out += '<rect data-tip="' + esc(label) + ': ' + fmt(n) + '" x="' + x + '" y="' + (H - P - h) + '" width="' + bw * 0.7 + '" height="' + Math.max(h, 1) + '" rx="3" fill="' + color + '"/>'
    if (points.length <= 16 || i % Math.ceil(points.length / 10) === 0) out += '<text x="' + (x + bw * 0.35) + '" y="' + (H - 8) + '" text-anchor="middle">' + esc(label.slice(5)) + '</text>'
  })
  return out + '</svg>'
}

// 이름·숫자 목록 + 막대
const FEATURE = { share: '서버 공유 코드 만들기', 'share-join': '공유받기(코드 입력)', login: '로그인 시도', discord: '디스코드 알림 설정', tunnel: '터널로 열기', backup: '백업 만들기', restore: '백업 되돌리기', bugreport: '버그 제보', mod: '모드 설치', domain: '이름 주소 정하기' }
function list(rows, color, empty = '아직 기록이 없어요.') {
  if (!rows.length) return '<p style="color:var(--t3);font-size:13px;margin:0">' + empty + '</p>'
  const top = Math.max(1, ...rows.map((r) => r[1]))
  const total = rows.reduce((n, r) => n + r[1], 0)
  return '<table>' + rows.map((r) => '<tr><td>' + esc(r[0]) + '</td><td class="n">' + fmt(r[1]) + '</td><td class="n" style="color:var(--t3);width:48px">' + Math.round((r[1] / total) * 100) + '%</td><td style="width:35%"><div class="bar" style="background:' + color + ';width:' + (r[1] / top) * 100 + '%"></div></td></tr>').join('') + '</table>'
}

// 같은 곳에서 온 주소는 합친다 (m2pc는 모바일 네이버 검색이 PC 화면으로 넘어온 것)
function groupRefs(rows) {
  const name = (n) => {
    const x = n.toLowerCase()
    if (/naver|^m2pc$/.test(x)) return '네이버'
    if (/instagram/.test(x)) return '인스타그램'
    if (/google/.test(x)) return 'Google'
    if (/bing/.test(x)) return 'Bing'
    if (/youtube|youtu[.]be/.test(x)) return 'YouTube'
    if (/chatgpt|openai/.test(x)) return 'ChatGPT'
    if (/discord/.test(x)) return 'Discord'
    return n.replace(/^www[.]/, '')
  }
  const m = {}
  for (const [n, c] of rows) m[name(n)] = (m[name(n)] ?? 0) + c
  return Object.entries(m).sort((a, b) => b[1] - a[1])
}
let TAB = 'sum'
function pane(id, html) { return '<div class="pane' + (TAB === id ? ' on' : '') + '" id="p-' + id + '">' + html + '</div>' }

function render(d) {
  $('#at').textContent = new Date(d.at).toLocaleString('ko-KR') + ' 기준'
  const D = d.downloads, A = d.accounts, U = d.usage, S = d.servers
  let h = '', sum = '', use = '', site = '', dl = ''
  h += '<div class="tiles">'
  h += D.error ? '' : tile('전체 다운로드', fmt(D.total), '윈도우 ' + fmt(D.win + D.removed) + ' · 맥 ' + fmt(D.mac), true)
  h += D.error || !D.latest ? '' : tile('최신 버전 ' + esc(D.latest.tag), fmt(D.latest.win + D.latest.mac), new Date(D.latest.date).toLocaleDateString('ko-KR') + ' 출시')
  h += A.error ? '' : tile('로그인 계정', fmt(A.accounts), 'Discord ' + fmt(A.byProvider?.discord) + ' · Google ' + fmt(A.byProvider?.google), true)
  h += A.error ? '' : tile('오늘 새 가입', fmt(A.new1d), '최근 7일 ' + fmt(A.new7d))
  h += A.error ? '' : tile('로그인 중인 기기', fmt(A.loggedInDevices), '계정 ' + fmt(A.loggedInAccounts) + '명')
  h += U.error ? '' : tile('오늘 서버 켠 횟수', fmt(U.startsToday), '최근 30일 ' + fmt(U.starts30d), true)
  h += U.error ? '' : tile('오늘 앱 켠 횟수', fmt(U.opensToday), '최근 30일 ' + fmt(U.opens30d))
  h += U.error ? '' : tile('오늘 새로 만든 서버', fmt(U.createsToday), '최근 30일 ' + fmt(U.creates30d))
  h += U.error ? '' : tile('사이트 방문 (30일)', fmt(U.visits30d), '하루 평균 ' + fmt(Math.round(U.visits30d / 30)))
  h += S.error ? tile('지금 켜진 서버', '-', esc(S.error)) : tile('지금 켜진 서버', fmt(S.online), '이름 주소 쓰는 서버만 · 24시간 ' + fmt(S.day) + ' · 7일 ' + fmt(S.week), true)
  h += S.error ? '' : tile('이름 주소 DNS 칸', fmt(S.records) + ' / 200', '지금 켜진 서버가 쓰는 칸 (추정)')
  h += '</div>'
  sum = h
  h = ''

  if (U.error) h += '<h2>앱 사용</h2><div class="card"><p class="err">' + esc(U.error) + '</p></div>'
  else {
    const note = '<p style="color:var(--t3);font-size:12.5px;margin:8px 0 0">익명 사용 통계 기준이에요. 통계 보내기를 끈 사용자는 빠져 있어요.</p>'
    h += '<h2>날짜별 앱 켠 횟수 (최근 30일)</h2><div class="card">' + bars(U.opensDaily, 'var(--blue)') + note + '</div>'
    h += '<h2>날짜별 서버 켠 횟수 (최근 30일)</h2><div class="card">' + bars(U.startsDaily, 'var(--violet)') + '</div>'
    h += '<div class="row2">'
    h += '<div><h2>켠 서버 종류 (30일)</h2><div class="card">' + list(U.startsBy, 'var(--violet)') + '</div></div>'
    h += '<div><h2>만든 서버 종류 (30일)</h2><div class="card">' + list(U.createsBy, 'var(--green)') + '</div></div>'
    h += '</div><div class="row2">'
    h += '<div><h2>기능 사용 (30일, 누른 횟수)</h2><div class="card">' + list(U.features.map((x) => [FEATURE[x[0]] ?? x[0], x[1]]), 'var(--blue)', '1.3.4부터 모여요.') + '</div></div>'
    h += '<div><h2>쓰는 앱 버전 (30일, 앱 켠 횟수)</h2><div class="card">' + list(U.versions.map((x) => ['v' + x[0], x[1]]), 'var(--blue)', '1.3.4부터 모여요.') + '</div></div>'
    h += '</div>'
    use = h
    h = ''
    h += '<h2>날짜별 사이트 방문 (최근 30일)</h2><div class="card">' + bars(U.visitsDaily, 'var(--green)') + '</div>'
    h += '<div class="row2">'
    h += '<div><h2>유입 경로 (30일)</h2><div class="card">' + list(groupRefs(U.refs), 'var(--green)') + '<p style="color:var(--t3);font-size:12.5px;margin:8px 0 0">같은 곳은 합쳤어요 (네이버·인스타그램 등). ?ref= 꼬리표도 보여요. 직접 입력·앱은 뺐어요.</p></div></div>'
    h += '<div><h2>많이 본 페이지 (30일)</h2><div class="card">' + list(U.pages, 'var(--green)') + '</div>'
    h += '<h2>나라 (30일, 앱 포함)</h2><div class="card">' + list(U.countries, 'var(--violet)') + '</div></div>'
    h += '</div>'
    site = h
  }
  if (U.error) use = h
  h = ''

  h += '<div class="row2">'
  // 다운로드
  h += '<div><h2>버전별 다운로드</h2><div class="card">'
  if (D.error) h += '<p class="err">' + esc(D.error) + '</p>'
  else {
    const top = Math.max(1, ...D.versions.map((v) => v.win + v.mac))
    h += '<table><tr><th>버전</th><th>출시</th><th class="n">윈도우</th><th class="n">맥</th><th style="width:30%"></th></tr>'
    for (const v of D.versions.slice(0, 12))
      h += '<tr><td><b>' + esc(v.tag) + '</b></td><td style="color:var(--t3)">' + new Date(v.date).toLocaleDateString('ko-KR') + '</td><td class="n">' + fmt(v.win) + '</td><td class="n">' + (v.mac ? fmt(v.mac) : '-') + '</td><td><div class="bar" style="width:' + ((v.win + v.mac) / top) * 100 + '%"></div></td></tr>'
    h += '</table>'
    if (D.removed) h += '<p class="d" style="color:var(--t3);font-size:12.5px;margin:10px 0 0">지운 예전 릴리스 ' + fmt(D.removed) + '회 포함 (매일 기록 기준)</p>'
  }
  h += '</div></div>'
  // 가입
  h += '<div><h2>날짜별 새 가입 (최근 30일)</h2><div class="card">'
  h += A.error ? '<p class="err">' + esc(A.error) + '</p>' : bars(A.daily ?? [], 'var(--green)')
  h += '</div>'
  h += '<h2>로그인 방식</h2><div class="card">'
  if (!A.error) {
    const total = Math.max(1, A.accounts)
    const parts = [['Discord', A.byProvider?.discord ?? 0, '#5865f2'], ['Google', A.byProvider?.google ?? 0, '#34a853']]
    h += '<div style="display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--s2)">' + parts.map((p) => '<div style="width:' + (p[1] / total) * 100 + '%;background:' + p[2] + '"></div>').join('') + '</div>'
    h += '<div class="legend">' + parts.map((p) => '<span><i style="background:' + p[2] + '"></i>' + p[0] + ' ' + fmt(p[1]) + ' (' + Math.round((p[1] / total) * 100) + '%)</span>').join('') + '</div>'
  }
  h += '</div></div></div>'

  // 다운로드 누적 기록
  if (!D.error && D.history.length) {
    h += '<h2>날마다 기록한 누적 다운로드</h2><div class="card">' + bars(D.history.map((x) => [x.date, x.total]), 'var(--blue)') + '</div>'
  }
  dl = h
  const tabs = [['sum', '요약', sum], ['use', '앱 사용', use], ['site', '사이트', site], ['dl', '다운로드·가입', dl]]
  $('#app').innerHTML = '<div class="tabs">' + tabs.map((t) => '<button data-tab="' + t[0] + '"' + (TAB === t[0] ? ' class="on"' : '') + '>' + t[1] + '</button>').join('') + '</div>' + tabs.map((t) => pane(t[0], t[2])).join('')
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-tab]')
  if (!b) return
  TAB = b.dataset.tab
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b))
  document.querySelectorAll('.pane').forEach((x) => x.classList.toggle('on', x.id === 'p-' + TAB))
})

function gate(msg) {
  $('#at').textContent = ''
  $('#app').innerHTML = '<div class="gate"><b>비밀번호를 넣어 주세요</b><input id="pw" type="password" autocomplete="current-password"><button id="go" style="font:inherit;font-weight:700;padding:10px 20px;border:0;border-radius:10px;background:var(--blue);color:#fff;cursor:pointer">보기</button><p class="err">' + esc(msg) + '</p></div>'
  $('#go').onclick = () => { localStorage.setItem('statsKey', $('#pw').value); load() }
  $('#pw').onkeydown = (e) => { if (e.key === 'Enter') $('#go').click() }
}
async function load() {
  $('#re').disabled = true
  $('#at').textContent = '불러오는 중…'
  try {
    const key = localStorage.getItem('statsKey') || ''
    const res = await fetch(window.DATA_URL || '/data', { headers: key ? { 'x-stats-key': key } : {} })
    if (res.status === 401) return gate(key ? '비밀번호가 달라요' : '')
    if (!res.ok) throw new Error('응답 ' + res.status)
    render(await res.json())
  } catch (e) {
    $('#app').innerHTML = '<p class="err">통계를 불러오지 못했어요: ' + esc(e.message) + '</p>'
  }
  $('#re').disabled = false
}
$('#re').onclick = load
document.addEventListener('mousemove', (e) => {
  const t = e.target.closest?.('[data-tip]'), tip = $('#tip')
  if (!t) return (tip.style.display = 'none')
  tip.textContent = t.dataset.tip
  tip.style.display = 'block'
  tip.style.left = e.clientX + 12 + 'px'
  tip.style.top = e.clientY + 12 + 'px'
})
load()
setInterval(load, 5 * 60_000) // 5분마다 저절로
</script></body></html>`
