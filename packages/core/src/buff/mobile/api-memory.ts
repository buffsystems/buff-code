// Buff (#969): инструкции и память для веб-клиента. Инструкции — файлы AGENTS.md: личные (аккаунт)
// и проекта; клиенту доступны только эти два места. Память — записи в каталогах памяти (#1137): их
// сохраняет агент (`memory_save`), а человек видит списком, дописывает, правит, удаляет и
// выключает — целиком, по области, или память аккаунта в одном проекте. Запись для клиента —
// заметка, `text` — её описание. Хранит движок (`buff.memory`): здесь только команды клиента.
import type { BuffMemory } from "@opencode/schema/buff-memory"
import { rpc, str, type Kit, type Ops } from "./api-kit.js"
import { phoneRefusal } from "./refusal.js"

type Scope = "account" | "project"
interface Listed {
  enabled: boolean
  files: BuffMemory.File[]
  notes?: { account: { path: string; enabled: boolean }; project?: { path: string; enabled: boolean } }
}
type Notes = { notes: BuffMemory.Note[]; over?: boolean }

/** Команды памяти и то, что о памяти проекта говорит его страница (`project.get`). */
export function memoryOps(kit: Kit): {
  ops: Ops
  projectHome: (directory: string) => Promise<Record<string, unknown>>
  /** Инструкции нового проекта (#1008): пишутся в его файл, как из раздела «Инструкции». */
  projectInstructions: (directory: string, text: string) => Promise<void>
} {
  const scopeOf = (args: Record<string, unknown>): Scope => {
    if (args.scope === "account" || args.scope === "project") return args.scope
    throw phoneRefusal("The scope is account or project")
  }
  // Где лежит область: аккаунт — в доме машины, проект — в своей папке.
  const directoryOf = async (scope: Scope, args: Record<string, unknown>) =>
    scope === "account" ? (await kit.home()).directory : (await kit.project(str(args, "project"))).canonical
  const list = (directory: string) => rpc<Listed>(kit, directory, "buff.memory", "list")
  const read = async (directory: string, path: string) =>
    (await rpc<{ text: string }>(kit, directory, "buff.memory", "read", { path }))?.text ?? ""
  const write = (directory: string, path: string, text: string) =>
    rpc(kit, directory, "buff.memory", "write", { path, text })

  // Файл инструкций области: личный — у пользователя, проекта — в его корне.
  const instructionsOf = async (scope: Scope, args: Record<string, unknown>) => {
    const directory = await directoryOf(scope, args)
    const wanted = scope === "account" ? "user" : "project"
    const file = (await list(directory)).files.find((item) => item.scope === wanted && !item.notes)
    if (!file) throw phoneRefusal("Instructions are unavailable here")
    return { directory, file }
  }
  const shownInstructions = async (directory: string, file: BuffMemory.File) => ({
    text: file.exists ? await read(directory, file.path) : "",
    ...(file.exists && file.modified !== undefined ? { modified: file.modified } : {}),
  })
  // Записи памяти каталога: аккаунта и — в проекте — проекта.
  const notesIn = (directory: string) =>
    rpc<{ account: Notes; project?: Notes }>(kit, directory, "buff.memory", "notes")
  // Оглавление области — и когда его ещё нет: его включают и выключают.
  const notesFile = async (scope: Scope, directory: string) => {
    const file = (await list(directory)).notes?.[scope]
    if (!file) throw phoneRefusal("Memory notes are unavailable here")
    return file
  }
  const shownNotes = (notes: Notes | undefined, enabled: boolean) => ({
    enabled,
    notes: [...(notes?.notes ?? [])],
    // Записей больше, чем попадает в чат: клиент говорит об этом над списком.
    ...(notes?.over ? { over: true } : {}),
  })
  // Перемена записи: ответ — записи области после неё.
  const change = async (args: Record<string, unknown>, method: string, input: Record<string, unknown>) => {
    const scope = scopeOf(args)
    const directory = await directoryOf(scope, args)
    await notesFile(scope, directory)
    const done = await rpc<{ note?: BuffMemory.Note }>(kit, directory, "buff.memory", method, { scope, ...input })
    if (!done?.note) throw phoneRefusal("No such note")
    return { notes: (await notesIn(directory))[scope]?.notes ?? [] }
  }
  /** Состояние памяти проекта для его страницы. */
  const projectMemory = async (directory: string) => {
    const listed = await list(directory)
    const file = listed.notes?.project
    const notes = file ? (await notesIn(directory)).project : undefined
    const account = await rpc<{ on: boolean }>(kit, directory, "buff.memory", "useAccount", {})
    return { listed, notes, enabled: file?.enabled ?? true, useAccount: account?.on ?? true }
  }
  // Страница проекта: к проекту и числу чатов — его инструкции и состояние памяти.
  const projectHome = async (directory: string) => {
    const memory = await projectMemory(directory)
    const file = memory.listed.files.find((item) => item.scope === "project" && !item.notes)
    return {
      instructions: file ? await shownInstructions(directory, file) : { text: "" },
      memory: {
        enabled: memory.listed.enabled && memory.enabled,
        useAccount: memory.useAccount,
        notes: memory.notes?.notes.length ?? 0,
      },
    }
  }
  const projectInstructions = async (directory: string, text: string) => {
    const file = (await list(directory)).files.find((item) => item.scope === "project" && !item.notes)
    if (!file) throw phoneRefusal("Instructions are unavailable here")
    await write(directory, file.path, text)
  }
  const ops: Ops = {
    "instructions.get": async (args) => {
      const at = await instructionsOf(scopeOf(args), args)
      return shownInstructions(at.directory, at.file)
    },
    "instructions.set": async (args) => {
      const scope = scopeOf(args)
      const at = await instructionsOf(scope, args)
      await write(at.directory, at.file.path, typeof args.text === "string" ? args.text : "")
      const fresh = await instructionsOf(scope, args)
      return shownInstructions(fresh.directory, fresh.file)
    },
    // Выключатель: без области — вся память (и инструкции, и заметки); с областью — её заметки.
    "memory.enable": async (args) => {
      const enabled = args.enabled === true
      if (args.scope === undefined) {
        await rpc(kit, (await kit.home()).directory, "buff.memory", "enable", { enabled })
        return {}
      }
      const scope = scopeOf(args)
      const directory = await directoryOf(scope, args)
      await rpc(kit, directory, "buff.memory", "enable", { path: (await notesFile(scope, directory)).path, enabled })
      return {}
    },
    "memory.list": async (args) => {
      const directory = (await kit.home()).directory
      const [listed, account] = [await list(directory), await notesIn(directory)]
      const file = await notesFile("account", directory)
      const project =
        typeof args.project === "string" && args.project
          ? await projectMemory((await kit.project(args.project)).canonical)
          : undefined
      return {
        enabled: listed.enabled,
        account: shownNotes(account.account, file.enabled),
        ...(project
          ? { project: { ...shownNotes(project.notes, project.enabled), useAccount: project.useAccount } }
          : {}),
      }
    },
    "memory.note.add": async (args) => change(args, "noteAdd", { text: str(args, "text") }),
    // Правится описание; текст записи остаётся прежним.
    "memory.note.edit": async (args) => change(args, "noteEdit", { id: str(args, "id"), text: str(args, "text") }),
    "memory.note.remove": async (args) => change(args, "noteRemove", { id: str(args, "id") }),
    "memory.useAccount": async (args) => {
      const directory = (await kit.project(str(args, "project"))).canonical
      await rpc(kit, directory, "buff.memory", "useAccount", { on: args.on === true })
      return {}
    },
  }
  return { ops, projectHome, projectInstructions }
}
