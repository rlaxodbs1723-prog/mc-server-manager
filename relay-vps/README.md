# 중계 서버(서울 VPS) 설치

앱의 "자체 중계"가 접속하는 서버예요. 한 번만 설치하면 돼요. (Ubuntu 22.04 기준, 비밀 값은 이 서버와 Cloudflare에만 있고 저장소·앱에는 없어요)

## 준비
1. VPS를 빌리고(서울), 방화벽(보안그룹)에서 이 포트를 열어요: TCP 22(SSH, 가능하면 내 IP만), TCP 7000, **TCP+UDP 30000~39999**. 7100·7500은 열지 마세요(서버 안에서만 쓰여요).
2. Cloudflare DNS에 `relay.cubepanel.kr` A 기록을 이 서버 IP로 만들어요. **프록시(주황 구름) 끄기**(DNS만).
3. Node 22 설치: `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash - && sudo apt-get install -y nodejs`

## 설치
```bash
sudo mkdir -p /opt/cubepanel-relay && cd /opt/cubepanel-relay
# frp 공식 릴리스(고정 버전)에서 frps만 받아요. 해시는 앱이 쓰는 frpc와 같은 릴리스 파일의 값과 맞춰 보세요
FRP=0.72.1
curl -fsSLO https://github.com/fatedier/frp/releases/download/v$FRP/frp_${FRP}_linux_amd64.tar.gz
tar xzf frp_${FRP}_linux_amd64.tar.gz --strip-components=1 frp_${FRP}_linux_amd64/frps
# 이 저장소의 relay-vps 폴더 파일을 여기로 복사: agent.mjs ticket.mjs frps.toml
sudo cp frps.service relay-agent.service /etc/systemd/system/
```
`/etc/cubepanel-relay.env` (권한 600, 소유 root):
```
RELAY_SECRET=<무작위 긴 문자열: openssl rand -hex 32>
FRPS_DASH_PASS=<무작위: openssl rand -hex 16>
RELAY_BW=2MB
```
같은 `RELAY_SECRET` 값을 Cloudflare Pages 환경변수에도 넣어요. 나머지 환경변수도 같이 설정해요.

| Cloudflare Pages 환경변수 | 값 |
|---|---|
| `RELAY_SECRET` | 위와 같은 값 |
| `RELAY_HOST` | `relay.cubepanel.kr` (기본값이라 생략 가능) |
| `RELAY_IP` | 이 서버 IP (배드락 이름 주소용) |
| `RELAY_ENABLED` | 끄려면 `0` (비상 스위치. 켜 두려면 비워 둠) |
| `RELAY_MAX_ACTIVE` | 동시에 쓰는 서버 수 상한 (기본 60) |

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now relay-agent frps
journalctl -u relay-agent -f   # "플러그인: 127.0.0.1:7100" 이 나오면 돼요
```

## 확인
- 앱 설정에서 "자체 중계 사용(시범)"을 켜고, 공유기 포트를 일부러 못 여는 상태에서 서버를 켜 봐요.
- 통계 화면의 "중계" 탭에 사용량이 쌓여요 (5분마다 보고).

## 운영
- 문제가 나면 Cloudflare 환경변수 `RELAY_ENABLED=0`으로 바로 끄세요. 앱은 새로 켜는 서버부터 playit으로 넘어가요. (이미 중계로 열린 서버는 그대로 두면 계속 중계예요. 끊으려면 서버에서 `systemctl stop frps`)
- 비용: 아웃바운드 트래픽이 월 한도를 넘으면 초과 요금이 붙어요. 통계 화면의 일별 합계를 보세요.
- 업데이트: frps를 새 버전으로 바꿀 땐 앱의 frpc 버전(src/main/relay.ts)과 같이 올리고, 로컬 시험(`FRP_DIR=… node tests/relay-e2e.mjs`)을 먼저 돌려요.
