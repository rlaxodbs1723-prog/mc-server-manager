// Cloudflare Pages 쪽 통계 데이터 (내용은 relay/stats.mjs)
import { handleStatsData } from '../../relay/stats.mjs'

export const onRequest = ({ request, env }) => (request.method === 'GET' ? handleStatsData(request, env) : new Response('method not allowed', { status: 405 }))
