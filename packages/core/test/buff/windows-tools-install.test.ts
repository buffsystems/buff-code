// Установка части набора для Windows (#1135): докачка, сверка суммы, наш реестр в обход GitHub,
// без сети — отказ без следов готовности, антивирус держит каталог — повтор позже.
import { describe, expect, test } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import zlib from "node:zlib"
import path from "path"
import { WindowsToolsInstall } from "@opencode/core/buff/windows-tools/install"
import { WindowsToolsPlan } from "@opencode/core/buff/windows-tools/plan"

const BASH = new Uint8Array(randomBytes(70_000))

/** Настоящий tar.zst: tar — системный, как у сборки. */
async function makeArchive(dir: string) {
  const source = path.join(dir, "source")
  await mkdir(path.join(source, "bin"), { recursive: true })
  await writeFile(path.join(source, "bin", "bash.exe"), BASH)
  await writeFile(path.join(source, "README.txt"), "Git for Windows")
  const tar = Bun.spawnSync(["tar", "--format=gnu", "-cf", "-", "-C", source, "."])
  expect(tar.exitCode).toBe(0)
  return new Uint8Array(zlib.zstdCompressSync(tar.stdout))
}

function pinsFor(bytes: Uint8Array): WindowsToolsPlan.Pins {
  const pin = {
    file: "buff-windows-tools-x64-git.tar.zst",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  }
  return { base: "https://buff.systems/downloads/0.41.0", components: { git: pin, python: pin, utils: pin } }
}

type Call = { url: string; range?: string }

/** Сервер выпуска: отдаёт байты, понимает Range (если `ranges`), может падать или обрываться. */
function server(
  bytes: Uint8Array,
  options: { ranges?: boolean; down?: (url: string) => boolean; cutAt?: number } = {},
) {
  const calls: Call[] = []
  const fetch: WindowsToolsInstall.Fetch = async (url, init) => {
    calls.push({ url, range: init.headers.Range })
    if (options.down?.(url)) throw new TypeError("fetch failed")
    const start = options.ranges && init.headers.Range ? Number(init.headers.Range.match(/bytes=(\d+)-/)![1]) : 0
    const body = bytes.subarray(start)
    const cut = options.cutAt
    options.cutAt = undefined
    const pieces = cut === undefined ? [body] : [body.subarray(0, cut)]
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = pieces.shift()
        if (next) return controller.enqueue(next)
        if (cut === undefined) return controller.close()
        controller.error(new Error("connection reset"))
      },
    })
    return new Response(stream, { status: start > 0 ? 206 : 200 })
  }
  return { fetch, calls }
}

async function withRoot<A>(body: (root: string, scratch: string) => Promise<A>) {
  const scratch = await mkdtemp(path.join(tmpdir(), "buff-1135-"))
  try {
    return await body(path.join(scratch, "Иван Петров", "AppData", "buff", "windows-tools"), scratch)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

describe("установка части", () => {
  test("путь с пробелом и кириллицей: скачано, сверено, распаковано, архив убран", () =>
    withRoot(async (root, scratch) => {
      const bytes = await makeArchive(scratch)
      const pins = pinsFor(bytes)
      const site = server(bytes)
      const progress: number[] = []
      const dir = await WindowsToolsInstall.install({
        pins,
        component: "git",
        root,
        fetch: site.fetch,
        progress: (received) => progress.push(received),
      })
      expect(dir).toBe(WindowsToolsPlan.directory(root, "git", pins.components.git))
      expect(new Uint8Array(await readFile(path.join(dir, "bin", "bash.exe")))).toEqual(BASH)
      expect(WindowsToolsInstall.installed(root, "git", pins.components.git)).toBe(dir)
      expect(site.calls.map((call) => call.url)).toEqual([`${pins.base}/${pins.components.git.file}`])
      expect(progress.at(-1)).toBe(bytes.length)
      expect(await readdir(path.join(root, "downloads"))).toEqual([])
      expect((await readdir(root)).sort()).toEqual(["downloads", path.basename(dir)])
    }))

  test("готовая часть не качается заново", () =>
    withRoot(async (root, scratch) => {
      const bytes = await makeArchive(scratch)
      const pins = pinsFor(bytes)
      await WindowsToolsInstall.install({ pins, component: "git", root, fetch: server(bytes).fetch })
      const again = server(bytes)
      await WindowsToolsInstall.install({ pins, component: "git", root, fetch: again.fetch })
      expect(again.calls).toEqual([])
    }))

  test("GitHub закрыт (сеть компании) — тот же файл из нашего реестра", () =>
    withRoot(async (root, scratch) => {
      const bytes = await makeArchive(scratch)
      const pins = pinsFor(bytes)
      const site = server(bytes, { down: (url) => !url.endsWith("?from=mirror") })
      await WindowsToolsInstall.install({ pins, component: "git", root, fetch: site.fetch })
      expect(site.calls.map((call) => call.url.endsWith("?from=mirror"))).toEqual([false, true])
    }))

  test("без сети — отказ «сеть», ничего не выдаётся за готовое", () =>
    withRoot(async (root, scratch) => {
      const bytes = await makeArchive(scratch)
      const pins = pinsFor(bytes)
      const error = await WindowsToolsInstall.install({
        pins,
        component: "git",
        root,
        fetch: server(bytes, { down: () => true }).fetch,
      }).catch((e) => e)
      expect(error).toBeInstanceOf(WindowsToolsInstall.InstallError)
      expect(error.reason).toBe("network")
      expect(WindowsToolsInstall.installed(root, "git", pins.components.git)).toBeUndefined()
    }))

  test("обрыв посреди скачивания — следующий раз докачивает с места обрыва", () =>
    withRoot(async (root, scratch) => {
      const bytes = await makeArchive(scratch)
      const pins = pinsFor(bytes)
      const site = server(bytes, { ranges: true, cutAt: 1000, down: (url) => url.endsWith("?from=mirror") })
      const first = await WindowsToolsInstall.install({ pins, component: "git", root, fetch: site.fetch }).catch(
        (e) => e,
      )
      expect(first.reason).toBe("network")
      expect((await readFile(path.join(root, "downloads", `${pins.components.git.file}.part`))).length).toBe(1000)
      await WindowsToolsInstall.install({ pins, component: "git", root, fetch: site.fetch })
      expect(site.calls.at(-1)).toEqual({ url: `${pins.base}/${pins.components.git.file}`, range: "bytes=1000-" })
      expect(WindowsToolsInstall.installed(root, "git", pins.components.git)).toBeDefined()
    }))

  test("сервер не понимает Range — файл пишется с начала, а не склеивается", () =>
    withRoot(async (root, scratch) => {
      const bytes = await makeArchive(scratch)
      const pins = pinsFor(bytes)
      await mkdir(path.join(root, "downloads"), { recursive: true })
      await writeFile(path.join(root, "downloads", `${pins.components.git.file}.part`), bytes.subarray(0, 500))
      const site = server(bytes)
      await WindowsToolsInstall.install({ pins, component: "git", root, fetch: site.fetch })
      expect(site.calls[0]!.range).toBe("bytes=500-")
      expect(WindowsToolsInstall.installed(root, "git", pins.components.git)).toBeDefined()
    }))

  test("сумма не сошлась — отказ, скачанное выброшено, следующий раз — с нуля", () =>
    withRoot(async (root, scratch) => {
      const bytes = await makeArchive(scratch)
      const pins = pinsFor(bytes)
      const forged = bytes.slice()
      forged[forged.length - 5] ^= 0xff
      const error = await WindowsToolsInstall.install({
        pins,
        component: "git",
        root,
        fetch: server(forged).fetch,
      }).catch((e) => e)
      expect(error.reason).toBe("checksum")
      expect(await readdir(path.join(root, "downloads"))).toEqual([])
      expect(WindowsToolsInstall.installed(root, "git", pins.components.git)).toBeUndefined()
    }))

  test("антивирус держит каталог — короткие повторы, затем «позже»; позже ставится без новой загрузки", () =>
    withRoot(async (root, scratch) => {
      const bytes = await makeArchive(scratch)
      const pins = pinsFor(bytes)
      const busy = Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" })
      let attempts = 0
      const error = await WindowsToolsInstall.install({
        pins,
        component: "git",
        root,
        fetch: server(bytes).fetch,
        waits: [1, 1],
        rename: async () => {
          attempts++
          throw busy
        },
      }).catch((e) => e)
      expect(error.reason).toBe("locked")
      expect(attempts).toBe(3)
      expect(WindowsToolsInstall.installed(root, "git", pins.components.git)).toBeUndefined()

      const later = server(bytes)
      let flaky = 1
      const dir = await WindowsToolsInstall.install({
        pins,
        component: "git",
        root,
        fetch: later.fetch,
        waits: [1, 1],
        rename: async (from, to) => {
          if (flaky-- > 0) throw busy
          const { rename } = await import("node:fs/promises")
          await rename(from, to)
        },
      })
      expect(later.calls).toEqual([])
      expect(existsSync(path.join(dir, "bin", "bash.exe"))).toBe(true)
    }))

  test("уборка: прежние версии и брошенные распаковки уходят, текущая остаётся", () =>
    withRoot(async (root) => {
      const keep = path.join(root, "git-aaaaaaaaaaaa")
      for (const name of ["git-aaaaaaaaaaaa", "git-000000000000", "python-111111111111.partial", "downloads"])
        await mkdir(path.join(root, name), { recursive: true })
      await WindowsToolsInstall.cleanup(root, [keep])
      expect((await readdir(root)).sort()).toEqual(["downloads", "git-aaaaaaaaaaaa"])
    }))
})
