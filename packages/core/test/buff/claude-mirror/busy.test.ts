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
    expect([...ClaudeMirrorBusy.of(files, (pid) => pid !== 12)]).toEqual(["a"])
  })

  test("читает каталог sessions; каталога нет — никто не работает", async () => {
    expect(await ClaudeMirrorBusy.read(home, () => true)).toEqual(new Set())
    await mkdir(path.join(home, "sessions"))
    await writeFile(path.join(home, "sessions", "10.json"), state(10, "a", "busy"))
    await writeFile(path.join(home, "sessions", "11.json"), state(11, "b", "idle"))
    await writeFile(path.join(home, "sessions", "10.abc.key"), "not ours to read")
    expect(await ClaudeMirrorBusy.read(home, () => true)).toEqual(new Set(["a"]))
  })
})
