// /memory в консоли (#446, #1137, §6.12): файлы, выключатели, папка памяти, файлы вне проекта.
import { describe, expect, test } from "bun:test"
import { BuffMemoryFlow } from "../src/buff-memory-flow.js"
import type { BuffMcpFlow } from "../src/buff-mcp-flow.js"
import type { BuffMemory } from "../src/buff-memory.js"
import { BuffI18n } from "../src/buff-i18n.js"

const ru: BuffI18n.T = (text, params) => BuffI18n.t("ru", text, params)

function ui(answers: unknown[]) {
  const asked: string[] = []
  const next = (title: string) => {
    asked.push(title)
    return Promise.resolve(answers.shift())
  }
  const dialogs: BuffMcpFlow.Ui = {
    t: ru,
    select: (dialog) => next(dialog.title) as never,
    prompt: (dialog) => next(dialog.title) as Promise<string | undefined>,
    confirm: (dialog) => next(dialog.title) as Promise<boolean | undefined>,
  }
  return { dialogs, asked }
}

const now = 1_000_000_000_000
const files: BuffMemory.File[] = [
  { path: "/u/AGENTS.md", scope: "user", exists: true, modified: now - 60_000, enabled: true },
  { path: "/p/AGENTS.md", scope: "project", exists: false, enabled: true },
]
const state = { enabled: true, files }

describe("the menu", () => {
  test("the switch for all memory comes first, then the files with what is known about each", () => {
    expect(BuffMemoryFlow.menu(state, now, ru)).toEqual([
      { title: "Вся память: выключить", value: "all", description: "сейчас включена" },
      { title: "/u/AGENTS.md", value: "/u/AGENTS.md", description: "моя · изменён 1 мин назад" },
      {
        title: "/p/AGENTS.md",
        value: "/p/AGENTS.md",
        description: "проект · Файла ещё нет — он появится, когда вы его откроете.",
      },
    ])
  })

  test("a memory index says what it is", () => {
    const index = { path: "/m/MEMORY.md", scope: "project" as const, exists: true, modified: now - 60_000, enabled: true, notes: true }
    expect(BuffMemoryFlow.menu({ ...state, files: [index] }, now, ru)[1]!.description).toBe(
      "проект · оглавление памяти — рядом с ним модель сохраняет заметки · изменён 1 мин назад",
    )
  })

  test("the memory folder opens from the menu", async () => {
    const withFolder = { ...state, folder: "/d/memory/shop-1" }
    expect(BuffMemoryFlow.menu(withFolder, now, ru)[1]).toEqual({
      title: "Открыть папку памяти",
      value: "folder",
      description: "/d/memory/shop-1",
    })
    expect(await BuffMemoryFlow.run(ui(["folder"]).dialogs, withFolder, now)).toEqual({
      type: "folder",
      path: "/d/memory/shop-1",
    })
  })

  test("only the size warnings are shown, in one line", () => {
    const warned = {
      ...state,
      warnings: [
        { kind: "too-large" as const, path: "/p/AGENTS.md", limit: 4 },
        { kind: "startup-size" as const, chars: 50000, limit: 40000 },
        { kind: "outside-link" as const, path: "/p/.buff/rules/x.md" },
      ],
    }
    expect(BuffMemoryFlow.menu(warned, now, ru)[1]).toEqual({
      title: "Предупреждения (2)",
      value: "warnings",
      description:
        "/p/AGENTS.md больше предела и не загружен; инструкции, загруженные в начале чата, занимают 50000 знаков — больше 40000",
    })
  })
})

describe("what one can do", () => {
  test("switch all memory off", async () => {
    expect(await BuffMemoryFlow.run(ui(["all"]).dialogs, state, now)).toEqual({ type: "enable", enabled: false })
    expect(await BuffMemoryFlow.run(ui(["all"]).dialogs, { ...state, enabled: false }, now)).toEqual({
      type: "enable",
      enabled: true,
    })
  })

  test("a file that is not there yet is opened at once: opening creates it", async () => {
    const { dialogs, asked } = ui(["/p/AGENTS.md"])
    expect(await BuffMemoryFlow.run(dialogs, state, now)).toEqual({ type: "open", file: files[1] })
    expect(asked).toEqual(["Память"])
  })

  test("open a file in the editor", async () => {
    expect(await BuffMemoryFlow.run(ui(["/u/AGENTS.md", "open"]).dialogs, state, now)).toEqual({
      type: "open",
      file: files[0],
    })
  })

  test("add a note to a file", async () => {
    const { dialogs, asked } = ui(["/u/AGENTS.md", "note", " Тесты запускать через make test "])
    expect(await BuffMemoryFlow.run(dialogs, state, now)).toEqual({
      type: "note",
      path: "/u/AGENTS.md",
      text: "Тесты запускать через make test",
    })
    expect(asked).toEqual(["Память", "/u/AGENTS.md", "Заметка в память"])
  })

  test("switch one file off", async () => {
    expect(await BuffMemoryFlow.run(ui(["/u/AGENTS.md", "toggle"]).dialogs, state, now)).toEqual({
      type: "enable",
      path: "/u/AGENTS.md",
      enabled: false,
    })
  })

  test("a memory index is opened or switched, not appended to by hand", () => {
    expect(BuffMemoryFlow.actions(files[0]!).map((action) => action.value)).toEqual(["open", "note", "toggle"])
    expect(BuffMemoryFlow.actions({ ...files[0]!, notes: true }).map((action) => action.value)).toEqual([
      "open",
      "toggle",
    ])
  })

  test("an empty note or leaving a question changes nothing", async () => {
    expect(await BuffMemoryFlow.run(ui(["/u/AGENTS.md", "note", "  "]).dialogs, state, now)).toBeUndefined()
    expect(await BuffMemoryFlow.run(ui([undefined]).dialogs, state, now)).toBeUndefined()
    expect(await BuffMemoryFlow.run(ui(["/u/AGENTS.md", undefined]).dialogs, state, now)).toBeUndefined()
  })
})

test("a note goes to the end of the file as a list item", () => {
  expect(BuffMemoryFlow.withNote("", "Первое")).toBe("- Первое\n")
  expect(BuffMemoryFlow.withNote("# Правила\n\n- Раз", "Два")).toBe("# Правила\n\n- Раз\n- Два\n")
  expect(BuffMemoryFlow.withNote("Текст\n\n", "Заметка")).toBe("Текст\n\n- Заметка\n")
})

// #1137: файлы вне проекта, которые подключают его файлы инструкций, — решает человек.
describe("files a project imports from outside it", () => {
  const waiting = { ...state, imports: { state: "pending" as const, paths: ["/outside/team.md", "/home/u/x.md"] } }

  test("the menu shows them while they wait, and what was decided afterwards; nothing when there are none", () => {
    expect(BuffMemoryFlow.menu(waiting, now, ru)[1]).toEqual({
      title: "Файлы вне проекта: ждут решения (2)",
      value: "imports",
      description: "Ждут вашего решения — модель их пока не читает.",
    })
    expect(
      BuffMemoryFlow.menu({ ...waiting, imports: { ...waiting.imports, state: "declined" } }, now, ru)[1]!.title,
    ).toBe("Файлы вне проекта: не разрешены (2)")
    expect(
      BuffMemoryFlow.menu({ ...waiting, imports: { ...waiting.imports, state: "approved" } }, now, ru)[1]!.title,
    ).toBe("Файлы вне проекта: разрешены (2)")
    expect(
      BuffMemoryFlow.menu({ ...state, imports: { state: "none", paths: [] } }, now, ru).map((item) => item.value),
    ).not.toContain("imports")
  })

  test("picking it lists the files and asks: allow or not", async () => {
    const asked = ui(["imports", "approved"])
    expect(await BuffMemoryFlow.run(asked.dialogs, waiting, now)).toEqual({ type: "imports", decision: "approved" })
    expect(asked.asked[1]).toBe(
      "Инструкции проекта подключают файлы из-за его пределов:\n/outside/team.md\n/home/u/x.md",
    )
    expect(await BuffMemoryFlow.run(ui(["imports", "declined"]).dialogs, waiting, now)).toEqual({
      type: "imports",
      decision: "declined",
    })
    expect(await BuffMemoryFlow.run(ui(["imports", undefined]).dialogs, waiting, now)).toBeUndefined()
  })
})
