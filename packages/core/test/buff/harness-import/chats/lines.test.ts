import { afterAll, describe, expect, test } from "bun:test"
import { createWriteStream } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { lines, edges } from "../../../../src/buff/harness-import/chats/lines"

const dirs: string[] = []
const temp = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "harness-chats-"))
  dirs.push(dir)
  return dir
}
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

const collect = async (file: string) => {
  const out: { text: string; terminated: boolean }[] = []
  for await (const line of lines(file)) out.push(line)
  return out
}

describe("журнал по строке (#1138)", () => {
  test("строки, пустые пропущены, многобайтные символы целы, оборванная последняя помечена", async () => {
    const file = path.join(await temp(), "a.jsonl")
    await writeFile(file, '{"a":"привет"}\n\n{"b":2}\r\n{"c":')
    expect(await collect(file)).toEqual([
      { text: '{"a":"привет"}', terminated: true },
      { text: '{"b":2}\r', terminated: true },
      { text: '{"c":', terminated: false },
    ])
  })

  test("края файла: целые строки начала и конца", async () => {
    const file = path.join(await temp(), "b.jsonl")
    await writeFile(file, Array.from({ length: 1000 }, (_, i) => JSON.stringify({ i })).join("\n") + "\n")
    const { head, tail, size } = await edges(file, 100, 100)
    expect(head.every((l) => JSON.parse(l))).toBe(true)
    expect(JSON.parse(head[0]!)).toEqual({ i: 0 })
    expect(JSON.parse(tail.at(-1)!)).toEqual({ i: 999 })
    expect(tail.every((l) => JSON.parse(l))).toBe(true)
    expect(size).toBeGreaterThan(1000)
  })

  test("большой журнал (~150 МБ, строка в 20 МБ) — по строке, память не растёт с файлом", async () => {
    const file = path.join(await temp(), "11111111-0000-0000-0000-000000000000.jsonl")
    const out = createWriteStream(file)
    const write = (value: unknown) =>
      new Promise<void>((resolve) => (out.write(JSON.stringify(value) + "\n") ? resolve() : out.once("drain", resolve)))
    const filler = "x".repeat(100_000)
    let parent: string | null = null
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
    const base = { isSidechain: false, cwd: "/w", sessionId: "s", version: "2.1.341" }
    for (let i = 0; i < 1400; i++) {
      await write({ type: "api-request-blob", sessionId: "s", hash: String(i), message: { content: filler } })
      await write({
        ...base,
        type: "user",
        uuid: `u${i}`,
        parentUuid: parent,
        timestamp: at(i * 3),
        message: { role: "user", content: `question ${i}` },
      })
      await write({
        ...base,
        type: "assistant",
        uuid: `a${i}`,
        parentUuid: `u${i}`,
        timestamp: at(i * 3 + 1),
        message: {
          id: `m${i}`,
          model: "claude",
          content: [{ type: "tool_use", id: `t${i}`, name: "Bash", input: { command: `echo ${i}` } }],
        },
      })
      await write({
        ...base,
        type: "user",
        uuid: `r${i}`,
        parentUuid: `a${i}`,
        timestamp: at(i * 3 + 2),
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}`, content: `${i}` }] },
      })
      parent = `r${i}`
    }
    await write({ type: "api-request-blob", sessionId: "s", hash: "big", message: { content: "y".repeat(20_000_000) } })
    await new Promise<void>((resolve) => out.end(resolve))

    // Замер — в своём процессе: под нагрузкой всего набора общий процесс держит чужой мусор.
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "convert-peak.ts"), file], {
      cwd: path.join(import.meta.dir, "../../../.."),
      stdout: "pipe",
      stderr: "inherit",
    })
    const output = await new Response(child.stdout).text()
    expect(await child.exited).toBe(0)
    const measured = JSON.parse(output.trim().split("\n").at(-1)!) as Record<string, number>

    expect(measured.records).toBe(1400 * 4 + 1)
    expect(measured.tools).toBe(1400)
    expect(measured.messages).toBe(2800)
    expect(measured.blobs).toBe(1401)
    // Файл ~160 МБ; рост памяти — на чат и одну строку, не на файл.
    expect(measured.growth).toBeLessThan(120 * 1024 * 1024)
  }, 120_000)
})
