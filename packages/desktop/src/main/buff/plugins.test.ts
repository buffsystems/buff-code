// Плагины сборки (#1127, #1142): десктоп раскладывает консоль в профиль — и каталог buff-plugins рядом с ней.
import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { BuffPluginsStage } from "./plugins"

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function layout(withPlugins: boolean) {
  const root = mkdtempSync(path.join(tmpdir(), "buff-plugins-"))
  roots.push(root)
  const resources = path.join(root, "resources")
  const staged = path.join(root, "cli", "0.41.0")
  mkdirSync(staged, { recursive: true })
  mkdirSync(resources, { recursive: true })
  writeFileSync(path.join(resources, "buff"), "cli")
  if (withPlugins) {
    mkdirSync(path.join(resources, "buff-plugins", "dcp"), { recursive: true })
    writeFileSync(path.join(resources, "buff-plugins", "dcp", "server.js"), "plugin")
    writeFileSync(path.join(resources, "buff-plugins", "dcp", "tiktoken_bg.wasm"), "wasm")
  }
  return { cli: path.join(resources, "buff"), staged }
}

describe("staging the bundled plugins next to the staged CLI", () => {
  test("the whole directory is copied", async () => {
    const { cli, staged } = layout(true)
    await BuffPluginsStage.stage(cli, staged)
    expect(readFileSync(path.join(staged, "buff-plugins", "dcp", "server.js"), "utf8")).toBe("plugin")
    expect(readFileSync(path.join(staged, "buff-plugins", "dcp", "tiktoken_bg.wasm"), "utf8")).toBe("wasm")
    expect(existsSync(`${path.join(staged, "buff-plugins")}.${process.pid}.tmp`)).toBe(false)
  })
  test("a version staged earlier without plugins gets them", async () => {
    const { cli, staged } = layout(true)
    writeFileSync(path.join(staged, "buff"), "cli")
    await BuffPluginsStage.stage(cli, staged)
    expect(existsSync(path.join(staged, "buff-plugins", "dcp", "server.js"))).toBe(true)
  })
  test("an existing copy is kept", async () => {
    const { cli, staged } = layout(true)
    mkdirSync(path.join(staged, "buff-plugins"))
    writeFileSync(path.join(staged, "buff-plugins", "kept"), "kept")
    await BuffPluginsStage.stage(cli, staged)
    expect(existsSync(path.join(staged, "buff-plugins", "dcp"))).toBe(false)
  })
  test("a build without plugins — nothing to stage, no error", async () => {
    const { cli, staged } = layout(false)
    await BuffPluginsStage.stage(cli, staged)
    expect(existsSync(path.join(staged, "buff-plugins"))).toBe(false)
  })
})
