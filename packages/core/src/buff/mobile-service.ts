export * as BuffMobileService from "./mobile-service.js"

import os from "node:os"
import path from "node:path"
import { Context, Effect, Layer, Stream } from "effect"
import type { Scope } from "effect"
import { filesBase, openParcels, RefusalError, type DeviceRecord, type PairingView, type Parcels, type RelayConn, type Reply } from "@buff/mobile-protocol"
import { connect as natsConnect } from "nats.ws"
import { Global } from "@opencode/util/global"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { MobileAgent, type AgentStatus, type Phone } from "./mobile/agent.js"
import { HARNESS_STREAM, harnessRecord } from "./mobile/harness-push.js"
import { BuffClaudeMirror } from "./claude-mirror-service.js"
import { BuffHarnessImportService } from "./harness-import-service.js"
import { ancestry } from "./mobile/ancestors.js"
import { historyOf } from "./mobile/history.js"
import { peerLog } from "./mobile/log.js"
import { inLanguage, phoneRefusal } from "./mobile/refusal.js"
import { mobileApi, type Call, type MobileApi, type SessionState, type Terminals } from "./mobile/api.js"
import { machineOf } from "./mobile/api-machine.js"
import { filesDoorOf } from "./mobile/files-door.js"
import { parcelIo } from "./mobile/parcel-io.js"
import { liveText } from "./mobile/live-text.js"
import { CHATS_STREAM } from "./mobile/chat-row.js"
import { chatsPusher } from "./mobile/chats-push.js"
import { goalNoticeOf, machineNotice, noticeKindOf, noticeTarget, type NoticeKind } from "./mobile/notify.js"
import { fileMutes } from "./mobile/mutes.js"
import { fileStore } from "./mobile/store.js"
import { watchNetwork } from "./mobile/network.js"
import { answering, watching } from "./mobile/watching.js"
import { prefsFile, readPrefs } from "./model-prefs.js"
import { BuffLocale } from "./locale.js"
import { BuffServerAuth } from "@opencode/schema/buff-server-auth"
import { Project } from "@opencode/schema/project"

/**
 * Телефон для Buff Code (#639) — одна служба на машину: машина становится пиром ретранслятора
 * buff.systems и обслуживает сопряжённые телефоны по E2E-каналу. Работает только в управляемой
 * службе (`buff serve --service`); окно и консоль (#640) говорят с ней через RPC `buff.mobile`.
 */

/** Шлюз: buff.systems; стенд — через BUFF_MOBILE_GATEWAY. */
export const gatewayHost = () => process.env.BUFF_MOBILE_GATEWAY?.trim() || "buff.systems"

/** Вход на свой сервер по петле: он того же выпуска и знает имя Buff. */
const basic = (password: string) =>
  `Basic ${Buffer.from(`${BuffServerAuth.USERNAME}:${password}`).toString("base64")}`

/** Запрос к своему серверу по петле — тот же API, что у окна и консоли. */
export function loopback(url: string, password: string): Call {
  const auth = basic(password)
  return async (method, route, options) => {
    const target = new URL(route, url)
    for (const [k, v] of Object.entries(options?.query ?? {})) if (v !== undefined) target.searchParams.set(k, String(v))
    const res = await fetch(target, {
      method,
      headers: { authorization: auth, ...(options?.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    })
    const text = await res.text()
    const body = text ? (JSON.parse(text) as unknown) : null
    if (res.status >= 400 && res.status < 500) {
      const message = (body as { message?: string; error?: string } | null)?.message ?? (body as { error?: string } | null)?.error
      // Слова сервера — как есть (перевод найдёт их, если они в каталоге); без слов — свой отказ (#929).
      throw message ? phoneRefusal(message) : phoneRefusal("The request was refused ({status})", { status: res.status })
    }
    if (!res.ok) throw new Error(`server ${res.status}`)
    return body
  }
}

/**
 * Терминал каталога на телефоне (#653): тот же pty, что у окна (`/api/pty`); служба держит его
 * WebSocket сама и шлёт вывод телефону пушем пачками раз в 100 мс; ввод и размер — командами.
 */
function terminals(server: { url: string; password: string }, call: Call, push: (device: string, record: unknown) => void): Terminals {
  type Open = { ws: WebSocket; pty: string; directory: string; buffer: string; timer?: ReturnType<typeof setTimeout> }
  const open = new Map<string, Open>()
  const key = (device: string, session: string) => `${device}|${session}`
  const flush = (device: string, session: string, t: Open) => {
    t.timer = undefined
    if (!t.buffer) return
    const data = t.buffer
    t.buffer = ""
    push(device, { session, pty: t.pty, data })
  }
  return {
    async open(device, session, directory) {
      const k = key(device, session)
      const was = open.get(k)
      if (was && was.ws.readyState <= 1) return { pty: was.pty }
      const where = { "location[directory]": directory }
      const list = ((await call("GET", "/api/pty", { query: where })) as { data?: { id: string; status: string }[] }).data ?? []
      const pty =
        list.find((p) => p.status === "running")?.id ??
        ((await call("POST", "/api/pty", { query: where, body: { title: BuffLocale.t("Phone") } })) as { data: { id: string } }).data.id
      const auth = basic(server.password)
      const ticket = await fetch(new URL(`/api/pty/${pty}/connect-token?location%5Bdirectory%5D=${encodeURIComponent(directory)}`, server.url), {
        method: "POST",
        headers: { authorization: auth, "x-opencode-ticket": "1" },
      }).then((r) => r.json() as Promise<{ data: { ticket: string } }>)
      const target = new URL(`/api/pty/${pty}/connect`, server.url.replace(/^http/, "ws"))
      target.searchParams.set("location[directory]", directory)
      target.searchParams.set("cursor", "-1")
      target.searchParams.set("ticket", ticket.data.ticket)
      const ws = new WebSocket(target, { headers: { origin: server.url } } as unknown as string[])
      ws.binaryType = "arraybuffer"
      const t: Open = { ws, pty, directory, buffer: "" }
      ws.onmessage = (m) => {
        if (typeof m.data !== "string") return // служебный кадр с курсором
        t.buffer += m.data
        t.timer ??= setTimeout(() => flush(device, session, t), 100)
      }
      ws.onclose = () => {
        flush(device, session, t)
        if (open.get(k) === t) open.delete(k)
      }
      open.set(k, t)
      return { pty }
    },
    async input(device, session, text) {
      const t = open.get(key(device, session))
      if (!t || t.ws.readyState !== 1) throw phoneRefusal("The terminal is not open")
      t.ws.send(text)
    },
    async resize(device, session, rows, cols) {
      const t = open.get(key(device, session))
      if (!t || !(rows > 0 && cols > 0)) return
      await call("PUT", `/api/pty/${t.pty}`, { query: { "location[directory]": t.directory }, body: { size: { rows, cols } } })
    },
    close(device, session) {
      open.get(key(device, session))?.ws.close()
      open.delete(key(device, session))
    },
  }
}

const connect = (host: string) => async (token: string): Promise<RelayConn> =>
  (await natsConnect({
    servers: `wss://${host}/nats`,
    token,
    name: "buff-code-machine",
    reconnect: false,
    // Связь, умершую молча, видно за полминуты (#1296): было — за минуту с лишним.
    pingInterval: 10_000,
    maxPingOut: 2,
  })) as unknown as RelayConn

/** Сопряжённые телефоны и что на них выключено. */
const phonesDir = () => path.join(Global.secretDir(), "mobile")

/** Кто отдаёт ждавшее сообщение (#1092): служба облачных машин, не сопряжённое устройство. */
const DELIVERED: Omit<DeviceRecord, "display"> = {
  peer: "cloud",
  device: "cloud",
  dh: "",
  pairId: "",
  created: 0,
  login: "",
  org: null,
}

// События сессии частые (дельты текста, шаги инструментов): телефону — снимок не чаще раза в 300 мс.
const SETTLE_MS = 300

/** The goal of a session changed (#711): its bus event, as the RPC names it. */
const GOAL_CHANGED = "rpc.buff.goal.changed"

/** Публичные ссылки (#816) в службе телефона: ответы зрителю шлюза и команды телефона `shares.*`. */
export interface ShareBridge {
  serve(op: string, args: unknown): Promise<Reply>
  phone(op: string, args: unknown): Promise<Reply>
}

/** Чаты для улучшения модели (#1237) в службе телефона: команды телефона и веба `improve.*`. */
export type ImproveBridge = (op: string, args: unknown) => Promise<Reply>

/** Чат — в архив, той же отметкой, что ставит человек: о ней узнают и окно, и консоль, и телефоны. */
const archiveChat = async (call: Call, sessionID: string): Promise<void> => {
  await call("POST", "/api/rpc/buff.session-marks/change", {
    query: { "location[directory]": Global.Path.home },
    body: { input: { type: "archive", sessionID, on: true } },
  })
}

const noShares = (): ShareBridge => ({
  serve: async () => {
    throw phoneRefusal("Public links are not served by this machine")
  },
  phone: async () => {
    throw phoneRefusal("Public links are not served by this machine")
  },
})

const make = Effect.gen(function* () {
  const bus = yield* Bus.Service
  const harness = yield* BuffHarnessImportService.Service
  const claudeChats = yield* BuffClaudeMirror.Service
  const log = yield* peerLog
  const { db } = yield* Database.Service
  const history = historyOf(db)
  /** Кто пользуется той же сетью, что и связь со шлюзом: её молчаливая смерть касается и их (#1296). */
  const parcelled = new Set<Parcels>()
  let agent: MobileAgent | null = null
  let shares: ShareBridge | null = null
  let improve: ImproveBridge | null = null
  let api: MobileApi | null = null
  // Изменение сессии уходит смотрящим её телефонам данными — без «перечитай».
  const watches = watching<SessionState>({
    state: (session) => (api ? api.state(session) : Promise.reject(new Error("the service is not up"))),
    push: (device, record) => agent?.push(device, { kind: "event", stream: "bc.session", record }),
    behind: (device) => agent?.behind(device) ?? null,
    reached: (device) => agent?.reached(device) ?? false,
    onError: (session, err) => log.warn("mobile: session state not sent", { session, err: String(err) }),
    settleMs: SETTLE_MS,
  })
  let loop: Call | null = null
  // Уведомления телефонам (#636): по сессии и виду — не чаще раза в минуту; смотрящему — нет.
  // Когда (#1005): нужен человек или работа кончилась — не конец помощника и не итерация цели.
  const told = new Map<string, number>()
  const mutes = fileMutes(phonesDir(), () => Math.floor(Date.now() / 1000))
  // Цель каждой сессии, как о ней сказала шина: её ход — итерация, пока цель в работе.
  const goals = new Map<string, string>()
  // A goal reached or stopped is told once, as it stops working (#1005).
  const goalChanged = (data: unknown) => {
    const { session, goal } = (data ?? {}) as { session?: unknown; goal?: { status?: unknown } }
    if (typeof session !== "string") return
    const before = goals.get(session)
    const after = typeof goal?.status === "string" ? goal.status : undefined
    if (after === undefined) goals.delete(session)
    else goals.set(session, after)
    const kind = goalNoticeOf(before, after)
    if (kind) notice(kind, session)
  }
  const notice = (kind: NoticeKind, session: string) => {
    const a = agent
    const call = loop
    const now = Math.floor(Date.now() / 1000)
    const key = `${session}|${kind}`
    if (!a?.id || !call || now - (told.get(key) ?? -Infinity) < 60) return
    told.set(key, now)
    for (const [k, at] of told) if (now - at >= 60) told.delete(k)
    const text = (v: unknown) => (typeof v === "string" ? v : "")
    const read = (id: string) =>
      call("GET", `/api/session/${id}`).then(
        (got) => (got as { data?: { title?: unknown; projectID?: unknown; parentID?: unknown } } | null)?.data,
      )
    void read(session)
      .then(async (data) => {
        const parentID = text(data?.parentID)
        const root = parentID ? ((await parents(parentID)).at(-1) ?? parentID) : undefined
        const target = noticeTarget(kind, { id: session, ...(root ? { root } : {}) }, goals.get(session))
        if (target === null) return
        const shown = target === session ? data : await read(target)
        const message = machineNotice(kind, { id: target, title: text(shown?.title), project: text(shown?.projectID) }, { id: a.id!, name: os.hostname() }, now)
        // #1243: телефону, где чат, его проект или эта машина выключены, не шлётся ничего.
        const silent = await mutes.silent({ chat: target, project: text(shown?.projectID) })
        const looking = await answering(watches.of(target), (device) => a.heard(device), now)
        return a.notify(message, (device) => silent.has(device) || looking.includes(device))
      })
      .catch((err: unknown) => log.warn("mobile: notice not sent", { session, kind, err: String(err) }))
  }
  // Что модель пишет прямо сейчас (#969): в снимок сессии подставляется написанное к этому моменту.
  const live = liveText()
  // Помощник — своя сессия, а его вопрос виден в чате, что его запустил (#969): изменение
  // помощника уходит и смотрящим этот чат — вверх по цепочке.
  const parents = ancestry((session) =>
    loop
      ? loop("GET", `/api/session/${session}`).then((got) => {
          const id = (got as { data?: { parentID?: unknown } } | null)?.data?.parentID
          return typeof id === "string" ? id : undefined
        })
      : Promise.resolve(undefined),
  )
  const changed = (session: string) => {
    watches.changed(session)
    if (!watches.any()) return
    void parents(session).then((up) => up.forEach(watches.changed))
  }
  const sessionOf = (data: unknown): string | undefined => {
    const id = (data as { sessionID?: unknown } | null)?.sessionID
    return typeof id === "string" ? id : undefined
  }
  // Списки чатов на телефонах (#1144): строка изменившегося чата — всем сопряжённым, данными.
  const phoneOnline = async () => !!agent && (await agent.phones()).some((phone) => phone.online)
  const chats = chatsPusher({
    build: async (session, withProject) => ((await phoneOnline()) && api ? api.chat(session, withProject) : null),
    project: async (id) => ((await phoneOnline()) && api ? api.project(id) : null),
    send: (push) =>
      void agent?.broadcast(CHATS_STREAM, push).catch((err: unknown) => log.warn("mobile: chat row not told", { err: String(err) })),
    delayMs: SETTLE_MS,
    onError: (row, err) => log.warn("mobile: chat row not built", { row, err: String(err) }),
  })
  const need = () => {
    if (!agent) throw phoneRefusal("The Buff Code service is not running — the phone works through it.")
    return agent
  }
  return {
    /** Переписка прямо из базы (#1296) — её же показывают публичные ссылки. */
    history,
    status: async (): Promise<AgentStatus & { running: boolean }> => {
      if (!agent) return { gateway: gatewayHost(), connected: false, problem: null, phones: 0, running: false }
      return { ...agent.status((await agent.phones()).length), running: true }
    },
    phones: (): Promise<Phone[]> => need().phones(),
    offer: (kind: "qr" | "code"): Promise<PairingView> => need().offer(kind),
    view: (offerId: string): PairingView => need().view(offerId),
    offers: (): PairingView[] => (agent ? agent.offers() : []),
    confirm: (offerId: string): Promise<PairingView> => need().confirm(offerId),
    cancel: (offerId: string): void => need().cancel(offerId),
    revoke: async (device: string): Promise<void> => {
      await need().revoke(device)
      await mutes.forget(device)
    },
    rename: (device: string, display: string): Promise<void> => need().rename(device, display),
    /**
     * Сообщение, ждавшее облачную машину (#1092): служба облачных машин отдаёт его сюда, когда машина
     * поднялась, с именем чата от бэкенда и устройством, с которого его отправили.
     */
    deliver: (id: string, display: string, args: Record<string, unknown>) => {
      // Служба ещё не поднялась — сбой, не отказ: служба облачных машин повторит позже.
      if (!api) return Promise.reject(new Error("mobile: deliver before the service booted"))
      return api.deliver({ ...DELIVERED, display }, id, args)
    },
    /** Служба ссылок (#816) подключается сюда: зритель и телефон достают её через агента машины. */
    shares: (bridge: ShareBridge | null): void => void (shares = bridge),
    /** Служба переданных чатов (#1237) подключается сюда. */
    improve: (bridge: ImproveBridge | null): void => void (improve = bridge),
    /** Новость для всех телефонов на связи — самой записью. */
    tell: (stream: string, record: unknown): Promise<void> =>
      agent ? agent.broadcast(stream, record) : Promise.resolve(),
    /** Шлюз для службы ссылок: команда в имени машины (связь поднимается сама) и её состояние. */
    gateway: {
      host: gatewayHost,
      command: (command: string, body: object): Promise<Reply> =>
        agent
          ? agent.command(command, body)
          : Promise.resolve({ ok: false, error: BuffLocale.t("The Buff Code service is not running") }),
      connect: (): Promise<void> => (agent ? agent.connect() : Promise.resolve()),
      connected: (): boolean => agent?.connected ?? false,
      /** Имя машины на шлюзе и её токен (#1237): с ним она кладёт файлы в файловый шлюз. */
      id: (): string | null => agent?.id ?? null,
      token: (): string | null => agent?.token() ?? null,
      settled: (): Promise<void> => agent?.settled() ?? Promise.resolve(),
      parcels: (parcels: Parcels): void => void parcelled.add(parcels),
      release: (): Promise<void> => agent?.release() ?? Promise.resolve(),
      problem: (): string | null => agent?.status(0).problem ?? null,
      running: (): boolean => agent !== null,
    },
    boot: (server: { url: string; password: string }) =>
      Effect.acquireRelease(
        Effect.promise(async () => {
          const host = gatewayHost()
          const call = loopback(server.url, server.password)
          loop = call
          const machine = machineOf(process.env, Global.Path.home)
          const parcels = machine.cloud
            ? undefined
            : openParcels({
                base: filesBase(host),
                io: parcelIo(),
                token: () => agent?.token() ?? null,
                settled: () => agent?.settled() ?? Promise.resolve(),
                now: () => Date.now(),
              })
          if (parcels) parcelled.add(parcels)
          api = mobileApi(call, watches, {
            machine,
            // #1080: on a cloud machine the worker's files door is told by the environment.
            door: filesDoorOf(process.env),
            // #1212: a paired computer passes parts of files through the gateway by its relay token.
            ...(parcels ? { parcels } : {}),
            // #1303: файл больше вложения сообщения остаётся на своём компьютере, модель получает путь.
            ...(machine.cloud ? {} : { uploads: path.join(Global.Path.data, "uploads") }),
            mutes,
            history,
            writing: (messages) => live.apply(messages),
            // #1198: chats that follow a Claude Code dialog — watched here, continued there.
            claudeChats: { follows: claudeChats.follows, working: claudeChats.working },
            // The same directory the plugin writes to (Global.Service honours OPENCODE_CONFIG_DIR).
            modelPrefs: () =>
              readPrefs(prefsFile(process.env.OPENCODE_CONFIG_DIR ?? Global.Path.config)).then((prefs) => prefs.user),
            terminals: terminals(server, call, (device, record) =>
              agent?.push(device, { kind: "event", stream: "bc.terminal", record }),
            ),
          })
          const run = api
          agent = new MobileAgent({
            store: fileStore(phonesDir()),
            connect: connect(host),
            gatewayHost: host,
            display: () => os.hostname(),
            // Связь умерла молча — посылки в пути, скорее всего, тоже (#1296).
            onDead: () => parcelled.forEach((parcels) => parcels.renew()),
            // Файлы занимают линию — ответ шлюза стоит за ними, а не пропал.
            moving: () => [...parcelled].some((parcels) => parcels.moving()),
            // Сбой команды телефона — в журнал службы: на телефон он уходит без подробностей.
            // Зритель шлюза (#816) и команды ссылок с телефона идут в службу ссылок, не в API телефона;
            // отказ ссылок телефону — на его языке (#929), как у API телефона (тот переводит сам).
            exec: (record, op, args) =>
              (record.viewer
                ? (shares ?? noShares()).serve(op, args)
                : op.startsWith("shares.")
                  ? (shares ?? noShares()).phone(op, args).catch((err: unknown) => Promise.reject(inLanguage(err, args)))
                  : op.startsWith("improve.") && improve
                    ? improve(op, args).catch((err: unknown) => Promise.reject(inLanguage(err, args)))
                  : run.run(record, op, args)
              ).catch((err: unknown) => {
                if (!(err instanceof RefusalError)) log.error("mobile: command failed", { op, err: String(err) })
                throw err
              }),
            now: () => Math.floor(Date.now() / 1000),
            log,
          })
          await agent.start().catch((err: unknown) => log.warn("mobile: start failed", { err: String(err) }))
          // #1138: the chats' progress and answers given anywhere — pushed with the record itself.
          const pushing = agent
          const unwatch = harness.watch(
            (change) =>
              void pushing
                .broadcast(HARNESS_STREAM, harnessRecord(change))
                .catch((err: unknown) => log.warn("mobile: harness not told", { err: String(err) })),
          )
          // #1198: Claude Code wrote on in a dialog a chat follows, or began or ended its work on it —
          // the chat's new state goes to the phones watching it, and its row to the lists.
          const unfollow = claudeChats.watch((change) => {
            changed(change.sessionID)
            chats.event("session.updated", change.sessionID)
          })
          const unwatchNetwork = watchNetwork(() => pushing.networkChanged())
          return { agent, unwatch, unfollow, unwatchNetwork }
        }),
        ({ agent: a, unwatch, unfollow, unwatchNetwork }) =>
          Effect.sync(() => {
            unwatch()
            unfollow()
            unwatchNetwork()
          }).pipe(
            Effect.andThen(Effect.promise(() => a.stop().catch(() => undefined))),
            Effect.andThen(Effect.sync(() => void (agent = null))),
          ),
      ).pipe(
        // #1198: one service a machine follows the Claude Code dialogs — this one.
        Effect.andThen(claudeChats.start),
        // #1253: копии своих чатов, принесённые прежним импортом, — в архив, не задерживая запуск.
        Effect.andThen(
          Effect.forkScoped(
            Effect.promise(() =>
              claudeChats
                .tidy((sessionID) => archiveChat(loopback(server.url, server.password), sessionID))
                .catch((err: unknown) => log.warn("claude: copies not archived", { err: String(err) })),
            ),
          ),
        ),
        Effect.andThen(
          Effect.forkScoped(
            bus.subscribe().pipe(
              Stream.runForEach((event) =>
                Effect.sync(() => {
                  live.event(event.type, event.data)
                  if (event.type === GOAL_CHANGED) return goalChanged(event.data)
                  if (event.type === Project.Event.Updated.type)
                    return chats.projectChanged((event.data as Project.Info).id)
                  const session = sessionOf(event.data) ?? sessionOf((event.data as { form?: unknown } | null)?.form)
                  if (!session) return
                  changed(session)
                  chats.event(event.type, session)
                  const kind = noticeKindOf(event.type)
                  if (kind) notice(kind, session)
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
  /** Поднять мобильный агент — только в управляемой службе (одна на машину). */
  readonly start: (server: { url: string; password: string }) => Effect.Effect<void, never, Scope.Scope>
}

export class Service extends Context.Service<Service, Interface>()("@buff/MobileService") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { boot, ...service } = yield* make
    return Service.of({ ...service, start: boot })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Bus.node, Database.node, BuffHarnessImportService.node, BuffClaudeMirror.node],
})
