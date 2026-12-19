// 서버 아이콘: 멀티플레이 목록에 보이는 그림. 서버 폴더의 server-icon.png (64×64)
// 아무 그림이나 받아서 가운데를 정사각형으로 자른 뒤 64×64로 줄여 저장한다. 서버를 다시 켜면 적용된다.
import { dialog, nativeImage, type BrowserWindow } from 'electron'
import fs from 'fs'
import path from 'path'
import { tr } from './i18n'

const FILE = 'server-icon.png'
// 마인크래프트는 64×64만 쓰지만 앱 화면(서버 카드)은 더 크게 보여서 흐려진다. 앱에서 볼 큰 그림을 따로 둔다
const HD_FILE = 'server-icon-hd.png'
const HD_SIZE = 256

// 아이콘은 파일이 바뀌지 않았으면 전에 읽은 것을 쓴다 (서버 목록을 읽을 때마다 파일을 읽고 base64로 바꾸지 않게)
const iconCache = new Map<string, { stamp: string; data: string }>()
export function getServerIcon(folderPath: string): string | null {
  let p = path.join(folderPath, FILE)
  try {
    let st = fs.statSync(p)
    // 큰 그림이 있고 64×64보다 나중에 만들어졌으면 그걸 보여 준다 (64×64를 손으로 바꿨으면 옛 큰 그림은 무시)
    try {
      const hd = path.join(folderPath, HD_FILE)
      const hst = fs.statSync(hd)
      if (hst.mtimeMs >= st.mtimeMs - 2000) { p = hd; st = hst }
    } catch { /* 큰 그림 없음 */ }
    const stamp = `${st.mtimeMs}:${st.size}`
    const hit = iconCache.get(p)
    if (hit && hit.stamp === stamp) return hit.data
    const data = `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`
    iconCache.set(p, { stamp, data })
    return data
  } catch {
    iconCache.delete(p)
    return null
  }
}

// 가운데를 정사각형으로 잘라 64×64로 줄인다
function makeIcon(source: string): Electron.NativeImage {
  return squareOf(source).resize({ width: 64, height: 64, quality: 'best' })
}
// 앱 화면용 큰 그림 (원본이 작으면 원본 크기 그대로)
function makeHdIcon(source: string): Electron.NativeImage {
  const sq = squareOf(source)
  const side = sq.getSize().width
  return side > HD_SIZE ? sq.resize({ width: HD_SIZE, height: HD_SIZE, quality: 'best' }) : sq
}
function squareOf(source: string): Electron.NativeImage {
  const img = nativeImage.createFromPath(path.resolve(String(source)))
  if (img.isEmpty()) throw new Error('그림 파일(png, jpg 등)을 넣어 주세요.')
  const { width, height } = img.getSize()
  const side = Math.min(width, height)
  return img.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
}

export function setServerIconFrom(folderPath: string, source: string): string {
  const icon = makeIcon(source)
  fs.writeFileSync(path.join(folderPath, FILE), icon.toPNG())
  const hd = makeHdIcon(source)
  fs.writeFileSync(path.join(folderPath, HD_FILE), hd.toPNG())
  return hd.toDataURL()
}

async function pickImage(win: BrowserWindow | null): Promise<string | null> {
  const opts = { title: tr('서버 아이콘으로 쓸 그림을 골라 주세요'), properties: ['openFile' as const], filters: [{ name: tr('그림'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'] }] }
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return res.canceled || !res.filePaths[0] ? null : res.filePaths[0]
}

export async function pickServerIcon(folderPath: string, win: BrowserWindow | null): Promise<string | null> {
  const file = await pickImage(win)
  return file ? setServerIconFrom(folderPath, file) : null
}

// 서버를 만들기 전(폴더가 없을 때): 고른 파일과 미리보기만 돌려주고, 만들 때 저장한다
export async function pickIconImage(win: BrowserWindow | null): Promise<{ path: string; preview: string } | null> {
  const file = await pickImage(win)
  return file ? { path: file, preview: makeHdIcon(file).toDataURL() } : null
}

export function removeServerIcon(folderPath: string): void {
  fs.rmSync(path.join(folderPath, FILE), { force: true })
  fs.rmSync(path.join(folderPath, HD_FILE), { force: true })
}
