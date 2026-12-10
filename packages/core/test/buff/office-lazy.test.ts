// Ленивые инструменты Office (#1126): 12 инструментов Word, Excel и PowerPoint занимают в каждом
// запросе около 7 тыс. токенов. Чат видит инструменты приложения, только когда загрузил его навык.
import { describe, expect, test } from "bun:test"
import { BuffOfficeLazy } from "@opencode/core/buff/office-lazy"

const TOOLS = ["read", "skill", "word_read", "word_run", "excel_read", "excel_check", "powerpoint_run", "wordcount"]
const ALL = new Set(["word", "excel", "powerpoint"])

describe("ленивые инструменты Office (#1126)", () => {
  test("чат, не загружавший навыки, не видит инструментов Office", () => {
    expect(BuffOfficeLazy.hidden(TOOLS, ALL, new Set())).toEqual([
      "word_read",
      "word_run",
      "excel_read",
      "excel_check",
      "powerpoint_run",
    ])
  })

  test("загруженный навык открывает инструменты только своего приложения", () => {
    expect(BuffOfficeLazy.hidden(TOOLS, ALL, new Set(["excel"]))).toEqual(["word_read", "word_run", "powerpoint_run"])
  })

  test("свой сервер человека с именем приложения не прячется", () => {
    expect(BuffOfficeLazy.hidden(TOOLS, new Set(["word"]), new Set())).toEqual(["word_read", "word_run"])
  })

  test("загрузка навыка читается из истории чата: после перезапуска инструменты на месте", () => {
    const messages = [
      { content: [{ type: "text", text: "сделай таблицу" }] },
      {
        content: [
          { type: "tool-call", name: "skill", input: { id: "excel" } },
          { type: "tool-call", name: "skill", input: { id: "frontend-design" } },
          { type: "tool-call", name: "read", input: { id: "word" } },
        ],
      },
    ]
    expect(BuffOfficeLazy.loaded(messages)).toEqual(["excel"])
  })

  test("память о чате: навык, загруженный в одном чате, не открывает другой", () => {
    const lazy = BuffOfficeLazy.make()
    lazy.open("s1", "word")
    expect(lazy.hidden("s1", TOOLS, ALL, [])).toEqual(["excel_read", "excel_check", "powerpoint_run"])
    expect(lazy.hidden("s2", TOOLS, ALL, [])).toContain("word_read")
  })

  test("навык, найденный в истории, запоминается и после пересказа истории", () => {
    const lazy = BuffOfficeLazy.make()
    const history = [{ content: [{ type: "tool-call", name: "skill", input: { id: "powerpoint" } }] }]
    expect(lazy.hidden("s1", TOOLS, ALL, history)).not.toContain("powerpoint_run")
    expect(lazy.hidden("s1", TOOLS, ALL, [])).not.toContain("powerpoint_run")
  })

  test("чужой навык и неудачная загрузка ничего не открывают", () => {
    const lazy = BuffOfficeLazy.make()
    lazy.open("s1", "docx")
    expect(lazy.hidden("s1", TOOLS, ALL, [])).toContain("word_read")
  })

  // #1128: сервер приложения — процесс Buff Code; три процесса в каждой открытой папке ни к чему,
  // а запуск сервера ещё и подключал рабочее пространство папки до первого запроса модели.
  test("загруженные навыки читаются и из сохранённой истории чата — по ней сервер поднимается после перезапуска", () => {
    const entries = [
      { type: "user", text: "сделай отчёт" },
      {
        type: "assistant",
        content: [
          { type: "text", text: "…" },
          { type: "tool", name: "skill", state: { status: "completed", input: { id: "word" } } },
          { type: "tool", name: "skill", state: { status: "error", input: { id: "excel" } } },
          { type: "tool", name: "skill", state: { status: "completed", input: { id: "pdf" } } },
        ],
      },
    ]
    expect(BuffOfficeLazy.loadedIn(entries)).toEqual(["word"])
  })

  test("запуск сервера закончен, когда его инструменты в реестре — или сервер отказал", () => {
    const connected = [{ name: "word", status: { status: "connected" } }]
    expect(BuffOfficeLazy.started(["read", "word_read"], connected, "word")).toBe(true)
    // Подключился, но инструменты ещё не в реестре — следующий запрос модели ушёл бы без них.
    expect(BuffOfficeLazy.started(["read"], connected, "word")).toBe(false)
    expect(BuffOfficeLazy.started(["read"], [{ name: "word", status: { status: "pending" } }], "word")).toBe(false)
    expect(BuffOfficeLazy.started(["read"], [], "word")).toBe(false)
    expect(BuffOfficeLazy.started(["read"], [{ name: "word", status: { status: "failed" } }], "word")).toBe(true)
  })
})
