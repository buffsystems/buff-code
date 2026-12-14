// Дом с Claude Code и Codex для тестов переноса (#1138): копия `test/fixtures/harness-import/<имя>`
// во временный каталог. `@HOME@` в файлах — путь копии; каталоги `.claude/projects/<ключ>` получают
// имя, какое Claude Code даёт пути проекта (`projects-map.json`), длинное — обрезанное с отпечатком.
import { createHash } from "node:crypto"
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { HarnessImport } from "../../../src/buff/harness-import/index"
import { SANITIZED_MAX, sanitize } from "../../../src/buff/harness-import/homes"

const FIXTURES = path.join(import.meta.dir, "../../fixtures/harness-import")

export interface Home {
  root: string
  home: string
  config: string
  data: string
  projects: { id: string; canonical: string }[]
  env(): HarnessImport.Env
  [Symbol.asyncDispose](): Promise<void>
}

async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name))
}

/** Отпечаток всех файлов каталога: путь → sha256. */
export async function checksums(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const file of (await files(dir)).sort())
    out[path.relative(dir, file)] = createHash("sha256")
      .update(await readFile(file))
      .digest("hex")
  return out
}

export async function home(name: "machine" | "broken" | "empty"): Promise<Home> {
  const root = await mkdtemp(path.join(os.tmpdir(), "harness-"))
  const home = path.join(root, "home")
  if (name === "empty") await mkdir(home, { recursive: true })
  else await cp(path.join(FIXTURES, name, "home"), home, { recursive: true })
  for (const file of await files(home)) {
    const text = await readFile(file, "utf8")
    if (text.includes("@HOME@")) await writeFile(file, text.replaceAll("@HOME@", home))
  }
  const map = JSON.parse(await readFile(path.join(FIXTURES, "projects-map.json"), "utf8")) as Record<string, string>
  for (const [key, relative] of Object.entries(map)) {
    const from = path.join(home, ".claude", "projects", key)
    const full = sanitize(path.join(home, relative))
    const to = full.length > SANITIZED_MAX ? `${full.slice(0, SANITIZED_MAX)}-1x2y3z` : full
    await rename(from, path.join(home, ".claude", "projects", to)).catch(() => undefined)
  }
  const config = path.join(root, "buff-config")
  const data = path.join(root, "buff-data")
  await mkdir(config, { recursive: true })
  await mkdir(data, { recursive: true })
  const projects: { id: string; canonical: string }[] = []
  return {
    root,
    home,
    config,
    data,
    projects,
    env: () => ({
      homes: HarnessImport.homes({}, home),
      buff: { config, data },
      t: BuffI18n.english,
      locale: "en",
      now: () => Date.parse("2026-12-13T12:00:00Z"),
      projects: async () => projects,
    }),
    [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
  }
}
