/// <reference types="vite/client" />
import type { Api } from '../../shared-types'

declare global {
  interface Window {
    api: Api
  }
  // 앱 버전 (electron.vite.config의 define, package.json에서)
  const __APP_VERSION__: string
}
