export * as BuffClaudeMirror from "./claude-mirror-service.js"

import { watch, type FSWatcher } from "node:fs"
import { readdir, stat } from "node:fs/promises"
import path from "node:path"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Context, DateTime, Effect, Layer, Schema } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { KV } from "../kv.js"
import { Session } from "../session.js"
import { SessionEvent } from "../session/event.js"
import { SessionMessage } from "../session/message.js"
import { SessionSchema } from "../session/schema.js"
import { SessionMessageTable, SessionTable } from "../session/sql.js"
import { ClaudeMirrorBusy } from "./claude-mirror/busy.js"
import { ClaudeMirrorPlan } from "./claude-mirror/plan.js"
import { ClaudeMirrorTurns } from "./claude-mirror/turns.js"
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
/** Сколько ждать тишины в файле, прежде чем читать его: Claude Code пишет ход записями подряд. */
const SETTLE_MS = 250

const encodeMessage = Schema.encodeSync(SessionMessage.Info)

const make = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const bus = yield* Bus.Service
  const kv = yield* KV.Service
  const global = yield* Global.Service
  const sessions = yield* Session.Service
  const imports = yield* BuffHarnessImportService.Service
  const run_ = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect as Effect.Effect<A>)

  const listeners = new Set<(change: Change) => void>()
  const emit = (change: Change) => listeners.forEach((listener) => listener(change))

  const claudeHome = () => HarnessImport.homes(process.env, global.home).claude

  // Чат Buff Code → диалог Claude Code (журнал переноса) и диалог → его файл.
  let chats = new Map<string, string>()
  let files = new Map<string, string>()
  const refresh = async () => {
    const ledger = await HarnessImport.Ledger.read(global.data)
    chats = new Map(
      Object.entries(ledger.chats).flatMap(([key, chat]) =>
        key.startsWith(PREFIX) ? [[chat, key.slice(PREFIX.length)] as const] : [],
      ),
    )
    const wanted = new Set(chats.values())
    const found = new Map<string, string>()
    const root = path.join(claudeHome(), "projects")
    for (const dir of await readdir(root).catch(() => [] as string[]))
      for (const name of await readdir(path.join(root, dir)).catch(() => [] as string[])) {
        const id = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : undefined
        if (id && wanted.has(id)) found.set(id, path.join(root, dir, name))
      }
    files = found
    rewatch()
  }

  const kept = async (chat: string) => (await run_(kv.get(KEPT + chat))) as Kept | undefined
  const keep = (chat: string, value: Kept) => run_(kv.set(KEPT + chat, { ...value }))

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
    const turn = turnOf(now.get(claude))
    if (was && was.size === size.size && was.mtime === size.mtimeMs && sameTurn(was, turn)) return turn
    const sessionID = SessionSchema.ID.make(chat)
    const info = await run_(sessions.get(sessionID).pipe(Effect.option))
    if (info._tag === "None") return undefined
    const stored = ClaudeMirrorPlan.conversation(await rows(sessionID))
    const owned = was !== undefined && stored.length === was.rows && stored.at(-1)?.id === was.tail
    const leave = async () => {
      await keep(chat, { tail: "", rows: 0, size: 0, mtime: 0, busy: false, foreign: true })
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
    const fresh = read.data.messages.map((message) => {
      const { id, type, ...data } = encodeMessage(message)
      return { id, type, data, created: DateTime.toEpochMillis(message.time.created) }
    })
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
  let working: ClaudeMirrorBusy.Dialogs = new Map()
  const statusChanged = async () => {
    const now = await ClaudeMirrorBusy.read(claudeHome())
    const flipped = [...new Set([...now.keys(), ...working.keys()])].filter((id) => now.get(id) !== working.get(id))
    working = now
    for (const claude of flipped) {
      const chat = chatOf(claude)
      if (chat) void sync(chat, now).catch(() => undefined)
    }
  }
  const listen = (dir: string, changed: (name: string | null) => void) => {
    if (watchers.has(dir)) return
    try {
      const watcher = watch(dir, (_event, name) => changed(name === null ? null : String(name)))
      watcher.on("error", () => {
        watcher.close()
        watchers.delete(dir)
      })
      watchers.set(dir, watcher)
    } catch {
      // Каталога нет (Claude Code ещё не заводил его) — следить не за чем.
    }
  }
  function rewatch() {
    if (!watching) return
    const wanted = new Set([...files.values()].map((file) => path.dirname(file)))
    const status = ClaudeMirrorBusy.directory(claudeHome())
    for (const [dir, watcher] of watchers)
      if (dir !== status && !wanted.has(dir)) {
        watcher.close()
        watchers.delete(dir)
      }
    listen(status, () => soon("status", () => void statusChanged().catch(() => undefined)))
    for (const dir of wanted)
      listen(dir, (name) => {
        if (!name?.endsWith(".jsonl")) return
        const chat = chatOf(name.slice(0, -".jsonl".length))
        if (chat) soon(chat, () => void sync(chat).catch(() => undefined))
      })
  }

  // Перенос чатов закончился — среди них могут быть диалоги Claude Code: за ними тоже следить.
  imports.watch((change) => {
    if (change.type === "chats" && change.job.state !== "running") void refresh().catch(() => undefined)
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
    open: async (claude: string): Promise<{ sessionID: string; brought: boolean; model?: string } | undefined> => {
      await refresh()
      const chat = chatOf(claude)
      if (chat && (await sync(chat))) return { sessionID: chat, brought: false }
      const brought = await imports.continueClaude(claude)
      if (!brought) return undefined
      await refresh()
      return { sessionID: brought.sessionID, brought: true, ...(brought.model ? { model: brought.model } : {}) }
    },
    /** Следить за диалогами, пока жива область: файлы диалогов и запись Claude Code о процессах. */
    start: Effect.acquireRelease(
      Effect.promise(async () => {
        watching = true
        await refresh().catch(() => undefined)
        working = await ClaudeMirrorBusy.read(claudeHome())
        // Что изменилось, пока службы не было: чаты, которые она уже вела.
        for (const chat of chats.keys()) if (await kept(chat)) void sync(chat, working).catch(() => undefined)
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
  deps: [Database.node, Bus.node, KV.node, Global.node, Session.node, BuffHarnessImportService.node],
})
