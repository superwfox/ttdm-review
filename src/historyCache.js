const pages = new Map()
const pending = new Map()
let size = 0
let generation = 0

export function clearHistory() {
  generation++
  pages.clear()
  pending.clear()
  size = 0
}

export function historyPage(name, cursor, fresh = false) {
  if (fresh) clearHistory()
  const version = generation
  const key = new URLSearchParams({name})
  if (cursor) key.set('cursor',cursor)
  const id = key.toString()
  const hit = pages.get(id)
  if (hit && hit.until > Date.now()) {
    pages.delete(id)
    pages.set(id,hit)
    return Promise.resolve(JSON.parse(hit.text))
  }
  if (pending.has(id)) return pending.get(id)
  if (fresh) key.set('refresh','1')
  const request = fetch('/api/query?'+key,{cache:'no-store'}).then(async res => {
    const text = await res.text()
    const data = JSON.parse(text)
    if (data.ok && version === generation) {
      for (const [k,item] of pages) {
        if (k === id || (!cursor && item.name === name) || item.until <= Date.now()) {
          pages.delete(k)
          size -= item.text.length
        }
      }
      pages.set(id,{name,text,until:Number(res.headers.get('x-expires'))})
      size += text.length
      while (pages.size > 32 || size > 4000000) {
        const first = pages.keys().next().value
        size -= pages.get(first).text.length
        pages.delete(first)
      }
    }
    return data
  }).finally(() => { if (pending.get(id) === request) pending.delete(id) })
  pending.set(id,request)
  return request
}
