export * as WindowsToolsInstall from "./install.js"

import { createHash } from "node:crypto"
import { createReadStream, existsSync } from "node:fs"
import { mkdir, open, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import zlib from "node:zlib"
import path from "path"
import { WindowsToolsPlan } from "./plan.js"
import { WindowsToolsTar } from "./tar.js"

/**
 * Установка одной части набора для Windows (#1135): скачать архив (докачка с места обрыва,
 * сначала витрина, потом наш реестр), сверить sha256 со вшитой суммой, распаковать во
 * временный каталог и переименовать в постоянный. Каталог без отметки об установке — не
 * установка: оборванная распаковка не выдаёт себя за готовую. Антивирус, держащий свежий
 * файл, — несколько коротких повторов, потом отказ «попробовать позже».
 */

export type Progress = (received: number, total: number) => void
export type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<Response>

export type Input = {
  readonly pins: WindowsToolsPlan.Pins
  readonly component: WindowsToolsPlan.Component
  readonly root: string
  readonly fetch: Fetch
  readonly progress?: Progress
  readonly signal?: AbortSignal
  /** Паузы между повторами переименования (антивирус); тестам — короче. */
  readonly waits?: readonly number[]
  /** Переименование каталога — тестам, чтобы изобразить антивирус. */
  readonly rename?: (from: string, to: string) => Promise<void>
}

export class InstallError extends Error {
  constructor(
    readonly reason: "network" | "checksum" | "locked" | "archive",
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
  }
}

const LOCKED = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"])
const WAITS = [500, 1000, 2000, 4000, 8000]

/** Готова ли часть: каталог с отметкой той же суммы. */
export function installed(root: string, component: WindowsToolsPlan.Component, pin: WindowsToolsPlan.Pin) {
  const dir = WindowsToolsPlan.directory(root, component, pin)
  return existsSync(WindowsToolsPlan.marker(dir)) ? dir : undefined
}

export async function install(input: Input) {
  const pin = input.pins.components[input.component]
  const ready = installed(input.root, input.component, pin)
  if (ready) return ready
  const archive = path.join(input.root, "downloads", pin.file)
  if (!(await verified(archive, pin))) await download(input, archive)
  const dir = await unpack(input, archive)
  await rm(archive, { force: true })
  return dir
}

/** Каталоги прежних версий и брошенные распаковки; занятое командой остаётся до следующего раза. */
export async function cleanup(root: string, keep: readonly string[]) {
  const names = await readdir(root).catch(() => [] as string[])
  const stale = names.filter(
    (name) =>
      WindowsToolsPlan.COMPONENTS.some((component) => name.startsWith(`${component}-`)) &&
      !keep.includes(path.join(root, name)),
  )
  await Promise.all(stale.map((name) => rm(path.join(root, name), { recursive: true, force: true }).catch(() => {})))
}

async function verified(file: string, pin: WindowsToolsPlan.Pin) {
  const info = await stat(file).catch(() => undefined)
  return info?.size === pin.size && (await sha256(file)) === pin.sha256
}

async function sha256(file: string) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest("hex")
}

async function download(input: Input, archive: string) {
  const pin = input.pins.components[input.component]
  const part = `${archive}.part`
  await mkdir(path.dirname(archive), { recursive: true })
  const failures: unknown[] = []
  // Скачанный целиком, но не дошедший до сверки (служба остановилась) — сразу к сверке.
  const complete = (await stat(part).catch(() => undefined))?.size === pin.size
  for (const url of complete ? [] : WindowsToolsPlan.urls(input.pins, pin)) {
    const done = await fetchTo(input, url, part).then(
      () => true,
      (error: unknown) => {
        failures.push(error)
        return false
      },
    )
    if (done) break
  }
  if (failures.length === 2)
    throw new InstallError("network", `download of ${pin.file} failed`, { cause: failures.at(-1) })
  if ((await sha256(part)) !== pin.sha256) {
    await rm(part, { force: true })
    throw new InstallError("checksum", `checksum of ${pin.file} does not match`)
  }
  await rename(part, archive)
}

/** Скачать в `.part`; начатый файл докачивается запросом с Range, если сервер его понимает. */
async function fetchTo(input: Input, url: string, part: string) {
  const total = input.pins.components[input.component].size
  const have = (await stat(part).catch(() => undefined))?.size ?? 0
  const start = have > 0 && have < total ? have : 0
  const response = await input.fetch(url, {
    headers: start > 0 ? { Range: `bytes=${start}-` } : {},
    signal: input.signal,
  })
  if (!response.ok || !response.body) throw new Error(`${url}: HTTP ${response.status}`)
  const resumed = response.status === 206 && start > 0
  const handle = await open(part, resumed ? "a" : "w")
  let received = resumed ? start : 0
  try {
    for await (const chunk of response.body) {
      await handle.write(chunk)
      received += chunk.length
      input.progress?.(received, total)
    }
  } finally {
    await handle.close()
  }
  if (received !== total) throw new Error(`${url}: got ${received} of ${total} bytes`)
}

async function unpack(input: Input, archive: string) {
  const pin = input.pins.components[input.component]
  const dir = WindowsToolsPlan.directory(input.root, input.component, pin)
  const partial = `${dir}.partial`
  await settle(input, () => rm(partial, { recursive: true, force: true }))
  await mkdir(partial, { recursive: true })
  await WindowsToolsTar.extract(createReadStream(archive).pipe(zlib.createZstdDecompress()), partial).catch(
    async (error: unknown) => {
      if (error instanceof WindowsToolsTar.TarError) {
        await rm(archive, { force: true })
        throw new InstallError("archive", `archive ${pin.file} is broken`, { cause: error })
      }
      throw locked(error) ?? error
    },
  )
  await writeFile(WindowsToolsPlan.marker(partial), JSON.stringify({ file: pin.file, sha256: pin.sha256 }))
  // Каталог без отметки с тем же именем — остаток прерванного; на его место встаёт новый.
  await settle(input, () => rm(dir, { recursive: true, force: true }))
  await settle(input, () => (input.rename ?? rename)(partial, dir))
  return dir
}

/** Шаг, который антивирус может задержать, держа свежий файл: короткие повторы, потом «позже». */
async function settle(input: Input, step: () => Promise<unknown>) {
  const waits = input.waits ?? WAITS
  for (let attempt = 0; ; attempt++) {
    const failure = await step().then(
      () => undefined,
      (error: unknown) => error,
    )
    if (failure === undefined) return
    if (!locked(failure) || attempt >= waits.length) throw locked(failure) ?? failure
    await new Promise((resolve) => setTimeout(resolve, waits[attempt]))
  }
}

function locked(error: unknown) {
  const code = (error as { code?: string } | null)?.code
  return code && LOCKED.has(code)
    ? new InstallError("locked", `a file of the tools is held by another program (${code})`, { cause: error })
    : undefined
}
