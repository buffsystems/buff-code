export * as BuffShareService from "./share-service.js"

import path from "node:path"
import { Context, Effect, Layer, Stream } from "effect"
import type { Scope } from "effect"
import { filesBase, openParcels, RefusalError } from "@buff/mobile-protocol"
import { Global } from "@opencode/util/global"
import { BuffChatPlugin } from "@opencode/schema/buff-chat-plugin"
import { BuffServerAuth } from "@opencode/schema/buff-server-auth"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import type { BuffShare } from "@opencode/schema/buff-share"
import { Bus } from "../bus.js"
import { BuffMobileService } from "./mobile-service.js"
import { ShareLinks, type CreateInput, type ShareView, type UpdateInput } from "./share/links.js"
import { phoneCommand } from "./share/phone.js"
import { fileShareStore } from "./share/store.js"
import type { PluginEntry, StoredMessage } from "./share/document.js"
import { shareScreen } from "./mobile/api-storage.js"
import { parcelIo } from "./mobile/parcel-io.js"
import { peerLog } from "./mobile/log.js"
import { phoneRefusal } from "./mobile/refusal.js"

/**
 * Публичные ссылки Buff Code (#816, эпик #769) — одна служба на машину, в управляемой службе
 * (`buff serve --service`), рядом с телефоном: ссылки объявляются на шлюзе через агента машины, а
 * содержимое отдаётся зрителю шлюза по тому же каналу. Окно, консоль и телефон правят ссылки через
 * RPC `buff.share` и команды `shares.*`. Удалённая сессия кончает свои ссылки сама.
 */

/** Как часто служба доносит до шлюза, что не дошло (объявления, отзывы), пока есть что доносить. */
const SYNC_MS = 60_000

const data = <T>(reply: unknown): T => (reply as { data: T }).data

const make = Effect.gen(function* () {
  const bus = yield* Bus.Service
  const mobile = yield* BuffMobileService.Service
  let links: ShareLinks | null = null
  const need = () => {
    if (!links)
      throw phoneRefusal("The Buff Code service is not running — public links are made through it.")
    return links
  }
  const log = yield* peerLog
  return {
    status: async (): Promise<BuffShare.Status> => ({
      gateway: mobile.gateway.host(),
      connected: mobile.gateway.connected(),
      problem: mobile.gateway.problem(),
      running: links !== null,
    }),
    list: (): Promise<ShareView[]> => need().list(),
    create: (input: CreateInput): Promise<ShareView> => need().create(input),
    update: (id: string, patch: UpdateInput): Promise<ShareView> => need().update(id, patch),
    remove: (id: string): Promise<void> => need().remove(id),
    /** Есть что показывать зрителям: связь со шлюзом нужна и без телефонов. */
    active: (): Promise<boolean> => links?.hasActive() ?? Promise.resolve(false),
    boot: (server: { url: string; password: string }) =>
      Effect.acquireRelease(
        Effect.promise(async () => {
          const call = loopback(server.url, server.password)
          // Свои посылки, не телефонные (#1296): страница, которую открыли многие, не ставит в очередь файлы телефона.
          const parcels = openParcels({
            base: filesBase(mobile.gateway.host()),
            io: parcelIo(),
            token: mobile.gateway.token,
            settled: mobile.gateway.settled,
            now: () => Date.now(),
          })
          mobile.gateway.parcels(parcels)
          const made = new ShareLinks({
            parcels,
            screen: shareScreen,
            store: fileShareStore(path.join(Global.secretDir(), "share")),
            gatewayHost: mobile.gateway.host(),
            publish: async (id, expiresAt) =>
              (await mobile.gateway.command("share_publish", { id, ...(expiresAt ? { expiresAt } : {}) })).ok,
            revoke: async (id) => (await mobile.gateway.command("share_revoke", { id })).ok,
            session: async (id) => {
              try {
                const info = data<{ title?: string; parentID?: string } | null>(await call("GET", `/api/session/${id}`))
                if (!info) return null
                // Whether a turn runs on it now (#823): the same list the window and the phone read.
                const active =
                  data<Record<string, unknown>>(await call("GET", "/api/session/active").catch(() => ({ data: {} }))) ??
                  {}
                return {
                  title: info.title ?? "",
                  active: id in active,
                  ...(info.parentID ? { parent: info.parentID } : {}),
                }
              } catch (err) {
                if (err instanceof RefusalError) return null
                throw err
              }
            },
            // #1296: straight from the database, without the bytes of the files — a chat with drawings
            // is tens of megabytes, and a live page asks for it again and again.
            messages: async (session) => (await mobile.history.whole(session)) as StoredMessage[],
            message: async (session, id) =>
              (await mobile.history.message(session, id).catch(() => null)) as StoredMessage | null,
            // Chat plugins of the session's folder (#992): what draws its blocks, as the window sees it.
            plugins: {
              list: async (session) =>
                (
                  await pluginRpc<{ plugins: PluginEntry[] }>(server, await directoryOf(call, session), "list")
                ).plugins,
              view: async (session, id) =>
                (await pluginRpc<{ html: string }>(server, await directoryOf(call, session), "view", { id })).html,
            },
            // A file the agent handed over (#892): from the session's folder, as the phone reads it —
            // the server refuses a path outside that folder.
            read: async (session, file) => {
              const info = data<{ location?: { directory?: string } } | null>(
                await call("GET", `/api/session/${session}`),
              )
              const directory = info?.location?.directory
              const clean = file.replace(/^\.?\/+/, "")
              if (!directory || clean.split("/").includes("..")) return null
              const target = new URL(`/api/fs/read/${clean.split("/").map(encodeURIComponent).join("/")}`, server.url)
              target.searchParams.set("location[directory]", directory)
              const res = await fetch(target, {
                headers: {
                  authorization: `Basic ${Buffer.from(`${BuffServerAuth.USERNAME}:${server.password}`).toString("base64")}`,
                },
              }).catch(() => null)
              return res?.ok ? new Uint8Array(await res.arrayBuffer()) : null
            },
            now: () => Date.now(),
            log,
          })
          links = made
          mobile.shares({
            serve: (op, args) => made.serve(op, args),
            phone: (op, args) => phoneCommand(made, op, args),
          })
          // Ссылки есть — связь со шлюзом нужна и без телефонов: зритель должен нас найти.
          if (await made.hasActive())
            await mobile.gateway
              .connect()
              .catch((err: unknown) => log.warn("share: gateway not connected", { err: String(err) }))
          const sync = () =>
            made
              .pending()
              .then((yes) => (yes ? made.sync() : undefined))
              .catch((err: unknown) => log.warn("share: sync failed", { err: String(err) }))
          void sync()
          return { timer: setInterval(() => void sync(), SYNC_MS) }
        }),
        ({ timer }) =>
          Effect.sync(() => {
            clearInterval(timer)
            mobile.shares(null)
            links = null
          }),
      ).pipe(
        Effect.andThen(
          Effect.forkScoped(
            bus.subscribe().pipe(
              Stream.runForEach((event) =>
                Effect.promise(async () => {
                  if (event.type !== "session.deleted" || !links) return
                  const id = (event.data as { sessionID?: unknown } | null)?.sessionID
                  if (typeof id === "string")
                    await links
                      .sourceDeleted(id)
                      .catch((err: unknown) => log.warn("share: cascade failed", { err: String(err) }))
                }),
              ),
            ),
          ),
        ),
        Effect.asVoid,
      ),
  }
})

/** Запрос к своему серверу по петле — тот же, что у службы телефона. */
type Call = (
  method: "GET",
  route: string,
  options?: { query?: Record<string, string | number | undefined> },
) => Promise<unknown>

function loopback(url: string, password: string): Call {
  const auth = `Basic ${Buffer.from(`${BuffServerAuth.USERNAME}:${password}`).toString("base64")}`
  return async (method, route, options) => {
    const target = new URL(route, url)
    for (const [k, v] of Object.entries(options?.query ?? {}))
      if (v !== undefined) target.searchParams.set(k, String(v))
    const res = await fetch(target, { method, headers: { authorization: auth } })
    const text = await res.text()
    const body = text ? (JSON.parse(text) as unknown) : null
    if (res.status >= 400 && res.status < 500) throw phoneRefusal("The request was refused ({status})", { status: res.status })
    if (!res.ok) throw new Error(`server ${res.status}`)
    return body
  }
}

/** Каталог сессии: от него зависят её плагины (личная папка проекта). */
async function directoryOf(call: Call, session: string): Promise<string> {
  const info = data<{ location?: { directory?: string } } | null>(await call("GET", `/api/session/${session}`))
  const directory = info?.location?.directory
  if (!directory) throw new Error("the session has no folder")
  return directory
}

/** Вызов RPC плагинов чатов своего сервера по петле, в каталоге сессии. */
async function pluginRpc<T>(
  server: { url: string; password: string },
  directory: string,
  method: string,
  input?: unknown,
): Promise<T> {
  const target = new URL(`/api/rpc/${BuffChatPlugin.Rpc.id}/${method}`, server.url)
  target.searchParams.set("location[directory]", directory)
  const res = await fetch(target, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${BuffServerAuth.USERNAME}:${server.password}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(input === undefined ? {} : { input }),
  })
  if (!res.ok) throw new Error(`plugins ${method}: ${res.status}`)
  return ((await res.json()) as { output: T }).output
}

type Made = Effect.Success<typeof make>
export type Interface = Omit<Made, "boot"> & {
  /** Поднять службу ссылок — только в управляемой службе (одна на машину). */
  readonly start: (server: { url: string; password: string }) => Effect.Effect<void, never, Scope.Scope>
}

export class Service extends Context.Service<Service, Interface>()("@buff/ShareService") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { boot, ...service } = yield* make
    return Service.of({ ...service, start: boot })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Bus.node, BuffMobileService.node] })
