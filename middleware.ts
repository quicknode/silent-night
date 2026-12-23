import { rewrite, ipAddress } from '@vercel/edge'

/**
 * Vercel hosts the web only. The page asks its own site for /api/session, and that one request is proxied
 * to the relay box, whose address is the SILENTNIGHT_API_ORIGIN environment variable in the Vercel project
 * (for example https://relay.example.com). The relay answers /api only to this proxy: the request carries
 * SILENTNIGHT_PROXY_SECRET in x-silentnight-proxy, and the visitor's address in x-silentnight-client-ip so
 * the relay's limits apply per visitor rather than to Vercel as a whole. Whatever a visitor sent in those
 * two headers is dropped first.
 *
 * The answer is a ticket. The page opens its WebSocket to the relay with it. A ticket lasts a minute and
 * works once, and the relay hands them out only here, so nobody reaches the rooms without coming through
 * this site. The secret never enters the page or this repository.
 *
 * SILENTNIGHT_API_ORIGIN must begin with https://. With anything else this answers 503, as it does when a
 * variable is missing, and sends nothing on.
 *
 * Only /api/session is matched. The relay's /api/health is for the box itself and stays off the site.
 */
export const config = { matcher: '/api/session' }

export default function middleware(request: Request) {
  const origin = process.env.SILENTNIGHT_API_ORIGIN
  const secret = process.env.SILENTNIGHT_PROXY_SECRET
  // the secret travels in a header: never send it to an address that is not https
  if (!origin || !secret || !/^https:\/\//i.test(origin)) return new Response(JSON.stringify({ error: 'relay proxy is not configured' }), { status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
  const url = new URL(request.url)
  const headers = new Headers(request.headers)
  headers.delete('x-silentnight-proxy'); headers.delete('x-silentnight-client-ip')
  headers.set('x-silentnight-proxy', secret)
  const ip = ipAddress(request) ?? request.headers.get('x-real-ip')
  if (ip) headers.set('x-silentnight-client-ip', ip)
  return rewrite(new URL(url.pathname + url.search, origin), { request: { headers } })
}
