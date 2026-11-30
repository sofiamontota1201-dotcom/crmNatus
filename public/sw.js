/* Service worker de CRM Natus: permite abrir la app sin internet.
 * - /_next/static/*  (archivos con hash, inmutables): cache-first
 * - Navegación (páginas): network-first con tope de 4 s; si falla, la última copia cacheada
 * - /api/*, Supabase y cualquier no-GET: NUNCA se interceptan (los maneja la cola offline)
 * Subir VERSION fuerza a limpiar las cachés antiguas.
 */
const VERSION = "v1"
const STATIC_CACHE = `natus-static-${VERSION}`
const PAGES_CACHE = `natus-pages-${VERSION}`
const NAV_TIMEOUT_MS = 4000

self.addEventListener("install", () => self.skipWaiting())

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(keys.filter((k) => ![STATIC_CACHE, PAGES_CACHE].includes(k)).map((k) => caches.delete(k)))
      await self.clients.claim()
    })()
  )
})

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))
}

self.addEventListener("fetch", (event) => {
  const req = event.request
  if (req.method !== "GET") return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith("/api/")) return

  // Assets inmutables
  if (url.pathname.startsWith("/_next/static/") || /\.(?:png|jpg|jpeg|webp|svg|ico|woff2?)$/.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(STATIC_CACHE)
        const hit = await cache.match(req)
        if (hit) return hit
        const res = await fetch(req)
        if (res.ok) cache.put(req, res.clone())
        return res
      })()
    )
    return
  }

  // Navegaciones (HTML)
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(PAGES_CACHE)
        const key = url.pathname // sin querystring
        try {
          const res = await Promise.race([fetch(req), timeout(NAV_TIMEOUT_MS)])
          // No cachear redirecciones (p. ej. a /login) ni errores
          if (res.ok && !res.redirected) cache.put(key, res.clone())
          return res
        } catch {
          const cached = await cache.match(key)
          if (cached) return cached
          return new Response(
            "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>" +
              "<title>Sin conexión</title><body style='font-family:sans-serif;padding:2rem;text-align:center'>" +
              "<h2>Sin conexión</h2><p>Esta pantalla aún no se ha abierto en este equipo con internet. " +
              "Conéctate una vez y abre <b>Ventas</b> y <b>Cargar mercancía</b> para dejarlas disponibles sin conexión.</p>" +
              "<button onclick='location.reload()'>Reintentar</button></body>",
            { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
          )
        }
      })()
    )
  }
})
