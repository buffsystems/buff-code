// autonomous-dev/cloud-front#1198: which Claude Code dialogs Claude Code works on right now — as
// it writes it down itself, a file per running process in `<its home>/sessions`.
import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ClaudeMirrorBusy } from "../../../src/buff/claude-mirror/busy"

const home = await mkdtemp(path.join(os.tmpdir(), "claude-busy-"))
afterAll(() => rm(home, { recursive: true, force: true }))
const state = (pid: number, sessionId: string, status: string) => JSON.stringify({ pid, sessionId, status, kind: "interactive" })

describe("какие диалоги Claude Code сейчас в работе (#1198)", () => {
  test("в работе — диалог живого процесса со статусом busy", () => {
    const files = [state(10, "a", "busy"), state(11, "b", "idle"), state(12, "c", "busy"), "not json", "{}"]
    expect([...ClaudeMirrorBusy.of(files, (pid) => pid !== 12)]).toEqual([["a", "busy"]])
  })

  // Claude Code 2.1: на запросе разрешения и на вопросе — `waiting` с причиной, после ответа снова `busy`.
  test("ждёт ответа человека — тоже в работе, со своим состоянием (#1232)", () => {
    const asks = (pid: number, sessionId: string, waitingFor: string) =>
      JSON.stringify({ pid, sessionId, status: "waiting", waitingFor })
    const files = [asks(10, "a", "permission prompt"), asks(11, "b", "input needed"), asks(12, "gone", "input needed")]
    expect([...ClaudeMirrorBusy.of(files, (pid) => pid !== 12)]).toEqual([
      ["a", "waiting"],
      ["b", "waiting"],
    ])
  })

  test("один диалог в двух процессах: важнее тот, что ждёт человека", () => {
    const files = [state(10, "a", "waiting"), state(11, "a", "busy")]
    for (const order of [files, files.toReversed()])
      expect([...ClaudeMirrorBusy.of(order, () => true)]).toEqual([["a", "waiting"]])
  })

  test("читает каталог sessions; каталога нет — никто не работает", async () => {
    expect(await ClaudeMirrorBusy.read(home, () => true)).toEqual(new Map())
    await mkdir(path.join(home, "sessions"))
    await writeFile(path.join(home, "sessions", "10.json"), state(10, "a", "busy"))
    await writeFile(path.join(home, "sessions", "11.json"), state(11, "b", "idle"))
    await writeFile(path.join(home, "sessions", "10.abc.key"), "not ours to read")
    expect(await ClaudeMirrorBusy.read(home, () => true)).toEqual(new Map([["a", "busy"]]))
  })

  test("запись, прочитанная на полуслове, читается ещё раз, а не считается концом хода (#1287)", async () => {
    const torn = await mkdtemp(path.join(os.tmpdir(), "claude-torn-"))
    await mkdir(path.join(torn, "sessions"))
    const file = path.join(torn, "sessions", "10.json")
    await writeFile(file, "")
    const read = ClaudeMirrorBusy.read(torn, () => true)
    await Bun.sleep(30)
    await writeFile(file, state(10, "a", "busy"))
    expect([...(await read)]).toEqual([["a", "busy"]])
    await writeFile(file, "not json")
    expect(await ClaudeMirrorBusy.read(torn, () => true)).toEqual(new Map())
    await rm(torn, { recursive: true, force: true })
  })
})
