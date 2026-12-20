import { createHash } from "node:crypto"
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises"
import path from "node:path"
import asset from "./pty-binding.js"

// Buff (#1176): без вшитого помощника (сборка из исходников) он ищется в PATH под именем, под
// которым его публикует апстрим; у установленного Buff Code он свой — buff-pty.
const UPSTREAM_COMMAND = "opencode-pty"

export async function resolveBinary(bin: string) {
  if (process.env.OPENCODE_PTY_BIN) return process.env.OPENCODE_PTY_BIN
  if (!asset) return UPSTREAM_COMMAND
  if (typeof asset === "string") return asset
  return install(bin, asset)
}

export async function install(
  bin: string,
  input: { readonly path: string; readonly version: string; readonly sha256: string },
) {
  const root = path.join(bin, "buff-pty")
  await privateDirectory(root)
  // Buff (#1176): прежняя папка помощника под именем от апстрима больше не нужна. Помощник,
  // который ещё работает из неё, удаление файла переживёт.
  await rm(path.join(bin, UPSTREAM_COMMAND), { recursive: true, force: true }).catch(() => undefined)
  const directory = path.join(root, `${input.version}-${input.sha256.slice(0, 16)}`)
  await privateDirectory(directory)
  const destination = path.join(directory, "buff-pty")
  if (await validateIfPresent(destination, input.sha256)) return destination

  const bytes = new Uint8Array(await Bun.file(input.path).arrayBuffer())
  if (sha256(bytes) !== input.sha256) throw new Error("Embedded buff-pty checksum mismatch")
  const temporary = path.join(directory, `buff-pty.${process.pid}.${crypto.randomUUID()}.tmp`)
  try {
    const file = await open(temporary, "wx", 0o700)
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    await chmod(temporary, 0o755)
    await rename(temporary, destination).catch(async (error) => {
      if (!(await validateIfPresent(destination, input.sha256))) throw error
    })
  } finally {
    await rm(temporary, { force: true })
  }
  return validate(destination, input.sha256)
}

async function privateDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Unsafe buff-pty directory: ${directory}`)
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined
  if (uid !== undefined && info.uid !== uid)
    throw new Error(`buff-pty directory is owned by another user: ${directory}`)
  await chmod(directory, 0o700)
}

async function validateIfPresent(file: string, expected: string) {
  try {
    await validate(file, expected)
    return true
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

async function validate(file: string, expected: string) {
  const info = await lstat(file)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe buff-pty executable: ${file}`)
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined
  if (uid !== undefined && info.uid !== uid) throw new Error(`buff-pty executable is owned by another user: ${file}`)
  if (sha256(await readFile(file)) !== expected) throw new Error(`Cached buff-pty checksum mismatch: ${file}`)
  await chmod(file, 0o755)
  return file
}

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
}

function isMissing(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}
