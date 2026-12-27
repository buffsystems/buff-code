import { describe, expect, test } from "bun:test"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, FileSystem } from "effect"
import { createPickedFileAuthorizations, readFilePiece } from "./attachment-picker"

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeFileSystem.layer)))

describe("readFilePiece (#1294)", () => {
  const withFile = async (size: number, check: (file: string) => Promise<void>) => {
    const directory = await mkdtemp(join(tmpdir(), "opencode-attachment-"))
    const file = join(directory, "example.prt")
    try {
      await writeFile(file, "lorem ipsum")
      if (size) await truncate(file, size)
      await check(file)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
  const text = async (file: string, offset: number, length: number) =>
    new TextDecoder().decode(await run(readFilePiece(file, { offset, length })))

  test("reads the asked piece, a shorter one at the file's end and none past it", () =>
    withFile(0, async (file) => {
      expect(await text(file, 0, 5)).toBe("lorem")
      expect(await text(file, 6, 100)).toBe("ipsum")
      expect(await text(file, 50, 10)).toBe("")
    }))

  test("a file over the former 20 MB limit is read like any other", () =>
    withFile(3 * 1024 ** 3, async (file) => {
      expect(await text(file, 0, 5)).toBe("lorem")
      expect((await run(readFilePiece(file, { offset: 3 * 1024 ** 3 - 4, length: 100 }))).byteLength).toBe(4)
    }))
})

describe("picked file authorizations", () => {
  const piece = { offset: 0, length: 100 }
  const read = (path: string) => Effect.sync(() => new TextEncoder().encode(path))

  test("keeps concurrent picker selections isolated", async () => {
    const authorizations = createPickedFileAuthorizations(read)
    const first = authorizations.add(1, ["a.txt", "b.txt"])
    const second = authorizations.add(1, ["c.txt"])

    expect(new TextDecoder().decode(await run(authorizations.read(1, first, "a.txt", piece)))).toBe("a.txt")
    expect(new TextDecoder().decode(await run(authorizations.read(1, second, "c.txt", piece)))).toBe("c.txt")
    expect(new TextDecoder().decode(await run(authorizations.read(1, first, "b.txt", piece)))).toBe("b.txt")
  })

  test("releases unread files for one picker without affecting another", async () => {
    const authorizations = createPickedFileAuthorizations(read)
    const first = authorizations.add(1, ["a.txt"])
    const second = authorizations.add(1, ["b.txt"])
    authorizations.release(1, first)

    await expect(run(authorizations.read(1, first, "a.txt", piece))).rejects.toThrow("not selected")
    expect(new TextDecoder().decode(await run(authorizations.read(1, second, "b.txt", piece)))).toBe("b.txt")
  })

  test("keeps picker tokens scoped to their renderer", async () => {
    const authorizations = createPickedFileAuthorizations(read)
    const token = authorizations.add(1, ["a.txt"])

    await expect(run(authorizations.read(2, token, "a.txt", piece))).rejects.toThrow("not selected")
  })

  test("a picked file is read piece by piece until the selection is released", async () => {
    const asked: number[] = []
    const authorizations = createPickedFileAuthorizations((_path, { offset }) =>
      Effect.sync(() => {
        asked.push(offset)
        return new Uint8Array(1)
      }),
    )
    const token = authorizations.add(1, ["a.txt"])

    await run(authorizations.read(1, token, "a.txt", { offset: 0, length: 1 }))
    await run(authorizations.read(1, token, "a.txt", { offset: 1, length: 1 }))
    expect(asked).toEqual([0, 1])
    authorizations.release(1, token)
    await expect(run(authorizations.read(1, token, "a.txt", piece))).rejects.toThrow("not selected")
  })
})
