import type { StorageDomain } from "@opencode/plugin/effect/storage"
import { Effect, Option, Schema } from "effect"

const KEY = "list"

/**
 * A local server's last list, kept in its plugin's storage (autonomous-dev/cloud-front#1143): the
 * service starts on it, and keeps it while the server is stopped, like every other provider's list.
 */
export function keptList<S extends Schema.Codec<unknown>>(storage: StorageDomain, item: S) {
  const decode = Schema.decodeUnknownOption(Schema.Array(item))
  return {
    read: storage.get(KEY).pipe(Effect.map((value) => Option.getOrUndefined(decode(value)))),
    // The entries are decoded server JSON, so they are JSON again as they stand.
    write: (items: readonly S["Type"][]) => storage.set(KEY, items as Schema.Json),
    /** The address changed: the list was another server's. */
    forget: storage.remove(KEY),
  }
}
