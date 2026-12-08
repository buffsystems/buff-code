// Buff (#1080): files of a person past the message channel. On a cloud machine the person's volume
// is mounted by the installation's worker, so a file's bytes never go through this process or the
// relay: the client puts a file into the installation's file gateway over HTTP, and the machine asks
// the worker — through its broker (BUFF_FILES_DOOR) — to lay that file into the volume, or to hand a
// file of the volume to the gateway. The right to a gateway file is the person's own files token:
// the client sends it with the command (`files_token`), the machine passes it on and keeps nothing.
import { phoneRefusal } from "./refusal.js"

export interface FilesDoor {
  /** Where attachments of messages land on the machine: the worker lays them there, the engine reads and removes. */
  uploads: string
  /**
   * The gateway file `id` laid at `path` of the machine; answers its size. `max` — the machine's
   * upload limit the operator set: a larger file is refused before a byte is written.
   */
  take(token: string, id: string, path: string, max: number): Promise<number>
  /** The machine's file at `path` handed to the gateway under a new id. */
  give(token: string, path: string, meta?: { name?: string; type?: string }): Promise<{ id: string; size: number }>
  /** Bytes of the machine's own (a large reply) handed to the gateway under a new id. */
  put(token: string, bytes: Uint8Array, name: string, type: string): Promise<{ id: string; size: number }>
}

/** A gateway file's name: what the client made up, checked before it goes into a path. */
export const FILE_ID = /^[A-Za-z0-9_-]{22,64}$/

const refusal = (status: number) => {
  if (status === 401 || status === 403) return phoneRefusal("The file access has expired — try again")
  if (status === 404) return phoneRefusal("No such file")
  if (status === 507) return phoneRefusal("There is no room left for the file")
  return phoneRefusal("The file could not be transferred — try again")
}

/** The door by the machine's environment; none — files go the old way, in parts over the channel. */
export function filesDoorOf(
  env: Record<string, string | undefined>,
  send: typeof fetch = fetch,
): FilesDoor | undefined {
  const base = env.BUFF_FILES_DOOR?.replace(/\/+$/, "")
  const uploads = env.BUFF_FILES_UPLOADS
  if (!base || !uploads) return undefined
  const answer = async <T>(res: Response, max?: number): Promise<T> => {
    const doc = (await res.json().catch(() => null)) as (T & { error?: unknown }) | null
    if (res.status === 413 && max !== undefined)
      throw phoneRefusal("The file is larger than {n} MB", { n: Math.floor(max / 1024 / 1024) })
    if (!res.ok || !doc) throw refusal(res.status)
    return doc
  }
  const ask = async <T>(verb: string, token: string, input: object, max?: number) =>
    answer<T>(
      await send(`${base}/${verb}`, {
        method: "POST",
        headers: { "x-files-token": token, "content-type": "application/json" },
        body: JSON.stringify(input),
      }).catch(() => {
        throw refusal(0)
      }),
      max,
    )
  return {
    uploads,
    take: async (token, id, path, max) => (await ask<{ size: number }>("take", token, { id, path, max_bytes: max }, max)).size,
    give: (token, path, meta) => ask("give", token, { path, ...meta }),
    put: async (token, bytes, name, type) =>
      answer(
        await send(`${base}/put?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`, {
          method: "POST",
          headers: { "x-files-token": token },
          body: new Blob([new Uint8Array(bytes)]),
        }).catch(() => {
          throw refusal(0)
        }),
      ),
  }
}

/** The files token a command carries; none — a refusal: the gateway path was asked without the right to it. */
export function tokenOf(args: Record<string, unknown>): string {
  if (typeof args.files_token !== "string" || !args.files_token) throw phoneRefusal("The file access has expired — try again")
  return args.files_token
}
