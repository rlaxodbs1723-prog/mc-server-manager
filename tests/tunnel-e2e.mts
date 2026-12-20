// 새 중계(frp 없음) 시험: 이 컴퓨터에서 중계 서버(relay-vps/tunnel.mjs)와 앱 쪽 연결(src/main/relaytunnel.ts)을 같이 돌린다
// npx tsx tests/tunnel-e2e.ts
import dgram from 'dgram'
import net from 'net'
import { createTunnelServer } from '../relay-vps/tunnel.mjs'
import { signTicket } from '../relay-vps/ticket.mjs'
import { Tunnel, TunnelRefused } from '../src/main/relaytunnel.ts'

const SECRET = 'test-secret'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const ok = (c: boolean, m: string): void => {
  c ? pass++ : fail++
  console.log((c ? '  ✓ ' : '  ✗ ') + m)
}
const freePort = (): Promise<number> =>
  new Promise((r) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port
      s.close(() => r(p))
    })
  })

// 가짜 마인크래프트 서버: TCP는 받은 걸 대문자로, UDP는 "pong:"을 붙여 돌려준다
const javaLocal = await freePort()
const tcpSrv = net.createServer((c) => c.on('data', (d) => c.write(String(d).toUpperCase()))).listen(javaLocal, '127.0.0.1')
const udpLocal = await freePort()
const udpSrv = dgram.createSocket('udp4')
udpSrv.on('message', (m, r) => udpSrv.send(Buffer.concat([Buffer.from('pong:'), m]), r.port, r.address))
await new Promise<void>((r) => udpSrv.bind(udpLocal, '127.0.0.1', () => r()))
const geyserTcp = net.createServer((c) => c.on('data', (d) => c.write(String(d).toUpperCase()))).listen(udpLocal, '127.0.0.1')

const ctlPort = await freePort()
const relayJava = await freePort()
const relayUdp = await freePort()
let srv = createTunnelServer({ secret: SECRET, bindHost: '127.0.0.1', bw: 50 * 1024 * 1024 })
await srv.listen(ctlPort)

const owner = 'a'.repeat(24)
const ticket = await signTicket(SECRET, { o: owner, p: [relayJava, relayUdp], e: Date.now() + 3600_000 })
const health: string[] = []
const open = [
  { port: relayJava, local: javaLocal, tcp: true, udp: false },
  { port: relayUdp, local: udpLocal, tcp: true, udp: true } // Geyser처럼 같은 번호로 TCP+UDP
]
const tun = new Tunnel({ host: '127.0.0.1', port: ctlPort, ticket, open, plain: true, onHealth: (s) => health.push(s) })

console.log('연결')
await tun.start()
ok(srv.sessions.size === 1, '중계 서버에 붙었다')

const tcpAsk = (port: number, text: string): Promise<string> =>
  new Promise((resolve) => {
    const c = net.connect(port, '127.0.0.1', () => c.write(text))
    let got = ''
    c.on('data', (d) => {
      got += d
      if (got.length >= text.length) (c.destroy(), resolve(got))
    })
    c.on('error', () => resolve('ERR'))
    setTimeout(() => (c.destroy(), resolve(got || 'TIMEOUT')), 3000)
  })
const udpAsk = (port: number, text: string): Promise<string> =>
  new Promise((resolve) => {
    const s = dgram.createSocket('udp4')
    s.on('message', (m) => (s.close(), resolve(String(m))))
    s.send(text, port, '127.0.0.1')
    setTimeout(() => {
      try {
        s.close()
      } catch {
        // 이미 닫힘
      }
      resolve('TIMEOUT')
    }, 3000)
  })

console.log('자바(TCP)')
ok((await tcpAsk(relayJava, 'hello')) === 'HELLO', '밖에서 TCP로 들어오면 내 서버까지 간다')
const many = await Promise.all(Array.from({ length: 10 }, (_, i) => tcpAsk(relayJava, `p${i}`)))
ok(many.every((x, i) => x === `P${i}`), '동시에 10명')
const big = 'x'.repeat(2_000_000)
ok((await tcpAsk(relayJava, big)).length === big.length, '큰 데이터 (2MB)')
ok((await tcpAsk(relayUdp, 'geyser')) === 'GEYSER', 'Geyser 신호용 TCP (같은 번호)')

console.log('배드락(UDP)')
ok((await udpAsk(relayUdp, 'ping')) === 'pong:ping', '밖에서 UDP로 보내면 답이 돌아온다')
const u2 = await Promise.all([udpAsk(relayUdp, 'a'), udpAsk(relayUdp, 'b'), udpAsk(relayUdp, 'c')])
ok(u2.join(',') === 'pong:a,pong:b,pong:c', '여러 사람이 동시에 (보낸 사람마다 따로)')

console.log('남에게 UDP를 쏘지 못한다')
const victim = dgram.createSocket('udp4')
let hit = 0
victim.on('message', () => hit++)
await new Promise<void>((r) => victim.bind(0, '127.0.0.1', () => r()))
const vp = victim.address().port
// 앱인 척 제어 연결로 "이 주소로 보내 줘"를 직접 보낸다 (그 주소는 먼저 보낸 적이 없다)
const { udpFrame } = await import('../relay-vps/tunnel.mjs')
;(tun as unknown as { ctl: net.Socket }).ctl.write(udpFrame(relayUdp, `127.0.0.1:${vp}`, Buffer.from('attack')))
await sleep(500)
ok(hit === 0, '먼저 보내 온 적 없는 주소로는 보내지 않는다')
victim.close()

console.log('사용량')
const rows = srv.takeUsage()
ok(rows.length === 1 && rows[0].o === owner && rows[0].up > 2_000_000 && rows[0].down > 2_000_000, `소유자별 사용량이 쌓인다 (${rows[0]?.up}/${rows[0]?.down})`)

console.log('거절')
const bad = new Tunnel({ host: '127.0.0.1', port: ctlPort, ticket: ticket.slice(0, -2) + 'zz', open, plain: true })
ok(await bad.start().then(() => false, (e) => e instanceof TunnelRefused && e.code === 'ticket'), '티켓이 틀리면 거절')
bad.close()
const t2 = await signTicket(SECRET, { o: 'b'.repeat(24), p: [relayJava], e: Date.now() + 3600_000 })
const other = new Tunnel({ host: '127.0.0.1', port: ctlPort, ticket: t2, open: [{ port: relayUdp, local: 1, tcp: true, udp: false }], plain: true })
ok(await other.start().then(() => false, (e) => e instanceof TunnelRefused && e.code === 'port'), '티켓에 없는 포트는 거절')
other.close()
const old = await signTicket(SECRET, { o: owner, p: [relayJava], e: Date.now() - 1000 })
const expired = new Tunnel({ host: '127.0.0.1', port: ctlPort, ticket: old, open, plain: true })
ok(await expired.start().then(() => false, (e) => e instanceof TunnelRefused), '만료된 티켓은 거절')
expired.close()
ok(srv.sessions.size === 1, '거절된 연결이 원래 연결을 건드리지 않는다')
ok((await tcpAsk(relayJava, 'still')) === 'STILL', '원래 연결은 그대로 된다')

console.log('내 서버가 꺼져 있을 때')
const deadOpen = [{ port: relayJava, local: await freePort(), tcp: true, udp: false }]
tun.close()
await sleep(200)
const t3 = new Tunnel({ host: '127.0.0.1', port: ctlPort, ticket, open: deadOpen, plain: true })
await t3.start()
ok((await tcpAsk(relayJava, 'x')) !== 'X', '바로 끊긴다 (멈춰 있지 않는다)')
t3.close()
await sleep(200)

console.log('끊겼다 다시 연결')
const tun2 = new Tunnel({ host: '127.0.0.1', port: ctlPort, ticket, open, plain: true, onHealth: (s) => health.push(s) })
await tun2.start()
srv.close()
await sleep(500)
ok(health.includes('down'), '중계 서버가 꺼지면 끊김을 알린다')
srv = createTunnelServer({ secret: SECRET, bindHost: '127.0.0.1', bw: 50 * 1024 * 1024 })
await srv.listen(ctlPort)
for (let i = 0; i < 40 && health[health.length - 1] !== 'up'; i++) await sleep(250)
ok(health[health.length - 1] === 'up', '중계 서버가 돌아오면 스스로 다시 붙는다')
ok((await tcpAsk(relayJava, 'back')) === 'BACK', '다시 붙은 뒤에도 된다')

console.log('같은 서버가 다시 붙으면 예전 연결을 넘겨받는다')
const tun3 = new Tunnel({ host: '127.0.0.1', port: ctlPort, ticket, open, plain: true })
await tun3.start()
ok(srv.sessions.size === 1, '연결은 하나만 남는다')
ok((await tcpAsk(relayJava, 'new')) === 'NEW', '새 연결로 된다')

console.log('속도 상한')
tun2.close()
tun3.close()
srv.close()
await sleep(300)
srv = createTunnelServer({ secret: SECRET, bindHost: '127.0.0.1', bw: 512 * 1024 })
await srv.listen(ctlPort)
const tun4 = new Tunnel({ host: '127.0.0.1', port: ctlPort, ticket, open, plain: true })
await tun4.start()
const t0 = Date.now()
const big2 = 'y'.repeat(1_500_000)
const got = await new Promise<number>((resolve) => {
  const c = net.connect(relayJava, '127.0.0.1', () => c.write(big2))
  let n = 0
  c.on('data', (d) => {
    n += d.length
    if (n >= big2.length) (c.destroy(), resolve(n))
  })
  setTimeout(() => (c.destroy(), resolve(n)), 15_000)
})
const secs = (Date.now() - t0) / 1000
ok(got === big2.length && secs > 1.5, `512KB/s 상한에서 1.5MB가 ${secs.toFixed(1)}초 걸린다`)

tun4.close()
srv.close()
tcpSrv.close()
udpSrv.close()
geyserTcp.close()
console.log(`\n결과: ${pass}개 통과, ${fail}개 실패`)
process.exit(fail ? 1 : 0)
