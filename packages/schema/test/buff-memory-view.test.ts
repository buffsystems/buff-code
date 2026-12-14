// Память для человека (#1137): слова окна и консоли в /memory и строка хода о памяти.
import { describe, expect, test } from "bun:test"
import { BuffI18n } from "../src/buff-i18n.js"
import { memory } from "../src/buff-i18n/ru-memory.js"
import { BuffMemoryView } from "../src/buff-memory-view.js"

const ru: BuffI18n.T = (text, params) => BuffI18n.t("ru", text, params)

describe("files", () => {
  test("a person reads «чат», never «сессия», in every memory string", () => {
    for (const [english, russian] of Object.entries(memory)) {
      expect(russian).not.toMatch(/сесси/i)
      expect(english).not.toMatch(/session/i)
    }
  })

  test("an instruction file that did not come by itself says where it came from", () => {
    expect(BuffMemoryView.fileKind({})).toBeUndefined()
    expect(BuffMemoryView.fileKind({ kind: "import", from: "/p/AGENTS.md" }, ru)).toBe("подключён из /p/AGENTS.md")
    expect(BuffMemoryView.fileKind({ kind: "rule", paths: ["web/**", "*.css"] }, ru)).toBe("правило для web/**, *.css")
    expect(BuffMemoryView.fileKind({ kind: "rule" })).toBe("rule for every chat")
  })

  test("the folder of a memory index, on either kind of path", () => {
    expect(BuffMemoryView.folder("/home/me/.config/buff/memory/MEMORY.md")).toBe("/home/me/.config/buff/memory")
    expect(BuffMemoryView.folder("C:\\Users\\me\\memory\\MEMORY.md")).toBe("C:\\Users\\me\\memory")
  })
})

// #1137, spec §6.10, §6.12, §8.7: what /memory and a turn say about memory.
describe("/memory and the turn line", () => {
  const ruN: BuffI18n.N = (count, forms, params) => BuffI18n.n("ru", count, forms, params)

  test("a memory index says what it is; an instruction file of its own says nothing", () => {
    expect(BuffMemoryView.fileKind({ notes: true }, ru)).toBe(
      "оглавление памяти — рядом с ним модель сохраняет заметки",
    )
    expect(BuffMemoryView.fileKind({}, ru)).toBeUndefined()
  })

  test("the memory folder is the project's when there is one, else the account's", () => {
    const account = { path: "/home/u/.config/buff/memory/MEMORY.md" }
    expect(BuffMemoryView.memoryFolder({ account, project: { path: "/d/memory/shop-1/MEMORY.md" } })).toBe(
      "/d/memory/shop-1",
    )
    expect(BuffMemoryView.memoryFolder({ account })).toBe("/home/u/.config/buff/memory")
    expect(BuffMemoryView.memoryFolder(undefined)).toBeUndefined()
  })

  test("only the size warnings are shown, each in one line", () => {
    const shown = BuffMemoryView.sizeWarnings([
      { kind: "too-large", path: "/p/AGENTS.md" },
      { kind: "outside-link", path: "/p/x.md" },
      { kind: "startup-size", chars: 50000, limit: 40000 },
    ])
    expect(shown.map((item) => BuffMemoryView.warning(item, ru))).toEqual([
      "/p/AGENTS.md больше предела и не загружен",
      "инструкции, загруженные в начале чата, занимают 50000 знаков — больше 40000",
    ])
  })

  test("saved and recalled are counted from the turn's completed memory tool calls", () => {
    const tool = (memory: unknown, status = "completed") => ({ type: "tool", state: { status, metadata: { memory } } })
    const messages = [
      { id: "u1", type: "user" },
      { id: "a1", type: "assistant", content: [tool({ action: "saved" }), tool({ action: "read", notes: 2 })] },
      { id: "a2", type: "assistant", content: [tool({ action: "known" }), tool({ action: "updated" }), tool({ action: "saved" }, "error")] },
      { id: "a3", type: "assistant", content: [{ type: "text" }, tool({ action: "removed" })] },
      { id: "u2", type: "user" },
      { id: "a4", type: "assistant", content: [tool({ action: "read", notes: 1 })] },
    ]
    const turn = BuffMemoryView.turnRecords(BuffMemoryView.turnMessages(messages, "u1"))
    expect(BuffMemoryView.turnLine(turn)).toBe("Saved 3 memories · Recalled 2 memories")
    expect(BuffMemoryView.turnLine(turn, ruN)).toBe("Сохранены 3 заметки · Вспомнены 2 заметки")
    const next = BuffMemoryView.turnRecords(BuffMemoryView.turnMessages(messages, "u2"))
    expect(BuffMemoryView.turnLine(next)).toBe("Recalled 1 memory")
    expect(BuffMemoryView.turnLine(next, ruN)).toBe("Вспомнена 1 заметка")
    expect(BuffMemoryView.turnLine([])).toBeUndefined()
    expect(BuffMemoryView.turnMessages(messages, "missing")).toEqual([])
  })
})
