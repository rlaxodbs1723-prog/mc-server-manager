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
const FEATURE = { share: '서버 공유 코드 만들기', 'share-join': '공유받기(코드 입력)', login: '로그인 시도', discord: '디스코드 알림 설정', tunnel: '터널로 열기', backup: '백업 만들기', restore: '백업 되돌리기', bugreport: '버그 제보', mod: '모드 설치', domain: '이름 주소 정하기', console: '콘솔에 명령 입력', settings: '서버 설정 저장', 'world-reset': '월드 리셋', 'world-import': '월드 가져오기', whitelist: '허용 목록에 추가', 'config-edit': '설정 파일 직접 고치기', duplicate: '서버 복제', crossplay: '자바+배드락 같이 접속 켜고 끄기' }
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
// ---- 새 분석 화면용 이름·도우미 ----
const NETL = { upnp: '공유기가 포트를 열어 줌', reach: '밖에서 접속 확인됨', blocked: '포트는 열렸는데 밖에서 막힘', manual: '직접 열어 둔 포트로 접속됨', tunnel: '터널(playit)로 열림', tunnelFail: '터널도 실패', relay: '자체 중계로 열림', 'relay-reach': '중계로 밖에서 접속 확인됨', 'relay-blocked': '중계로 열었는데 밖에서 막힘', 'relay-failover': '중계가 끊겨 터널로 넘어감' }
const FAILL = { 'double-nat': '공유기가 두 개 (이중 NAT)', 'no-upnp': '공유기가 자동 열기를 안 함', error: '공유기 오류', noip: '외부 주소를 못 알아냄', unknown: '알 수 없음' }
const MKSTEP = { meta: '버전 확인', vanilla: '서버 파일 받기', java: 'Java 받기', loader: '로더 받기', install: '로더 설치', base: '기본 모드', etc: '그 밖의 단계' }
const MKWHY = { lock: '파일이 잠김(백신 등)', space: '디스크 부족', damaged: '받은 파일 손상', missing: '파일 없음(404)', site: '사이트 문제', timeout: '응답 없음', net: '인터넷 끊김', other: '그 밖의 원인' }
const mkName = (k) => { const i = k.indexOf('-'); const a = k.slice(0, i), c = k.slice(i + 1); return (MKSTEP[a] || a) + ' · ' + (MKWHY[c] || c) }
const ERRL = { memory: '메모리 부족', port: '포트가 이미 쓰이는 중', java: '자바 버전이 안 맞음', 'missing-dep': '필요한 모드·플러그인이 없음', duplicate: '같은 모드가 두 번', 'client-mod': '클라이언트용 모드가 서버에 있음', 'version-mismatch': '버전이 안 맞는 모드', datapack: '데이터팩 문제', world: '월드·플레이어 파일 문제', hang: '서버가 멈춤', loop: '무한 반복', plugin: '플러그인 오류', 'pc-memory': '컴퓨터 메모리 부족', 'jvm-crash': '자바가 튕김', silent: '이유 없이 꺼짐', sleep: '절전에서 깨어남', shutdown: '컴퓨터를 끔', disk: '저장 공간 부족', 'java-args': '자바 옵션 잘못', 'server-file': '서버 파일 없음·깨짐', 'world-lock': '월드를 다른 곳에서 쓰는 중', config: '모드 설정 파일 깨짐', other: '그 밖의 원인' }
const AGEL = { d0: '설치 첫날', 'd1-7': '설치 1~7일째', 'd8-30': '설치 8~30일째', d31p: '설치 31일째 이후', old: '이 통계 전부터 쓰던 사용자' }
const UPL = [['lt10m', '10분 미만'], ['10-30m', '10~30분'], ['30-60m', '30분~1시간'], ['1-3h', '1~3시간'], ['3-6h', '3~6시간'], ['6-12h', '6~12시간'], ['12-24h', '12~24시간'], ['24hp', '하루 넘게']]
const CFGL = { mem: '서버 메모리', mc: '마인크래프트 버전', mods: '모드 수', pack: '모드팩 여부', port: '서버 포트', xplay: '자바+배드락 같이 접속' }
const CFGV = { mem: { le2: '2GB 이하', '3-4': '3~4GB', '5-6': '5~6GB', '7-8': '7~8GB', '9p': '9GB 이상', unknown: '모름' }, mods: { '0': '없음', '1-10': '1~10개', '11-50': '11~50개', '51-150': '51~150개', '151p': '151개 이상' }, pack: { pack: '모드팩', plain: '일반 서버' }, port: { default: '기본 포트', custom: '직접 정한 포트' }, xplay: { on: '켜 둠' } }
const SERL = { opens: '앱 켠 횟수', starts: '서버 켠 횟수', creates: '서버 만든 횟수', visits: '사이트 방문', ok: '서버 켜기 성공', fail: '서버 켜기 실패', crash: '서버 튕김' }
const pc = (x) => (x == null ? '-' : Math.round(x * 100) + '%')
const deltaHtml = (w) => (!w || w.pct == null ? '<div class="delta" style="color:var(--t3)">지난주 비교 자료가 아직 모자라요</div>' : '<div class="delta ' + (w.pct >= 0 ? 'up' : 'down') + '">지난주보다 ' + (w.pct >= 0 ? '+' : '') + Math.round(w.pct * 100) + '% (' + fmt(w.prevWeek) + ' → ' + fmt(w.thisWeek) + ')</div>')
const small = (t) => '<p style="color:var(--t3);font-size:12.5px;margin:8px 0 0">' + t + '</p>'
const bar = (p, color) => '<div class="bar" style="width:' + Math.max(1, Math.round(p * 100)) + '%;background:' + (color || 'var(--blue)') + '"></div>'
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
    h += '<h2>날짜별 누적 다운로드 (매일 기록, 최근 30일)</h2><div class="card">' + bars(D.history.map((x) => [x.date, x.total]), 'var(--blue)') + '</div>'
  }
  dl = h
  // ---- 새 분석 화면 ----
  const I = d.insights
  let net = '', usr = '', ver = '', cmp = ''
  if (I) {
    // 한눈에: 이상 징후와 해석 문장 (요약 맨 위)
    let t = ''
    const bad = I.healthAlerts.length || I.anomalies.length
    if (bad) {
      t += '<div class="card" style="border-color:#f87171"><b style="color:#f87171">평소와 다른 점</b><ul style="margin:8px 0 0;padding-left:18px;font-size:13.5px;line-height:1.7">'
      for (const a of I.healthAlerts) t += '<li>v' + esc(a.ver) + ': 서버 ' + (a.kind === 'fail' ? '켜기 실패' : '튕김') + ' ' + pc(a.rate) + ' (이전 버전 ' + pc(a.baseRate) + ', ' + fmt(a.n) + '건)</li>'
      for (const a of I.anomalies) t += '<li>' + esc(SERL[a.name] || a.name) + ' ' + esc(a.day.slice(5)) + ': ' + fmt(a.value) + ' (평소 ' + a.mean + ', ' + (a.pct >= 0 ? '+' : '') + Math.round(a.pct * 100) + '%)</li>'
      t += '</ul></div>'
    }
    t += '<div class="card" style="margin-top:' + (bad ? 12 : 0) + 'px">' + (I.sentences.length ? '<ul style="margin:0;padding-left:18px;font-size:13.5px;line-height:1.75">' + I.sentences.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '<p style="margin:0;color:var(--t3);font-size:13.5px">아직 말할 만한 변화가 없어요. 자료가 쌓이면 여기에 문장으로 나와요.</p>') + small('통계 보내기를 켠 사용자만 보여요. 표본이 작으면 퍼센트가 크게 흔들릴 수 있어요. 날짜별 기록은 ' + I.historyDays + '일치 모였어요.') + '</div>'
    sum = '<h2>한눈에</h2>' + t + '<h2 style="margin-top:22px">숫자</h2>' + sum

    // 접속·품질
    const N = I.net, raw = N.raw
    let b = '<div class="tiles">'
    b += tile('주소 열기 성공률', pc(N.goodRate), N.attempts ? fmt(N.good) + ' / ' + fmt(N.attempts) + '번' : '기록 없음', true)
    b += tile('밖에서 접속 확인율', pc(N.reachRate), '공유기가 열어 준 것 중 · ' + fmt(N.checked) + '번 확인')
    b += tile('자체 중계로 연 횟수', fmt(N.relay), N.relayReachRate != null ? '밖에서 접속 확인 ' + pc(N.relayReachRate) : '1.4.2부터 모여요')
    b += tile('터널(playit)로 연 횟수', fmt(N.tunnel), '')
    b += tile('열기 실패', fmt(N.failTotal), N.failBy[0] ? (FAILL[N.failBy[0][0]] || N.failBy[0][0]) + ' ' + fmt(N.failBy[0][1]) + '번이 가장 많음' : '')
    b += '</div>'
    const rows1 = ['upnp', 'reach', 'blocked', 'manual', 'relay', 'relay-reach', 'relay-blocked', 'relay-failover', 'tunnel', 'tunnelFail'].map((k) => [NETL[k], raw[k] || 0]).filter((x) => x[1])
    b += '<div class="row2"><div><h2>접속 주소 열기 결과 (30일)</h2><div class="card">' + list(rows1, 'var(--green)', '1.4.1부터 모여요.') + small('공유기 → 막힘 → 중계·터널로 넘어간 사람은 둘 다에 들어가서 시도 수가 조금 부풀 수 있어요. 1.4.2부터 공유기로 못 열면 중계를 먼저 써서 터널은 줄고 중계가 늘어요.') + '</div></div>'
    b += '<div><h2>열기 실패 이유 (30일)</h2><div class="card">' + list(N.failBy.map((x) => [FAILL[x[0]] || x[0], x[1]]), '#f87171', '실패 기록이 없어요.') + '</div></div></div>'
    b += '<h2>버전별 서버 켜기 (30일)</h2><div class="card">'
    if (!I.health.length) b += '<p style="margin:0;color:var(--t3);font-size:13px">1.4.1부터 모여요.</p>'
    else {
      b += '<table><tr><th>버전</th><th class="n">켜기 성공</th><th class="n">켜다가 꺼짐</th><th class="n">실패율</th><th class="n">켜진 뒤 튕김</th><th class="n">튕김률</th></tr>'
      for (const r of I.health.slice(0, 10)) b += '<tr><td><b>v' + esc(r.ver) + '</b></td><td class="n">' + fmt(r.ok) + '</td><td class="n">' + fmt(r.fail) + '</td><td class="n">' + pc(r.failRate) + '</td><td class="n">' + fmt(r.crash) + '</td><td class="n">' + pc(r.crashRate) + '</td></tr>'
      b += '</table>' + small('실패율 = 켜다가 꺼진 수 ÷ (성공 + 켜다가 꺼진 수). 튕김률 = 켜진 뒤 튕긴 수 ÷ 성공. 새 버전이 이전보다 크게 나쁘면 위 "평소와 다른 점"에 떠요.')
    }
    b += '</div>'
    b += '<h2>튕김 원인 (30일)</h2><div class="card">' + list((U.errRows || []).map((x) => [ERRL[x[0]] || x[0], x[1]]), '#f87171', '1.4.1부터 모여요.') + '</div>'
    b += '<h2>"그 밖의 원인"과 멈춤의 단서 (30일)</h2><div class="card">' + list((U.errxRows || []).slice(0, 25), '#fb923c', '1.4.11부터 모여요. 종류-오류 이름-서버 종류-켜는 중(boot)/켜진 뒤(run)') + '</div>'
    b += '<h2>서버 만들기 실패 (30일)</h2><div class="card">' + list((U.mkfailRows || []).map((x) => [mkName(x[0]), x[1]]), '#f87171', '1.4.9부터 모여요.') + '</div>'
    net = b

    // 사용자: 신규·재방문, 첫 실행 퍼널, 유지
    let u = '<div class="tiles">'
    const ag = I.ages || {}
    const known = (ag.d0 || 0) + (ag['d1-7'] || 0) + (ag['d8-30'] || 0) + (ag.d31p || 0)
    u += tile('설치 첫날 앱 켠 횟수', fmt(ag.d0 || 0), '신규 사용자 (30일)', true)
    u += tile('재방문 (2일째 이후)', fmt((ag['d1-7'] || 0) + (ag['d8-30'] || 0) + (ag.d31p || 0)), known ? '신규 ' + pc((ag.d0 || 0) / known) + ' · 재방문 ' + pc(1 - (ag.d0 || 0) / known) : '')
    u += tile('이 통계 전부터 쓰던 사용자', fmt(ag.old || 0), '며칠째인지 알 수 없는 사용자')
    u += '</div>'
    u += '<div class="row2"><div><h2>설치 후 며칠째 사용자가 앱을 켰나 (30일)</h2><div class="card">' + list(['d0', 'd1-7', 'd8-30', 'd31p', 'old'].map((k) => [AGEL[k], ag[k] || 0]).filter((x) => x[1]), 'var(--blue)', '1.4.1부터 모여요.') + small('앱을 켠 횟수 기준이에요. 설치마다 번호를 만들지 않아서 같은 사람이 여러 번 셀 수 있어요.') + '</div></div>'
    u += '<div><h2>날짜별 신규 (설치 첫날 앱 켠 횟수)</h2><div class="card">' + bars(U.daily.age_d0 || [], 'var(--green)') + '</div></div></div>'
    u += '<h2>처음 쓰는 사람은 어디까지 가나 (30일)</h2><div class="card">'
    if (!I.funnel[0].n) u += '<p style="margin:0;color:var(--t3);font-size:13px">1.4.1 이후 새로 설치한 사람부터 모여요.</p>'
    else {
      u += '<table><tr><th>단계</th><th class="n">사람 수</th><th class="n">처음 대비</th><th class="n">앞 단계 대비</th><th style="width:30%"></th></tr>'
      for (const r of I.funnel) u += '<tr><td>' + esc(r.label) + '</td><td class="n">' + fmt(r.n) + '</td><td class="n">' + pc(r.ofFirst) + '</td><td class="n">' + pc(r.ofPrev) + '</td><td>' + bar(r.ofFirst || 0, 'var(--violet)') + '</td></tr>'
      u += '</table>' + small('설치마다 각 단계를 한 번만 세요. 기간 안에 그 단계를 처음 한 사람이라, 첫 단계와 뒤 단계가 서로 다른 날의 사람일 수 있어요. 가장 크게 줄어드는 곳이 이탈 지점이에요.')
    }
    u += '</div>'
    // 이름 주소·로그인 유지
    const mx = S.mix
    if (mx && mx.total) {
      u += '<h2>이름 주소를 쓰는 서버 (지금 저장된 이름 기준)</h2><div class="card"><table>'
      u += '<tr><td>저장된 이름</td><td class="n">' + fmt(mx.total) + '</td></tr>'
      u += '<tr><td>자체 중계로 여는 서버</td><td class="n">' + pc((mx.relay || 0) / mx.total) + '</td></tr>'
      u += '<tr><td>터널(playit)로 여는 서버</td><td class="n">' + pc(mx.tunnel / mx.total) + '</td></tr>'
      u += '<tr><td>배드락 서버</td><td class="n">' + pc(mx.bedrock / mx.total) + '</td></tr>'
      u += '<tr><td>기본 포트가 아닌 서버</td><td class="n">' + pc(mx.custom / mx.total) + '</td></tr>'
      u += '<tr><td>만든 지 7일 지난 이름이 7일 뒤에도 쓰이는 비율</td><td class="n">' + (mx.old7 >= 10 ? pc(mx.kept7 / mx.old7) : '자료 모자람') + '</td></tr>'
      u += '<tr><td>만든 지 30일 지난 이름이 30일 뒤에도 쓰이는 비율</td><td class="n">' + (mx.old30 >= 10 ? pc(mx.kept30 / mx.old30) : '자료 모자람') + '</td></tr>'
      u += '</table>' + small('안 쓰는 이름은 30일 뒤에 지워져서, 유지율은 실제보다 조금 높게 나와요.') + '</div>'
    }
    if (!A.error && A.active30d != null) {
      u += '<h2>로그인 계정 활동</h2><div class="card"><table>'
      u += '<tr><td>최근 7일에 쓴 계정</td><td class="n">' + fmt(A.active7d) + '</td></tr>'
      u += '<tr><td>최근 30일에 쓴 계정</td><td class="n">' + fmt(A.active30d) + '</td></tr>'
      u += '<tr><td>가입 7일 지난 계정 중 최근 7일에 쓴 비율</td><td class="n">' + (A.old7 >= 10 ? pc(A.back7 / A.old7) : '자료 모자람') + '</td></tr>'
      u += '</table>' + small('마지막으로 쓴 때를 기록하기 시작한 뒤부터 계산돼요. 그 전에 가입한 계정은 쓰는 날부터 채워져요.') + '</div>'
    }
    usr = u

    // 버전
    let v = ''
    const ad = I.adoption
    if (!ad) v = '<div class="card"><p style="margin:0;color:var(--t3);font-size:13px">버전 기록이 아직 없어요.</p></div>'
    else {
      v += '<div class="tiles">'
      v += tile('최신 버전', 'v' + esc(ad.latest), ad.latestSince ? ad.latestSince.slice(5) + '부터 보임' : '', true)
      v += tile('최신 버전 점유율 (최근 하루)', pc(ad.latestShareLast), '앱을 켠 횟수 기준')
      v += tile('절반을 넘기까지', ad.daysTo50 == null ? '아직' : ad.daysTo50 + '일', '최신 버전이 처음 보인 날부터')
      v += tile('90%를 넘기까지', ad.daysTo90 == null ? '아직' : ad.daysTo90 + '일', '')
      v += '</div>'
      v += '<div class="row2"><div><h2>버전별 점유율 (최근 7일)</h2><div class="card">' + list(ad.weekShare.map((r) => ['v' + r.ver, r.n]), 'var(--blue)') + small('이 통계가 들어간 버전부터 보여요. 업데이트가 안 되고 남은 옛 버전이 얼마나 있는지 볼 수 있어요.') + '</div></div>'
      const vd = U.verDaily || {}
      const dayList = [...new Set(Object.values(vd).flatMap((m) => Object.keys(m)))].sort()
      const share = dayList.map((day) => {
        const tot = Object.values(vd).reduce((n, m) => n + (m[day] || 0), 0)
        return [day, tot ? Math.round(((vd[ad.latest] || {})[day] || 0) / tot * 100) : 0]
      })
      v += '<div><h2>최신 버전 점유율 추이 (%)</h2><div class="card">' + bars(share, 'var(--blue)') + '</div></div></div>'
    }
    ver = v

    // 비교·추이
    let c = '<div class="tiles">'
    for (const k of ['opens', 'starts', 'creates', 'visits']) c += tile(SERL[k] + ' (최근 7일)', I.wow[k] ? fmt(I.wow[k].thisWeek) : '-', '').replace('</div></div>', '</div>' + deltaHtml(I.wow[k]) + '</div>')
    c += '</div>'
    c += '<div class="row2">'
    for (const [k, color] of [['opens', 'var(--blue)'], ['starts', 'var(--violet)'], ['creates', 'var(--green)'], ['visits', 'var(--green)']]) c += '<div><h2>주별 ' + SERL[k] + ' (최근 8주)</h2><div class="card">' + bars((I.weeks[k] || []).map((w) => [w.to, w.n]), color) + small('각 막대는 그 날까지의 7일 합계예요.') + '</div></div>'
    c += '</div>'
    c += '<h2>평소와 다른 날 (어제 기준)</h2><div class="card">'
    c += I.anomalies.length ? '<ul style="margin:0;padding-left:18px;font-size:13.5px;line-height:1.75">' + I.anomalies.map((a) => '<li>' + esc(SERL[a.name] || a.name) + ' ' + esc(a.day) + ': ' + fmt(a.value) + ' (그 전 7일 평균 ' + a.mean + ', ' + (a.pct >= 0 ? '+' : '') + Math.round(a.pct * 100) + '%)</li>').join('') + '</ul>' : '<p style="margin:0;color:var(--t3);font-size:13.5px">어제는 평소 범위였어요.</p>'
    c += small('그 전 7일 평균에서 40% 넘게, 또 평소 흔들림보다 크게 벗어났을 때만 표시해요. 평균이 하루 5건 미만이면 흔들림이라 보지 않아요.') + '</div>'
    cmp = c

    // 앱 사용: 설정 분포 덧붙이기
    let g = ''
    const up = Object.fromEntries(U.upRows || [])
    const upAll = UPL.reduce((n, x) => n + (up[x[0]] || 0), 0)
    g += '<h2>서버를 한 번 켜면 얼마나 켜 두나 (30일)</h2><div class="card">' + (upAll ? list(UPL.map((x) => [x[1], up[x[0]] || 0]), 'var(--green)') : '<p style="margin:0;color:var(--t3);font-size:13px">1.4.11부터 모여요.</p>')
    if (upAll) {
      let n = 0
      const mid = UPL.find((x) => (n += up[x[0]] || 0) * 2 >= upAll)
      g += small('꺼진 서버 ' + fmt(upAll) + '번 기준, 가운데 값은 <b>' + mid[1] + '</b>이에요. 서버가 꺼질 때 세요. 켠 채로 컴퓨터를 끄면 다음에 앱을 켤 때 세고, 절전으로 멈춰 있던 시간은 빼요.')
    }
    g += '</div>'
    const cfg = I.cfg || {}
    const kinds = ['mem', 'mc', 'mods', 'pack', 'xplay'].filter((k) => cfg[k])
    if (kinds.length) {
      g += '<h2>서버 설정 분포 (켠 서버, 30일)</h2><div class="row2">'
      for (const k of kinds) g += '<div><div class="card"><b style="font-size:13.5px;color:var(--t2)">' + CFGL[k] + '</b><div style="height:8px"></div>' + list(cfg[k].map((x) => [(CFGV[k] || {})[x[0]] || (k === 'mc' ? 'v' + x[0] : x[0]), x[1]]), 'var(--violet)') + '</div></div>'
      g += '</div>' + small('서버를 켤 때, 앱을 켜 둔 동안 서버마다 한 번만 세요. 이름·모드 이름은 보내지 않고 구간만 보내요.')
    }
    use += g
  }
  else {
    sum = '<div class="card"><p style="margin:0;color:var(--t3);font-size:13.5px">분석 자료를 아직 못 만들었어요 (앱 사용 자료를 불러오지 못했을 수 있어요).</p></div><h2 style="margin-top:22px">숫자</h2>' + sum
  }
  // 사이트: 유입 경로 → 다운로드 전환
  if (I && I.conversion && I.conversion.length) {
    site += '<h2>유입 경로별 다운로드 전환 (30일)</h2><div class="card"><table><tr><th>경로</th><th class="n">방문</th><th class="n">다운로드 버튼 클릭</th><th class="n">전환율</th></tr>'
    for (const r of I.conversion) site += '<tr><td>' + esc(r.label) + '</td><td class="n">' + fmt(r.visits) + '</td><td class="n">' + fmt(r.clicks) + '</td><td class="n">' + (r.rate == null ? '-' : pc(r.rate)) + '</td></tr>'
    site += '</table>' + small('방문은 유입 경로 상위 20곳 기준이고, 버튼 클릭은 사이트 첫 화면의 큰 다운로드 버튼이에요. 경로 표시를 넣기 전에는 "직접·알 수 없음"에 모여요.') + '</div>'
  }
  // 자체 중계: 데이터 양과 한 달 비용 예측 (서울 서버 요금표 기준: 월 600GB 포함, 넘으면 GB당 약 77원)
  let rly = ''
  const R = d.relay
  if (!R) rly = '<div class="card"><p style="margin:0;color:var(--t3);font-size:13.5px">중계 자료가 없어요 (D1 연결이 없는 화면이에요).</p></div>'
  else if (R.error) rly = '<div class="card"><p style="margin:0;color:#f87171;font-size:13.5px">중계 자료를 못 불러왔어요: ' + esc(R.error) + '</p></div>'
  else {
    const FREE_GB = 600, WON_PER_GB = 77, BASE_WON = 6105
    const gb = (x) => x / 1e9
    const today = new Date(d.at).toISOString().slice(0, 10)
    const full = R.days.filter((x) => x.day < today) // 오늘은 아직 덜 모인 값이라 빼고 계산한다
    const last7 = full.slice(-7)
    const avg = last7.length ? last7.reduce((n, x) => n + x.up + x.down, 0) / last7.length : 0
    const month = gb(avg * 30)
    const over = Math.max(0, month - FREE_GB)
    let t = '<div class="tiles">'
    t += tile('지금 중계를 배정받은 서버', fmt(R.leases.owners), fmt(R.leases.ports) + '개 포트', true)
    t += tile('최근 30일 나간 데이터', (gb(R.days.reduce((n, x) => n + x.up + x.down, 0))).toFixed(1) + 'GB', R.days.length + '일치 기록')
    t += tile('하루 평균 (최근 ' + last7.length + '일)', last7.length ? (gb(avg)).toFixed(2) + 'GB' : '-', last7.length < 3 ? '자료가 더 필요해요' : '')
    t += tile('한 달 예상 요금', last7.length >= 3 ? fmt(Math.round(BASE_WON + over * WON_PER_GB)) + '원' : '-', last7.length >= 3 ? '한 달 약 ' + month.toFixed(0) + 'GB · 포함 ' + FREE_GB + 'GB' + (over ? ' · 초과 ' + over.toFixed(0) + 'GB' : '') : '3일 이상 쌓이면 계산해요')
    t += '</div>'
    t += '<div class="row2"><div><h2>날짜별 데이터 (MB)</h2><div class="card">' + bars(R.days.map((x) => [x.day, Math.round((x.up + x.down) / 1e6)]), 'var(--violet)') + small('접속자↔내 컴퓨터 양쪽 방향을 합친 양이에요. 서버에서 나가는 양(요금 기준)은 이 합계에 가까워요.') + '</div></div>'
    t += '<div><h2>쓰는 서버 수 (날짜별)</h2><div class="card">' + bars(R.days.map((x) => [x.day, x.owners]), 'var(--green)') + '</div></div></div>'
    t += '<h2>가장 많이 쓴 서버 30개 (30일, 이름 주소 · 없으면 중계 주소)</h2><div class="card">' + list(R.top.map((x) => [x.addr || x.owner.slice(0, 6) + ' (주소 반납됨)', Math.round(x.bytes / 1e6)]), 'var(--violet)', '아직 기록이 없어요.') + small('MB 단위예요. 한 서버가 혼자 많이 쓰는지 볼 때 써요.') + '</div>'
    t += small('예상 요금은 이 서버 요금표 기준 가정이에요 (월 ' + FREE_GB + 'GB 포함, 초과 GB당 ' + WON_PER_GB + '원, 기본 ' + fmt(BASE_WON) + '원). 하루 평균이 흔들리면 크게 달라질 수 있어요.')
    rly = t
  }
  const tabs = [['sum', '요약', sum], ['net', '접속·품질', net], ['rly', '중계', rly], ['usr', '사용자', usr], ['ver', '버전', ver], ['cmp', '비교·추이', cmp], ['use', '앱 사용', use], ['site', '사이트', site], ['dl', '다운로드·가입', dl]]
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
// 바로 들어가는 링크: /stats#비밀번호. # 뒤는 서버로 가지 않는다. 읽은 뒤 주소창에서 바로 지운다
function keyFromLink() {
  const raw = location.hash.slice(1)
  if (!raw) return false
  history.replaceState(null, '', location.pathname + location.search)
  let key = raw
  try { key = decodeURIComponent(raw) } catch { /* 비밀번호에 % 글자가 그대로 든 경우 */ }
  localStorage.setItem('statsKey', key)
  return true
}
window.addEventListener('hashchange', () => { if (keyFromLink()) load() })
keyFromLink()
document.addEventListener('mousemove', (e) => {
  const t = e.target.closest?.('[data-tip]'), tip = $('#tip')
  if (!t) return (tip.style.display = 'none')
  tip.textContent = t.dataset.tip
  tip.style.display = 'block'
  tip.style.left = e.clientX + 12 + 'px'
  tip.style.top = e.clientY + 12 + 'px'
})
load()
setInterval(() => document.visibilityState === 'visible' && load(), 10 * 60_000) // 보고 있을 때만 10분마다 (D1 읽기 한도 아끼기)
</script></body></html>`
