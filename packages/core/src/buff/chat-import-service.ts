export * as BuffChatImportService from "./chat-import-service.js"

import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { BuffChatImport } from "@opencode/schema/buff-chat-import"
import { BuffMemoryNotes } from "@opencode/schema/buff-memory-notes"
import { BuffProjectSlug } from "@opencode/schema/buff-project-slug"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Global } from "@opencode/util/global"
import { KV } from "../kv.js"
import { Project } from "../project.js"
import { AbsolutePath } from "../schema.js"
import { Session } from "../session.js"
import { SessionSchema } from "../session/schema.js"
import { SessionTransfer } from "../session/transfer.js"
import { openArchive } from "./chat-import/archive.js"
import { uploads, UploadError, type Part } from "./chat-import/uploads.js"
import { pastedNotes } from "./chat-import/pasted.js"
import promptEn from "./prompts/chat-import-memory.en.md" with { type: "text" }
import promptRu from "./prompts/chat-import-memory.ru.md" with { type: "text" }
import { fresh, run, type Deps, type Trail } from "./chat-import/run.js"
import { BuffLocale } from "./locale.js"
import { BuffMemoryFiles } from "./memory-files.js"
import { BuffMemoryTool } from "./memory-tool.js"
import { machineOf, projectsRoot } from "./mobile/api-machine.js"
import { phoneRefusal } from "./mobile/refusal.js"

/**
 * Импорт переписок из других ИИ-сервисов (#973) — одна служба на процесс: записи импортов в KV,
 * ход импорта (`chat-import/run.ts`) — в фоне, его изменения слушают плагин каталога (RPC окна и
 * консоли) и команды телефона. Чаты — через перенос сессий движка, проекты — папками в
 * `~/projects`, как их заводит «Новый проект» (#999), память — заметками аккаунта.
 */

const KEY = "buff.chatImport"
interface Stored {
  records: BuffChatImport.Import[]
  trails: Record<string, Trail & { projects?: { key: string; source: string; id: string; directory: string }[] }>
}

type Listener = (change: BuffChatImport.Import | { id: string; removed: true }) => void

const make = Effect.gen(function* () {
  const kv = yield* KV.Service
  const sessions = yield* Session.Service
  const transfer = yield* SessionTransfer.Service
  const projects = yield* Project.Service
  const global = yield* Global.Service
  const machine = machineOf(process.env, process.env.OPENCODE_TEST_HOME ?? global.home)
  const run_ = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect as Effect.Effect<A>)
  const listeners = new Set<Listener>()
  const emit: Listener = (change) => listeners.forEach((l) => l(change))
  const filesRoot = path.join(global.data, "chat-import")
  const parts = uploads(path.join(global.tmp, "chat-import"), () => machine.limits.importMaxBytes)
  // Отказ загрузки — словами для человека, как остальные отказы машины.
  const refusing = <A>(body: Promise<A>) =>
    body.catch((err: unknown) => {
      throw err instanceof UploadError ? phoneRefusal(err.source, err.params) : err
    })

  // Записи меняет и ход импорта, и удаление: одна очередь, чтобы не потерять запись.
  let queue: Promise<unknown> = Promise.resolve()
  const read = async (): Promise<Stored> => {
    const got = (await run_(kv.get(KEY))) as Stored | undefined
    return { records: got?.records ?? [], trails: got?.trails ?? {} }
  }
  const change = <A>(body: (stored: Stored) => A | Promise<A>): Promise<A> => {
    const next = queue.then(async () => {
      const stored = await read()
      const out = await body(stored)
      await run_(kv.set(KEY, JSON.parse(JSON.stringify(stored))))
      return out
    })
    queue = next.catch(() => undefined)
    return next
  }

  const accountNotes = () =>
    BuffMemoryFiles.notes(
      BuffMemoryFiles.places({ user: global.config, root: machine.home, directory: machine.home, home: machine.home }),
    ).account
  const addNotes = async (importID: string, texts: readonly string[]) => {
    const file = accountNotes()
    const previous = await BuffMemoryTool.read(file)
    let notes = BuffMemoryNotes.parse(previous)
    const have = new Set(notes.map((n) => BuffMemoryNotes.clean(n.text)))
    const ids: string[] = []
    const at = new Date().toISOString()
    for (const text of texts) {
      const clean = BuffMemoryNotes.clean(text)
      if (!clean || have.has(clean)) continue
      have.add(clean)
      const id = `imp-${importID}-${ids.length + 1}`
      notes = BuffMemoryNotes.add(notes, clean, { id, at })
      ids.push(id)
    }
    if (ids.length) await BuffMemoryTool.write(file, previous, notes)
    return ids
  }

  // Проект источника — папка в ~/projects с его документами и инструкциями (AGENTS.md).
  const makeProject: Deps["project"] = async (input) => {
    const stored = await read()
    const before = Object.values(stored.trails)
      .flatMap((t) => t.projects ?? [])
      .find((p) => p.source === input.source && p.key === input.key)
    if (before && (await stat(before.directory).catch(() => undefined))?.isDirectory()) {
      const known = (await run_(projects.list())).find((p) => p.id === before.id)
      if (known) return { id: known.id, name: known.name ?? input.name, directory: before.directory, created: false }
    }
    const root = projectsRoot(machine)
    await mkdir(root, { recursive: true })
    const directory = path.join(root, BuffProjectSlug.of(input.name, await readdir(root)))
    await mkdir(directory)
    const resolved = await run_(projects.resolve(AbsolutePath.make(directory)))
    // Дом человека сам стал репозиторием: отдельного проекта не получится — чаты пойдут в личные.
    if (resolved.directory !== directory) {
      await rm(directory, { recursive: true, force: true })
      return undefined
    }
    if (input.instructions) await writeFile(path.join(directory, "AGENTS.md"), input.instructions.trim() + "\n")
    // Документы — под своими именами; имя занято — с номером.
    const taken = new Set<string>(["agents.md"])
    for (const doc of input.docs) {
      const base =
        doc.name
          .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
          .replace(/^\.+/, "")
          .trim() || "document.md"
      const named = base.includes(".") ? base : `${base}.md`
      const dot = named.lastIndexOf(".")
      let name = named
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${named.slice(0, dot)} (${n})${named.slice(dot)}`
      taken.add(name.toLowerCase())
      await writeFile(path.join(directory, name), doc.text)
    }
    const updated = await run_(projects.update({ projectID: resolved.id, name: input.name }))
    return { id: updated.id, name: input.name, directory, created: true }
  }

  const deps = (importID: string, trailProjects: NonNullable<Stored["trails"][string]["projects"]>): Deps => ({
    open: openArchive,
    known: async (source) => {
      const stored = await read()
      const ids = new Set(stored.records.filter((r) => r.source === source).map((r) => r.id))
      return new Set(
        Object.entries(stored.trails).flatMap(([id, t]) => (ids.has(id) ? t.sessions.map((s) => s.key) : [])),
      )
    },
    project: async (input) => {
      const made = await makeProject(input)
      if (made?.created)
        trailProjects.push({ key: input.key, source: input.source, id: made.id, directory: made.directory })
      return made
    },
    home: machine.home,
    saveFile: async (id, chat, name, bytes) => {
      const dir = path.join(filesRoot, id, String(chat))
      await mkdir(dir, { recursive: true })
      const whole = path.join(dir, path.basename(name))
      await writeFile(whole, bytes)
      return whole
    },
    importSession: async (data) =>
      run_(
        transfer
          .import({ data, location: { directory: AbsolutePath.make(data.info.location.directory) }, keepUpdated: true })
          .pipe(Effect.map((info) => info.id as string)),
      ),
    addNotes,
    save: (record, trail) =>
      change((stored) => {
        const at = stored.records.findIndex((r) => r.id === record.id)
        if (at >= 0) stored.records[at] = record
        else stored.records.unshift(record)
        stored.trails[record.id] = { ...trail, projects: trailProjects }
      }).then(() => emit(record)),
    t: (text, params) => BuffLocale.t(text, params),
    now: () => Date.now(),
  })

  // Проект могли переименовать после импорта: запись показывает его имя сейчас, а проект без имени,
  // которому человек дал имя, больше не просит назвать его.
  const current = async (records: BuffChatImport.Import[]): Promise<BuffChatImport.Import[]> => {
    if (!records.some((r) => r.projects.length)) return records
    const names = new Map((await run_(projects.list())).map((p) => [p.id as string, p.name]))
    return records.map((r) => ({
      ...r,
      projects: r.projects.map((p) => {
        const name = names.get(p.id)?.trim()
        return name && name !== p.name ? { ...p, name, unnamed: false } : p
      }),
    }))
  }
  const get = async (id: string) => {
    const found = (await read()).records.find((r) => r.id === id)
    if (!found) throw phoneRefusal("No such import")
    return (await current([found]))[0]!
  }

  return {
    watch: (listener: Listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    list: async () => current((await read()).records),
    get,
    upload: (part: Part) => refusing(parts.put(part)),
    /** Архив с диска машины (`path`) или загруженный частями (`upload`, его файл удаляется после). */
    start: async (input: { path?: string; upload?: string }) => {
      const file = input.upload ? await refusing(parts.take(input.upload)) : input.path
      if (!file || !(await stat(file).catch(() => undefined))?.isFile()) throw phoneRefusal("No such file")
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      const record = fresh(id, path.basename(file), Date.now())
      const trailProjects: NonNullable<Stored["trails"][string]["projects"]> = []
      const d = deps(id, trailProjects)
      await d.save(record, { sessions: [], notes: [] })
      void run(d, record, file).finally(() => (input.upload ? rm(file, { force: true }) : undefined))
      return record
    },
    remove: async (id: string) => {
      const record = await get(id)
      if (record.state === "running") throw phoneRefusal("The import is still running — wait for it to finish")
      const trail = (await read()).trails[id] ?? { sessions: [], notes: [] }
      for (const s of trail.sessions)
        await run_(sessions.remove(SessionSchema.ID.make(s.id)).pipe(Effect.catch(() => Effect.void)))
      // Проект, заведённый импортом, уходит, только если других чатов в нём не осталось.
      for (const p of trail.projects ?? []) {
        const left = await run_(sessions.list({ project: p.id as Project.ID, limit: 1 }))
        if (left.data.length) continue
        await run_(projects.remove(p.id as Project.ID).pipe(Effect.catch(() => Effect.void)))
        await rm(p.directory, { recursive: true, force: true })
      }
      if (trail.notes.length) {
        const file = accountNotes()
        const previous = await BuffMemoryTool.read(file)
        const kept = BuffMemoryNotes.parse(previous).filter((n) => !trail.notes.includes(n.id))
        await BuffMemoryTool.write(file, previous, kept)
      }
      await rm(path.join(filesRoot, id), { recursive: true, force: true })
      await change((stored) => {
        stored.records = stored.records.filter((r) => r.id !== id)
        delete stored.trails[id]
      })
      emit({ id, removed: true })
    },
    /** Промпт для старого сервиса — на языке человека: тем же языком придут и заметки. */
    memoryPrompt: () => (BuffLocale.current() === "ru" ? promptRu : promptEn).trim(),
    memoryAdd: async (text: string) => {
      const notes = pastedNotes(text, [promptRu, promptEn])
      if (!text.trim()) throw phoneRefusal("Paste the list the other assistant answered with")
      const ids = await addNotes(`m${Date.now().toString(36)}`, notes)
      return { added: ids.length }
    },
  }
})

export type Interface = Omit<Effect.Success<typeof make>, never>

export class Service extends Context.Service<Service, Interface>()("@buff/ChatImportService") {}

const layer = Layer.effect(Service, make)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [KV.node, Session.node, SessionTransfer.node, Project.node, Global.node],
})
