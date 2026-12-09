// Cloudflare Pages: 폰에서 보는 통계 화면 (cubepanel.kr/stats). 데이터는 비밀번호가 있어야 받는다 (functions/api/stats.js)
import { PAGE } from '../relay/stats-page.mjs'

export const onRequest = () =>
  new Response(PAGE.replace('<script>', '<script>window.DATA_URL = "/api/stats"\n'), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' }
  })
