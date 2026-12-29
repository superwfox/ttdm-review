// Only use for public GETs. Never cache the IP-based nickname endpoint.
export function publicGet(handler, ttl, params) {
  return async context => {
    const url = new URL(context.request.url)
    const cache = globalThis.caches?.default
    const bypass = url.searchParams.has('refresh')
    const key = new URL(url.pathname,url.origin)
    for (const p of params) if (url.searchParams.has(p)) key.searchParams.set(p,url.searchParams.get(p))
    if (cache && !bypass) {
      try {
        const hit = await cache.match(key.href)
        if (hit && Number(hit.headers.get('x-expires')) > Date.now()) {
          const response = new Response(hit.body,hit)
          response.headers.set('Cache-Control','private, no-store')
          return response
        }
      } catch {}
    }
    const res = await handler(context)
    if (!res.ok) return res
    const seconds = ttl(key.searchParams)
    res.headers.set('X-Expires',String(Date.now()+seconds*1000))
    res.headers.set('Cache-Control',`public, max-age=0, s-maxage=${seconds}`)
    if (cache && context.waitUntil) {
      const copy = res.clone()
      copy.headers.set('Cache-Control',`public, max-age=${seconds}`)
      context.waitUntil(cache.put(key.href,copy).catch(()=>{}))
    }
    return res
  }
}
