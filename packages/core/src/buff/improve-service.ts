export * as BuffImproveService from "./improve-service.js"

import { stat } from "node:fs/promises"
import path from "node:path"
import { gzipSync } from "node:zlib"
import { Context, Effect, Layer, Stream } from "effect"
import type { Scope } from "effect"
import { filesBase, RefusalError } from "@buff/mobile-protocol"
import { BuffSendFile } from "@opencode/schema/buff-send-file"
import { BuffAutomation } from "@opencode/schema/buff-automation"
import type { BuffImprove } from "@opencode/schema/buff-improve"
import type { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { Global } from "@opencode/util/global"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { App } from "../app.js"
import { Bus } from "../bus.js"
import { BuffImproveAccount } from "./improve/account.js"
import type { Handed, Transfer } from "./improve/document.js"
import { CLOSED, Improve, type LocalChat } from "./improve/improve.js"
import { phoneCommand } from "./improve/phone.js"
import { fileStore } from "./improve/store.js"
import { BuffMobileService, loopback } from "./mobile-service.js"
import type { Call } from "./mobile/api.js"
import { data, isChatFolder, projectName, type ProjectRow } from "./mobile/api-kit.js"
import { importedOf, machineOf } from "./mobile/api-machine.js"
import { peerLog } from "./mobile/log.js"
import { phoneRefusal } from "./mobile/refusal.js"
import { BuffShareService } from "./share-service.js"

/**
 * «Помочь улучшить модель» (#1237) — одна служба на машину, в управляемой службе
 * (`buff serve --service`), рядом с телефоном: чаты берутся у своего сервера по петле, команды
 * серверу идут через агента машины, содержимое — по HTTP в файловый шлюз. Аккаунт не нужен:
 * машина представляется своим ключом.
 */

/** Новость телефонам: что с передачей чатов теперь — самой записью. */
export const IMPROVE_STREAM = "bc.improve"
/** Как часто смотреть, чей срок повтора подошёл. */
const TICK_MS = 60_000
/** Чатов за один запрос к своему серверу. */
const PAGE = 200
/** Сколько ждать связи со шлюзом, прежде чем счесть, что её нет. */
const CONNECT_MS = 20_000
/** Команду, на которую не ответили, повторяем: каждая из них безопасна для повтора. */
const TRIES = 3
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

interface Row {
  id: string
  title?: string
  parentID?: string
  projectID: string
  metadata?: Record<string, unknown>
  location?: { directory?: string }
  time: { created: number; updated: number }
}

async function pages(call: Call, query: Record<string, string>): Promise<Row[]> {
  const out: Row[] = []
  let cursor: string | undefined
  do {
    const page = (await call("GET", "/api/session", {
      query: { ...(cursor ? { cursor } : { ...query, order: "desc" }), limit: PAGE },
    })) as { data?: Row[]; cursor?: { next?: string } }
    out.push(...(page.data ?? []))
    cursor = page.data?.length ? page.cursor?.next : undefined
  } while (cursor)
  return out
}

/** Чаты и переписка машины — через её собственный сервер. */
function machineChats(call: Call, homeDirectory: string) {
  const machine = machineOf(process.env, homeDirectory)
  const where = { query: { "location[directory]": homeDirectory } }
  const exported = async (id: string): Promise<Transfer | null> =>
    call("GET", `/api/experimental/session/${id}/export`).then(
      (reply) => data<Transfer>(reply),
      (err: unknown) => {
        if (err instanceof RefusalError) return null
        throw err
      },
    )
  const helpers = async (id: string): Promise<Transfer[]> => {
    const out: Transfer[] = []
    for (const child of await pages(call, { parentID: id })) {
      const got = await exported(child.id)
      if (got) out.push(got, ...(await helpers(child.id)))
    }
    return out
  }
  return {
    busy: () =>
      call("GET", "/api/session/active").then((reply) => Object.keys(data<Record<string, unknown>>(reply)).length > 0),
    async list(): Promise<LocalChat[]> {
      const [rows, projects, marks, home] = await Promise.all([
        pages(call, { parentID: "null" }),
        // /api/project отвечает массивом, без обёртки data.
        call("GET", "/api/project") as Promise<ProjectRow[]>,
        call("POST", "/api/rpc/buff.session-marks/get", { ...where, body: {} }).then(
          (reply) => (reply as { output?: BuffSessionMarks.State }).output,
        ),
        call("GET", "/api/location", where).then((reply) => (reply as { project: { id: string } }).project.id),
      ])
      // Побочный диалог (#470) — вкладка своего чата, а не чат: в списках человека его нет.
      const sides = new Set(marks?.sides ?? [])
      const names = new Map(
        projects
          .filter((p) => p.id !== home && !isChatFolder(machine, p.canonical))
          .map((p) => [p.id, projectName(p)] as const),
      )
      return rows
        .filter((row) => !sides.has(row.id))
        .map((row) => ({
          id: row.id,
          title: row.title ?? "",
          project: names.get(row.projectID) ?? null,
          created: row.time.created,
          updated: row.time.updated,
          counted: !BuffAutomation.runMark(row.metadata) && !importedOf(row.metadata).imported,
        }))
    },
    async transfer(id: string) {
      const chat = await exported(id)
      return chat && { chat, helpers: await helpers(id) }
    },
    /** Отданный агентом файл — каким он был: изменённый с тех пор уже не то, что видел человек. */
    async read(handed: Handed, chat: Transfer): Promise<Uint8Array | undefined> {
      const directory = (chat.info.location as { directory?: string } | undefined)?.directory ?? homeDirectory
      const file = path.isAbsolute(handed.file) ? handed.file : path.join(directory, handed.file)
      const found = await stat(file).catch(() => undefined)
      const said = Number((chat.info.time as { updated?: number } | undefined)?.updated ?? 0)
      if (!found?.isFile() || (said && found.mtimeMs > said)) return undefined
      // Файл уходит в пакет байтами, а агент отдаёт человеку файлы любого размера (#1311).
      if (found.size > BuffSendFile.MAX_BYTES) return undefined
      return Bun.file(file)
        .bytes()
        .catch(() => undefined)
    },
  }
}

const make = Effect.gen(function* () {
  const bus = yield* Bus.Service
  const mobile = yield* BuffMobileService.Service
  const shares = yield* BuffShareService.Service
  const app = yield* App.Metadata
  const log = yield* peerLog
  let improve: Improve | null = null
  const listeners = new Set<() => void>()
  const need = () => {
    if (!improve) throw phoneRefusal("The Buff Code service is not running — chats are handed over through it.")
    return improve
  }

  /** Связь со шлюзом: поднять и дождаться. */
  const connected = async () => {
    await mobile.gateway.connect()
    for (const until = Date.now() + CONNECT_MS; !mobile.gateway.connected(); await sleep(250))
      if (Date.now() > until) throw new Error(mobile.gateway.problem() ?? "the gateway does not answer")
  }
  const ask = async (body: Record<string, unknown>) => {
    let said = ""
    for (let attempt = 0; attempt < TRIES; attempt++) {
      await connected()
      const reply = await mobile.gateway.command("improve", body)
      if (reply.ok) return reply as Record<string, unknown>
      said = String(reply.error ?? "")
      // Ответа не было или связь оборвалась — повторить; отказ сервера повтор не изменит.
      if (!/did not answer|not connected/.test(said)) break
    }
    throw new Error(said || "the server refused")
  }

  const started = (server: { url: string; password: string }) => {
    const call = loopback(server.url, server.password)
    const home = Global.Path.home
    const chats = machineChats(call, home)
    const machine = machineOf(process.env, home)
    /** Вход виден плагинам каталогов: ни одного не открыто — открыть домашний. */
    const account = async () => {
      if (machine.cloud) return null
      if (!BuffImproveAccount.known()) await call("GET", "/api/integration", { query: { "location[directory]": home } })
      return BuffImproveAccount.read()
    }
    const made = new Improve({
      store: fileStore(path.join(Global.secretDir(), "improve")),
      busy: chats.busy,
      chats: chats.list,
      transfer: chats.transfer,
      read: chats.read,
      ask: (body, who) => ask(who ? { ...body, token: who.token } : body),
      account,
      files: {
        base: filesBase(mobile.gateway.host()),
        token: mobile.gateway.token,
        fetch: (...args: Parameters<typeof fetch>) => fetch(...args),
        sleep,
      } as Improve["p"]["files"],
      machine: mobile.gateway.id,
      changed: () => {
        listeners.forEach((listener) => listener())
        void made
          .status()
          .then((status) => mobile.tell(IMPROVE_STREAM, status))
          .catch((err: unknown) => log.warn("improve: phones not told", { err: String(err) }))
      },
      idle: async () => {
        // Публичным ссылкам связь нужна и без телефонов — тогда она остаётся.
        if (!(await shares.active())) await mobile.gateway.release()
      },
      version: app.version,
      now: () => Date.now(),
      gzip: (text) => gzipSync(text),
      warn: log.warn,
    })
    return made
  }

  return {
    status: (): Promise<BuffImprove.Status> =>
      improve ? improve.status() : Promise.resolve(CLOSED),
    chats: () => need().chats(),
    answer: (answer: BuffImprove.Answer) => need().answer(answer),
    send: (chats: readonly string[]) => need().send(chats),
    sent: () => need().sent(),
    remove: (id: string, of: string) => need().remove(id, of),
    removeAll: () => need().removeAll(),
    /** Состояние сменилось: экраны перечитают его. Возвращает снятие. */
    watch: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    boot: (server: { url: string; password: string }) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const made = started(server)
          improve = made
          mobile.improve((op, args) => phoneCommand(made, op, args))
          const tick = () =>
            void made.work().catch((err: unknown) => log.warn("improve: the queue stopped", { err: String(err) }))
          tick()
          return setInterval(tick, TICK_MS)
        }),
        (timer) =>
          Effect.sync(() => {
            clearInterval(timer)
            mobile.improve(null)
            improve = null
          }),
      ).pipe(
        Effect.andThen(
          Effect.forkScoped(
            bus.subscribe().pipe(
              Stream.runForEach((event) =>
                Effect.promise(async () => {
                  if (event.type !== "session.deleted" || !improve) return
                  const id = (event.data as { sessionID?: unknown } | null)?.sessionID
                  if (typeof id === "string")
                    await improve
                      .deleted(id)
                      .catch((err: unknown) => log.warn("improve: a deleted chat stays queued", { err: String(err) }))
                }),
              ),
            ),
          ),
        ),
        Effect.asVoid,
      ),
  }
})

type Made = Effect.Success<typeof make>
export type Interface = Omit<Made, "boot"> & {
  /** Поднять службу — только в управляемой службе (одна на машину). */
  readonly start: (server: { url: string; password: string }) => Effect.Effect<void, never, Scope.Scope>
}

export class Service extends Context.Service<Service, Interface>()("@buff/ImproveService") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { boot, ...service } = yield* make
    return Service.of({ ...service, start: boot })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [App.node, Bus.node, BuffMobileService.node, BuffShareService.node] })
