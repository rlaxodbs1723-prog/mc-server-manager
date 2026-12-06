// MCSM_PROFILE=1 로 켜면, 화면이 부른 처리가 오래 걸린 것(50ms 넘게)을 콘솔에 찍는다. 느린 곳을 찾는 용도라 평소에는 아무것도 하지 않는다
// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { ipcMain } from 'electron'

if (process.env.MCSM_PROFILE === '1') {
  const original = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = ((channel: string, listener: (...args: any[]) => unknown) =>
    original(channel, async (...args: any[]) => {
      const t = performance.now()
      try {
        return await listener(...args)
      } finally {
        const ms = performance.now() - t
        if (ms > 50) console.log(`[ipc-slow] ${channel}: ${ms.toFixed(0)}ms`)
      }
    })) as typeof ipcMain.handle
}
