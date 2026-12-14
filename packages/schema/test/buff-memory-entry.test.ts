// Память по одному факту в файле (#1137): формат файла записи, оглавление и сверка одного с другим.
import { describe, expect, test } from "bun:test"
import { BuffMemoryEntry } from "../src/buff-memory-entry.js"

const entry: BuffMemoryEntry.Entry = {
  id: "n9",
  name: "integration-tests-real-db",
  type: "feedback",
  description: 'Integration tests hit a real database: no "mocks"',
  body: "Integration tests hit a real database.\n\n**Why:** a mocked test hid a broken migration.\n**How to apply:** any test under tests/integration. See [[release-freeze]].",
  saved: "2026-11-25T10:00:00.000Z",
  chat: "ses_1",
  modified: "2026-12-13T09:00:00.000Z",
}

describe("the file of one memory", () => {
  test("a header with name, one-line description, type, id and dates, then the body", () => {
    const text = BuffMemoryEntry.serialize(entry)
    expect(text).toBe(
      [
        "---",
        "name: integration-tests-real-db",
        'description: "Integration tests hit a real database: no \\"mocks\\""',
        "type: feedback",
        "id: n9",
        "saved: 2026-11-25T10:00:00.000Z",
        "chat: ses_1",
        "modified: 2026-12-13T09:00:00.000Z",
        "---",
        "",
        entry.body,
        "",
      ].join("\n"),
    )
    expect(BuffMemoryEntry.parse("integration-tests-real-db.md", text, "user")).toEqual(entry)
  })

  test("a one-line memory has no body; what is not set is not written", () => {
    const short = { id: "a1", name: "tables", type: "user" as const, description: "Любит таблицы", body: "" }
    expect(BuffMemoryEntry.serialize(short)).toBe(
      '---\nname: tables\ndescription: "Любит таблицы"\ntype: user\nid: a1\n---\n',
    )
    expect(BuffMemoryEntry.parse("tables.md", BuffMemoryEntry.serialize(short), "project")).toEqual(short)
  })

  test("a file written by hand: its name and id come from the file name, the description is its first line", () => {
    const hand = BuffMemoryEntry.parse("deploy-days.md", "Deploys go out on Tuesdays\nNever on Fridays.\n", "project")
    expect(hand).toEqual({
      id: hand.id,
      name: "deploy-days",
      type: "project",
      description: "Deploys go out on Tuesdays",
      body: "Deploys go out on Tuesdays\nNever on Fridays.",
    })
    expect(hand.id).toMatch(/^h[0-9a-z]+$/)
    expect(BuffMemoryEntry.parse("deploy-days.md", "other text", "project").id).toBe(hand.id)
    const plain = BuffMemoryEntry.parse(
      "x.md",
      "---\ndescription: Plain: with a colon\ntype: custom\n---\nBody",
      "user",
    )
    expect(plain).toMatchObject({ description: "Plain: with a colon", type: "user", body: "Body" })
  })

  test("a name is a slug of letters and digits in any language; a taken one gets a number", () => {
    expect(BuffMemoryEntry.slug("  Цены всегда — в рублях! ")).toBe("цены-всегда-в-рублях")
    expect(BuffMemoryEntry.slug("MEMORY")).toBe("memory-note")
    expect(BuffMemoryEntry.slug("word ".repeat(40)).length).toBeLessThanOrEqual(60)
    expect(BuffMemoryEntry.freeName("Role", new Set(["role", "role-2"]), "n1")).toBe("role-3")
    expect(BuffMemoryEntry.freeName("!!!", new Set(), "n1")).toBe("n1")
  })

  test("a name made from a text is short: its first few words, the text itself stays the description", () => {
    const long =
      "Этот проект ведёт команда аналитики розничной сети, отчёты выходят по пятницам и согласуются с финансами"
    expect(BuffMemoryEntry.brief(long)).toBe("этот-проект-ведёт-команда-аналитики")
    expect(BuffMemoryEntry.brief("Отвечать кратко")).toBe("отвечать-кратко")
    expect(BuffMemoryEntry.brief("supercalifragilisticexpialidocious-and-more words follow here now")).toBe(
      "supercalifragilisticexpialidocious-and",
    )
    expect(BuffMemoryEntry.brief("a".repeat(90)).length).toBe(40)
    expect(BuffMemoryEntry.brief("MEMORY")).toBe("memory-note")
    // A name someone gave keeps all its words.
    expect(BuffMemoryEntry.slug("one two three four five six seven")).toBe("one-two-three-four-five-six-seven")
  })
})

describe("the index", () => {
  const a = { ...entry, name: "a", description: "First", saved: "2026-11-01T00:00:00.000Z" }
  const b = { ...entry, id: "n2", name: "b", description: "Second", saved: "2026-11-02T00:00:00.000Z" }
  const c = { ...entry, id: "n3", name: "c", description: "Third", saved: "2026-11-03T00:00:00.000Z" }

  test("one pointer line per memory under whatever text stood above them; never the memory's content", () => {
    expect(BuffMemoryEntry.index(["# Память", ""], [a, b])).toBe(
      "# Память\n\n- [a](a.md) — First\n- [b](b.md) — Second\n",
    )
    expect(BuffMemoryEntry.index([], [])).toBe("")
    expect(BuffMemoryEntry.index([], [entry])).not.toContain("Why")
  })

  test("repair: files are the truth — a line without a file goes, a file without a line gets one, order stays", () => {
    const index = "# Память\n\n- [b](b.md) — Second\n- [gone](gone.md) — Was removed\n- [a](a.md) — First\n"
    const got = BuffMemoryEntry.reconcile([a, c, b], index, "repair")
    expect(got).toEqual({ order: ["b", "a", "c"], adopt: [], remove: [], describe: [], head: ["# Память"] })
  })

  test("repair: a bullet written into the index by hand becomes a memory; a changed hook does not rename", () => {
    const index = "- [a](a.md) — Renamed by hand\n- Отчёты в рублях <!-- id:x -->\n* Второй пункт\n"
    const got = BuffMemoryEntry.reconcile([a], index, "repair")
    expect(got.adopt).toEqual(["Отчёты в рублях", "Второй пункт"])
    expect(got.describe).toEqual([])
    expect(got.order).toEqual(["a"])
  })

  test("an edit by the person: a removed line removes the memory, a changed hook is its new description", () => {
    const got = BuffMemoryEntry.reconcile(
      [a, b, c],
      "- [c](c.md) — Third\n- [a](a.md) — First, corrected\n- New\n",
      "edit",
    )
    expect(got).toEqual({
      order: ["c", "a"],
      adopt: ["New"],
      remove: ["b"],
      describe: [{ name: "a", description: "First, corrected" }],
      head: [],
    })
  })
})

// Пределы оглавления (#1137): в чат идут первые строки — сколько помещается в предел строк и в
// предел размера, что наступит раньше.
describe("the index within a chat's limits", () => {
  const lines = (count: number, tail = "") =>
    Array.from({ length: count }, (_, i) => `- [e${i + 1}](e${i + 1}.md) — line ${i + 1}${tail}\n`).join("")
  const limits = { maxLines: 200, maxBytes: 25000 }

  test("an index within both limits is loaded whole", () => {
    const fitted = BuffMemoryEntry.fit(lines(200), limits)
    expect(fitted).toMatchObject({ lines: 200, kept: 200 })
    expect(fitted.over).toBeUndefined()
    expect(fitted.text).toBe(lines(200))
    expect(BuffMemoryEntry.fit("", limits)).toEqual({ text: "", lines: 0, kept: 0, bytes: 0 })
  })

  test("over the line limit the first lines are loaded and the rest is cut", () => {
    const fitted = BuffMemoryEntry.fit(lines(250), limits)
    expect(fitted).toMatchObject({ lines: 250, kept: 200, over: "lines" })
    expect(fitted.text.endsWith("line 200\n")).toBe(true)
  })

  test("over the size limit whole lines are loaded up to it, whatever their count", () => {
    const fitted = BuffMemoryEntry.fit(lines(200, " ".concat("x".repeat(200))), limits)
    expect(fitted.over).toBe("size")
    expect(fitted.kept).toBeLessThan(200)
    expect(new TextEncoder().encode(fitted.text).length).toBeLessThanOrEqual(25000)
    expect(fitted.text.endsWith("\n")).toBe(true)
    expect(fitted.bytes).toBeGreaterThan(25000)
    // Размер — в байтах: кириллица весит вдвое.
    expect(BuffMemoryEntry.fit("- [a](a.md) — Привет\n".repeat(10), { maxLines: 200, maxBytes: 60 }).kept).toBe(2)
  })

  test("the header of the file and comments are not loaded and do not count", () => {
    const index = `---\ntitle: x\n---\n<!-- ${"c".repeat(30000)} -->\n\n# Память\n\n${lines(3)}`
    const fitted = BuffMemoryEntry.fit(index, limits)
    expect(fitted.text).toBe(`# Память\n\n${lines(3)}`)
    expect(fitted).toMatchObject({ lines: 5, kept: 5 })
    expect(fitted.over).toBeUndefined()
  })

  test("the machine's old limit in characters still cuts, when it is set", () => {
    const fitted = BuffMemoryEntry.fit(lines(20), { ...limits, maxChars: 100 })
    expect(fitted.over).toBe("size")
    expect(fitted.text.length).toBeLessThanOrEqual(100)
  })

  test("near a limit: from the given share of it, and not once it is over", () => {
    expect(BuffMemoryEntry.near(BuffMemoryEntry.fit(lines(179), limits), limits, 90)).toBe(false)
    expect(BuffMemoryEntry.near(BuffMemoryEntry.fit(lines(180), limits), limits, 90)).toBe(true)
    expect(BuffMemoryEntry.near(BuffMemoryEntry.fit(lines(201), limits), limits, 90)).toBe(false)
    expect(BuffMemoryEntry.near(BuffMemoryEntry.fit(lines(100, " ".concat("x".repeat(210))), limits), limits, 90)).toBe(
      true,
    )
  })
})
