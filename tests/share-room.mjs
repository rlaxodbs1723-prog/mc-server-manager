// 서버 공유 방 규칙 시험: 진짜 웹소켓으로 시험용 중계(dev-relay.mjs)에 방장·친구를 붙여 본다
// 실행: node tests/share-room.mjs  (npm test가 같이 돌린다)
import { devSession, roomData, sentPush, startDevRelay } from '../share/dev-relay.mjs'
import { sha256 } from '../share/room.mjs'

const PORT = 18788
const wss = startDevRelay(PORT)
const room = 'a'.repeat(32)
const hostKey = 'b'.repeat(64)
let failed = 0
const expect = (ok, msg) => {
  if (!ok) {
    failed++
    console.log('  ✗ ' + msg)
  }
}

// 메시지를 차례로 받아 두는 웹소켓
const all = []
function connect() {
  const ws = new WebSocket(`ws://localhost:${PORT}/api/share/${room}`)
  all.push(ws)
  const inbox = []
  const waiters = []
  let closed = null
  let closedReason = ''
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    const w = waiters.findIndex((x) => x.pred(m))
    if (w >= 0) waiters.splice(w, 1)[0].resolve(m)
    else inbox.push(m)
  }
  ws.onclose = (e) => {
    closed = e.code
    closedReason = e.reason
    for (const w of waiters.splice(0)) w.resolve({ t: 'closed', code: e.code, reason: e.reason })
  }
  const open = new Promise((r) => (ws.onopen = r))
  return {
    open,
    send: (o) => ws.send(JSON.stringify(o)),
    // pred에 맞는 메시지를 기다린다 (이미 와 있으면 바로). 닫히면 { t: 'closed', code }
    next: (pred = () => true, ms = 2000) =>
      new Promise((resolve) => {
        const i = inbox.findIndex(pred)
        if (i >= 0) return resolve(inbox.splice(i, 1)[0])
        if (closed != null) return resolve({ t: 'closed', code: closed, reason: closedReason })
        waiters.push({ pred, resolve })
        setTimeout(() => resolve({ t: 'timeout' }), ms)
      }),
    close: () => ws.close()
  }
}

try {
  const hostS = await devSession('방장')
  const friendS = await devSession('친구')
  const otherS = await devSession('남')

  // 로그인하지 않으면 들어오지 못한다
  const anon = connect()
  await anon.open
  anon.send({ t: 'auth', as: 'host', key: hostKey })
  expect((await anon.next()).code === 4010, '로그인 없이 방장이 됐어요')

  // 방장
  const host = connect()
  await host.open
  host.send({ t: 'auth', as: 'host', key: hostKey, session: hostS })
  expect((await host.next((m) => m.t === 'ok')).as === 'host', '방장으로 들어가지 못했어요')

  // 남이 같은 방에 방장으로 들어오려 하면 막는다
  const thief = connect()
  await thief.open
  thief.send({ t: 'auth', as: 'host', key: 'c'.repeat(64), session: otherS })
  expect((await thief.next()).code === 4003, '다른 열쇠로 방장이 됐어요')

  // 초대 코드 등록 → 친구가 그 코드로 들어온다
  const code = 'JOIN-ME-1234'
  host.send({ t: 'invite', codeHash: await sha256(code), role: 'view' })
  expect((await host.next((m) => m.t === 'invited')).t === 'invited', '초대 코드를 등록하지 못했어요')
  const friend = connect()
  await friend.open
  friend.send({ t: 'auth', as: 'join', code, name: '친구 PC', session: friendS })
  const welcome = await friend.next((m) => m.t === 'ok')
  expect(welcome.role === 'view' && /^[0-9a-f]{64}$/.test(welcome.token ?? ''), `친구가 열쇠를 받지 못했어요: ${JSON.stringify(welcome)}`)
  expect((await friend.next((m) => m.t === 'host')).online === true, '방장이 켜져 있다고 알려 주지 않았어요')
  expect((await host.next((m) => m.t === 'joined')).name === '친구', '방장에게 친구 계정 이름으로 알리지 않았어요')

  // 같은 코드는 두 번 못 쓴다
  const again = connect()
  await again.open
  again.send({ t: 'auth', as: 'join', code, name: 'x', session: otherS })
  expect((await again.next()).code === 4004, '쓴 초대 코드를 또 받아 줬어요')

  // 친구의 요청은 방이 권한을 붙여서 방장에게 넘기고, 답은 그 친구에게만 간다
  friend.send({ t: 'rpc', id: 1, m: 'getLog', a: ['x'], role: 'admin' })
  const rpc = await host.next((m) => m.t === 'rpc')
  expect(rpc.role === 'view' && rpc.m === 'getLog' && rpc.from === welcome.device, `요청이 이상하게 넘어왔어요: ${JSON.stringify(rpc)}`)
  host.send({ t: 'res', to: rpc.from, id: rpc.id, ok: true, value: ['line'] })
  const res = await friend.next((m) => m.t === 'res')
  expect(res.ok && res.value[0] === 'line', '답이 친구에게 가지 않았어요')

  // 저장한 열쇠로 다시 들어오기
  const friend2 = connect()
  await friend2.open
  friend2.send({ t: 'auth', as: 'client', token: welcome.token, session: friendS })
  expect((await friend2.next((m) => m.t === 'ok')).device === welcome.device, '열쇠로 다시 들어오지 못했어요')

  // 열쇠를 다른 계정이 쓰면 막는다
  const stolen = connect()
  await stolen.open
  stolen.send({ t: 'auth', as: 'client', token: welcome.token, session: otherS })
  expect((await stolen.next()).code === 4011, '다른 계정이 친구 열쇠로 들어왔어요')

  // 방장이 보내는 알림은 친구 모두에게
  host.send({ t: 'ev', e: { type: 'status', state: 'running' } })
  expect((await friend.next((m) => m.t === 'ev')).e.state === 'running' && (await friend2.next((m) => m.t === 'ev')).e.state === 'running', '알림이 친구에게 가지 않았어요')

  // 권한 바꾸기 → 다음 요청부터 관리자로 넘어간다
  host.send({ t: 'role', device: welcome.device, role: 'admin' })
  await friend.next((m) => m.t === 'role')
  friend.send({ t: 'rpc', id: 2, m: 'sendCommand', a: [] })
  expect((await host.next((m) => m.t === 'rpc')).role === 'admin', '권한이 바뀌지 않았어요')

  // 방장이 나가면 친구 요청은 "방장 꺼짐"
  host.close()
  expect((await friend.next((m) => m.t === 'host')).online === false, '방장이 나갔다고 알리지 않았어요')
  friend.send({ t: 'rpc', id: 3, m: 'getLog', a: [] })
  expect((await friend.next((m) => m.t === 'res' && m.id === 3)).error === 'host-offline', '방장이 없는데 답이 왔어요')

  // 방장이 다시 들어와서 친구를 끊으면 그 친구의 연결이 닫히고 열쇠도 못 쓴다
  const host2 = connect()
  await host2.open
  host2.send({ t: 'auth', as: 'host', key: hostKey, session: hostS })
  await host2.next((m) => m.t === 'ok')
  host2.send({ t: 'revoke', device: welcome.device })
  const cut = await friend.next((m) => m.t === 'closed')
  expect(cut.code === 4003, '끊은 친구의 연결이 남았어요')
  const friend3 = connect()
  await friend3.open
  friend3.send({ t: 'auth', as: 'client', token: welcome.token, session: friendS })
  expect((await friend3.next()).code === 4003, '끊은 친구의 열쇠가 아직 돼요')

  // 친구가 스스로 목록에서 빼면(leave) 방장 친구 목록에서도 사라진다
  const joinAs = async (name, session) => {
    const c = 'CODE-' + Math.random().toString(36).slice(2, 10)
    host2.send({ t: 'invite', codeHash: await sha256(c), role: 'view' })
    await host2.next((m) => m.t === 'invited')
    const fr = connect()
    await fr.open
    fr.send({ t: 'auth', as: 'join', code: c, name, session })
    const ok = await fr.next((m) => m.t === 'ok')
    return { fr, ok }
  }
  const leaver = await joinAs('나가는 친구', friendS)
  leaver.fr.send({ t: 'leave' })
  await leaver.fr.next((m) => m.t === 'closed')
  host2.send({ t: 'devices' })
  expect((await host2.next((m) => m.t === 'devices')).list.length === 0, '스스로 나간 친구가 방장 친구 목록에 남았어요')

  // 방장과 같은 계정은 초대 코드 없이 "내 서버"로 들어온다 (폰 앱). 다른 계정은 못 들어온다
  const myRooms = async (session) => (await (await fetch(`http://localhost:${PORT}/api/auth/rooms`, { headers: { Authorization: `Bearer ${session}` } })).json()).rooms ?? []
  expect((await myRooms(hostS)).includes(room), '방장 계정의 내 서버 목록에 방이 없어요')
  expect(!(await myRooms(otherS)).includes(room), '다른 계정의 내 서버 목록에 방이 있어요')
  const stranger = connect()
  await stranger.open
  stranger.send({ t: 'auth', as: 'owner', session: otherS })
  expect((await stranger.next()).code === 4003, '다른 계정이 방장 본인으로 들어왔어요')
  const mine = connect()
  await mine.open
  mine.send({ t: 'auth', as: 'owner', session: hostS })
  const mineOk = await mine.next((m) => m.t === 'ok')
  expect(mineOk.as === 'owner' && /^o-/.test(mineOk.device) && mineOk.role === 'admin', `방장 본인으로 들어가지 못했어요: ${JSON.stringify(mineOk)}`)
  const mineJoined = await host2.next((m) => m.t === 'joined' && m.owner === true)
  expect(mineJoined.device === mineOk.device, '방장에게 본인이 들어왔다고 안 알렸어요')
  expect((await host2.next((m) => m.t === 'clients')).n >= 1, '방장에게 붙어 있는 수를 안 알렸어요')
  host2.send({ t: 'devices' })
  expect(!(await host2.next((m) => m.t === 'devices')).list.some((d) => d.id === mineOk.device), '방장 본인이 친구 목록에 보여요')

  // 공유만 끄면(off) 친구는 끊기지만 방장 본인은 계속 쓴다
  const offFriend = await joinAs('끄면 나가는 친구', friendS)
  host2.send({ t: 'close-room', why: 'off' })
  const offGone = await offFriend.fr.next((m) => m.t === 'closed')
  expect(offGone.code === 4003 && offGone.reason === 'off', '공유를 껐는데 친구가 남았어요')
  await host2.next((m) => m.t === 'closed')
  mine.send({ t: 'rpc', id: 9, m: 'getLog', a: [] })
  const mineRpc = await host2.next((m) => m.t === 'rpc' && m.id === 9)
  expect(mineRpc.from === mineOk.device && mineRpc.role === 'admin', '공유를 끈 뒤 방장 본인 요청이 안 가요')

  // 폰 푸시 알림: 방에 붙어 있지 않은 폰에만, 알림을 끈 친구는 빼고, 지운 폰의 토큰은 버린다
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const pushTo = () => sentPush.splice(0).map((x) => x.to)
  const pf = await joinAs('푸시 친구', friendS)
  const goneF = await joinAs('앱 지운 친구', friendS)
  pf.fr.send({ t: 'push-token', token: 'ExponentPushToken[friendAAAAAAAAAA]' })
  goneF.fr.send({ t: 'push-token', token: 'ExponentPushToken[GoneCCCCCCCCCCCC]' })
  mine.send({ t: 'push-token', token: 'ExponentPushToken[ownerBBBBBBBBBBB]' })
  mine.send({ t: 'push-token', token: 'not a token' })
  await sleep(150)
  host2.send({ t: 'push', title: '서버가 켜졌어요', body: '시험' })
  await sleep(150)
  expect(pushTo().length === 0, '방에 붙어 있는 폰에도 푸시를 보냈어요')
  pf.fr.close()
  goneF.fr.close()
  await sleep(150)
  host2.send({ t: 'push', title: '서버가 켜졌어요', body: '시험', skip: [goneF.ok.device] })
  await sleep(150)
  let to = pushTo()
  expect(to.length === 1 && to[0].includes('friend'), `붙어 있지 않은 친구에게만 가야 해요: ${JSON.stringify(to)}`)
  host2.send({ t: 'push', title: '서버가 꺼졌어요', body: '시험' })
  await sleep(150)
  to = pushTo()
  expect(to.length === 2 && to.some((t) => t.includes('Gone')), `알림을 끄지 않은 두 친구에게 가야 해요: ${JSON.stringify(to)}`)
  host2.send({ t: 'push', title: '서버가 꺼졌어요', body: '시험' })
  await sleep(150)
  to = pushTo()
  expect(!to.some((t) => t.includes('Gone')), '지운 폰의 토큰을 버리지 않았어요')
  mine.close()
  await sleep(150)
  host2.send({ t: 'push', title: '서버가 켜졌어요', body: '시험' })
  await sleep(150)
  expect(pushTo().some((t) => t.includes('owner')), '방에 없는 방장 본인 폰에 푸시가 안 갔어요')
  // 폰에서 알림을 끄거나 로그아웃하면 그 폰 토큰을 지운다
  const mineOff = connect()
  await mineOff.open
  mineOff.send({ t: 'auth', as: 'owner', session: hostS })
  await mineOff.next((m) => m.t === 'ok')
  mineOff.send({ t: 'push-off', token: 'ExponentPushToken[ownerBBBBBBBBBBB]' })
  mineOff.close()
  await sleep(150)
  host2.send({ t: 'push', title: '서버가 켜졌어요', body: '시험' })
  await sleep(150)
  expect(!pushTo().some((t) => t.includes('owner')), '알림을 끈 폰에 푸시가 갔어요')
  const mineAgain = connect()
  await mineAgain.open
  mineAgain.send({ t: 'auth', as: 'owner', session: hostS })
  await mineAgain.next((m) => m.t === 'ok')

  // 공유를 끄면(close-room) 친구에게 이유(off·deleted)가 가고, 나중에 다시 붙어도 같은 이유를 받는다
  const stay = await joinAs('남은 친구', friendS)
  host2.send({ t: 'close-room', why: 'deleted' })
  const gone = await stay.fr.next((m) => m.t === 'closed')
  expect(gone.code === 4003 && gone.reason === 'deleted', `서버를 지웠다는 이유가 안 갔어요: ${JSON.stringify(gone)}`)
  const back = connect()
  await back.open
  back.send({ t: 'auth', as: 'client', token: stay.ok.token, session: friendS })
  const again2 = await back.next()
  expect(again2.code === 4003 && again2.reason === 'deleted', `다시 붙었을 때 이유가 달라요: ${JSON.stringify(again2)}`)
  // 서버를 지우면 방장 본인도 끊기고 내 서버 목록에서 빠진다
  expect((await mineAgain.next((m) => m.t === 'closed')).code === 4003, '서버를 지웠는데 방장 본인 연결이 남았어요')
  expect(!(await myRooms(hostS)).includes(room), '지운 서버가 내 서버 목록에 남았어요')
  expect(!JSON.stringify(roomData(room)).includes('dev:'), '지운 서버의 방에 계정 번호가 남았어요')
  const mine2 = connect()
  await mine2.open
  mine2.send({ t: 'auth', as: 'owner', session: hostS })
  expect((await mine2.next()).code === 4003, '지운 서버에 방장 본인으로 다시 들어왔어요')

  // 계정을 지우면 공유받은 방에 남은 이름·계정 번호·푸시 토큰도 지워지고, 다른 친구 기록은 그대로다
  {
    const del = (s) => fetch(`http://localhost:${PORT}/api/auth/delete`, { method: 'POST', headers: { Authorization: `Bearer ${s}` } })
    const byeS = await devSession('지울 사람')
    const bye = await joinAs('지울 폰', byeS)
    const keep = await joinAs('남을 폰', otherS)
    bye.fr.send({ t: 'push-token', token: 'ExponentPushToken[byeAAAAAAAAAA]' })
    await sleep(100)
    expect(JSON.stringify(roomData(room)).includes('dev:지울 사람'), '시험 준비가 안 됐어요: 친구 기록이 없어요')
    // 방에 붙어 있지 않아도 지워진다
    bye.fr.close()
    await sleep(100)
    expect((await del(byeS)).status === 200, '계정을 지우지 못했어요')
    const left = JSON.stringify(roomData(room))
    expect(!left.includes('지울 사람') && !left.includes('byeAAAA'), `계정을 지웠는데 방에 기록이 남았어요: ${left}`)
    expect(left.includes('dev:남'), '다른 친구 기록까지 지웠어요')
    host2.send({ t: 'ev', e: { type: 'test-alive' } })
    expect((await keep.fr.next((m) => m.t === 'ev' && m.e?.type === 'test-alive')).t === 'ev', '다른 친구 연결이 끊겼어요')
    // 예전에 들어와서 목록에 안 적힌 친구도, 다시 붙으면 적힌다
    const oldS = await devSession('옛 친구')
    const old = await joinAs('옛 폰', oldS)
    const d = roomData(room).devices
    for (const x of Object.values(d)) if (x.acct === 'dev:옛 친구') delete x.listed
    const again3 = connect()
    await again3.open
    again3.send({ t: 'auth', as: 'client', token: old.ok.token, session: oldS })
    await again3.next((m) => m.t === 'ok')
    expect(Object.values(roomData(room).devices).some((x) => x.acct === 'dev:옛 친구' && x.listed), '옛 친구가 목록에 안 적혔어요')
    await del(oldS)
    expect((await again3.next((m) => m.t === 'closed')).code === 4010, '계정을 지웠는데 연결이 남았어요')
    // 방장이 계정을 지우면 방장 계정 기록도 지워지고, 다시 로그인하면 같은 방을 그대로 쓴다
    const host4 = connect()
    await host4.open
    host4.send({ t: 'auth', as: 'host', key: hostKey, session: hostS })
    await host4.next((m) => m.t === 'ok')
    expect(JSON.stringify(roomData(room)).includes('dev:방장'), '시험 준비가 안 됐어요: 방장 기록이 없어요')
    await del(hostS)
    expect((await host4.next((m) => m.t === 'closed')).code === 4010, '방장이 계정을 지웠는데 연결이 남았어요')
    expect(!JSON.stringify(roomData(room)).includes('dev:방장'), '방장 계정 기록이 남았어요')
    const hostNew = await devSession('방장')
    const host3 = connect()
    await host3.open
    host3.send({ t: 'auth', as: 'host', key: hostKey, session: hostNew })
    expect((await host3.next((m) => m.t === 'ok')).as === 'host' && (await myRooms(hostNew)).includes(room), '다시 로그인한 방장이 방을 못 써요')
    host3.close()
  }

  // 인증 없이 다른 메시지를 먼저 보내면 끊는다
  const rude = connect()
  await rude.open
  rude.send({ t: 'rpc', id: 1, m: 'getLog' })
  expect((await rude.next()).code === 4001, '인증 없이 요청을 받았어요')
  host2.close()
} finally {
  // 연결을 모두 닫은 뒤 끝낸다 (바로 process.exit를 부르면 윈도우에서 닫는 중인 연결 때문에 오류가 난다)
  for (const ws of all) ws.close()
  for (const c of wss.clients) c.terminate()
  await new Promise((r) => wss.close(r))
}
console.log(failed ? `서버 공유 방: ${failed}개 실패` : '서버 공유 방: 모두 통과')
process.exitCode = failed ? 1 : 0
