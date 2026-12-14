// Сторож (#1142): каждый каталог, который сборка кладёт в ресурсы рядом с консолью, десктоп обязан
// разложить и рядом с её копией в профиле — служба запускается оттуда и ищет их рядом с собой.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import type { Configuration } from "electron-builder"
import { BuffGitStage } from "./git"
import { BuffPluginsStage } from "./plugins"

const staged = [
  { name: BuffGitStage.NAME, call: "BuffGitStage.stage(" },
  { name: BuffPluginsStage.NAME, call: "BuffPluginsStage.stage(" },
]

test("every directory shipped next to the CLI is staged next to its profile copy", async () => {
  const config = (await import("../../../electron-builder.config.ts?staging")).default as Configuration
  const resources = Array.isArray(config.extraResources) ? config.extraResources : []
  const directories = resources.flatMap((entry) => (typeof entry === "object" && entry.to ? [entry.to] : []))
  expect(directories.length).toBeGreaterThan(0)
  const install = readFileSync(path.join(import.meta.dirname, "../service/desktop-cli.ts"), "utf8")
  for (const directory of directories) {
    const stage = staged.find((item) => item.name === directory)
    expect(stage, `${directory} is shipped but not staged`).toBeDefined()
    expect(install).toContain(stage!.call)
  }
})
