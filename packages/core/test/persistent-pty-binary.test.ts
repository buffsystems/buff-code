import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { install } from "../src/persistent-pty/binary.bun"

// Buff (#1176): the terminal helper lands on disk — and shows in the process list — as buff-pty.
test.skipIf(process.platform === "win32")("extracts the embedded terminal helper as buff-pty", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "buff-pty-binary-test-"))
  try {
    const bytes = "#!/bin/sh\nexit 0\n"
    const source = path.join(root, "embedded")
    await writeFile(source, bytes)
    const sha256 = createHash("sha256").update(bytes).digest("hex")
    const bin = path.join(root, "bin")

    const installed = await install(bin, { path: source, version: "1.2.3", sha256 })

    expect(installed).toBe(path.join(bin, "buff-pty", `1.2.3-${sha256.slice(0, 16)}`, "buff-pty"))
    expect((await stat(installed)).mode & 0o777).toBe(0o755)
    expect(await install(bin, { path: source, version: "1.2.3", sha256 })).toBe(installed)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
