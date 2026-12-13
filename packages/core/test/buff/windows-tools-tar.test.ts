// Распаковка набора для Windows (#1135): tar потоком, длинные имена, ссылки пропускаются, выход за каталог — отказ.
import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "path"
import { WindowsToolsTar } from "@opencode/core/buff/windows-tools/tar"

const encoder = new TextEncoder()

function header(name: string, type: string, size: number, options: { magic?: string; prefix?: string } = {}) {
  const block = new Uint8Array(512)
  block.set(encoder.encode(name).subarray(0, 100), 0)
  block.set(encoder.encode("0000644\0"), 100)
  block.set(encoder.encode(size.toString(8).padStart(11, "0") + "\0"), 124)
  block[156] = type.charCodeAt(0)
  block.set(encoder.encode(options.magic ?? "ustar\u000000"), 257)
  if (options.prefix) block.set(encoder.encode(options.prefix), 345)
  return block
}

function entry(
  name: string,
  type: string,
  body: string | Uint8Array = "",
  options?: { magic?: string; prefix?: string },
) {
  const data = typeof body === "string" ? encoder.encode(body) : body
  const padded = new Uint8Array(Math.ceil(data.length / 512) * 512)
  padded.set(data)
  return [header(name, type, data.length, options), padded]
}

function paxRecord(key: string, value: string) {
  const body = ` ${key}=${value}\n`
  let length = body.length + 1
  while (`${length}${body}`.length !== length) length++
  return `${length}${body}`
}

function archive(...parts: Uint8Array[][]) {
  return [...parts.flat(), new Uint8Array(1024)]
}

/** Поток кусками неудобной длины — как отдаёт распаковщик. */
async function* chunked(parts: Uint8Array[], size = 333) {
  const all = Buffer.concat(parts)
  for (let offset = 0; offset < all.length; offset += size) yield all.subarray(offset, offset + size)
}

async function withDir<A>(body: (dir: string) => Promise<A>) {
  const dir = await mkdtemp(path.join(tmpdir(), "Папка с пробелом "))
  try {
    return await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe("tar потоком", () => {
  test("файлы и каталоги ложатся на место, большие — по кускам", () =>
    withDir(async (dir) => {
      const big = new Uint8Array(3 * 1024 * 1024 + 17).map((_, index) => index % 251)
      const counts = await WindowsToolsTar.extract(
        chunked(
          archive(
            entry("./", "5"),
            entry("git/", "5"),
            entry("git/bin/bash.exe", "0", "MZ bash"),
            entry("git/usr/big.dll", "0", big),
          ),
        ),
        dir,
      )
      expect(counts).toEqual({ files: 2, skipped: 0 })
      expect(await readFile(path.join(dir, "git/bin/bash.exe"), "utf8")).toBe("MZ bash")
      expect(Buffer.compare(await readFile(path.join(dir, "git/usr/big.dll")), Buffer.from(big))).toBe(0)
    }))

  test("длинные имена: префикс ustar, pax, GNU", () =>
    withDir(async (dir) => {
      const long = `python/Lib/site-packages/${"длинный-каталог/".repeat(8)}module.py`
      await WindowsToolsTar.extract(
        chunked(
          archive(
            entry("module.py", "0", "ustar", { prefix: "python/Lib/package" }),
            entry("PaxHeader", "x", paxRecord("path", long)),
            entry("truncated", "0", "pax"),
            entry("././@LongLink", "L", "utils/длинное имя файла.txt\0", { magic: "ustar  \0" }),
            entry("trunc", "0", "gnu", { magic: "ustar  \0" }),
          ),
        ),
        dir,
      )
      expect(await readFile(path.join(dir, "python/Lib/package/module.py"), "utf8")).toBe("ustar")
      expect(await readFile(path.join(dir, long), "utf8")).toBe("pax")
      expect(await readFile(path.join(dir, "utils/длинное имя файла.txt"), "utf8")).toBe("gnu")
    }))

  test("ссылки пропускаются: в Windows для них нужны права", () =>
    withDir(async (dir) => {
      const counts = await WindowsToolsTar.extract(
        chunked(archive(entry("git/dev/fd", "2"), entry("git/etc/mtab", "2"), entry("git/etc/profile", "0", "x"))),
        dir,
      )
      expect(counts).toEqual({ files: 1, skipped: 2 })
      expect(await readdir(path.join(dir, "git/etc"))).toEqual(["profile"])
    }))

  test("путь за пределы каталога — отказ", async () => {
    expect(WindowsToolsTar.inside("/tools/partial", "./")).toBe("/tools/partial")
    for (const name of ["../evil.exe", "git/../../evil.exe", "/etc/evil", "C:/Windows/evil.exe", "C:\\evil.exe"])
      expect(() => WindowsToolsTar.inside("/tools/partial", name)).toThrow(WindowsToolsTar.TarError)
    await withDir(async (dir) => {
      await expect(WindowsToolsTar.extract(chunked(archive(entry("../evil", "0", "x"))), dir)).rejects.toThrow("unsafe")
    })
  })

  test("оборванный архив — ошибка, а не полфайла молча", () =>
    withDir(async (dir) => {
      const [head, body] = entry("git/bin/bash.exe", "0", "x".repeat(2000))
      await expect(WindowsToolsTar.extract(chunked([head!, body!.subarray(0, 700)]), dir)).rejects.toThrow("ends early")
    }))

  test("архив настоящего tar читается целиком", () =>
    withDir(async (dir) => {
      const source = path.join(dir, "src")
      await Bun.write(path.join(source, "python", "Lib", `${"x".repeat(120)}.py`), "print(1)")
      await Bun.write(path.join(source, "python", "python.exe"), "MZ")
      const file = path.join(dir, "a.tar")
      const tar = Bun.spawnSync(["tar", "--format=gnu", "-cf", file, "-C", source, "python"])
      expect(tar.exitCode).toBe(0)
      const out = path.join(dir, "out")
      await WindowsToolsTar.extract(Bun.file(file).stream(), out)
      expect(await readFile(path.join(out, "python", "Lib", `${"x".repeat(120)}.py`), "utf8")).toBe("print(1)")
      expect(await readFile(path.join(out, "python", "python.exe"), "utf8")).toBe("MZ")
    }))
})
