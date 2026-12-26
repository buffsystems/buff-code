export * as BuffClaudeMirror from "./claude-mirror-service.js"

import { watch, type FSWatcher } from "node:fs"
import { readdir, stat } from "node:fs/promises"
import path from "node:path"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Context, DateTime, Effect, Layer, Schema } from "effect"
import { Event } from "@opencode/schema/project"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { KV } from "../kv.js"
import { Project } from "../project.js"
import { Session } from "../session.js"
import { SessionEvent } from "../session/event.js"
import { SessionMessage } from "../session/message.js"
import { SessionSchema } from "../session/schema.js"
import { SessionMessageTable, SessionTable } from "../session/sql.js"
import { ClaudeMirrorArrivals } from "./claude-mirror/arrivals.js"
import { ClaudeMirrorBusy } from "./claude-mirror/busy.js"
import { ClaudeMirrorPlan } from "./claude-mirror/plan.js"
import { ClaudeMirrorTurns } from "./claude-mirror/turns.js"
import { ClaudeOwn } from "./claude/own.js"
import { BuffHarnessImportService } from "./harness-import-service.js"
import { HarnessChatsClaudeCode } from "./harness-import/chats/index.js"
import { HarnessImport } from "./harness-import/index.js"
import { BuffLocale } from "./locale.js"

/**
 * Чат Buff Code, который идёт за диалогом Claude Code (autonomous-dev/cloud-front#1198).
 *
 * Диалог, начатый в Claude Code и принесённый чатом (перенос чатов #1138, «открыть сессию» #1174),
 * человек продолжает в Claude Code — чат это видит: служба следит за файлом диалога и за записью
 * Claude Code о своих процессах, дописывает в чат новое и говорит тем, кто слушает (телефонам), что
 * чат изменился и работает ли Claude Code над ним сейчас. Такой чат здесь только смотрят; его
 * продолжают в Claude Code, а здесь — веткой или новым чатом.
 *
 * Чат, в который написали из Buff Code (окно, консоль), диалогу больше не равен: он живёт своей
 * жизнью, и служба его не трогает (`foreign` — навсегда).
 *
 * Новые диалоги Claude Code служба приносит сама (#1254) — тому, кто согласился на перенос.
 *
 * Следит одна служба на машину — управляемая (`start`); без неё чат сверяется с диалогом, когда о
 * нём спрашивают (`follows`).
 */

/** Чат изменился или Claude Code начал либо кончил работу над ним. */
export interface Change extends Turn {
  readonly sessionID: string
}

/** Ход диалога: идёт ли он и стоит ли на ответе человека (#1232) — тогда он тоже не закончен. */
export interface Turn {
  readonly busy: boolean
  readonly waiting?: true
}

const turnOf = (state: ClaudeMirrorBusy.State | undefined): Turn => ({
  busy: state !== undefined,
  ...(state === "waiting" ? { waiting: true as const } : {}),
})
const sameTurn = (a: Turn | undefined, b: Turn) => a?.busy === b.busy && a.waiting === b.waiting

/** Что служба помнит о чате между сверками. */
interface Kept {
  /** Последняя строка чата, как её оставила служба, и сколько строк: иное — в чат писал кто-то ещё. */
  readonly tail: string
  readonly rows: number
  /** Файл диалога, каким он был при сверке. */
  readonly size: number
  readonly mtime: number
  readonly busy: boolean
  readonly waiting?: true
  /** Ходы диалога, о которых чат уже сказал (#1233); нет — запись старой службы. */
  readonly turns?: ClaudeMirrorTurns.Turns
  /** Чат продолжили в Buff Code: за диалогом он больше не идёт. */
  readonly foreign?: true
}

const KEPT = "buff.claudeMirror."
const PREFIX = "claude:"
/** Копии своих чатов, принесённые прежним импортом (#1253), уже убраны. */
const TIDIED = "buff.claudeCopiesTidied"
/** С какого времени новые диалоги Claude Code приносятся сами (#1254), мс. */
const ARRIVALS = "buff.claudeArrivals"
/** Сколько ждать тишины в файле, прежде чем читать его: Claude Code пишет ход записями подряд. */
const SETTLE_MS = 250

const encodeMessage = Schema.encodeSync(SessionMessage.Info)
/** Сообщения диалога строками чата. */
const freshOf = (messages: readonly SessionMessage.Info[]) =>
  messages.map((message) => {
    const { id, type, ...data } = encodeMessage(message)
    return { id, type, data, created: DateTime.toEpochMillis(message.time.created) }
  })

const make = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const bus = yield* Bus.Service
  const kv = yield* KV.Service
  const global = yield* Global.Service
  const sessions = yield* Session.Service
  const imports = yield* BuffHarnessImportService.Service
  const projects = yield* Project.Service
  const run_ = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect as Effect.Effect<A>)

  const listeners = new Set<(change: Change) => void>()
  const emit = (change: Change) => listeners.forEach((listener) => listener(change))

  const claudeHome = () => HarnessImport.homes(process.env, global.home).claude

  // Чат Buff Code → диалог Claude Code (журнал переноса) и диалог → его файл.
  let chats = new Map<string, string>()
  let files = new Map<string, string>()
  // Все диалоги Claude Code на машине и каталоги, где они лежат, — среди них появляются новые.
  let every = new Map<string, string>()
  let dirs: string[] = []
  const refresh = async (): Promise<void> => {
    const ledger = await HarnessImport.Ledger.read(global.data)
    chats = new Map(
      Object.entries(ledger.chats).flatMap(([key, chat]) =>
        key.startsWith(PREFIX) ? [[chat, key.slice(PREFIX.length)] as const] : [],
      ),
    )
    const wanted = new Set(chats.values())
    const found = new Map<string, string>()
    const all = new Map<string, string>()
    const root = path.join(claudeHome(), "projects")
    const names = await readdir(root).catch(() => [] as string[])
    for (const dir of names)
      for (const name of await readdir(path.join(root, dir)).catch(() => [] as string[])) {
        const id = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : undefined
        if (id) all.set(id, path.join(root, dir, name))
        if (id && wanted.has(id)) found.set(id, path.join(root, dir, name))
      }
    files = found
    every = all
    dirs = names.map((name) => path.join(root, name))
    // За каталогом стали следить только сейчас: появившееся между его чтением и этой минутой не
    // придёт событием — каталоги читаются ещё раз.
    if (rewatch()) await refresh()
  }

  const kept = async (chat: string) => (await run_(kv.get(KEPT + chat))) as Kept | undefined
  const keep = (chat: string, value: Kept) => run_(kv.set(KEPT + chat, { ...value }))

  /** Чат за диалогом больше не идёт. */
  const part = (chat: string) => keep(chat, { tail: "", rows: 0, size: 0, mtime: 0, busy: false, foreign: true })

  const rows = (chat: SessionSchema.ID) =>
    run_(
      db
        .select({ id: SessionMessageTable.id, type: SessionMessageTable.type, data: SessionMessageTable.data })
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, chat))
        .orderBy(asc(SessionMessageTable.seq))
        .all()
        .pipe(Effect.orDie),
    )

  const write = (
    chat: SessionSchema.ID,
    title: string,
    updated: number,
    plan: Extract<ClaudeMirrorPlan.Plan, { kind: "write" }>,
  ) =>
    // Запись чата — в одной транзакции с событием о нём: событие получает номер, новые строки —
    // следующие за ним (как у переноса чата целиком, `SessionTransfer.import`).
    bus.publish(
      SessionEvent.Renamed,
      { sessionID: chat, title },
      {
        commit: (seq) =>
          Effect.gen(function* () {
            if (plan.remove.length)
              yield* db
                .delete(SessionMessageTable)
                .where(
                  and(
                    eq(SessionMessageTable.session_id, chat),
                    inArray(SessionMessageTable.id, plan.remove as SessionMessage.ID[]),
                  ),
                )
                .run()
                .pipe(Effect.orDie)
            for (const row of plan.update)
              yield* db
                .update(SessionMessageTable)
                .set({ data: row.data as never, time_created: row.created })
                .where(eq(SessionMessageTable.id, row.id as SessionMessage.ID))
                .run()
                .pipe(Effect.orDie)
            if (plan.insert.length) {
              yield* db
                .insert(SessionMessageTable)
                .values(
                  plan.insert.map((row, index) => ({
                    id: row.id as SessionMessage.ID,
                    session_id: chat,
                    type: row.type as SessionMessage.Type,
                    seq: seq + index + 1,
                    time_created: row.created,
                    data: row.data as never,
                  })),
                )
                .run()
                .pipe(Effect.orDie)
              yield* Bus.reserveSequence(db, chat, seq + plan.insert.length)
            }
            // Чат стоит среди чатов человека там, где был последний ход диалога, а не «сейчас».
            yield* db
              .update(SessionTable)
              .set({ time_updated: updated })
              .where(eq(SessionTable.id, chat))
              .run()
              .pipe(Effect.orDie)
          }),
      },
    )

  /** Состояние незаконченных диалогов, с каким их чаты сверялись последний раз. */
  const checked = new Map<string, ClaudeMirrorBusy.State>()

  /**
   * Сверить чат с диалогом. Ответ — идёт ли чат за диалогом (и работает ли над ним Claude Code);
   * `undefined` — не идёт: не из Claude Code, продолжен в Buff Code, или диалога больше нет.
   */
  const check = async (chat: string, now: ClaudeMirrorBusy.Dialogs): Promise<Turn | undefined> => {
    const claude = chats.get(chat)
    if (!claude) return undefined
    const was = await kept(chat)
    if (was?.foreign) return undefined
    const file = files.get(claude)
    const size = file ? await stat(file).catch(() => undefined) : undefined
    if (!file || !size) return undefined
    const state = now.get(claude)
    if (state) checked.set(claude, state)
    else checked.delete(claude)
    const turn = turnOf(state)
    if (was && was.size === size.size && was.mtime === size.mtimeMs && sameTurn(was, turn)) return turn
    const sessionID = SessionSchema.ID.make(chat)
    const info = await run_(sessions.get(sessionID).pipe(Effect.option))
    if (info._tag === "None") return undefined
    const stored = ClaudeMirrorPlan.conversation(await rows(sessionID))
    const owned = was !== undefined && stored.length === was.rows && stored.at(-1)?.id === was.tail
    const leave = async () => {
      await part(chat)
      return undefined
    }
    // Служба знала чат, а последняя строка в нём не её: в чат написали из Buff Code.
    if (was && !owned) return leave()
    const read = await HarnessChatsClaudeCode.convert(file, {
      home: global.home,
      untitled: info.value.title || BuffLocale.t("untitled chat"),
      live: turn.busy,
    }).catch(() => undefined)
    // Файл не прочитался или в нём пока нет сообщений — чат остаётся как был, до следующего раза.
    if (!read || !read.data.messages.length) return was ? { busy: was.busy, ...(was.waiting ? { waiting: true } : {}) } : undefined
    const fresh = freshOf(read.data.messages)
    const plan = ClaudeMirrorPlan.plan(stored, fresh, { owned })
    if (plan.kind === "foreign") return leave()
    const title = read.title?.trim() || info.value.title || ""
    if (plan.kind === "write") await run_(write(sessionID, title, read.updated, plan))
    const turns = ClaudeMirrorTurns.since(was?.turns, ClaudeMirrorTurns.count(fresh), turn.busy)
    await keep(chat, {
      tail: plan.kind === "write" ? plan.tail : (stored.at(-1)?.id ?? ""),
      rows: plan.kind === "write" ? plan.rows : stored.length,
      size: size.size,
      mtime: size.mtimeMs,
      ...turn,
      turns: turns.keep,
    })
    const idle = info.value.time.idle
    if (turns.seen && idle) await run_(sessions.view({ sessionID, idle: DateTime.toEpochMillis(idle) }))
    if (turns.answered) await run_(bus.publish(SessionEvent.Answered, { sessionID }))
    if (plan.kind === "write" || !sameTurn(was, turn)) emit({ sessionID: chat, ...turn })
    return turn
  }

  // Сверки одного чата идут по очереди: вторая видит то, что записала первая.
  const lines = new Map<string, Promise<unknown>>()
  const sync = (chat: string, now?: ClaudeMirrorBusy.Dialogs): Promise<Turn | undefined> => {
    const next = (lines.get(chat) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => check(chat, now ?? (await ClaudeMirrorBusy.read(claudeHome()))))
    lines.set(chat, next)
    void next.finally(() => lines.get(chat) === next && lines.delete(chat)).catch(() => undefined)
    return next
  }

  /** Чат — диалог, каким его принесли: из Buff Code в него ничего не написали. */
  const untouched = async (chat: string, claude: string) => {
    const was = await kept(chat)
    const file = files.get(claude)
    if (was?.foreign || !file) return false
    const stored = ClaudeMirrorPlan.conversation(await rows(SessionSchema.ID.make(chat)))
    if (!stored.length) return false
    if (was) return stored.length === was.rows && stored.at(-1)?.id === was.tail
    const read = await HarnessChatsClaudeCode.convert(file, { home: global.home, untitled: "" }).catch(() => undefined)
    if (!read) return false
    const fresh = freshOf(read.data.messages)
    return ClaudeMirrorPlan.plan(stored, fresh, { owned: false }).kind !== "foreign"
  }

  // Принести диалог чатом — по одному: «открыть» и слежение за новыми не принесут его дважды.
  let bringing: Promise<unknown> = Promise.resolve()
  const bring = (claude: string) => {
    const next = bringing.then(async () => {
      await refresh()
      const chat = chatOf(claude)
      if (chat && (await sync(chat))) return { sessionID: chat, brought: false }
      const brought = await imports.continueClaude(claude)
      if (!brought) return undefined
      await refresh()
      return { sessionID: brought.sessionID, brought: true, ...(brought.model ? { model: brought.model } : {}) }
    })
    bringing = next.catch(() => undefined)
    return next
  }

  // --- новые диалоги (#1254) --------------------------------------------------------------------
  let since: number | undefined
  /** Человек согласился на перенос — диалоги, начатые с этой минуты, приносятся; отказался — нет. */
  const agreed = async (yes: boolean) => {
    since = yes ? Date.now() : undefined
    await run_(since === undefined ? kv.remove(ARRIVALS) : kv.set(ARRIVALS, since))
  }
  const arrive = ClaudeMirrorArrivals.make({
    since: () => since,
    known: (claude) => chatOf(claude) !== undefined,
    own: (claude) => run_(ClaudeOwn.remembered(kv, claude)),
    bring: async (claude) => {
      const brought = await bring(claude)
      if (!brought?.brought) return
      await sync(brought.sessionID)
      // О проекте, заведённом вместе с чатом, движок сам не говорит: открытое окно узнаёт о нём отсюда.
      const chat = await run_(sessions.get(SessionSchema.ID.make(brought.sessionID)))
      const project = (await run_(projects.list())).find((item) => item.id === chat.projectID)
      if (project) await run_(bus.publish(Event.Updated, project))
    },
  })

  // --- слежение (только в управляемой службе) -------------------------------------------------
  let watching = false
  const watchers = new Map<string, FSWatcher>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const soon = (key: string, work: () => void) => {
    clearTimeout(timers.get(key))
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key)
        work()
      }, SETTLE_MS),
    )
  }
  const chatOf = (claude: string) => [...chats].find(([, id]) => id === claude)?.[0]
  const statusChanged = async () => {
    const now = await ClaudeMirrorBusy.read(claudeHome())
    // Сравнивается с тем, что знает сам чат: перемену могла раньше заметить сверка его файла.
    const flipped = [...new Set([...now.keys(), ...checked.keys()])].filter((id) => now.get(id) !== checked.get(id))
    for (const claude of flipped) {
      const chat = chatOf(claude)
      if (chat) void sync(chat, now).catch(() => undefined)
    }
  }
  /** Следить за каталогом; `true` — слежение началось сейчас. */
  const listen = (dir: string, changed: (name: string | null) => void): boolean => {
    if (watchers.has(dir)) return false
    try {
      const watcher = watch(dir, (_event, name) => changed(name === null ? null : String(name)))
      watcher.on("error", () => {
        watcher.close()
        watchers.delete(dir)
      })
      watchers.set(dir, watcher)
      return true
    } catch {
      // Каталога нет (Claude Code ещё не заводил его) — следить не за чем.
      return false
    }
  }
  /** Перечитать каталоги Claude Code и принести то, что появилось. */
  const look = () =>
    void refresh()
      .then(() => arrive(every))
      .catch(() => undefined)
  /** Следить за нужными каталогами; `true` — среди каталогов диалогов есть новые. */
  function rewatch(): boolean {
    if (!watching) return false
    const wanted = new Set(since === undefined ? [...files.values()].map((file) => path.dirname(file)) : dirs)
    const root = path.join(claudeHome(), "projects")
    const status = ClaudeMirrorBusy.directory(claudeHome())
    for (const [dir, watcher] of watchers)
      if (dir !== status && dir !== root && !wanted.has(dir)) {
        watcher.close()
        watchers.delete(dir)
      }
    listen(status, () => soon("status", () => void statusChanged().catch(() => undefined)))
    // Новая папка — новый каталог: за ним тоже следить, а диалог в нём мог уже начаться.
    let added = since !== undefined && listen(root, () => soon("projects", look))
    for (const dir of wanted) {
      const started = listen(dir, (name) => {
        if (!name?.endsWith(".jsonl")) return
        const claude = name.slice(0, -".jsonl".length)
        const chat = chatOf(claude)
        if (chat) return soon(chat, () => void sync(chat).catch(() => undefined))
        if (since !== undefined) soon(claude, () => void arrive([[claude, path.join(dir, name)]]).catch(() => undefined))
      })
      added ||= started
    }
    return added
  }

  // Перенос чатов закончился — среди них могут быть диалоги Claude Code: за ними тоже следить.
  imports.watch((change) => {
    if (change.type === "chats" && change.job.state !== "running") void refresh().catch(() => undefined)
    if (watching && change.type === "answered" && change.scope === "machine")
      void agreed(change.answer === "imported")
        .then(look)
        .catch(() => undefined)
  })

  let ready: Promise<void> | undefined
  const known = () => (ready ??= refresh().catch(() => void (ready = undefined)))

  return {
    watch: (listener: (change: Change) => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /**
     * Идёт ли чат за диалогом Claude Code, работает ли Claude Code над ним и ждёт ли ответа человека; заодно чат сверяется
     * с диалогом. `undefined` — обычный чат.
     */
    follows: async (chat: string): Promise<Turn | undefined> => {
      await known()
      return chats.has(chat) ? sync(chat) : undefined
    },
    /** Чаты, чей диалог в Claude Code не закончил ход, и ждёт ли он человека, — для списков. */
    working: async (): Promise<ClaudeMirrorBusy.Dialogs> => {
      await known()
      const now = await ClaudeMirrorBusy.read(claudeHome())
      const out = new Map<string, ClaudeMirrorBusy.State>()
      for (const [chat, claude] of chats) {
        const state = now.get(claude)
        if (state && !(await kept(chat))?.foreign) out.set(chat, state)
      }
      return out
    },
    /**
     * Чат диалога Claude Code: тот, что уже идёт за ним, или новый (`brought` — только что принесён;
     * `model` — модель его последнего ответа). Диалога нет или он пуст — `undefined`.
     */
    open: (claude: string): Promise<{ sessionID: string; brought: boolean; model?: string } | undefined> => bring(claude),
    /**
     * Прежний импорт приносил копии чатов, которые Buff Code сам вёл через Claude Code (#1253). Один
     * раз на машину такие копии отдаются `archive`; остаются исходный чат, копия, в которую написали,
     * и копия, чьего исходного чата уже нет.
     */
    tidy: async (archive: (chat: string) => Promise<void>): Promise<void> => {
      if (await run_(kv.get(TIDIED))) return
      await refresh()
      const led = chats.size ? await run_(ClaudeOwn.led(db)) : new Map<string, string>()
      for (const [chat, claude] of [...chats]) {
        const original = led.get(claude)
        if (!original || original === chat || !(await untouched(chat, claude))) continue
        await archive(chat)
        await part(chat)
      }
      await run_(kv.set(TIDIED, true))
    },
    /** Следить за диалогами, пока жива область: файлы диалогов и запись Claude Code о процессах. */
    start: Effect.acquireRelease(
      Effect.promise(async () => {
        watching = true
        if ((await imports.state({ scope: "machine" })) === "imported") {
          const stored = await run_(kv.get(ARRIVALS))
          if (typeof stored === "number") since = stored
          else await agreed(true)
        }
        await refresh().catch(() => undefined)
        const working = await ClaudeMirrorBusy.read(claudeHome())
        // Что изменилось, пока службы не было: чаты, которые она уже вела.
        for (const chat of chats.keys()) if (await kept(chat)) void sync(chat, working).catch(() => undefined)
        // Диалоги, начатые, пока службы не было.
        void arrive(every).catch(() => undefined)
      }),
      () =>
        Effect.sync(() => {
          watching = false
          for (const watcher of watchers.values()) watcher.close()
          watchers.clear()
          for (const timer of timers.values()) clearTimeout(timer)
          timers.clear()
        }),
    ),
  }
})

export type Interface = Effect.Success<typeof make>

export class Service extends Context.Service<Service, Interface>()("@buff/ClaudeMirror") {}

const layer = Layer.effect(Service, make)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [
    Database.node,
    Bus.node,
    KV.node,
    Global.node,
    Project.node,
    Session.node,
    BuffHarnessImportService.node,
  ],
})
