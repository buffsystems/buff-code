/** The names Workbox gave to what the former browser window kept. */
const OLD_WINDOW = /^workbox-/

/**
 * Buff (#1290): the former browser window kept its files in the browser's cache. Its own worker's
 * replacement (`public/sw.js`) drops them — but a window closed before that worker finished
 * installing left files and no worker to drop them. A page over plain http has no cache at all.
 */
export async function dropOldWindow(caches: Pick<CacheStorage, "keys" | "delete"> | undefined): Promise<void> {
  if (!caches) return
  const names = await caches.keys()
  await Promise.all(names.filter((name) => OLD_WINDOW.test(name)).map((name) => caches.delete(name)))
}
