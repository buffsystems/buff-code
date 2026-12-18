// Откат чата забирает из памяти записанное из стёртой части (#1158): какие вызовы — записи памяти,
// и отмена только того, что с тех пор никто не поменял.
import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffMemoryRevert } from "../../src/buff/memory-revert"
import { BuffMemoryStore } from "../../src/buff/memory-store"
import { BuffMemoryTool } from "../../src/buff/memory-tool"
import type { SessionMessage } from "../../src/session/message"

const place = async () => ({
  dir: path.join(await mkdtemp(path.join(os.tmpdir(), "memory-revert-")), "memory"),
  type: "user" as const,
})
const dirs = (at: { dir: string }) => ({ account: at.dir })
const notes = (at: BuffMemoryStore.Place) =>
  BuffMemoryStore.entries(at).then((all) => all.map((entry) => `${entry.name}: ${entry.description}`))
const made = (id: string) => ({ id, at: "2026-12-18T09:00:00.000Z" })
const tool = (name: string, memory: unknown, status: "completed" | "error" = "completed") =>
  ({
    type: "tool",
    id: `call_${name}`,
    name,
    state:
      status === "completed"
        ? { status, input: {}, content: [{ type: "text", text: "ok" }], metadata: { memory } }
        : { status, input: {}, error: { type: "unknown", message: "no" }, metadata: { memory } },
    time: { created: 0 },
  }) as unknown as SessionMessage.AssistantTool

test("only the memory writes count: a known note, a read, a failed call and other tools are not changes", () => {
  const saved = {
    action: "saved",
    scope: "account",
    id: "n1",
    text: "Has a turtle",
    type: "user",
    name: "pet",
  } as const
  expect(
    BuffMemoryRevert.changes([
      tool("memory_save", saved),
      tool("memory_save", { ...saved, action: "known" }),
      tool("memory_read", { action: "read", notes: 1 }),
      tool("memory_forget", { ...saved, action: "removed" }, "error"),
      tool("shell", saved),
      tool("memory_forget", { ...saved, action: "removed" }),
    ]),
  ).toEqual([saved, { ...saved, action: "removed" }])
})

test("a saved note goes to the trash; one that someone changed since stays", async () => {
  const at = await place()
  const { record } = await BuffMemoryTool.save(
    dirs(at),
    { scope: "account", type: "user", name: "pet", description: "Has a turtle", body: "" },
    made("n1"),
  )
  if (record.action !== "saved") throw new Error("not saved")
  expect(await BuffMemoryRevert.undo(at, record)).toBe(true)
  expect(await notes(at)).toEqual([])
  expect(await BuffMemoryStore.turn(at, (store) => store.removed("n1"))).toBe(true)

  const again = await BuffMemoryTool.save(
    dirs(at),
    { scope: "account", type: "user", name: "cat", description: "Has a cat", body: "" },
    made("n2"),
  )
  await BuffMemoryTool.update(dirs(at), { id: "n2", name: "cat", description: "Has two cats", body: "" })
  expect(await BuffMemoryRevert.undo(at, again.record as BuffMemoryRevert.Change)).toBe(false)
  expect(await notes(at)).toEqual(["cat: Has two cats"])
})

test("an edit is taken back to the text and name before it; a removed note comes back; twice changes nothing", async () => {
  const at = await place()
  await BuffMemoryTool.save(
    dirs(at),
    { scope: "account", type: "user", name: "job", description: "Works in retail", body: "Since May." },
    made("n1"),
  )
  await BuffMemoryTool.save(
    dirs(at),
    { scope: "account", type: "user", name: "pet", description: "Has a cat", body: "" },
    made("n2"),
  )
  const edit = await BuffMemoryTool.update(dirs(at), {
    id: "n1",
    name: "employer",
    description: "Works in logistics",
    body: "",
  })
  const gone = await BuffMemoryTool.forget(dirs(at), { id: "n2" })
  expect(await notes(at)).toEqual(["employer: Works in logistics"])

  for (const change of [gone, edit]) expect(await BuffMemoryRevert.undo(at, change)).toBe(true)
  expect(await notes(at)).toEqual(["job: Works in retail", "pet: Has a cat"])
  expect((await BuffMemoryStore.entries(at)).find((entry) => entry.id === "n1")?.body).toBe("Since May.")

  for (const change of [gone, edit]) expect(await BuffMemoryRevert.undo(at, change)).toBe(false)
  expect(await notes(at)).toEqual(["job: Works in retail", "pet: Has a cat"])
})
