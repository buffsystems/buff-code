export * as BuffHarnessImportService from "./harness-import-service.js"

import { realpath } from "node:fs/promises"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import type { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { KV } from "../kv.js"
import { Project } from "../project.js"
import { AbsolutePath } from "../schema.js"
import { SessionTransfer } from "../session/transfer.js"
import { ClaudeOwn } from "./claude/own.js"
import { BuffLocale } from "./locale.js"
import { BuffMcpPlugin } from "./mcp.js"
import { HarnessImport } from "./harness-import/index.js"

/**
 * Перенос настроек Claude Code и Codex (#1138) — одна служба на процесс: ответы на предложение
 * (машины и проектов) в KV, поиск и перенос — по запросу окна, консоли и телефона, перенос чатов —
 * в фоне; его ход и данные ответы слушают плагин каталога (RPC и события) и команды телефона.
 */

const ANSWERS = "buff.harnessImport.answers"
const CHATS = "buff.harnessImport.chats"

export type Change =
  | { type: "chats"; job: BuffHarnessImport.Chats }
  | { type: "answered"; scope: BuffHarnessImport.Scope; projectID?: string; answer: BuffHarnessImport.Answer }
type Listener = (change: Change) => void

export interface Where {
  scope: BuffHarnessImport.Scope
  /** Каталог проекта (для `project`). */
  directory?: string
}

const make = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const kv = yield* KV.Service
  const transfer = yield* SessionTransfer.Service
  const projects = yield* Project.Service
  const global = yield* Global.Service
  const bus = yield* Bus.Service
  const run_ = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect as Effect.Effect<A>)
  const listeners = new Set<Listener>()
  const emit: Listener = (change) => listeners.forEach((listener) => listener(change))

  const env = (): HarnessImport.Env => ({
    homes: HarnessImport.homes(process.env, global.home),
    buff: { config: global.config, data: global.data },
    t: BuffLocale.t,
    locale: BuffLocale.current(),
    now: () => Date.now(),
    projects: async () =>
      (await run_(projects.list())).map((p) => ({ id: p.id as string, canonical: p.canonical as string })),
  })

  const answers = async () => HarnessImport.answers(await run_(kv.get(ANSWERS)))
  const project = async (directory: string | undefined) => {
    if (!directory) return undefined
    const at = path.resolve(directory)
    if (HarnessImport.samePath(at, global.home)) return undefined
    const resolved = await run_(projects.resolve(AbsolutePath.make(at)))
    // A folder outside git (or inside a repo of the home itself) is a project of its own: its answer
    // is kept by its path, its files go to its .buffcode/.
    if (resolved.id === Project.ID.global || HarnessImport.samePath(resolved.directory, global.home)) {
      const real = (await realpath(at).catch(() => undefined)) ?? at
      return {
        id: HarnessImport.folderID(real),
        name: HarnessImport.baseName(real),
        directory: at,
        canonical: real,
        folder: true,
      }
    }
    const named = (await run_(projects.list())).find((p) => p.id === resolved.id)?.name
    return {
      id: resolved.id as string,
      name: named?.trim() || HarnessImport.baseName(resolved.canonical),
      directory: resolved.directory as string,
      canonical: (await HarnessImport.canonicalOf(resolved.canonical)) ?? (resolved.canonical as string),
    }
  }

  const scanned = async (where: Where) => {
    const e = env()
    if (where.scope === "machine") {
      const chats = [
        ...(await HarnessImport.claudeChats(e.homes.claude)),
        ...(await HarnessImport.codexChats(e.homes.codex)),
      ]
      const imported = new Set(Object.keys((await HarnessImport.Ledger.read(e.buff.data)).chats))
      // #1253: диалоги, которые Claude Code вёл по просьбе самого Buff Code, — чаты, которые здесь уже есть.
      if (chats.some((chat) => chat.source === "claude" && !imported.has(HarnessImport.Ledger.chatKey(chat))))
        for (const id of await run_(ClaudeOwn.all(db, kv)))
          imported.add(HarnessImport.Ledger.chatKey({ source: "claude", id }))
      return { env: e, scanned: await HarnessImport.scanMachine(e, chats, imported) }
    }
    const open = await project(where.directory)
    return {
      env: e,
      scanned: open ? await HarnessImport.scanProject(e, open) : { scope: "project" as const, groups: [] },
    }
  }

  const answerOf = async (where: Where, projectID: string | undefined) => {
    const stored = await answers()
    return where.scope === "machine"
      ? stored.machine
      : projectID
        ? (stored.projects[projectID] ?? "unanswered")
        : "unanswered"
  }

  let answering: Promise<unknown> = Promise.resolve()
  const answer = (scope: BuffHarnessImport.Scope, projectID: string | undefined, value: BuffHarnessImport.Answer) => {
    const next = answering.then(async () => {
      const stored = HarnessImport.answered(await answers(), scope, projectID, value)
      await run_(kv.set(ANSWERS, stored))
      emit({ type: "answered", scope, ...(projectID ? { projectID } : {}), answer: value })
    })
    answering = next.catch(() => undefined)
    return next
  }

  // Перенос чатов: один за другим; новый ждёт, пока кончится прежний.
  let current: BuffHarnessImport.Chats | null = null
  let chain: Promise<unknown> = Promise.resolve()
  const saveJob = (job: BuffHarnessImport.Chats) => {
    current = job
    void run_(kv.set(CHATS, job))
    emit({ type: "chats", job })
  }
  const startChats = (e: HarnessImport.Env, applied: HarnessImport.Applied): BuffHarnessImport.Chats | undefined => {
    if (!applied.chats.length) return undefined
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const job = HarnessImport.freshChats(id, applied.chats.length, applied.chatsBefore, Date.now())
    saveJob(job)
    const deps: HarnessImport.ChatDeps = {
      convert: HarnessImport.convertChat,
      importSession: (data) =>
        run_(
          transfer
            .import({
              data,
              location: { directory: AbsolutePath.make(data.info.location.directory) },
              keepUpdated: true,
            })
            .pipe(Effect.map((info) => info.id as string)),
        ),
      data: e.buff.data,
      home: e.homes.home,
      t: BuffLocale.t,
      now: () => Date.now(),
      save: saveJob,
    }
    chain = chain.then(() => HarnessImport.runChats(deps, job, applied.chats)).catch(() => undefined)
    return job
  }

  return {
    watch: (listener: Listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    scan: async (where: Where): Promise<BuffHarnessImport.Offer> => {
      const { scanned: found } = await scanned(where)
      return HarnessImport.offerOf(found, await answerOf(where, found.project?.id))
    },
    apply: async (where: Where, picked: readonly string[]): Promise<BuffHarnessImport.Result> => {
      const { env: e, scanned: found } = await scanned(where)
      const applied = await HarnessImport.apply(
        {
          env: e,
          resolveProject: async (directory) => {
            await run_(projects.resolve(AbsolutePath.make(directory)))
          },
        },
        found,
        new Set(picked),
      )
      if (applied.configChanged) await run_(BuffMcpPlugin.reread(bus))
      await answer(where.scope, found.project?.id, "imported")
      const chats = startChats(e, applied)
      return {
        scope: where.scope,
        ...(found.project ? { project: found.project.name } : {}),
        groups: applied.groups,
        ...(chats ? { chats } : {}),
      }
    },
    decline: async (where: Where) => {
      const open = where.scope === "project" ? await project(where.directory) : undefined
      if (where.scope === "project" && !open) return
      await answer(where.scope, open?.id, "declined")
    },
    state: async (where: Where): Promise<BuffHarnessImport.Answer> => {
      const open = where.scope === "project" ? await project(where.directory) : undefined
      return answerOf(where, open?.id)
    },
    /**
     * Buff (#1174): сессия Claude Code — чатом Buff Code, как она есть сейчас. Чат несёт отметку,
     * по которой Claude Code продолжит разговор ответвлением; сама сессия остаётся как была.
     * Возвращает чат и модель последнего ответа; сессии нет или она пуста — `undefined`.
     */
    continueClaude: async (session: string): Promise<{ sessionID: string; model?: string } | undefined> => {
      const e = env()
      const ref = await HarnessImport.claudeChat(e.homes.claude, session)
      if (!ref) return undefined
      const there = ref.cwd ? await realpath(ref.cwd).catch(() => undefined) : undefined
      const data = await HarnessImport.convertChat({
        ref,
        directory: there ?? e.homes.home,
        home: e.homes.home,
        untitled: BuffLocale.t("untitled chat"),
        empty: BuffLocale.t("the chat file is empty"),
      }).catch(() => undefined)
      if (!data) return undefined
      const info = await run_(
        transfer.import({
          data,
          location: { directory: AbsolutePath.make(data.info.location.directory) },
          keepUpdated: true,
        }),
      )
      // Общий перенос чатов этот уже не возьмёт второй раз.
      await HarnessImport.Ledger.write(e.buff.data, (ledger) => {
        ledger.chats[HarnessImport.Ledger.chatKey(ref)] = info.id
      })
      const model = data.messages.findLast((message) => message.type === "assistant")?.model?.id
      return { sessionID: info.id, ...(model ? { model } : {}) }
    },
    /** Идущий или последний перенос чатов; «идёт» из прошлого запуска процесса — прерван. */
    chats: async (): Promise<BuffHarnessImport.Chats | null> => {
      if (current) return current
      const stored = (await run_(kv.get(CHATS))) as BuffHarnessImport.Chats | undefined
      if (!stored) return null
      return stored.state === "running"
        ? {
            ...stored,
            state: "failed",
            error: BuffLocale.t("The transfer was interrupted: run it again to bring over the rest"),
          }
        : stored
    },
  }
})

export type Interface = Effect.Success<typeof make>

export class Service extends Context.Service<Service, Interface>()("@buff/HarnessImportService") {}

const layer = Layer.effect(Service, make)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, KV.node, SessionTransfer.node, Project.node, Global.node, Bus.node],
})
