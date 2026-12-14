// Buff (#1137): чтение файла инструкций с диска — ссылки, исключения, размер, комментарии.
import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { InstructionFiles } from "@opencode/core/instructions/files"
import { InstructionRead } from "@opencode/core/instructions/read"

const setup = async () => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "instruction-read-")))
  const project = path.join(tmp, "project")
  await fs.mkdir(path.join(project, "api"), { recursive: true })
  const options = { within: [project], excluded: InstructionFiles.excluder([]), maxFileBytes: 100 }
  return { tmp, project, options }
}

describe("InstructionRead.read", () => {
  test("a plain file is read without its block comments; a missing one is skipped", async () => {
    const { project, options } = await setup()
    const file = path.join(project, "AGENTS.md")
    await fs.writeFile(file, "<!-- note -->\nrules\n")
    expect(await InstructionRead.read(file, options)).toEqual({ path: file, real: file, content: "rules\n" })
    expect(await InstructionRead.read(path.join(project, "none.md"), options)).toMatchObject({ skipped: "missing" })
  })

  test("a link inside the project is followed and reports where it leads", async () => {
    const { project, options } = await setup()
    const [target, link] = [path.join(project, "AGENTS.md"), path.join(project, "api", "CLAUDE.md")]
    await fs.writeFile(target, "rules\n")
    await fs.symlink(target, link)
    expect(await InstructionRead.read(link, options)).toEqual({ path: link, real: target, content: "rules\n" })
  })

  test("a link that leads outside the project is an external file: not read until approved", async () => {
    const { tmp, project, options } = await setup()
    const [target, link] = [path.join(tmp, "elsewhere.md"), path.join(project, "AGENTS.md")]
    await fs.writeFile(target, "outside\n")
    await fs.symlink(target, link)
    expect(await InstructionRead.read(link, options)).toEqual({ path: link, real: target, skipped: "external" })
    expect(await InstructionRead.read(link, { ...options, approved: (real) => real === target })).toMatchObject({
      content: "outside\n",
    })
    // Файл пользователя (каталоги не заданы) читается по ссылке куда угодно.
    expect(await InstructionRead.read(link, { ...options, within: undefined })).toMatchObject({ content: "outside\n" })
  })

  test("a link to a network path is not followed at all", async () => {
    const { project, options } = await setup()
    const link = path.join(project, "AGENTS.md")
    await fs.symlink("/net/host/share/AGENTS.md", link)
    expect(await InstructionRead.read(link, options)).toEqual({ path: link, skipped: "network" })
  })

  test("an excluded file is not read — by its own path or by where its link leads", async () => {
    const { project, options } = await setup()
    const [target, link] = [path.join(project, "api", "AGENTS.md"), path.join(project, "CLAUDE.md")]
    await fs.writeFile(target, "rules\n")
    await fs.symlink(target, link)
    const excluded = InstructionFiles.excluder(["**/api/AGENTS.md"])
    expect(await InstructionRead.read(target, { ...options, excluded })).toMatchObject({ skipped: "excluded" })
    expect(await InstructionRead.read(link, { ...options, excluded })).toMatchObject({ skipped: "excluded" })
  })

  test("a file over the size limit is skipped and its size reported", async () => {
    const { project, options } = await setup()
    const file = path.join(project, "AGENTS.md")
    await fs.writeFile(file, "x".repeat(101))
    expect(await InstructionRead.read(file, options)).toEqual({
      path: file,
      real: file,
      skipped: "too-large",
      bytes: 101,
    })
    await fs.writeFile(file, "x".repeat(100))
    expect(await InstructionRead.read(file, options)).toMatchObject({ content: "x".repeat(100) })
  })
})
