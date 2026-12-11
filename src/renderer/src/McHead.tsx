import { useEffect, useState } from 'react'

// 플레이어 머리·몸 그림. 앱이 컴퓨터에 저장해 둔 것을 바로 보여 주고, 처음 보는 이름만 받아 온다
const memo = new Map<string, string>() // 이번에 받은 그림 (화면을 옮겨 다녀도 깜빡이지 않게)
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='

// 배드락은 얼굴 그림을 구할 곳이 없어서, 이름마다 정해진 색의 이니셜로 구분한다 (같은 이름은 항상 같은 색)
const AVATAR_COLORS = ['#3fc1a5', '#5b8def', '#e0709a', '#e8a33d', '#9b7bea', '#e86a5f', '#4cb4d8', '#8bc34a']
export function avatarColor(name: string): string {
  let h = 0
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0
  return AVATAR_COLORS[h % AVATAR_COLORS.length]
}
// 자바+배드락 서버에서 배드락으로 들어온 사람은 이름 앞에 점(.)이나 별(*)이 붙는다
export const isBedrockName = (name: string): boolean => /^[.*]/.test(name)

export default function McHead({ name, kind = 'avatar', size = 40, className }: { name: string; kind?: 'avatar' | 'body'; size?: number; className?: string }) {
  const bedrock = isBedrockName(name)
  const key = `${kind}-${size}-${name}`
  const [src, setSrc] = useState<string | undefined>(() => memo.get(key))
  useEffect(() => {
    if (bedrock) return // 배드락 접속자는 자바 스킨이 없어서 이니셜을 보여 준다
    let on = true
    const have = memo.get(key)
    if (have) {
      setSrc(have)
      return
    }
    setSrc(undefined)
    window.api
      .getAvatar(name, kind, size)
      .then((u) => {
        if (!u) return
        memo.set(key, u)
        if (on) setSrc(u)
      })
      .catch(() => undefined)
    return () => {
      on = false
    }
  }, [key, name, kind, size])
  if (bedrock) {
    const px = kind === 'body' ? Math.round(size * 0.8) : size
    const color = avatarColor(name)
    return (
      <span className={`sw-badge ${className ?? ''}`} style={{ width: px, height: px, borderRadius: Math.round(px * 0.3), fontSize: Math.round(px * 0.4), color, background: `${color}24` }}>
        {[...name.slice(1)][0]?.toUpperCase()}
      </span>
    )
  }
  return <img className={className} src={src ?? BLANK} alt="" draggable={false} />
}
