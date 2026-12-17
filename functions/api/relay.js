// Cloudflare Pages 쪽 자체 중계 (내용은 relay/relay.mjs)
import { handleRelay } from '../../relay/relay.mjs'

export const onRequest = ({ request, env }) => handleRelay(request, env)
