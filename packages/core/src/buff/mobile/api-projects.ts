// Buff (#969, #999): проекты с телефона и из веба. Проект — папка и проект движка по ней. Новую
// папку в `~/projects` заводят и на облачной машине, и на своём компьютере (#999: как у лидеров —
// одно название, и проект готов; #1008: по желанию пояснение и инструкции); на своём компьютере проектом можно сделать и уже существующую
// папку дома. Удаляет папки только облачная машина — там дом человека и есть его хранилище.
import { mkdir, readdir, rm, stat } from "node:fs/promises"
import path from "node:path"
import { BuffFolder } from "@opencode/schema/buff-folder"
import { BuffProjectSlug } from "@opencode/schema/buff-project-slug"
import { data, isChatFolder, projectName, str, type Kit, type Ops, type ProjectRow } from "./api-kit.js"
import { projectsRoot } from "./api-machine.js"
import { insideHome } from "./api-storage.js"
import { phoneRefusal } from "./refusal.js"

interface SessionRow {
  id: string
  parentID?: string
}

const shown = (p: ProjectRow) => ({
  id: p.id,
  name: projectName(p),
  ...(p.icon?.color ? { color: p.icon.color } : {}),
  ...(p.description ? { description: p.description } : {}),
  directory: p.canonical,
})

export function projectOps(
  kit: Kit,
  /** Что страница проекта говорит сверх проекта и числа чатов: инструкции и память. */
  home: (directory: string) => Promise<Record<string, unknown>> = async () => ({}),
  /** Инструкции нового проекта (#1008) — в его файл инструкций. */
  instruct: (directory: string, text: string) => Promise<void> = async () => undefined,
): Ops {
  const root = projectsRoot(kit.machine)
  const cloudOnly = () => {
    if (!kit.machine.cloud) throw phoneRefusal("Available in Buff with an account only")
  }
  // Проект, который можно менять: не дом машины (чаты вне проектов — не проект).
  const own = async (args: Record<string, unknown>) => {
    const p = await kit.project(str(args, "project"))
    if (p.id === (await kit.home()).project || isChatFolder(kit.machine, p.canonical))
      throw phoneRefusal("Chats outside projects are not a project to change")
    return p
  }
  // Все сессии проекта, страница за страницей: и сабагенты, и архивные.
  const sessionsOf = async (project: string) => {
    const all: SessionRow[] = []
    let cursor: string | undefined
    do {
      const page = (await kit.call("GET", "/api/session", {
        query: { project, limit: 200, order: "desc", ...(cursor ? { cursor } : {}) },
      })) as { data?: SessionRow[]; cursor?: { next?: string } }
      const rows = page.data ?? []
      all.push(...rows)
      cursor = rows.length ? page.cursor?.next : undefined
    } while (cursor)
    return all
  }
  const patch = async (id: string, args: Record<string, unknown>) => {
    const name = typeof args.name === "string" ? args.name.trim() : undefined
    const color = typeof args.color === "string" ? args.color.trim() : undefined
    // Пояснение (#1008): пустое — стирает.
    const description = typeof args.description === "string" ? args.description.trim() : undefined
    return (await kit.call("PATCH", `/api/project/${encodeURIComponent(id)}`, {
      body: {
        ...(name ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(color !== undefined ? { icon: { color } } : {}),
      },
    })) as ProjectRow
  }
  /** Проект движка по папке; null — папка часть чужого проекта (дом сам стал репозиторием). */
  const projectAt = async (directory: string) => {
    const at = (await kit
      .call("GET", "/api/location", { query: { "location[directory]": directory } })
      .catch(() => undefined)) as { project?: { id: string; canonical: string } } | undefined
    return at?.project && at.project.canonical === directory ? at.project : null
  }
  return {
    "project.create": async (args) => {
      const name = str(args, "name")
      await mkdir(root, { recursive: true })
      const directory = path.join(root, BuffProjectSlug.of(name, await readdir(root)))
      await mkdir(directory)
      // Проект движка — по папке. Если дом человека сам стал репозиторием, любая папка в нём —
      // часть того же проекта: отдельного не получится, и папка не остаётся.
      const at = await projectAt(directory)
      if (!at) {
        await rm(directory, { recursive: true, force: true })
        throw phoneRefusal(
          "A project cannot be made here: the home folder is itself a repository, and every folder inside belongs to it",
        )
      }
      const made = shown({ ...(await patch(at.id, { ...args, name })), canonical: directory })
      // Инструкции (#1008) — сразу в файл проекта, как из раздела «Инструкции».
      const instructions = typeof args.instructions === "string" ? args.instructions.trim() : ""
      if (instructions) await instruct(directory, instructions)
      return { project: made }
    },
    // Папки дома для «Открыть существующую папку» (#999): только папки, без скрытых, по имени.
    "folders.list": async (args) => {
      const given = typeof args.path === "string" ? args.path : ""
      const whole = insideHome(kit.machine.home, given || ".")
      if (!whole) throw phoneRefusal("Only inside your home folder")
      const entries = await readdir(whole, { withFileTypes: true }).catch(() => {
        throw phoneRefusal("No such folder")
      })
      const folders = entries
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name)
        .toSorted((a, b) => a.localeCompare(b))
      // #1235: телефон ходит по пути через `/` — и на Windows.
      return { path: BuffFolder.slashed(kit.machine.home, path.relative(kit.machine.home, whole)), folders }
    },
    // Существующая папка дома — проектом (#999); уже проект — он и есть, ничего не меняется.
    "project.open": async (args) => {
      const whole = insideHome(kit.machine.home, str(args, "path"))
      if (!whole || whole === kit.machine.home) throw phoneRefusal("Choose a folder inside your home folder")
      if (!(await stat(whole).catch(() => undefined))?.isDirectory()) throw phoneRefusal("No such folder")
      const at = await projectAt(whole)
      if (!at) throw phoneRefusal("This folder belongs to another project: open that one")
      const known = (await kit.call("GET", "/api/project")) as ProjectRow[]
      return { project: shown(known.find((p) => p.id === at.id) ?? { id: at.id, canonical: whole } as ProjectRow) }
    },
    // Название, пояснение и цвет; папка не переименовывается — на неё ссылаются чаты.
    "project.update": async (args) => {
      const p = await own(args)
      return { project: shown({ ...(await patch(p.id, args)), canonical: p.canonical }) }
    },
    "project.get": async (args) => {
      const p = await kit.project(str(args, "project"))
      // Память не прочиталась — страница проекта всё равно открывается.
      const [sessions, more] = await Promise.all([sessionsOf(p.id), home(p.canonical).catch(() => ({}))])
      return { project: shown(p), chats: sessions.filter((s) => !s.parentID).length, ...more }
    },
    // Проект уходит вместе с папкой. Его чаты — по выбору человека: удалить или оставить вне
    // проектов (тогда они сначала переносятся в дом машины). Работающий чат останавливает удаление.
    "project.remove": async (args) => {
      cloudOnly()
      const p = await own(args)
      if (path.dirname(p.canonical) !== root) throw phoneRefusal("Only a project made here can be removed here")
      if (args.chats !== "delete" && args.chats !== "keep")
        throw phoneRefusal("Choose what happens to the project's chats: delete or keep")
      const [sessions, active, home] = await Promise.all([
        sessionsOf(p.id),
        kit.call("GET", "/api/session/active").then(
          (r) => new Set(Object.keys(data<Record<string, unknown>>(r) ?? {})),
          () => new Set<string>(),
        ),
        kit.home(),
      ])
      if (sessions.some((s) => active.has(s.id)))
        throw phoneRefusal("The chat is working — wait for it to finish or stop it")
      // Сначала основные чаты: сервер удаляет чат вместе с его сабагентами.
      const ordered = [...sessions.filter((s) => !s.parentID), ...sessions.filter((s) => s.parentID)]
      // #1049: на облачной машине оставленный чат — в своей новой папке, как любой чат вне проектов;
      // его сабагенты — с ним.
      const folderOf = new Map<string, string>()
      for (const s of args.chats === "keep" ? ordered : ordered.filter((x) => !x.parentID)) {
        if (args.chats !== "keep") {
          await kit.call("DELETE", `/api/session/${s.id}`)
          continue
        }
        const directory = s.parentID
          ? (folderOf.get(s.parentID) ?? home.directory)
          : (await kit.looseChat()).canonical
        folderOf.set(s.id, directory)
        await kit.call("POST", `/api/session/${s.id}/move`, { body: { directory } })
      }
      await kit.call("DELETE", `/api/project/${encodeURIComponent(p.id)}`)
      await rm(p.canonical, { recursive: true, force: true })
      return {}
    },
  }
}
