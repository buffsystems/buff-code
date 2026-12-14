// Заметки из переписок другого сервиса (#973) идут в каталог памяти аккаунта (#1137); по следу
// импорта они убираются — и только они.
import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ChatImportNotes } from "../../src/buff/chat-import/notes"
import { BuffMemoryStore } from "../../src/buff/memory-store"

test("an import's notes become the account's memories under the import's ids; its undo removes them alone", async () => {
  const place = {
    dir: path.join(await mkdtemp(path.join(os.tmpdir(), "import-notes-")), "memory"),
    type: "user" as const,
  }
  await BuffMemoryStore.turn(place, (store) => store.add({ id: "n1", description: "Отвечать кратко" }))
  const ids = await ChatImportNotes.add(place, "x7", [
    "Живёт в Казани",
    " отвечать  кратко. ",
    "",
    "Живёт в Казани",
    "Ведёт кофейню",
  ])
  expect(ids).toEqual(["imp-x7-1", "imp-x7-2"])
  expect((await BuffMemoryStore.entries(place)).map((entry) => [entry.id, entry.description, entry.type])).toEqual([
    ["n1", "Отвечать кратко", "user"],
    ["imp-x7-1", "Живёт в Казани", "user"],
    ["imp-x7-2", "Ведёт кофейню", "user"],
  ])
  await ChatImportNotes.undo(place, [...ids, "imp-x7-9"])
  expect((await BuffMemoryStore.entries(place)).map((entry) => entry.id)).toEqual(["n1"])
})
