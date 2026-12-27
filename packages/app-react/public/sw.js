// The browser's window used to be another one (`packages/app`), kept in the browser by a service
// worker (#1284). That worker answers with the old window until its script changes: this one takes
// its place, drops what it kept and goes away, and the open tabs load the window from the server.
self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) await caches.delete(key)
      await self.registration.unregister()
      for (const client of await self.clients.matchAll({ type: "window" })) await client.navigate(client.url)
    })(),
  )
})
