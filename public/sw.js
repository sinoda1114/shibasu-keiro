const CACHE_NAME = 'shibasu-keiro-v3'
const STATIC_ASSETS = [
  '/',
  '/favorites',
  '/timetable',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  )
  self.clients.claim()
})

self.addEventListener('fetch', (event) => {
  // API・Next.js JSチャンクはネットワーク優先（デプロイ後に即反映させるため）
  if (
    event.request.url.includes('/api/') ||
    event.request.url.includes('/_next/static/')
  ) {
    event.respondWith(
      fetch(event.request).catch(() => {
        if (event.request.url.includes('/api/')) {
          return new Response(JSON.stringify({ success: false, error: 'オフラインです' }), {
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return caches.match(event.request).then((cached) => cached ?? Response.error())
      })
    )
    return
  }
  // HTML もネットワーク優先にし、取れたら控えを更新する。キャッシュ優先にすると、
  // デプロイ後も古い HTML が消えたチャンクを参照し続けて画面が崩れる
  if (event.request.method !== 'GET') return
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok && event.request.mode === 'navigate') {
          const copy = response.clone()
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)))
        }
        return response
      })
      .catch(() => caches.match(event.request).then((cached) => cached ?? Response.error()))
  )
})
