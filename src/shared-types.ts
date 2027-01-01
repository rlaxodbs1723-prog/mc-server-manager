// 화면(renderer)과 메인이 공유하는 타입

export const EULA_URL = 'https://aka.ms/MinecraftEULA'

export interface McVersion {
  id: string
  type: 'release' | 'snapshot' | 'old_beta' | 'old_alpha'
  url: string
  releaseTime: string
}

export type Software = 'vanilla' | 'paper' | 'purpur' | 'fabric' | 'quilt' | 'forge' | 'neoforge' | 'arclight' | 'bedrock'

// 화면에 보여 줄 이름과 설명 (만들기 화면의 순서이기도 하다)
// Arclight 로더 버전("neoforge-1.21.1-1.0.1-8ec9529")을 화면에 보일 모양으로 ("NeoForge · 1.0.1-8ec9529")
export function arclightLabel(id: string): string {
  const m = /^(neoforge|fabric|forge)-\d+(?:\.\d+)+-(.+)$/.exec(id)
  return m ? `${{ neoforge: 'NeoForge', fabric: 'Fabric', forge: 'Forge' }[m[1]]} · ${m[2]}` : id
}

export const SOFTWARE_INFO: Record<Software, { label: string; kind: string; description: string }> = {
  vanilla: { label: 'Vanilla', kind: '기본', description: '모드·플러그인 없는 공식 서버' },
  paper: { label: 'Paper', kind: '플러그인', description: '가장 많이 쓰는 플러그인 서버. Spigot·Bukkit 플러그인도 돌아가요' },
  purpur: { label: 'Purpur', kind: '플러그인', description: 'Paper 기반 + 설정할 수 있는 기능이 더 많아요' },
  fabric: { label: 'Fabric', kind: '모드', description: '가볍고 최신 버전 지원이 빠른 모드 로더' },
  quilt: { label: 'Quilt', kind: '모드', description: 'Fabric 호환 모드 로더' },
  forge: { label: 'Forge', kind: '모드', description: '오래되고 모드가 많은 모드 로더' },
  neoforge: { label: 'NeoForge', kind: '모드', description: 'Forge에서 갈라져 나온 최신 모드 로더' },
  arclight: { label: 'Arclight', kind: '모드+플러그인', description: '모드(NeoForge·Fabric·Forge)와 플러그인(Spigot·Bukkit)을 같이 쓰는 하이브리드 서버' },
  bedrock: { label: 'Bedrock', kind: '배드락', description: '폰·콘솔·윈도우 배드락 에디션용 공식 서버. 애드온 사용' }
}

// CurseForge(배드락)에서 찾는 종류: 애드온·리소스 팩·스크립트·맵
export type BedrockKind = 'addon' | 'resource' | 'script' | 'map'
export interface BedrockHit {
  id: number
  title: string
  summary: string
  author: string
  downloads: number
  iconUrl: string | null
  url: string
  fileName: string // 받을 최신 파일 (.mcaddon / .mcpack / .mcworld / .zip)
}
// 윈도우 스토어 마인크래프트가 같은 PC의 서버에 접속할 수 있는지 (루프백 예외). needed가 false면 해당 없음(스토어 버전이 없다)
export interface BedrockLoopbackState {
  needed: boolean
  allowed: boolean
}
// 배드락 서버 버전: 새 버전이 나오면 클라이언트가 먼저 올라가서 서버도 올려야 접속된다
export interface BedrockUpdateInfo {
  current: string
  latest: string | null // 확인하지 못했으면 null
  available: boolean
}
export type BedrockAction =
  | { type: 'say'; text: string }
  | { type: 'kick' | 'op' | 'deop' | 'allow' | 'disallow' | 'kill'; name: string }
  | { type: 'gamemode'; name: string; value: 'survival' | 'creative' | 'adventure' | 'spectator' }
  | { type: 'allowOn'; value: boolean }
  | { type: 'time'; value: 'day' | 'noon' | 'night' | 'midnight' }
  | { type: 'weather'; value: 'clear' | 'rain' | 'thunder' }
  | { type: 'difficulty'; value: 'peaceful' | 'easy' | 'normal' | 'hard' }
  | { type: 'gamemodeAll'; value: 'survival' | 'creative' | 'adventure' }
export interface BedrockManageInfo {
  players: { name: string; op: boolean }[]
  allowlist: string[]
  allowlistOn: boolean
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard'
  gamemode: 'survival' | 'creative' | 'adventure'
}

// 배드락 서버의 애드온(비헤이비어·리소스 팩)
export interface InstalledAddon {
  id: string // 서버 폴더 안 경로 (behavior_packs/이름)
  kind: 'behavior' | 'resource'
  title: string
  description: string
  version: string
  script: boolean // 스크립트(JavaScript)를 쓰는 팩 (스크립트 탭에 보인다)
  enabled: boolean
  iconUrl: string | null
}

// 로더/빌드 버전 (Paper·Purpur는 빌드 번호)
export interface LoaderVersion {
  version: string
  stable: boolean
}

export interface CreateServerOptions {
  name: string
  software: Software
  mcVersion: string
  loaderVersion?: string // 바닐라가 아니면 필요
  properties?: Record<string, string> // 초기 설정 창에서 고른 server.properties 값
  importWorldFrom?: string // 싱글플레이 월드 폴더 (고르면 새 월드 대신 이 월드로 시작)
  modpackId?: string // 모드팩으로 만들 때 (prepareModpack으로 미리 풀어 둔 것)
  iconFrom?: string // 서버 아이콘으로 쓸 그림 파일 (만들기 창에서 고른 것)
  memoryMb?: number // 최대 메모리 (없으면 컴퓨터에 맞는 기본값)
  domainName?: string // 만들고 나서 달아 줄 이름 주소의 이름 (이름.cubepanel.kr). 없으면 숫자 주소를 쓴다
  crossplay?: boolean // Paper 서버를 만들면서 배드락(폰·콘솔) 접속도 같이 켠다 (Geyser 설치)
  importFrom?: string // 기존 서버 폴더를 가져올 때 그 폴더 (복사해서 쓴다. 원본은 그대로 둔다)
}

// 기존 서버 폴더를 살펴 알아낸 것 (틀릴 수 있어서 화면에서 고친다)
export interface DetectedServer {
  software: Software | null
  mcVersion: string | null
  loaderVersion: string | null
  name: string // 폴더 이름
  sizeMb: number
  sizePartial?: boolean // 너무 커서 크기를 다 세지 못했다 (적어도 이만큼)
  hasWorld: boolean
}

// 이름 주소: key는 이 서버만 아는 비밀 열쇠 (중계 서버에는 해시만 남는다)
export interface DomainInfo {
  name: string
  key: string
}

export interface ServerInfo {
  name: string
  software: Software
  mcVersion: string
  loaderVersion?: string
  javaComponent?: string // Mojang Java 런타임 이름 (예: java-runtime-epsilon)
  memoryMb?: number // 최대 메모리 (없으면 2048)
  autoRestart?: boolean // 튕기면 자동으로 다시 켜기 (없으면 켬)
  optimizeFlags?: boolean // Aikar's flags (자바 메모리 정리 최적화)
  baseModsFor?: string // 기본 모드(Fabric API 등)를 어느 마인크래프트 버전에 맞춰 두었는지
  modpack?: ModpackOrigin // 모드팩으로 만들었으면 어느 모드팩의 어느 버전인지 (나중에 업데이트할 때 쓴다)
  defaultsApplied?: boolean // (예전 형식) 앱 기본 설정을 적용했는지 = defaultsVersion 1
  defaultsVersion?: number // 앱 기본 설정을 몇 번째까지 적용했는지
  javaArgs?: string // 사용자가 더 넣은 자바 옵션 (예: -XX:+UseZGC)
  automation?: Partial<ServerAutomation>
  logKeepDays?: number // 며칠 지난 로그를 지울지 (없으면 30일, 0이면 지우지 않음)
  domain?: DomainInfo // 이름 주소(이름.cubepanel.kr)를 만들었으면 그 이름과 주인 열쇠
  domainPending?: DomainInfo // 이름 주소를 만들려고 보낸 열쇠 (답을 못 받아도 중계 서버엔 만들어졌을 수 있어서, 같은 이름을 다시 할 때 같은 열쇠를 쓴다)
  relayKey?: string // 자체 중계(relay.ts)용 무작위 열쇠. 중계 서버에는 해시만 쓰인다
  domainWish?: string // 서버를 만들 때 정한 이름인데 주소를 못 만들었으면 (서버를 켤 때 다시 시도한다)
  // 서버 공유 중이면 중계 서버의 방 번호와 방장 열쇠, 친구(기기)별 권한, 아직 안 쓴 초대 코드(해시)별 권한
  // open: 친구 공유를 켰는지 (false면 방은 방장 본인 폰 앱만 쓴다. 예전 버전이 만든 것은 값이 없고 켜진 것으로 본다)
  share?: { room: string; key: string; open?: boolean; perms?: Record<string, SharePerm[]>; notify?: Record<string, boolean>; invitePerms?: Record<string, { perms: SharePerm[]; exp: number }> }
  folderPath: string
  createdAt: string
}

// 목록에 보여 줄 때 붙는 현재 상태
// Modrinth·CurseForge가 지금 응답하는지
// 자동 업데이트 상태 (설치 파일로 설치한 앱에서만)
// manual: 맥처럼 자동 설치를 못 하는 곳에서 새 버전이 나왔을 때 (직접 받아 설치해야 한다)
export type UpdateState = { state: 'none' } | { state: 'downloading'; version: string; percent: number } | { state: 'ready'; version: string } | { state: 'manual'; version: string }

export interface SiteStatus {
  modrinth: boolean
  curseforge: boolean
}

export interface PreflightResult {
  missing: { mod: string; needs: string[] }[] // 켜진 모드가 필요로 하는데 없는 모드 ID
  duplicates: { mod: string; files: string[] }[] // 같은 모드가 두 개 이상 켜져 있음 (서버가 켜지지 않는다)
  wrong?: { mod: string; id: string; range: string; have: string; file?: string }[] // 있는데 버전이 안 맞는 것 (id가 minecraft·로더이면 서버 버전과 안 맞는 모드). file: 업데이트해 볼 파일
  offFiles?: Record<string, string> // 꺼 둔 모드 ID → 파일 이름
  memory: string | null // 메모리가 모자랄 때 설명
  askOff: boolean // 서버에 맞지 않아 보이는 모드가 새로 있어서 끌지 물어봐야 함
  kind?: string // 점검 대상의 이름 (없으면 "모드". 배드락은 "애드온")
}

export interface ServerListItem extends ServerInfo {
  state: ServerState
  eulaAccepted: boolean
  icon: string | null // 서버 아이콘(server-icon.png) data URL
  startedAt: number | null // 켠 시각 (꺼져 있으면 null)
  playerCount: number
  modCount: number | null // 켜진 모드·플러그인 수 (모드를 못 쓰는 서버면 null)
  lastBackupAt: number | null
  remote?: { role: ShareRole; hostOnline: boolean; perms: SharePerm[]; gone?: 'revoked' | 'off' | 'deleted'; versionError?: string } // 공유받은 서버(친구 앱): 내 권한과 방장 앱이 켜져 있는지
}

// ---------- 서버 공유 ----------
// view: 보기만 (상태·콘솔·접속자) / admin: 켜고 끄기·명령·관리까지
export type ShareRole = 'view' | 'admin'
// 공유받은 친구가 할 수 있는 일 (항목별). 하나도 없으면 "보기만", 다 있으면 "관리자". 보기는 언제나 된다
export type SharePerm =
  | 'start' // 서버 켜기
  | 'stop' // 서버 끄기
  | 'console' // 콘솔 명령어
  | 'announce' // 공지 보내기
  | 'players' // 플레이어 관리 (OP·추방·차단·플레이어별 게임 모드·텔레포트·아이템·회복)
  | 'whitelist' // 화이트리스트 관리
  | 'welcome' // 환영 메시지 바꾸기
  | 'difficulty' // 난이도
  | 'gamemodeAll' // 모두의 게임 모드 바꾸기
  | 'timeWeather' // 시간·날씨 바꾸기
  | 'world' // 월드 관리 (월드 설정·게임 규칙·하드코어·실험 기능·저장)
  | 'chat' // 채팅 관리 (채팅 기록 보관 기간)
  | 'backup' // 백업 관리 (만들기·되돌리기·지우기·자동 백업 설정)
export const SHARE_PERMS: SharePerm[] = ['start', 'stop', 'console', 'announce', 'players', 'whitelist', 'welcome', 'difficulty', 'gamemodeAll', 'timeWeather', 'world', 'chat', 'backup']
// 로그인한 계정 (서버 공유에 필요). provider: discord · google (시험용 중계에서는 dev)
export interface Account {
  id: string
  provider: string
  name: string
  avatar?: string // 프로필 사진 주소 (Discord·Google)
}
export interface ShareDevice {
  id: string
  name: string // 친구 계정 이름
  pc: string // 친구 컴퓨터 이름
  role: ShareRole
  perms: SharePerm[]
  notify: boolean // 서버가 켜지면 이 친구에게 알림
  added: number
  online: boolean
}

// 배드락 실험적 기능 하나 (id: level.dat의 experiments 안 이름, 예: gametest = 베타 API)
export interface BedrockExperiment {
  id: string
  on: boolean
}

export type ServerState = 'stopped' | 'starting' | 'running' | 'stopping'

// 플레이어 초대(공유기 포트 자동 열기) 상태. lan은 같은 공유기 안에서 쓰는 주소들
export type InviteStatus =
  | { state: 'off' }
  | { state: 'opening'; lan: string[] }
  | { state: 'open'; address: string; lan: string[]; port: number; tunnel?: boolean; domain?: string; domainError?: string; udpFailed?: number[]; checking?: boolean; movedFrom?: number; relay?: boolean; bedrockJoin?: { host: string; port: number } } // bedrockJoin: 자바 서버에 Geyser가 켜져 있고 중계로 열었을 때 배드락 친구가 넣을 주소·포트 (중계는 포트가 19132가 아니라서 따로 알려야 한다) // relay: 자체 중계(relay.ts)로 열었다 (tunnel도 함께 true) // movedFrom: 같은 포트의 다른 서버가 켜져 있어서 이번에만 다른 포트(port)로 켰을 때 원래 포트 // checking: 공유기 포트는 열었고, 서버가 다 켜지면 바깥에서 정말 접속되는지 확인하는 중 // udpFailed: 공유기가 열어 주지 않은 음성(보이스챗) UDP 포트 // tunnel: playit 터널 주소 / port: 이 컴퓨터에서 서버가 쓰는 포트 / domain: 이름 주소(이름.cubepanel.kr) / domainError: 이름 주소를 만들어 뒀는데 갱신하지 못한 이유
  | { state: 'failed'; message: string; lan: string[]; port: number; needPlayit?: boolean } // needPlayit: 공유기로 못 열었고 playit을 아직 연결하지 않았다 (연결하면 바로 열린다)

export type ServerEvent =
  | { type: 'log'; folderPath: string; line: string }
  | { type: 'status'; folderPath: string; state: ServerState }
  | { type: 'invite'; folderPath: string; invite: InviteStatus }
  | { type: 'players'; folderPath: string; players: string[] }
  | { type: 'backups'; folderPath: string } // 백업이 생기거나 지워짐 (목록을 다시 읽으라는 뜻)
  | { type: 'crossplayProgress'; folderPath: string; progress: Progress } // 같이 접속 기능 설치 진행 상황
  | { type: 'backupMove'; folderPath: ''; message: string; done: number; total: number } // 백업 폴더를 옮기는 진행 상황 (바이트)
  | { type: 'crashed'; folderPath: string; reason: string; restarting: boolean; analysis: CrashAnalysis }
  | { type: 'account'; folderPath: '' } // 로그인·로그아웃함
  | { type: 'shares'; folderPath: '' } // 공유받은 서버 목록·연결 상태가 바뀜 (서버 목록을 다시 읽으라는 뜻)

// ---------- 관리 탭 ----------
export type Difficulty = 'peaceful' | 'easy' | 'normal' | 'hard'
export type GameMode = 'survival' | 'creative' | 'adventure' | 'spectator'

export interface GameRule {
  name: string // 서버가 쓰는 이름 그대로 (keep_inventory / keepInventory)
  value: string
  type: 'bool' | 'int'
}

export interface ManageInfo {
  players: { name: string; op: boolean }[] // 지금 접속 중
  banned: string[]
  difficulty: Difficulty
  gamemode: GameMode // 기본 게임 모드
}

// 화면에서 고르는 관리 동작. 메인이 검사한 뒤 서버 명령어로 바꾼다.
export type ManageAction =
  | { type: 'say'; text: string }
  | { type: 'difficulty'; value: Difficulty }
  | { type: 'gamemodeAll'; value: GameMode } // 지금 있는 모두 + 앞으로 들어올 사람
  | { type: 'time'; value: 'day' | 'noon' | 'midnight' }
  | { type: 'weather'; value: 'clear' | 'rain' | 'thunder' }
  | { type: 'save' }
  | { type: 'op' | 'deop' | 'kick' | 'ban' | 'pardon'; name: string }
  | { type: 'gamemode'; name: string; value: GameMode }
  | { type: 'tp'; name: string; target: string } // name을 target 옆으로
  | { type: 'give'; name: string; item: string; count: number }
  | { type: 'heal'; name: string; what?: 'health' | 'food' } // 체력·배고픔 채우기 (what이 없으면 둘 다)

// 블록 모델의 상자 하나 (0~16 좌표). 면마다 그림 이름과 그림에서 쓸 부분(uv)
export interface ModelBox {
  from: number[]
  to: number[]
  // 기울어진 부품: origin을 중심으로 axis 축을 angle도 돌린다
  rotation?: { origin: number[]; axis: 'x' | 'y' | 'z'; angle: number }
  // 여러 모델을 이어 붙인 아이템(침대의 머리 쪽·발 쪽)에서 이 부분의 자리: 세로축으로 turn도 돌린 뒤 move칸 옮긴다
  place?: { turn: number; move: number[] }
  // rotation: 면 그림을 시계 방향으로 몇 도 돌려 쓰는지 (0, 90, 180, 270)
  faces: Partial<Record<'up' | 'down' | 'north' | 'south' | 'east' | 'west', { tex: string; uv?: number[]; rotation?: number }>>
}
// 인벤토리에서 보이는 각도·위치·크기 (게임 모델의 display.gui)
export interface GuiDisplay {
  rotation?: number[]
  translation?: number[]
  scale?: number[]
}
// 게임과 같은 아이템 그림: 평평한 그림(겹칠 수 있음) 또는 블록 모델(상자 여러 개)
export type ItemIcon =
  | { kind: 'flat'; layers: string[]; tint?: { layer: number; color: number } } // tint: 이 그림을 아이템마다 색칠 (물약, 염색한 가죽). 기본 색
  | { kind: 'model'; textures: Record<string, string>; boxes: ModelBox[]; rotY: number; display?: GuiDisplay }

// 인벤토리 한 칸. slot: 0~8 핫바, 9~35 가방, 100~103 신발~투구, -106 왼손 (엔더 상자는 0~26)
export interface InvItem {
  id: string
  slot: number
  count: number
  name: string
  customName?: string
  enchants: string[]
  damage: number
  glint: boolean // 인챈트처럼 반짝이는지
  color?: number // 물약 종류·염색 색 (그림의 tint 층에 칠한다)
  icon: ItemIcon | null
}

export interface PlayerData {
  live: boolean // 켜진 서버에서 지금 바로 읽은 정보 (아니면 저장된 파일)
  health: number
  food: number
  level: number
  xpProgress: number
  gameMode: number // 0 서바이벌, 1 크리에이티브, 2 모험, 3 관전
  dimension: string
  pos: number[] | null
  deathDimension: string | null
  deathPos: number[] | null
  savedAt: number
  inventory: InvItem[]
  ender: InvItem[]
  digits: string | null // 게임 글꼴 숫자 그림 (개수 표시용)
  glint: string | null // 인챈트 반짝임 그림
}

// 채팅 기록: 로그 파일 하나와 그 안의 일들
export interface ChatLogList {
  keepDays: number // 며칠 지난 로그를 지울지 (0이면 지우지 않음)
  logs: { date: string; size: number }[] // 날짜별 (같은 날 여러 파일은 합침), 최근부터
}
export interface ChatEvent {
  time: string // HH:MM:SS
  kind: 'chat' | 'join' | 'leave' | 'death' | 'advancement' | 'say'
  name: string
  text: string
  adv?: 'task' | 'challenge' | 'goal' // 발전 과제 종류 (게임 채팅의 문구·색이 다르다)
}

export interface PlayerRecord {
  name: string
  online: boolean
  firstSeen: number
  lastSeen: number
  joins: number
  playMs: number // 지금 접속 중이면 이번 접속 시간까지 더한 값
}

// ---------- 서버 설정 ----------
// 파일 탐색기의 한 줄 (서버 폴더 안)
export interface DirEntry {
  name: string
  dir: boolean
  size: number
  modified: number
  editable: boolean // 글자로 된 설정 파일이라 편집기로 열 수 있는지
}

// 버그 제보 첨부 파일 (사진·영상)
// 알림함: 디스코드 공지·패치노트 채널에 쓴 글 (첫 줄이 제목)
export interface InboxPost {
  id: string
  date: string
  title: string
  body: string
  files: { url: string; name: string; type: string }[]
}
export interface Inbox {
  notices: InboxPost[]
  patches: InboxPost[]
}

// 내가 보낸 버그 제보와 받은 답장 (디스코드에서 그 제보에 답장한 것)
export interface MyBugReport {
  id: string
  ticket: string // 이 제보의 답장을 볼 수 있는 표
  title: string
  details?: string // 보낸 설명 (예전 제보에는 없다)
  sentAt: number
  replies: { id: string; text: string; at: string; files?: { url: string; name: string; type: string }[] }[]
  seen: number // 읽은 답장 수
}
export interface BugFile {
  path: string
  name: string
  size: number
}

// 앱 전체 설정 (타이틀바 톱니바퀴)
export interface AppSettings {
  launchAtLogin: boolean // 윈도우를 켤 때 앱도 켜기
  startHidden: boolean // 그때 창 없이 트레이로 시작
  closeBehavior: 'tray-if-running' | 'always-tray' // 창을 닫으면: 켜진 서버가 있을 때만 트레이로 / 늘 트레이로
  notifications: boolean // 윈도우 알림
  usageStats: boolean // 익명 사용 통계 보내기 (앱을 켠 횟수 등, 개인 정보 없음)
  language: 'ko' | 'en' | 'zh' // 앱 언어 (처음에는 윈도우 언어를 따른다)
  backupFolder: string // 백업을 저장할 폴더 ('' 이면 기본 위치). 바꿀 때는 changeBackupFolder로 (기존 백업도 같이 옮긴다)
}
export interface AppInfo {
  settings: AppSettings
  version: string
  packaged: boolean // 설치한 앱인지 (윈도우 시작 시 실행은 설치한 앱에서만 된다)
  curseForgeKey: 'built' | 'user' | null // 기본 연결(중계 서버) / 사용자가 넣은 키 / 없음
  tunnelLinked: boolean // playit 터널을 승인해 둠
  dataFolder: string
  backupFolderNow: string // 지금 백업이 저장되는 실제 폴더
  backupFolderMissing: boolean // 고른 백업 폴더의 드라이브를 찾을 수 없다
}

// 서버 자동 동작 (서버 설정 > 자동)
export interface ServerAutomation {
  autoStart: boolean // 앱을 켜면 이 서버도 켜기
  dailyRestart: string // 매일 이 시각(HH:MM)에 다시 켜기. 빈 문자열이면 안 함
  emptyStopMin: number // 아무도 없이 이만큼(분) 지나면 끄기. 0이면 안 함
  welcome: string // 들어온 사람에게 보낼 말. {name}은 닉네임으로 바뀐다. 빈 문자열이면 안 함
  autoSaveMin: number // 사람이 있는 동안 이만큼(분)마다 월드를 저장한다 (튕겨도 덜 되돌아가게). 0이면 안 함
  startBackup: boolean // 켜기 전에 월드를 자동으로 백업한다 (지난 백업 뒤에 바뀌었을 때만)
}
export const DEFAULT_AUTOMATION: ServerAutomation = { autoStart: false, dailyRestart: '', emptyStopMin: 0, welcome: '', autoSaveMin: 1, startBackup: true } // 새 서버의 기본값
// 저장된 값에 기본값을 채운다. 자동 저장은 기본값이 1분이 되기 전에 만든 서버(값이 저장돼 있지 않음)는 예전처럼 꺼진 것으로 본다 (새 서버는 만들 때 1을 적어 둔다)
export const automationWithDefaults = (a?: Partial<ServerAutomation>): ServerAutomation => ({ ...DEFAULT_AUTOMATION, autoSaveMin: 0, ...a })

// Paper·Purpur 전용 설정 (bukkit.yml · spigot.yml · config/paper-world-defaults.yml). 처음 켠 뒤에 파일이 생긴다
export interface PaperField {
  id: string
  file: string
  path: string[]
  label: string
  desc: string
  type: 'number' | 'bool'
  min?: number
  max?: number
  step?: number
  unit?: string
  scale?: number // 파일 값 ÷ scale = 화면 값 (예: 틱 → 초는 20)
}
export const PAPER_FIELDS: PaperField[] = [
  { id: 'monsters', file: 'bukkit.yml', path: ['spawn-limits', 'monsters'], label: '몬스터 최대 수', desc: '플레이어 한 명 주변에 생길 수 있는 몬스터 수예요. 줄이면 가벼워져요.', type: 'number', min: 0, max: 300, unit: '마리' },
  { id: 'animals', file: 'bukkit.yml', path: ['spawn-limits', 'animals'], label: '동물 최대 수', desc: '플레이어 한 명 주변에 생길 수 있는 동물 수예요.', type: 'number', min: 0, max: 100, unit: '마리' },
  { id: 'water-animals', file: 'bukkit.yml', path: ['spawn-limits', 'water-animals'], label: '물속 동물 최대 수', desc: '오징어·돌고래 같은 물속 동물 수예요.', type: 'number', min: 0, max: 100, unit: '마리' },
  { id: 'autosave', file: 'bukkit.yml', path: ['ticks-per', 'autosave'], label: '자동 저장 간격', desc: '월드를 이 간격마다 저장해요. 짧을수록 갑자기 꺼져도 덜 잃지만 저장할 때 잠깐 렉이 생겨요.', type: 'number', min: 1, max: 3600, unit: '초', scale: 20 },
  { id: 'item-despawn', file: 'spigot.yml', path: ['world-settings', 'default', 'item-despawn-rate'], label: '떨어진 아이템이 사라지는 시간', desc: '바닥에 떨어진 아이템이 이 시간이 지나면 사라져요. 기본 5분이에요.', type: 'number', min: 10, max: 3600, unit: '초', scale: 20 },
  { id: 'mob-spawn-range', file: 'spigot.yml', path: ['world-settings', 'default', 'mob-spawn-range'], label: '몹이 생기는 거리', desc: '플레이어 주변 이 거리(청크) 안에서 몹이 생겨요.', type: 'number', min: 1, max: 16, unit: '청크' },
  { id: 'merge-item', file: 'spigot.yml', path: ['world-settings', 'default', 'merge-radius', 'item'], label: '아이템 합치는 거리', desc: '가까이 떨어진 같은 아이템을 하나로 합쳐요. 크게 하면 가벼워져요.', type: 'number', min: 0, max: 10, step: 0.5, unit: '블록' },
  { id: 'merge-exp', file: 'spigot.yml', path: ['world-settings', 'default', 'merge-radius', 'exp'], label: '경험치 구슬 합치는 거리', desc: '가까운 경험치 구슬을 하나로 합쳐요. -1이면 안 합쳐요.', type: 'number', min: -1, max: 10, step: 0.5, unit: '블록' },
  { id: 'anti-xray', file: 'config/paper-world-defaults.yml', path: ['anticheat', 'anti-xray', 'enabled'], label: '광석 숨기기 (X-ray 방지)', desc: '투시 핵으로 땅속 광석을 못 보게 숨겨요. 서버가 조금 무거워져요.', type: 'bool' },
  { id: 'max-collisions', file: 'config/paper-world-defaults.yml', path: ['collisions', 'max-entity-collisions'], label: '한 몹이 부딪히는 최대 수', desc: '몹이 한곳에 많이 몰렸을 때 계산을 줄여요. 낮추면 가벼워져요.', type: 'number', min: 0, max: 100 },
  { id: 'optimize-explosions', file: 'config/paper-world-defaults.yml', path: ['environment', 'optimize-explosions'], label: '폭발 계산 줄이기', desc: 'TNT가 많이 터질 때 렉을 줄여요.', type: 'bool' }
]

export interface ServerSettings {
  properties: Record<string, string> // server.properties (처음 켜기 전이면 비어 있을 수 있다)
  memoryMb: number
  minMemoryMb: number
  maxMemoryMb: number
  totalMemoryMb: number // 이 컴퓨터의 전체 메모리
  autoRestart: boolean
  optimizeFlags: boolean
  worldExists: boolean // 이미 만들어진 월드가 있는지 (있으면 "새 월드부터 적용" 설정은 월드를 새로 만들어야 적용된다)
  javaArgs: string
  automation: ServerAutomation
  otherAutoStart: { name: string; port: number }[] // "앱을 켜면 켜기"를 켠 다른 서버들의 포트 (겹치는지 알려 주려고)
  paper: Record<string, string> | null // Paper·Purpur의 PAPER_FIELDS 값 (id → 파일에 적힌 값). 다른 서버면 null, 파일이 없는 항목은 빠진다
}

export interface HardcoreInfo {
  worldExists: boolean
  hardcore: boolean // 월드가 있으면 월드 파일(level.dat)의 값, 없으면 설정 파일 값
}

export interface WhitelistPlayer {
  name: string
  uuid: string
}

export interface WhitelistInfo {
  enabled: boolean
  onlineMode: boolean // 정품 인증을 끄면 닉네임만으로 추가된다
  players: WhitelistPlayer[]
}

export interface SaveSettings {
  properties?: Record<string, string> // 바뀐 것만
  memoryMb?: number
  autoRestart?: boolean
  optimizeFlags?: boolean
  javaArgs?: string
  automation?: Partial<ServerAutomation>
  paper?: Record<string, string> // id → 파일에 쓸 값
}

// ---------- 모드 / 플러그인 ----------
export type Side = 'required' | 'optional' | 'unsupported' | 'unknown'

// 하이브리드 서버(모드+플러그인)에서 어느 쪽인지
export type ModPart = 'mods' | 'plugins'

export interface ModKindInfo {
  kind: '모드' | '플러그인'
  folder: 'mods' | 'plugins'
}

export interface ModSearchHit {
  projectId: string
  slug: string
  title: string
  description: string
  author: string
  iconUrl: string | null
  downloads: number
  clientSide: Side // required면 접속하는 사람도 설치해야 한다
  serverSide: Side
  installed?: boolean
  sameNameInstalled?: boolean // 다른 사이트에서 받은 같은 이름의 것이 이미 있음 (같은 것일 수도, 다른 것일 수도)
  source?: ModpackSource // 어느 사이트 것인지
}

export interface InstalledDatapack {
  name: string // datapacks 폴더 안 이름 (zip 파일이나 폴더)
  enabled: boolean
  title: string
  description: string
  versionNumber: string
  iconUrl: string | null
  tracked: boolean // Modrinth에서 받아서 버전을 바꿀 수 있는지
}

// 서버에 맞지 않아 보여서 끌지 물어볼 모드
// 디스코드 알림 설정 (웹후크 주소 자체는 화면에 보내지 않고 끝 네 글자만 준다)
// 디스코드 알림 종류: 켜짐 · 꺼짐·튕김 · 들어옴 · 나감 · 자동 재시작·자동 고치기 · 죽음 · 관리자 명령
export const DISCORD_KINDS = ['start', 'stop', 'join', 'leave', 'restart', 'death', 'admin'] as const
export type DiscordKind = (typeof DISCORD_KINDS)[number]
export type DiscordHookView = { configured: boolean; tail: string } & Record<DiscordKind, boolean>

export interface OffSuggestion {
  fileName: string
  title: string
  reason: 'client' | 'clientMixin' | 'startFail'
  neededBy?: string[] // 이 모드를 필요로 하는 다른 켜진 모드 (있으면 끄면 서버가 안 켜질 수 있다)
}

export interface InstalledMod {
  fileName: string
  enabled: boolean
  title: string
  versionNumber: string
  iconUrl: string | null
  clientRequired: boolean // 접속하는 사람도 설치해야 함
  offReason: 'client' | 'clientMixin' | 'startFail' | null // 앱이 서버에 안 맞아서 꺼 둔 이유 (클라이언트 전용 / 서버에서 튕기는 버전)
  requiredBy: string[] // 이것을 필요로 해서 같이 설치된 경우, 필요로 하는 것들의 이름
  tracked: boolean // 앱으로 설치해서 버전을 바꿀 수 있는지
  projectId?: string // 앱으로 설치했으면 그 프로젝트 번호 (검색 결과의 "설치됨"과 맞출 때 쓴다)
}

export interface ModVersionItem {
  id: string
  versionNumber: string
  type: 'release' | 'beta' | 'alpha'
  date: number
  current: boolean
}

export interface InstallResult {
  installed: string[] // 고른 것
  dependencies: string[] // 필수라서 같이 설치된 것
  failed: string[] // 설치하지 못한 필수 항목과 이유
}

// 서버 만들기 단계: 버전 정보 → 바닐라 서버 파일 → Java → 로더 받기 → 로더 설치 → 기본 모드
export type CreatePhase = 'meta' | 'vanilla' | 'java' | 'loader' | 'install' | 'base'

// 자바+배드락 같이 접속(Geyser) 상태
export interface CrossplayInfo {
  supported: boolean // 이 서버(Paper·Purpur 1.x)에서 쓸 수 있는지
  on: boolean
  port: number // 배드락 접속자가 쓰는 UDP 포트
}

export interface Progress {
  message: string
  done?: number
  total?: number
  unit?: 'bytes' | 'files'
  phase?: CreatePhase // 서버 만들기에서만
  percent?: number // 서버 만들기 전체 진행률
  etaSeconds?: number // 서버 만들기 전체 남은 시간
  folderPath?: string // 서버 켜기 진행 상황이 어느 서버의 것인지
}

export interface Api {
  getVersions: (includeSnapshots: boolean) => Promise<McVersion[]>
  loaderMcVersions: (software: Software) => Promise<string[] | null> // 이 구동기가 지원하는 마인크래프트 버전 (모르면 null)
  arclightMcVersions: () => Promise<{ id: string; stable: boolean }[]> // Arclight(하이브리드)가 지원하는 마인크래프트 버전. stable: 정식 빌드가 있다
  // 바닐라가 아닌 종류의 로더/빌드 버전 목록. 지원하지 않는 마인크래프트 버전이면 빈 배열
  getLoaderVersions: (software: Software, mcVersion: string) => Promise<LoaderVersion[]>
  // taskId: 진행 상황(onCreateProgress)을 어느 만들기 작업의 것인지 구분하는 번호
  createServer: (options: CreateServerOptions, taskId: string) => Promise<ServerInfo>
  onCreateProgress: (fn: (taskId: string, p: Progress) => void) => () => void
  listServers: () => Promise<ServerListItem[]>
  // 서버 공유 (방장)
  startSharing: (folderPath: string) => Promise<void>
  stopSharing: (folderPath: string) => Promise<void>
  shareStatus: (folderPath: string) => Promise<{ sharing: boolean; online: boolean }>
  createShareInvite: (folderPath: string, perms: SharePerm[]) => Promise<string>
  shareDevices: (folderPath: string) => Promise<ShareDevice[]>
  revokeShareDevice: (folderPath: string, device: string) => Promise<ShareDevice[]>
  setSharePerms: (folderPath: string, device: string, perms: SharePerm[]) => Promise<ShareDevice[]>
  setShareNotify: (folderPath: string, device: string, on: boolean) => Promise<void>
  // 서버 공유 (친구)
  joinShare: (code: string) => Promise<string>
  getAvatar: (name: string, kind?: 'avatar' | 'body', size?: number) => Promise<string | null>
  getAccount: () => Promise<Account | null>
  loginProviders: () => Promise<string[]>
  login: (provider: string) => Promise<Account>
  cancelLogin: () => Promise<void>
  logout: () => Promise<void>
  deleteAccount: () => Promise<void>
  leaveShare: (folderPath: string) => Promise<void>
  cleanupReport: () => Promise<{ removed: string[]; failed: string[] }> // 앱을 켤 때 만들다 끊긴 서버 폴더를 정리한 결과
  openFolder: (folderPath: string) => Promise<void>
  // 서버 폴더를 휴지통으로 보낸다 (확인은 화면에서 먼저 받는다)
  deleteServer: (folderPath: string) => Promise<void>
  // 만들고 있는 서버 취소 (만들던 폴더는 지운다)
  cancelCreate: (taskId: string) => Promise<void>
  // 모드팩 (Modrinth)
  browseModpacks: (o: ModpackBrowseOptions) => Promise<{ total: number; more: boolean; hits: ModpackBrowseHit[] }>
  gameVersions: () => Promise<string[]>
  modpackVersions: (projectId: string, source: ModpackSource) => Promise<ModpackVersion[]>
  prepareCurseForgeModpack: (modId: string, fileId: string) => Promise<ModpackInfo>
  prepareModpack: (versionId: string) => Promise<ModpackInfo>
  prepareModpackFile: (file: File) => Promise<ModpackInfo>
  pickModpackFile: () => Promise<ModpackInfo | null>
  // 옆 목록에서 끌어서 바꾼 순서를 저장한다
  setServerOrder: (folderPaths: string[]) => Promise<void>
  // 이름만 바꾼다 (폴더는 그대로)
  renameServer: (folderPath: string, name: string) => Promise<void>
  // 월드·모드·설정을 통째로 복사해 새 서버를 만든다
  duplicateServer: (folderPath: string, name: string) => Promise<ServerInfo>
  // 커스텀 타이틀바
  windowControl: (action: 'minimize' | 'maximize' | 'close') => Promise<void>
  isMaximized: () => Promise<boolean>
  onWindowMaximized: (fn: (maximized: boolean) => void) => () => void
  // 켜진 서버가 있을 때 창을 닫으려 하면 메인이 확인을 요청한다
  onConfirmQuit: (fn: (info: { creating: number; jobs: string[] }) => void) => () => void
  getUpdate: () => Promise<UpdateState>
  onUpdate: (fn: (s: UpdateState) => void) => () => void
  installUpdate: () => Promise<void> // 켜진 서버를 끄고 새 버전을 설치한 뒤 다시 켠다
  getSiteStatus: () => Promise<SiteStatus>
  onSiteStatus: (fn: (s: SiteStatus) => void) => () => void
  // 서버를 켜기 전 점검 (빠진 필수 모드, 메모리 부족, 서버에 맞지 않는 모드)
  preflight: (folderPath: string) => Promise<PreflightResult>
  quitApp: () => Promise<void>
  openEulaPage: () => Promise<void>
  acceptEula: (folderPath: string) => Promise<void>
  startServer: (folderPath: string) => Promise<void>
  stopServer: (folderPath: string, force?: boolean) => Promise<void>
  sendCommand: (folderPath: string, command: string) => Promise<void>
  getLog: (folderPath: string) => Promise<string[]>
  getInvite: (folderPath: string) => Promise<InviteStatus>
  // 바깥 인터넷에서 이 서버에 접속되는지 확인한다
  checkReachable: (folderPath: string) => Promise<{ ok: boolean; message: string }>
  // 이름 주소: 서버를 만들기 전에 이 이름을 쓸 수 있는지 (true면 비어 있음)
  checkDomainName: (name: string) => Promise<'free' | 'taken' | 'full' | 'reserved'>
  // 배드락 서버: 받을 수 있는 최신 버전, 애드온 관리
  getBedrockVersion: () => Promise<string>
  listAddons: (folderPath: string) => Promise<InstalledAddon[]>
  addAddonFile: (folderPath: string, file: File) => Promise<string[]>
  setAddonEnabled: (folderPath: string, id: string, enabled: boolean) => Promise<void>
  removeAddon: (folderPath: string, id: string) => Promise<void>
  searchBedrock: (kind: BedrockKind, query: string, offset: number) => Promise<{ total: number; more: boolean; hits: BedrockHit[] }>
  installBedrockHit: (folderPath: string, modId: number, kind: BedrockKind) => Promise<string> // 받은 이름
  pickBedrockWorld: () => Promise<string | null> // .mcworld/.zip 파일 고르기 (취소하면 null)
  importBedrockWorld: (folderPath: string, source: string) => Promise<void>
  importBedrockWorldFile: (folderPath: string, file: File) => Promise<void> // 끌어다 놓은 .mcworld/.zip 파일
  checkBedrockUpdate: (folderPath: string) => Promise<BedrockUpdateInfo>
  updateBedrock: (folderPath: string) => Promise<ServerInfo>
  getBedrockExperiments: (folderPath: string) => Promise<{ ready: boolean; items: BedrockExperiment[]; hardcore: boolean }>
  setBedrockHardcore: (folderPath: string, on: boolean) => Promise<void>
  setBedrockExperiment: (folderPath: string, id: string, on: boolean) => Promise<void>
  getBedrockManage: (folderPath: string) => Promise<BedrockManageInfo>
  getBedrockLoopback: () => Promise<BedrockLoopbackState>
  getCrossplay: (folderPath: string) => Promise<CrossplayInfo>
  setCrossplay: (folderPath: string, on: boolean) => Promise<void>
  allowBedrockLoopback: () => Promise<BedrockLoopbackState> // 관리자 확인 창이 뜬다
  bedrockAction: (folderPath: string, action: BedrockAction) => Promise<void>
  // 기존 서버 가져오기: 폴더 고르기(취소하면 null), 폴더에서 종류·버전 알아내기
  pickServerFolder: () => Promise<string | null>
  detectServer: (folderPath: string) => Promise<DetectedServer>
  getDomain: (folderPath: string) => Promise<{ name: string; host: string } | null>
  peekDomain: (folderPath: string) => Promise<{ name: string; host: string } | null> // 저장된 이름 주소만 읽는다 (다시 만들기 시도 없이)
  claimDomain: (folderPath: string, name: string) => Promise<string>
  releaseDomain: (folderPath: string) => Promise<void>
  openReleasePage: () => Promise<void>
  // 서버 만들기 창의 메모리 슬라이더 범위
  getMemoryRange: () => Promise<{ minMb: number; maxMb: number; totalMb: number; defaultMb: number }>
  // 접속 주소를 다시 만든다 (공유기에서 포트를 직접 연 뒤, 서버를 껐다 켜지 않고 다시 확인할 때)
  recheckInvite: (folderPath: string) => Promise<void>
  // 공유기로 못 열 때 playit 터널로 연다 (처음이면 브라우저에서 승인)
  useTunnel: (folderPath: string) => Promise<void>
  // 켜진 서버의 CPU·메모리·TPS (꺼져 있으면 null)
  getStats: (folderPath: string) => Promise<ServerStats | null>
  getManageInfo: (folderPath: string) => Promise<ManageInfo>
  // 이 서버에 들어왔던 모든 사람의 기록
  getPlayerHistory: (folderPath: string) => Promise<PlayerRecord[]>
  // 월드에 저장된 플레이어 정보 (체력, 위치, 인벤토리 등). 파일이 없으면 null
  getPlayerData: (folderPath: string, name: string) => Promise<PlayerData | null>
  // logs 폴더의 로그 파일 목록과, 한 파일의 채팅·접속·사망 기록
  listChatLogs: (folderPath: string) => Promise<ChatLogList>
  readChatLog: (folderPath: string, date: string) => Promise<ChatEvent[]>
  setLogKeepDays: (folderPath: string, days: number) => Promise<void>
  manage: (folderPath: string, action: ManageAction) => Promise<void>
  // 켜진 서버에 물어서 게임 규칙 목록과 현재 값을 가져온다
  listGameRules: (folderPath: string) => Promise<GameRule[]>
  setGameRule: (folderPath: string, name: string, value: string) => Promise<void>
  // 게임과 같은 이름을 쓰기 위한 공식 한국어 번역 (gamerule.* 키만)
  getGameRuleLang: (folderPath: string) => Promise<Record<string, string>>
  getSettings: (folderPath: string) => Promise<ServerSettings>
  // 같은 서버 종류 안에서 마인크래프트·로더 버전을 바꾼다 (서버가 꺼져 있어야 함, 월드가 있으면 먼저 백업)
  changeVersion: (folderPath: string, mcVersion: string, loaderVersion?: string) => Promise<ServerInfo>
  onVersionProgress: (fn: (p: Progress) => void) => () => void
  saveSettings: (folderPath: string, settings: SaveSettings) => Promise<void>
  // 월드 폴더를 휴지통으로 보낸다. 다음에 켜면 지금 설정으로 새 월드가 만들어진다
  resetWorld: (folderPath: string, keepPacks?: boolean) => Promise<void> // keepPacks: 데이터팩(자바)·애드온 연결(배드락)을 새 월드에 남긴다 (기본 true)
  // 월드 백업: 켜져 있어도 만들 수 있고, 복원은 꺼져 있을 때만
  listBackups: (folderPath: string) => Promise<BackupItem[]>
  createBackup: (folderPath: string) => Promise<BackupItem>
  restoreBackup: (folderPath: string, id: string) => Promise<void>
  deleteBackup: (folderPath: string, id: string) => Promise<void>
  openBackupFolder: (folderPath: string) => Promise<void>
  getBackupSettings: (folderPath: string) => Promise<BackupSettings>
  // 서버 아이콘 (멀티플레이 목록의 그림). data URL을 돌려준다
  getServerIcon: (folderPath: string) => Promise<string | null>
  pickServerIcon: (folderPath: string) => Promise<string | null>
  // 서버를 만들기 전에 아이콘 그림 고르기: 파일 경로와 미리보기(64×64)
  pickIconImage: () => Promise<{ path: string; preview: string } | null>
  setServerIconFile: (folderPath: string, file: File) => Promise<string>
  removeServerIcon: (folderPath: string) => Promise<void>
  setBackupSettings: (folderPath: string, s: BackupSettings) => Promise<void>
  // 싱글플레이 월드 가져오기
  listSaves: () => Promise<SaveWorld[]>
  pickWorldZip: () => Promise<SaveWorld | null>
  // 끌어다 놓은 zip 파일이나 월드 폴더
  openDroppedWorld: (file: File) => Promise<SaveWorld>
  // CurseForge 페이지만 브라우저로 연다
  openExternal: (url: string) => Promise<void>
  // 버그 제보: 디스코드로 바로 보낸다 (버전·윈도우·언어는 앱이 붙인다). files는 사진·영상 경로
  sendBugReport: (title: string, details: string, files: string[], logFolder?: string) => Promise<void> // logFolder: 서버 로그를 같이 보낼 서버 폴더
  bugLogPreview: (folderPath: string) => Promise<{ text: string; lines: number }> // 보내기 전에 보여 줄 로그 (개인 정보는 이미 지운 것)
  pickBugFiles: () => Promise<BugFile[]>
  getMyBugReports: () => Promise<MyBugReport[]>
  markBugRepliesSeen: () => Promise<void>
  deleteBugReport: (id: string) => Promise<void> // 디스코드의 제보에 "삭제됨" 표시 + 이 컴퓨터 목록에서 빼기
  getInbox: (fresh?: boolean) => Promise<Inbox> // fresh: 앱이 기억해 둔 것 말고 새로
  refreshBugReplies: () => Promise<void> // 지금 바로 답장 확인 (첨부 파일 주소도 새로 받는다)
  onBugReplies: (cb: () => void) => () => void // 새 답장이 오면
  bugFileInfo: (file: File) => Promise<BugFile> // 끌어다 놓은 파일
  // 크래시 보고서를 메모장 등으로 연다
  openCrashReport: (folderPath: string, reportPath: string) => Promise<void>
  // 데이터팩을 datapacks-disabled로 옮겨서 끈다
  disableDatapack: (folderPath: string, name: string) => Promise<void>
  // 모드 ID로 Modrinth에서 찾아 설치한다 (튕김 창의 필요한 모드). 설치한 이름을 돌려준다
  installModById: (folderPath: string, modId: string) => Promise<string>
  // CurseForge 맵
  hasCurseForgeKey: () => Promise<boolean>
  removeCurseForgeKey: () => Promise<void>
  getAppInfo: () => Promise<AppInfo>
  // playit 연결 끊기 (저장한 키를 지우고 터널 프로그램을 끈다)
  unlinkTunnel: () => Promise<void>
  getClaimUrl: () => Promise<string | null> // playit 승인 페이지 주소 (승인을 기다리는 동안)
  prepareClaim: () => Promise<string | null> // 승인 코드를 미리 만들고 승인 페이지 주소를 돌려준다 (이미 연결돼 있으면 null)
  openClaimPage: () => Promise<void>
  setAppSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>
  pickBackupFolder: () => Promise<string | null>
  changeBackupFolder: (folder: string, moveExisting: boolean) => Promise<void> // '' 이면 기본 위치로. moveExisting이면 지금 있는 백업도 새 위치로 옮긴다
  openDataFolder: () => Promise<void>
  // 파일 탐색기 (rel은 서버 폴더 기준 경로, ""이면 맨 위)
  listDir: (folderPath: string, rel: string) => Promise<DirEntry[]>
  renameEntry: (folderPath: string, rel: string, newName: string) => Promise<void>
  trashEntries: (folderPath: string, rels: string[]) => Promise<void>
  createEntry: (folderPath: string, rel: string, name: string, kind: 'dir' | 'file') => Promise<string>
  revealEntry: (folderPath: string, rel: string) => Promise<void>
  readConfigFile: (folderPath: string, rel: string) => Promise<{ text: string; modified: number }>
  writeConfigFile: (folderPath: string, rel: string, text: string, expectedModified?: number) => Promise<number>
  setCurseForgeKey: (key: string) => Promise<void>
  searchMaps: (query: string, sort: MapSort, offset: number) => Promise<{ total: number; hits: MapHit[] }>
  mapFiles: (modId: number) => Promise<MapFile[]>
  // 받아서 풀어 둔다 (진행은 onMapProgress). 가져오기는 importWorld로
  prepareMap: (modId: number, fileId: number, title: string) => Promise<SaveWorld>
  onMapProgress: (fn: (p: { done: number; total?: number }) => void) => () => void
  onModpackProgress: (fn: (p: { stage: string; done?: number; total?: number }) => void) => () => void
  cancelMap: () => Promise<void>
  importWorld: (folderPath: string, source: string) => Promise<void>
  // 하드코어는 월드 파일에 저장돼서 월드를 지우지 않고 바로 바꾼다 (서버가 꺼져 있을 때만)
  getHardcore: (folderPath: string) => Promise<HardcoreInfo>
  setHardcore: (folderPath: string, on: boolean) => Promise<void>
  getWhitelist: (folderPath: string) => Promise<WhitelistInfo>
  setWhitelistEnabled: (folderPath: string, enabled: boolean) => Promise<void>
  addWhitelist: (folderPath: string, name: string) => Promise<WhitelistPlayer>
  removeWhitelist: (folderPath: string, name: string) => Promise<void>
  // 모드/플러그인 (바닐라 서버면 modKind가 null)
  modKind: (folderPath: string) => Promise<ModKindInfo | null>
  modKinds: (folderPath: string) => Promise<ModKindInfo[]>
  // Modrinth와 CurseForge를 같이 찾는다. page는 0부터
  searchMods: (folderPath: string, query: string, page?: number, site?: SearchSite, part?: ModPart) => Promise<{ total: number; more: boolean; hits: ModSearchHit[] }>
  installMod: (folderPath: string, projectId: string, part?: ModPart) => Promise<InstallResult>
  listMods: (folderPath: string, part?: ModPart) => Promise<InstalledMod[]>
  // 서버에 맞지 않아 보이는 모드 (끌지 물어본다). 고른 것만 끄고, 나머지는 다시 묻지 않는다
  offSuggestions: (folderPath: string) => Promise<OffSuggestion[]>
  applyOffSuggestions: (folderPath: string, fileNames: string[]) => Promise<void>
  getDiscordHook: (folderPath: string) => Promise<DiscordHookView>
  setDiscordHook: (folderPath: string, patch: { url?: string } & Partial<Record<DiscordKind, boolean>>) => Promise<DiscordHookView> // url이 빈 글자면 지운다
  testDiscordHook: (folderPath: string) => Promise<void>
  autoFixStart: (folderPath: string) => Promise<void> // 끈 모드로 서버를 켜고, 켜다가 같은 문제가 또 나오면 알아서 끄고 다시 켠다 (최대 5번)
  identifyMods: (folderPath: string, part?: ModPart) => Promise<boolean | null> // null: 인터넷·사이트 오류로 알아보지 못함
  // 플레이어용 모드팩(.mrpack)을 저장하고 경로를 돌려준다 (취소하면 null)
  exportClientPack: (folderPath: string, format: 'mrpack' | 'zip') => Promise<string | null>
  // 데이터팩 (켜진 서버면 바꾼 뒤 reload로 바로 적용)
  listDatapacks: (folderPath: string) => Promise<InstalledDatapack[]>
  identifyDatapacks: (folderPath: string) => Promise<boolean | null>
  searchDatapacks: (folderPath: string, query: string, page: number, site?: SearchSite) => Promise<{ total: number; more: boolean; hits: ModSearchHit[] }>
  installDatapack: (folderPath: string, projectId: string) => Promise<string>
  setDatapackEnabled: (folderPath: string, name: string, enabled: boolean) => Promise<void>
  removeDatapack: (folderPath: string, name: string) => Promise<void>
  addDatapackFile: (folderPath: string, file: File) => Promise<string>
  datapackVersions: (folderPath: string, name: string) => Promise<ModVersionItem[]>
  setDatapackVersion: (folderPath: string, name: string, versionId: string) => Promise<void>
  removeMod: (folderPath: string, fileName: string, part?: ModPart) => Promise<string[]>
  // 끌어다 놓은 jar를 mods(plugins) 폴더에 넣는다
  addModFile: (folderPath: string, file: File, part?: ModPart) => Promise<string>
  // 이 서버에 맞는 버전 목록과 버전 바꾸기
  modVersions: (folderPath: string, fileName: string, part?: ModPart) => Promise<ModVersionItem[]>
  setModVersion: (folderPath: string, fileName: string, versionId: string, part?: ModPart) => Promise<InstallResult>
  // 앱으로 설치한 것 중 새 버전이 있는 것 (파일 이름 -> 새 버전)
  checkModUpdates: (folderPath: string, part?: ModPart) => Promise<Record<string, string>>
  // fileNames가 비면 전부 업데이트
  updateMods: (folderPath: string, fileNames: string[], part?: ModPart) => Promise<InstallResult>
  setModEnabled: (folderPath: string, fileName: string, enabled: boolean, part?: ModPart) => Promise<void>
  copyText: (text: string) => Promise<void>
  // 구독 함수들은 해제 함수를 돌려준다
  onProgress: (fn: (p: Progress) => void) => () => void
  onServerEvent: (fn: (e: ServerEvent) => void) => () => void
}

export interface BackupItem {
  id: string
  createdAt: number
  auto: boolean // 서버를 켤 때 자동으로 만든 백업
  sizeBytes: number
  worlds: string[]
  note?: string // 무엇 때문에 만든 백업인지 (예: 버전 바꾸기 전)
}

export interface ServerStats {
  cpu: number | null // 컴퓨터 전체 대비 % (처음 몇 초는 null)
  memMb: number | null // 자바가 실제로 쓰는 메모리
  maxMemMb: number // 설정한 최대 메모리
  tps: number | null // 서버 속도 (20이 정상). 버전에 따라 알 수 없으면 null
  sysFreeMb: number // 컴퓨터 전체에 남은 메모리
  sysTotalMb: number
}

export interface SaveWorld {
  path: string
  name: string // 게임에 보이는 월드 이름
  folder: string
  version?: string // 마지막으로 플레이한 마인크래프트 버전
  lastPlayed: number
  icon: string | null // data: URL
}

export type MapSort = 'popular' | 'newest' | 'updated' | 'downloads' | 'name'

export interface MapHit {
  id: number
  title: string
  summary: string
  author: string
  downloads: number
  iconUrl: string | null
  url: string // CurseForge 페이지
  versions: string[]
}

export interface MapFile {
  id: number
  name: string
  size: number
  date: number
  versions: string[]
  canDownload: boolean // 제작자가 다른 앱에서 받는 것을 막았으면 false
}

export interface CrashDep {
  id: string // 모드 ID (Modrinth 주소 이름과 같은 경우가 많다)
  requiredBy: string
  missing: boolean // false면 있는데 버전이 안 맞음
  range?: string
  breaks: boolean // 같이 쓸 수 없는 모드
  installedFile?: string // 이미 설치된 파일 (버전 문제일 때)
}

export interface CrashSuspect {
  title: string
  fileName: string // mods(plugins) 폴더의 파일
  enabled: boolean
}

// 튕김 분석 결과
export interface CrashAnalysis {
  title: string
  cause: string
  fixes: string[]
  action?: 'memory' | 'settings' | 'mods' | 'backup' | 'folder' // 바로 가기 버튼
  suspects: CrashSuspect[] // 원인일 수 있는 설치된 모드
  deps: CrashDep[] // 빠졌거나 버전이 안 맞는 모드
  datapacks: string[] // 원인인 데이터팩 (월드의 datapacks 폴더 안 이름)
  reportPath: string | null // crash-reports의 보고서
  unknown?: boolean // 원인을 못 찾았다 (제보 버튼을 크게 보여 준다)
  clue?: string // 통계용 짧은 단서 (오류 종류만. 이름·내용은 없다)
  excerpt: string // 오류 내용 몇 줄
}

export interface BackupSettings {
  everyMin: number // 켜져 있는 동안 몇 분마다 백업할지 (0이면 안 함)
  keep: number // 자동 백업을 몇 개까지 남길지
}

export interface ModpackVersion {
  id: string
  versionNumber: string
  gameVersions: string[]
  loaders: string[]
  type: 'release' | 'beta' | 'alpha'
  date: number
}

// 모드팩을 받아서 읽은 정보 (이걸로 서버를 만든다)
export interface ModpackInfo {
  packId: string // 풀어 둔 모드팩 (서버를 만들 때 넘긴다)
  name: string
  mcVersion: string
  software: Software
  loaderVersion: string
  modCount: number // 서버에 받을 파일 수
  skipped: number // 게임하는 사람 전용이라 뺀 파일 수
  manual: string[] // 제작자가 다른 앱에서 받는 것을 막아서 직접 넣어야 하는 모드
  serverPack?: boolean // 제작자가 만든 서버 팩(서버용 묶음)으로 만든다
}

export type ModpackSort = 'relevance' | 'downloads' | 'follows' | 'newest' | 'updated'

export type ModpackSource = 'modrinth' | 'curseforge'

// 검색할 사이트
export type SearchSite = 'all' | 'modrinth' | 'curseforge'

export interface ModpackBrowseOptions {
  site?: SearchSite
  query: string
  sort: ModpackSort
  gameVersion: string | null
  loaders: string[]
  offset: number // 페이지 번호 (0부터)
}

export interface ModpackBrowseHit {
  projectId: string
  title: string
  description: string
  author: string
  iconUrl: string | null
  downloads: number
  follows: number
  updated: number
  loaders: string[]
  tags: string[]
  clientAndServer: boolean
  source?: ModpackSource
}

export interface ModpackOrigin {
  source: 'modrinth' | 'curseforge' | 'file'
  projectId?: string // Modrinth 프로젝트 / CurseForge 모드 번호 (파일로 올렸으면 없음)
  versionId?: string // Modrinth 버전 / CurseForge 파일 번호
  name: string
  versionName?: string
  installedAt: string
}

// ---------- 오류 문구 ----------
// 네트워크·파일 오류처럼 영어나 기술 용어로 나오는 흔한 오류를 쉬운 말로 바꾼다. 주소(URL)는 지운다.
const SITE_NAMES: [RegExp, string][] = [
  [/modrinth/i, 'Modrinth'],
  [/curseforge|forgecdn/i, 'CurseForge'],
  [/mojang|minecraft\.net|launchermeta|piston/i, '마인크래프트 공식'],
  [/fabricmc/i, 'Fabric'],
  [/quiltmc/i, 'Quilt'],
  [/minecraftforge/i, 'Forge'],
  [/neoforged/i, 'NeoForge'],
  [/papermc/i, 'Paper'],
  [/purpurmc/i, 'Purpur']
]
export function friendlyError(raw: string): string {
  const msg = String(raw)
  const site = SITE_NAMES.find(([re]) => re.test(msg))?.[1]
  const where = site ? `${site} ` : ''
  const korean = /[가-힣]/.test(msg) // 앱이 만든 한국어 문구는 그대로 둔다 (주소만 지운다)
  if (!korean && /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|socket hang up|network/i.test(msg))
    return `${where}서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.`
  if (!korean && /ETIMEDOUT|timed? ?out|aborted/i.test(msg)) return `${where}서버가 응답하지 않아요. 잠시 뒤에 다시 해 주세요.`
  if (/ENOSPC/.test(msg)) return '디스크 공간이 부족해요. 공간을 비운 뒤에 다시 해 주세요.'
  if (/EBUSY|EPERM|EACCES/.test(msg)) return '파일을 다른 프로그램이 쓰고 있어서 바꿀 수 없어요. 백신이 파일을 검사하는 중일 수 있으니 잠시 뒤에 다시 해 주세요. 계속 안 되면 탐색기나 다른 프로그램을 닫아 주세요.'
  if (!korean && /Unexpected token|JSON/.test(msg)) return `${where}에서 받은 정보를 읽지 못했어요. 잠시 뒤에 다시 해 주세요.`
  const status = /\((\d{3})\)/.exec(msg)?.[1]
  if (status === '404' && /요청 실패|다운로드 실패/.test(msg)) return `${site ? `${site}에서` : '서버에서'} 파일을 찾지 못했어요. 없어졌거나 주소가 바뀌었을 수 있어요.`
  if (status === '429') return `${where}요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.`
  if (status && status >= '500') return `${where}서버에 문제가 있어요. 잠시 뒤에 다시 해 주세요.`
  // 남은 주소는 지운다 (예: "다운로드가 멈췄어요: https://...")
  return msg.replace(/:?\s*https?:\/\/\S+/g, '').trim()
}

// 두 사이트의 같은 모드를 이름으로 알아보기 위한 열쇠.
// "Cloth Config API (Fabric/Forge/NeoForge)", "Jade [Fabric]", "Clumps - Fabric", "Mod for Forge" 처럼 로더 이름을 붙인 것도 같게 본다
const LOADER = 'fabric|forge|neoforge|quilt|paper|spigot|bukkit'
// 같은 모드인지: 이름(로더 이름을 뺀)과 만든 사람이 둘 다 같을 때만. 이름만 같은 다른 모드를 숨기지 않게
// (만든 사람을 모르면 이름이 그대로 같을 때만)
export function sameMod(a: { title: string; author?: string }, b: { title: string; author?: string }): boolean {
  const plain = (s: string): string => s.toLowerCase().replace(/[^a-z0-9가-힣]/g, '')
  if (!a.author || !b.author) return plain(a.title) === plain(b.title)
  return nameKey(a.title) === nameKey(b.title) && plain(a.author) === plain(b.author)
}

export function nameKey(title: string): string {
  const t = title
    .toLowerCase()
    .replace(new RegExp(String.raw`[([][^)\]]*\b(${LOADER})\b[^)\]]*[)\]]`, 'g'), ' ')
    .replace(new RegExp(String.raw`\s*(-|–|:|\bfor)\s*(${LOADER})(\s*[/&,]\s*(${LOADER}))*\s*$`), '')
  const key = t.replace(/[^a-z0-9가-힣]/g, '')
  return key.length >= 3 ? key : title.toLowerCase().replace(/[^a-z0-9가-힣]/g, '')
}
