// Ход установки набора для Windows (#1135): в фоне, только нужное, без сети — повтор сам,
// «Удалить» помнится, «Скачать заново» возвращает; команды видят готовое сразу.
import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import zlib from "node:zlib"
import path from "path"
import type { BuffWindowsTools } from "@opencode/schema/buff-windows-tools"
import { WindowsToolsCurrent } from "@opencode/core/buff/windows-tools/current"
import { WindowsToolsInstall } from "@opencode/core/buff/windows-tools/install"
import { WindowsToolsPlan } from "@opencode/core/buff/windows-tools/plan"
import { WindowsToolsRun } from "@opencode/core/buff/windows-tools/run"

afterEach(() => WindowsToolsCurrent.set(undefined))

const FILES = { git: "bin/bash.exe", python: "python.exe", utils: "jq.exe" } as const

async function release(scratch: string) {
  const files = new Map<string, Uint8Array>()
  const components = {} as Record<WindowsToolsPlan.Component, WindowsToolsPlan.Pin>
  for (const component of WindowsToolsPlan.COMPONENTS) {
    const source = path.join(scratch, "source", component)
    await mkdir(path.dirname(path.join(source, FILES[component])), { recursive: true })
    await writeFile(path.join(source, FILES[component]), `MZ ${component}`)
    const tar = Bun.spawnSync(["tar", "--format=gnu", "-cf", "-", "-C", source, "."])
    const bytes = new Uint8Array(zlib.zstdCompressSync(tar.stdout))
    const file = `buff-windows-tools-x64-${component}.tar.zst`
    files.set(file, bytes)
    components[component] = { file, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length }
  }
  const pins: WindowsToolsPlan.Pins = { base: "https://buff.systems/downloads/0.41.0", components }
  const fetched: string[] = []
  const state = { online: true }
  const fetch: WindowsToolsInstall.Fetch = async (url) => {
    fetched.push(url)
    if (!state.online) throw new TypeError("fetch failed")
    const bytes = files.get(decodeURIComponent(url.split("/").at(-1)!.replace("?from=mirror", "")))
    return bytes ? new Response(bytes) : new Response("no", { status: 404 })
  }
  return { pins, fetch, fetched, state }
}

async function withScratch<A>(body: (scratch: string, root: string) => Promise<A>) {
  const scratch = await mkdtemp(path.join(tmpdir(), "buff-1135-run-"))
  try {
    return await body(scratch, path.join(scratch, "Мои данные", "buff", "windows-tools"))
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

const free = <A>(body: () => Promise<A>) => body()

function make(input: {
  pins?: WindowsToolsPlan.Pins
  root: string
  fetch: WindowsToolsInstall.Fetch
  found?: WindowsToolsPlan.Found
  lock?: WindowsToolsRun.Deps["lock"]
}) {
  const seen: BuffWindowsTools.Status[] = []
  const tools = WindowsToolsRun.create({
    pins: input.pins,
    root: input.root,
    fetch: input.fetch,
    survey: () => input.found ?? {},
    lock: input.lock ?? free,
    delays: [20],
    waits: [1],
  })
  tools.watch((status) => seen.push(status))
  return { tools, seen }
}

const settled = async (tools: ReturnType<typeof WindowsToolsRun.create>, states: string[]) => {
  for (let i = 0; i < 200 && !states.includes(tools.status().state); i++) await Bun.sleep(5)
  return tools.status()
}

describe("ход установки", () => {
  test("набор не вшит (не Windows) — выключен, ничего не качается", () =>
    withScratch(async (scratch, root) => {
      const site = await release(scratch)
      const { tools } = make({ root, fetch: site.fetch })
      tools.start()
      expect(tools.status()).toEqual({ state: "off", parts: [] })
      expect(site.fetched).toEqual([])
      expect(WindowsToolsCurrent.get()).toBeUndefined()
    }))

  test("чистая Windows: всё скачано в фоне, команды видят наш bash", () =>
    withScratch(async (scratch, root) => {
      const site = await release(scratch)
      const { tools, seen } = make({ pins: site.pins, root, fetch: site.fetch })
      tools.start()
      expect(tools.status().state).not.toBe("ready")
      const status = await settled(tools, ["ready", "failed"])
      expect(status).toEqual({
        state: "ready",
        parts: [
          { name: "git", source: "ours" },
          { name: "python", source: "ours" },
          { name: "utils", source: "ours" },
        ],
      })
      expect(seen.map((s) => s.state)).toContain("downloading")
      const bash = WindowsToolsCurrent.bash()!
      expect(await readFile(bash, "utf8")).toBe("MZ git")
      expect(Object.keys(WindowsToolsCurrent.get()!.installed).sort()).toEqual(["git", "python", "utils"])
    }))

  test("своё у человека — не качается ничего", () =>
    withScratch(async (scratch, root) => {
      const site = await release(scratch)
      const found = {
        gitbash: "C:\\Git\\bin\\bash.exe",
        python: "C:\\Py\\python.exe",
        python3: "C:\\Py\\python3.exe",
        jq: "j",
        zip: "z",
      }
      const { tools } = make({ pins: site.pins, root, fetch: site.fetch, found })
      tools.start()
      const status = await settled(tools, ["ready"])
      expect(status.parts.every((part) => part.source === "user")).toBe(true)
      expect(site.fetched).toEqual([])
      expect(WindowsToolsCurrent.bash()).toBe(found.gitbash)
    }))

  test("свой Git Bash и Python без python3 — качаются только утилиты, python3 ведёт к его Python", () =>
    withScratch(async (scratch, root) => {
      const site = await release(scratch)
      const found = { gitbash: "C:\\Git\\bin\\bash.exe", python: "C:\\Py\\python.exe" }
      const { tools } = make({ pins: site.pins, root, fetch: site.fetch, found })
      tools.start()
      await settled(tools, ["ready"])
      expect(site.fetched).toEqual([`${site.pins.base}/buff-windows-tools-x64-utils.tar.zst`])
      const shims = WindowsToolsCurrent.get()!.shims!
      expect(await readFile(path.join(shims, "python3"), "utf8")).toContain('exec python "$@"')
      expect(existsSync(path.join(shims, "python3.cmd"))).toBe(true)
    }))

  test("без сети — сбой «сеть», модель пока как раньше; сеть вернулась — повтор сам", () =>
    withScratch(async (scratch, root) => {
      const site = await release(scratch)
      site.state.online = false
      const { tools } = make({ pins: site.pins, root, fetch: site.fetch })
      tools.start()
      const failed = await settled(tools, ["failed"])
      expect(failed.reason).toBe("network")
      expect(WindowsToolsCurrent.bash()).toBeUndefined()
      site.state.online = true
      expect((await settled(tools, ["ready"])).state).toBe("ready")
    }))

  test("установку ведёт другой процесс — ждём и смотрим снова, без ошибки", () =>
    withScratch(async (scratch, root) => {
      const site = await release(scratch)
      const { tools } = make({ pins: site.pins, root, fetch: site.fetch, lock: async () => undefined })
      tools.start()
      await Bun.sleep(30)
      expect(tools.status().state).toBe("downloading")
    }))

  test("«Удалить» помнится между запусками, «Скачать заново» возвращает", () =>
    withScratch(async (scratch, root) => {
      const site = await release(scratch)
      const first = make({ pins: site.pins, root, fetch: site.fetch })
      first.tools.start()
      await settled(first.tools, ["ready"])
      expect((await first.tools.remove()).state).toBe("removed")
      expect(WindowsToolsCurrent.bash()).toBeUndefined()
      expect((await readdir(root)).filter((name) => name !== "state.json")).toEqual([])

      const next = make({ pins: site.pins, root, fetch: site.fetch })
      next.tools.start()
      expect((await settled(next.tools, ["removed"])).state).toBe("removed")
      expect((await next.tools.install()).state).toBe("ready")
      expect(WindowsToolsCurrent.bash()).toBeDefined()
    }))
})
