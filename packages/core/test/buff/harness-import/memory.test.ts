import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { BuffMemoryStore } from "../../../src/buff/memory-store"
import { addNotes, claudeNotes, codexNotes, known, noteID, present } from "../../../src/buff/harness-import/memory"

const t = BuffI18n.english

describe("память Claude Code → записи Buff Code (#1138)", () => {
  const files = [
    {
      name: "MEMORY.md",
      content: "# Memory\n- [Prefers bun](prefers-bun.md) — use bun\nThe staging DB is reset nightly.\n",
    },
    {
      name: "prefers-bun.md",
      content:
        '---\nname: prefers-bun\ndescription: "Use bun, never npm"\nmetadata:\n  type: feedback\n---\nbun.lock only.\n',
    },
    { name: "deploy.md", content: "---\nname: deploy\ndescription: Tuesdays only\ntype: project\n---\nTrain at 10.\n" },
    { name: "broken.md", content: "---\ndescription: [x\n---\n" },
  ]
  test("запись — 1:1: имя, описание, тип (и вложенный metadata.type), текст; свой текст оглавления — записью", () => {
    const got = claudeNotes("/m", files, t)
    expect(got).toEqual([
      {
        id: noteID("/m/prefers-bun.md"),
        name: "prefers-bun",
        description: "Use bun, never npm",
        type: "feedback",
        body: "bun.lock only.",
      },
      {
        id: noteID("/m/deploy.md"),
        name: "deploy",
        description: "Tuesdays only",
        type: "project",
        body: "Train at 10.",
      },
      // Шапка, которую YAML не прочёл, — построчно: запись не теряется (у Claude Code она работает).
      { id: noteID("/m/broken.md"), name: "broken", description: "[x", body: "" },
      {
        id: noteID("/m/MEMORY.md"),
        name: "memory-index",
        description: "The staging DB is reset nightly.",
        body: "The staging DB is reset nightly.",
      },
    ])
  })
  // Приёмка владельца (#1138): три записи с «ошибкой в заголовке YAML» не переносились.
  test("сломанная шапка: поля построчно, кавычки по краям сняты, вложенный тип — из metadata", () => {
    const got = claudeNotes(
      "/m",
      [
        {
          name: "cut-time-estimate.md",
          content:
            "---\nname: cut-time-estimate\ndescription: `estimate` per part, two days\nmetadata:\n  type: project\n---\nTwo days a part.\n",
        },
      ],
      t,
    )
    expect(got).toEqual([
      {
        id: noteID("/m/cut-time-estimate.md"),
        name: "cut-time-estimate",
        description: "`estimate` per part, two days",
        type: "project",
        body: "Two days a part.",
      },
    ])
  })
  // Приёмка #1138 на настоящей памяти: 14 из 263 записей Claude Code пишут описание без кавычек с
  // «#номер» — по правилам YAML это комментарий, и описание обрезалось или пропадало целиком.
  test("описание без кавычек с «#» — целиком, как его написал Claude Code", () => {
    const got = claudeNotes(
      "/m",
      [
        { name: "ce.md", content: "---\nname: ce-machine-628\ndescription: CE machine for epic #628, user buff\n---\nssh.\n" },
        { name: "cves.md", content: "---\nname: image-cves\ndescription: #1113 image CVE sweep\nmetadata:\n  type: project\n---\nDone.\n" },
        { name: "quoted.md", content: '---\nname: q\ndescription: "kept # as is"\n---\nq.\n' },
      ],
      t,
    )
    expect(got.map((note) => [note.name, note.description, note.type])).toEqual([
      ["ce-machine-628", "CE machine for epic #628, user buff", undefined],
      ["image-cves", "#1113 image CVE sweep", "project"],
      ["q", "kept # as is", undefined],
    ])
  })

  test("память Codex: файл — запись о человеке", () => {
    expect(codexNotes("/c", [{ name: "MEMORY.md", content: "# Memory\n\nDeploys with the wizard.\n" }])).toEqual([
      {
        id: noteID("/c/MEMORY.md"),
        name: "codex-MEMORY",
        description: "Memory",
        type: "user",
        body: "# Memory\n\nDeploys with the wizard.",
      },
    ])
  })

  test("перенос: повтор не дублирует, убранная человеком запись не возвращается, тёзка не перезаписывается", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "harness-memory-"))
    try {
      const place: BuffMemoryStore.Place = { dir, type: "project" }
      await BuffMemoryStore.turn(place, (store) => store.add({ id: "own", name: "deploy", description: "Mine" }))
      const notes = claudeNotes("/m", files, t)
      expect(await addNotes(place, notes)).toEqual({ added: 3, already: 1 })
      expect(await addNotes(place, notes)).toEqual({ added: 0, already: 4 })
      const entries = await BuffMemoryStore.entries(place)
      expect(entries.find((entry) => entry.name === "deploy")?.description).toBe("Mine")
      expect(entries.find((entry) => entry.name === "prefers-bun")).toMatchObject({
        type: "feedback",
        body: "bun.lock only.",
      })

      await BuffMemoryStore.turn(place, (store) => store.remove(noteID("/m/prefers-bun.md")))
      expect(await addNotes(place, notes)).toEqual({ added: 0, already: 4 })
      expect((await BuffMemoryStore.entries(place)).some((entry) => entry.name === "prefers-bun")).toBe(false)

      const have = await known(dir)
      expect(notes.every((note) => present(have, note))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
