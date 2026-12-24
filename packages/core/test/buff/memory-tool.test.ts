// Инструменты памяти (#969, #1137): агент сохраняет запись в память проекта или аккаунта, меняет
// её, убирает и читает — оглавление или одну запись целиком; человек видит сделанное в ленте и
// может отменить.
import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { mkdtemp, readFile, readdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffMemoryStore } from "../../src/buff/memory-store"
import { BuffMemoryText } from "../../src/buff/memory-text"
import { BuffMemoryTool } from "../../src/buff/memory-tool"
import { BuffMemoryTools } from "../../src/buff/memory-tools"
import { BuffMemoryToolCall } from "../../src/buff/memory-tool-call"

const made = { id: "n9", at: "2026-11-25T10:00:00.000Z", chat: "ses_1" }
const fresh = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "memory-tool-"))
  return { account: path.join(dir, "config", "memory"), project: path.join(dir, "data", "memory", "shop") }
}
const fact = (scope: "project" | "account", name: string, description: string, body = "") => ({
  scope,
  type: scope === "project" ? ("project" as const) : ("user" as const),
  name,
  description,
  body,
})
const texts = async (dir: string, type: "user" | "project" = "user") =>
  (await BuffMemoryStore.entries({ dir, type })).map((entry) => entry.description)

test("a memory goes to the directory of its scope as a typed file, and comes back as the record the transcript shows", async () => {
  const dirs = await fresh()
  const body = "Цены всегда в рублях.\n**Why:** бухгалтерия считает в рублях.\n**How to apply:** в любых отчётах."
  const saved = await BuffMemoryTool.save(
    dirs,
    { scope: "project", type: "feedback", name: "prices-in-roubles", description: " Цены всегда в рублях ", body },
    made,
  )
  expect(saved).toEqual({
    record: {
      action: "saved",
      scope: "project",
      id: "n9",
      text: "Цены всегда в рублях",
      type: "feedback",
      name: "prices-in-roubles",
    },
    similar: [],
  })
  const file = await readFile(path.join(dirs.project, "prices-in-roubles.md"), "utf8")
  expect(file).toContain("type: feedback\nid: n9\nsaved: 2026-11-25T10:00:00.000Z\nchat: ses_1\nmodified: ")
  expect(file).toContain(body)
  expect(await readFile(path.join(dirs.project, "MEMORY.md"), "utf8")).toBe(
    "- [prices-in-roubles](prices-in-roubles.md) — Цены всегда в рублях\n",
  )
  await BuffMemoryTool.save(dirs, fact("account", "language", "Отвечать по-русски"), { ...made, id: "n10" })
  expect((await readdir(dirs.account)).sort()).toEqual(["MEMORY.md", "language.md"])
})

test("outside a project every memory is the account's; the same one twice is kept once; an empty one is refused", async () => {
  const dirs = { account: (await fresh()).account }
  expect((await BuffMemoryTool.save(dirs, fact("project", "fact", "Факт"), made)).record.scope).toBe("account")
  const again = await BuffMemoryTool.save(dirs, fact("account", "fact-again", "факт."), { ...made, id: "n11" })
  expect(again.record).toEqual({
    action: "known",
    scope: "account",
    id: "n9",
    text: "Факт",
    type: "project",
    name: "fact",
  })
  expect(BuffMemoryText.known(again.record)).toContain("Nothing was added")
  expect(BuffMemoryText.known(again.record)).toContain("memory_update")
  expect(await texts(dirs.account)).toEqual(["Факт"])
  await expect(BuffMemoryTool.save(dirs, fact("account", "x", "  "), made)).rejects.toThrow("Write the description")
})

test("a body that only repeats the description is not kept twice", async () => {
  const dirs = await fresh()
  await BuffMemoryTool.save(dirs, fact("account", "tables", "Любит таблицы", " Любит  таблицы "), made)
  expect((await BuffMemoryStore.entries({ dir: dirs.account, type: "user" }))[0]!.body).toBe("")
})

test("memories saved at once (parallel calls of one step) are all kept, a repeat among them once", async () => {
  const dirs = { account: (await fresh()).account }
  const notes = ["Зовут Ирина.", "Ведёт кофейню «Аллея».", "Зовут Ирина.", "Отчёты в рублях"]
  const saved = await Promise.all(
    notes.map((note, i) => BuffMemoryTool.save(dirs, fact("account", `note-${i}`, note), { ...made, id: `p${i}` })),
  )
  expect(await texts(dirs.account)).toEqual(["Зовут Ирина.", "Ведёт кофейню «Аллея».", "Отчёты в рублях"])
  expect(saved[2]!.record.id).toBe(saved[0]!.record.id)
})

const seeded = async () => {
  const dirs = await fresh()
  await BuffMemoryTool.save(
    dirs,
    fact(
      "project",
      "release-deadline",
      "Дедлайн релиза 5 марта 2026",
      "Дедлайн релиза 5 марта 2026.\n**Why:** выставка.",
    ),
    { ...made, id: "p1" },
  )
  await BuffMemoryTool.save(dirs, fact("account", "short-answers", "Отвечать кратко"), { ...made, id: "a1" })
  return dirs
}

test("a memory on a subject memory already holds is saved, and the reply names the earlier one to replace", async () => {
  const dirs = await seeded()
  const saved = await BuffMemoryTool.save(
    dirs,
    fact("account", "short-answers-no-summary", "Отвечать кратко, без итогов в конце"),
    { ...made, id: "a2" },
  )
  expect(saved.record.action).toBe("saved")
  expect(saved.similar.map((entry) => entry.id)).toEqual(["a1"])
  const reply = BuffMemoryText.saved(saved.record, saved.similar)
  expect(reply).toContain("as short-answers-no-summary (id a2)")
  expect(reply).toContain("- [a1] short-answers (user, saved 2026-11-25) — Отвечать кратко")
  expect(reply).toContain("memory_update")
  expect(BuffMemoryText.saved(saved.record)).not.toContain("memory_update")
})

test("a memory is changed by its id or its name wherever it lives; the record keeps the old text for undo", async () => {
  const dirs = await seeded()
  const updated = await BuffMemoryTool.update(dirs, {
    id: " release-deadline ",
    name: "release-deadline",
    description: " Дедлайн релиза 20 марта 2026 ",
    body: "Дедлайн релиза 20 марта 2026.\n**Why:** выставку перенесли.",
  })
  expect(updated).toEqual({
    action: "updated",
    scope: "project",
    id: "p1",
    text: "Дедлайн релиза 20 марта 2026",
    type: "project",
    name: "release-deadline",
    previous: "Дедлайн релиза 5 марта 2026",
    previousBody: "Дедлайн релиза 5 марта 2026.\n**Why:** выставка.",
    // Новый текст — по нему клиент видит, в силе ли правка, когда менялся только текст.
    body: "Дедлайн релиза 20 марта 2026.\n**Why:** выставку перенесли.",
  })
  const [entry] = await BuffMemoryStore.entries({ dir: dirs.project, type: "project" })
  expect(entry).toMatchObject({
    id: "p1",
    saved: made.at,
    chat: "ses_1",
    body: "Дедлайн релиза 20 марта 2026.\n**Why:** выставку перенесли.",
  })
  expect((await BuffMemoryTool.update(dirs, { id: "a1", name: "short-answers", description: "Отвечать подробно", body: "" })).scope).toBe(
    "account",
  )
  expect(BuffMemoryText.updated(updated)).toContain("it was: Дедлайн релиза 5 марта 2026")
  await expect(BuffMemoryTool.update(dirs, { id: "a1", name: "short-answers", description: " ", body: "x" })).rejects.toThrow(
    "Write the description",
  )
})

test("a changed fact that makes the name wrong is one update with a new name: id, saved date and chat stay", async () => {
  const dirs = await seeded()
  await BuffMemoryTool.save(dirs, fact("account", "report-format", "Отчёты таблицей"), { ...made, id: "a2" })
  const updated = await BuffMemoryTool.update(dirs, {
    id: "short-answers",
    name: "Answer Length",
    description: "Отвечать подробно",
    body: "",
  })
  expect(updated).toMatchObject({ action: "updated", id: "a1", name: "answer-length", previousName: "short-answers" })
  expect((await readdir(dirs.account)).sort()).toEqual(["MEMORY.md", "answer-length.md", "report-format.md"])
  const [entry] = await BuffMemoryStore.entries({ dir: dirs.account, type: "user" })
  expect(entry).toMatchObject({ id: "a1", name: "answer-length", saved: made.at, chat: "ses_1" })
  // A name another memory holds is resolved the way a note edit resolves it; the same name is no rename.
  const taken = await BuffMemoryTool.update(dirs, { id: "a1", name: "report-format", description: "Кратко", body: "" })
  expect(taken).toMatchObject({ name: "report-format-2", previousName: "answer-length" })
  const kept = await BuffMemoryTool.update(dirs, { id: "a1", name: "report-format-2", description: "Коротко", body: "" })
  expect(kept.name).toBe("report-format-2")
  expect(kept).not.toHaveProperty("previousName")
  expect(BuffMemoryText.updated(taken)).toContain("Changed report-format-2 (id a1, it was named answer-length)")
})

test("an id is looked for in both memories before any name: the same name in both is told apart by id", async () => {
  const dirs = await seeded()
  await BuffMemoryTool.save(dirs, fact("project", "short-answers", "В этом проекте отвечать подробно"), {
    ...made,
    id: "p2",
  })
  expect((await BuffMemoryTool.one(dirs, "a1")).scope).toBe("account")
  expect((await BuffMemoryTool.one(dirs, "short-answers")).scope).toBe("project")
  expect((await BuffMemoryTool.forget(dirs, { id: "a1" })).scope).toBe("account")
  expect(await texts(dirs.project, "project")).toContain("В этом проекте отвечать подробно")
  // A project memory NAMED like an account memory's id does not shadow that id.
  await BuffMemoryTool.save(dirs, fact("account", "language", "Отвечать по-русски"), { ...made, id: "a7" })
  await BuffMemoryTool.save(dirs, fact("project", "a7", "Седьмой склад"), { ...made, id: "p7" })
  expect((await BuffMemoryTool.forget(dirs, { id: "a7" })).text).toBe("Отвечать по-русски")
})

test("a description that ends with a full stop does not double it in a reply", async () => {
  const dirs = await seeded()
  const saved = await BuffMemoryTool.save(dirs, fact("account", "to-the-point", "Сразу к сути."), { ...made, id: "a5" })
  const reply = BuffMemoryText.saved(saved.record)
  expect(reply).toContain("Сразу к сути. The user sees it")
  expect(reply).not.toContain("..")
  const updated = await BuffMemoryTool.update(dirs, { id: "a5", name: "to-the-point", description: "К сути!", body: "" })
  expect(BuffMemoryText.updated(updated)).toContain("К сути! (it was: Сразу к сути.) The user sees the change")
  expect(BuffMemoryText.removed(await BuffMemoryTool.forget(dirs, { id: "a5" }))).toContain("К сути! The user sees")
  // Without closing punctuation the sentence is closed for it.
  expect(BuffMemoryText.removed({ scope: "account", id: "x", name: "n", text: "Без точки" })).toContain(
    "Без точки. The user sees",
  )
})

test("a memory is removed by its id or name; index and file go together, and it can be brought back", async () => {
  const dirs = await seeded()
  const removed = await BuffMemoryTool.forget(dirs, { id: "short-answers" })
  expect(removed).toEqual({
    action: "removed",
    scope: "account",
    id: "a1",
    text: "Отвечать кратко",
    type: "user",
    name: "short-answers",
  })
  expect(await texts(dirs.account)).toEqual([])
  expect((await readdir(dirs.account)).sort()).toEqual([".trash", "MEMORY.md"])
  expect(await texts(dirs.project, "project")).toEqual(["Дедлайн релиза 5 марта 2026"])
  await BuffMemoryStore.turn({ dir: dirs.account, type: "user" }, (store) => store.restore("a1"))
  expect((await BuffMemoryStore.entries({ dir: dirs.account, type: "user" }))[0]).toMatchObject({
    id: "a1",
    saved: made.at,
  })
})

test("an id memory does not hold is refused with the way to get the ids, and nothing changes", async () => {
  const dirs = await seeded()
  const refusal = "Memory has nothing with the id or name zz."
  await expect(BuffMemoryTool.forget(dirs, { id: "zz" })).rejects.toThrow(refusal)
  await expect(BuffMemoryTool.update(dirs, { id: "zz", name: "fact", description: "Факт", body: "" })).rejects.toThrow(refusal)
  await expect(BuffMemoryTool.one(dirs, "zz")).rejects.toThrow("Call memory_read with an empty note")
  expect(await texts(dirs.account)).toEqual(["Отвечать кратко"])
})

test("changes made at once (parallel calls of one step) all land", async () => {
  const dirs = await seeded()
  await BuffMemoryTool.save(dirs, fact("account", "name", "Зовут Ирина"), { ...made, id: "a2" })
  await Promise.all([
    BuffMemoryTool.update(dirs, { id: "a1", name: "short-answers", description: "Отвечать подробно", body: "" }),
    BuffMemoryTool.forget(dirs, { id: "a2" }),
    BuffMemoryTool.save(dirs, fact("account", "roubles", "Отчёты в рублях"), { ...made, id: "a3" }),
  ])
  expect(await texts(dirs.account)).toEqual(["Отвечать подробно", "Отчёты в рублях"])
})

test("reading: the list of each memory's entries with ids, names and types — or one memory in full", async () => {
  const dirs = await seeded()
  const all = await BuffMemoryTool.list(dirs)
  expect(BuffMemoryText.listed(all)).toBe(
    [
      `Memories in project memory (${path.join(dirs.project, "MEMORY.md")}):`,
      "- [p1] release-deadline (project, saved 2026-11-25) — Дедлайн релиза 5 марта 2026",
      "",
      `Memories in account memory (${path.join(dirs.account, "MEMORY.md")}):`,
      "- [a1] short-answers (user, saved 2026-11-25) — Отвечать кратко",
    ].join("\n"),
  )
  const one = await BuffMemoryTool.one(dirs, "release-deadline")
  expect(one.path).toBe(path.join(dirs.project, "release-deadline.md"))
  const full = BuffMemoryText.read(one)
  expect(full).toContain("release-deadline — a project memory in project memory. Id p1, file ")
  expect(full).toContain("saved 2026-11-25, last changed ")
  expect(full).toContain("Description: Дедлайн релиза 5 марта 2026\n\nДедлайн релиза 5 марта 2026.\n**Why:** выставка.")
  expect(BuffMemoryText.read(await BuffMemoryTool.one(dirs, "a1"))).toContain("(the description is the whole memory)")
})

test("a memory the model does not get is left out of reading", async () => {
  const dirs = await seeded()
  const account = path.join(dirs.account, "MEMORY.md")
  const shown = await BuffMemoryTool.list(dirs, (index) => index !== account)
  expect(shown.map((place) => place.scope)).toEqual(["project"])
  await expect(BuffMemoryTool.one(dirs, "a1", (index) => index !== account)).rejects.toThrow("Memory has nothing")
  await BuffMemoryTool.forget(dirs, { id: "p1" })
  expect(BuffMemoryText.listed(await BuffMemoryTool.list(dirs, (index) => index !== account))).toBe(
    `Memories in project memory (${path.join(dirs.project, "MEMORY.md")}):\n(none)`,
  )
})

test("each description is its template: what the tool does, when to call it, and what to call instead", () => {
  const { save, update, forget, read } = BuffMemoryText.description
  expect(save).toContain("This is not AGENTS.md")
  expect(update).toMatch(/^Change one memory: its name, description and body\./)
  expect(update).toContain("never memory_forget followed by memory_save")
  expect(forget).toMatch(/^Remove one memory\./)
  expect(read).toMatch(/^Read memory: the list of all memories/)
  for (const text of [save, update, forget, read]) {
    expect(text).toMatch(/\bCall it (the moment|when|with)\b/)
    expect(text).not.toMatch(/^\s*(user|assistant):/im)
  }
  for (const type of ["user", "feedback", "project", "reference"]) expect(save).toContain(`"${type}"`)
  expect(save).toContain("**Why:**")
  expect(save).toContain("**How to apply:**")
  expect(save).toContain("[[name]]")
})

test("every input is required and nothing else is accepted", () => {
  const inputs = [
    BuffMemoryTools.SaveInput,
    BuffMemoryTools.UpdateInput,
    BuffMemoryTools.ForgetInput,
    BuffMemoryTools.ReadInput,
  ]
  for (const input of inputs) {
    const schema = Schema.toJsonSchemaDocument(input).schema as {
      properties: Record<string, { description?: string }>
      required: string[]
      additionalProperties: boolean
    }
    expect(schema.required.toSorted()).toEqual(Object.keys(schema.properties).toSorted())
    expect(schema.additionalProperties).toBe(false)
    for (const property of Object.values(schema.properties)) expect(property.description).toBeTruthy()
  }
  expect(Object.keys(BuffMemoryTools.SaveInput.fields)).toEqual(["scope", "type", "name", "description", "body"])
  expect(Object.keys(BuffMemoryTools.UpdateInput.fields)).toEqual(["id", "name", "description", "body"])
})

test("with memory switched off its tools are not offered at all", () => {
  expect(BuffMemoryToolCall.hidden(false)).toEqual([])
  expect(BuffMemoryToolCall.hidden(true).map((rule) => `${rule.effect} ${rule.action}`)).toEqual([
    "deny memory_save",
    "deny memory_update",
    "deny memory_forget",
    "deny memory_read",
  ])
})

test("the memory rules go to an agent that can save, and only while memory is on", () => {
  const tools = { memory_save: {}, memory_read: {}, read: {} }
  expect(BuffMemoryToolCall.ruled(false, tools)).toBe(true)
  expect(BuffMemoryToolCall.ruled(true, tools)).toBe(false)
  expect(BuffMemoryToolCall.ruled(false, { memory_read: {}, read: {} })).toBe(false)
})

test("a write over the index limit still succeeds, and its reply carries what to do about the index", () => {
  const record = { action: "saved", scope: "project", id: "n1", text: "Факт", type: "project", name: "fact" } as const
  const reply = BuffMemoryToolCall.done(
    { advice: (scope) => `The index of ${scope} memory is now 205 lines` },
    record,
    "Saved.",
  )
  expect(reply.content).toBe("Saved.\n\nThe index of project memory is now 205 lines")
  expect(reply.output).toEqual({ id: "n1", scope: "project", name: "fact" })
  expect(BuffMemoryToolCall.done({ advice: () => "" }, record, "Saved.").content).toBe("Saved.")
  // Ничего не записано — и об оглавлении нечего говорить.
  expect(BuffMemoryToolCall.done({ advice: () => "x" }, { ...record, action: "known" }, "Known.").content).toBe("Known.")
})

// Состояния памяти (#1137): приостановлена в чате и «только чтение».
test("while memory is paused in the chat a memory tool refuses without touching memory", async () => {
  let ran = 0
  const run = Effect.sync(() => ++ran)
  const paused = (sessionID: string) => Effect.succeed(sessionID === "ses_paused")
  const refused = await Effect.runPromise(Effect.flip(BuffMemoryToolCall.unlessPaused({ paused }, "ses_paused", run)))
  expect(refused.message).toBe(BuffMemoryText.paused.tool)
  expect(refused.message).toMatch(/^Memory is paused in this chat by the user, so nothing was read or changed\./)
  expect(ran).toBe(0)
  expect(await Effect.runPromise(BuffMemoryToolCall.unlessPaused({ paused }, "ses_other", run))).toBe(1)
  expect(await Effect.runPromise(BuffMemoryToolCall.unlessPaused({}, "ses_paused", run))).toBe(2)
})

test("a write to a memory directory that cannot be written to answers that memory is read-only", async () => {
  const dirs = await fresh()
  const denied = (path: string) => Object.assign(new Error("EACCES: permission denied"), { code: "EACCES", path })
  expect(BuffMemoryToolCall.writeFailure(dirs, denied(path.join(dirs.project, "fact.md")))).toBe(
    `Nothing was changed: project memory cannot be written to right now (its directory, ${dirs.project}, is read-only). Reading memory still works. Do not retry and do not write the file by another route; tell the user that this was not saved and why.`,
  )
  expect(BuffMemoryToolCall.writeFailure(dirs, denied(path.join(dirs.account, ".fact.md.tmp")))).toContain(
    "account memory cannot be written to",
  )
  expect(BuffMemoryToolCall.writeFailure({ account: dirs.account }, denied("/elsewhere"))).toContain(dirs.account)
  // Другая ошибка остаётся собой.
  expect(
    BuffMemoryToolCall.writeFailure(dirs, new Error("Write the description: one line saying what the memory holds.")),
  ).toBe("Write the description: one line saying what the memory holds.")
})

test("the words about a pause: the section that replaces the rules, and the messages at pause and resume", () => {
  const { note, now, resumed } = BuffMemoryText.paused
  expect(note).toMatch(/^# Memory is paused\n/)
  expect(note).toContain("including the memory index and any memories already loaded earlier in this chat")
  expect(note).toContain("The instruction files (AGENTS.md) are not memory and still apply.")
  expect(now).toContain("do not use anything that came from memory, including what was loaded earlier in this chat")
  expect(resumed).toContain("switched memory back on in this chat")
  expect(resumed).toContain("the memory index applies again: carry out its standing requests from the next reply on")
  expect(resumed).toContain("read a background memory with memory_read before relying on it")
})

// §5.1.1, настоящий путь: каталог памяти, в который система не даёт писать никому, даже root, —
// sysfs. Инструмент зарегистрирован как в движке; ошибку отдаёт сама файловая система.
test.skipIf(process.platform !== "linux")(
  "the save tool on a directory the system refuses to write to answers read-only, and reading still works",
  async () => {
    const good = await fresh()
    await BuffMemoryTool.save(good, fact("account", "tables", "Любит таблицы"), {
      id: "r1",
      at: "2026-12-01T00:00:00.000Z",
    })
    const dirs = { account: good.account, project: `/sys/kernel/buff-memory-${process.pid}` }
    const tools = new Map<string, { execute: (input: any, context: any) => Effect.Effect<any, any> }>()
    await Effect.runPromise(
      BuffMemoryTools.register(
        {
          tool: {
            transform: (edit: (editor: any) => void) =>
              Effect.sync(() => edit({ add: (tool: any) => tools.set(tool.name, tool) })),
          },
        } as never,
        { dirs, changed: Effect.void, advice: () => undefined } as never,
      ) as Effect.Effect<unknown>,
    )
    const context = { sessionID: "ses_ro" }
    const failed = await Effect.runPromise(
      Effect.flip(tools.get("memory_save")!.execute(fact("project", "deploy", "Выкатка по пятницам"), context)),
    )
    expect(failed.message).toBe(BuffMemoryText.readOnly("project", dirs.project))
    expect(failed.message).toContain("is read-only). Reading memory still works.")
    const read = await Effect.runPromise(tools.get("memory_read")!.execute({ note: "tables" }, context))
    expect(JSON.stringify(read)).toContain("Любит таблицы")
  },
)
