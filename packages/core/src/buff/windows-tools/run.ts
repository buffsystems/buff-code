export * as WindowsToolsRun from "./run.js"

import { existsSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "path"
import type { BuffWindowsTools } from "@opencode/schema/buff-windows-tools"
import { WindowsToolsCurrent } from "./current.js"
import { WindowsToolsInstall } from "./install.js"
import { WindowsToolsPlan } from "./plan.js"

/**
 * Ход установки набора для Windows (#1135) в процессе службы: обзор машины, загрузка нужных
 * частей в фоне (старт и первое сообщение её не ждут), повтор с нарастающей паузой после сбоя,
 * «Скачать заново» и «Удалить» из настроек. Каждое изменение — снимок для команд
 * (`WindowsToolsCurrent`) и состояние для окна и консоли.
 */

export type Deps = {
  readonly pins: WindowsToolsPlan.Pins | undefined
  readonly root: string
  readonly fetch: WindowsToolsInstall.Fetch
  /** Что у человека своё — смотрится заново перед каждой попыткой. */
  readonly survey: () => WindowsToolsPlan.Found
  /** Одна установка на машину: окно и консоль могут работать разными процессами. Занято — undefined. */
  readonly lock: <A>(body: () => Promise<A>) => Promise<A | undefined>
  /** Паузы перед повторами после сбоя; последняя повторяется дальше без конца. */
  readonly delays?: readonly number[]
  readonly waits?: readonly number[]
}

const DELAYS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000]
const BUSY_DELAY = 30_000
const STATE = "state.json"

type Listener = (status: BuffWindowsTools.Status) => void

export function create(deps: Deps) {
  const listeners = new Set<Listener>()
  let status: BuffWindowsTools.Status = { state: "off", parts: [] }
  let running: Promise<void> | undefined
  let controller: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let lastEmit = 0

  const publish = (next: BuffWindowsTools.Status, force = true) => {
    status = next
    const now = Date.now()
    if (!force && now - lastEmit < 250) return
    lastEmit = now
    for (const listener of listeners) listener(status)
  }

  const installed = (): WindowsToolsPlan.Installed => {
    const pins = deps.pins
    if (!pins) return {}
    return Object.fromEntries(
      WindowsToolsPlan.COMPONENTS.flatMap((component) => {
        const dir = WindowsToolsInstall.installed(deps.root, component, pins.components[component])
        return dir ? [[component, dir]] : []
      }),
    )
  }

  const parts = (found: WindowsToolsPlan.Found, ready: WindowsToolsPlan.Installed): BuffWindowsTools.Part[] => {
    const need = new Set(WindowsToolsPlan.needed(found))
    return WindowsToolsPlan.COMPONENTS.map((name) => ({
      name,
      source: !need.has(name) ? "user" : ready[name] ? "ours" : "missing",
    }))
  }

  const removed = () =>
    readFile(path.join(deps.root, STATE), "utf8")
      .then((text) => (JSON.parse(text) as { removed?: boolean }).removed === true)
      .catch(() => false)

  const snapshot = async (found: WindowsToolsPlan.Found, ready: WindowsToolsPlan.Installed) => {
    const shims = found.python && !found.python3 ? await pythonShims(deps.root).catch(() => undefined) : undefined
    WindowsToolsCurrent.set({ found, installed: ready, shims })
  }

  const attempt = async () => {
    const pins = deps.pins
    if (!pins) return
    const found = deps.survey()
    const ready = installed()
    if (await removed()) {
      WindowsToolsCurrent.set({ found, installed: {} })
      return publish({ state: "removed", parts: parts(found, {}) })
    }
    await snapshot(found, ready)
    const missing = WindowsToolsPlan.needed(found).filter((component) => !ready[component])
    if (missing.length === 0) {
      failures = 0
      publish({ state: "ready", parts: parts(found, ready) })
      await WindowsToolsInstall.cleanup(deps.root, Object.values(ready))
      return
    }
    const total = missing.reduce((sum, component) => sum + pins.components[component].size, 0)
    let done = 0
    controller = new AbortController()
    const signal = controller.signal
    publish({ state: "downloading", parts: parts(found, ready), received: 0, total })
    const outcome = await deps
      .lock(async () => {
        for (const component of missing) {
          ready[component] = await WindowsToolsInstall.install({
            pins,
            component,
            root: deps.root,
            fetch: deps.fetch,
            signal,
            waits: deps.waits,
            progress: (received, size) =>
              publish(
                received === size
                  ? { state: "unpacking", parts: parts(found, ready) }
                  : { state: "downloading", parts: parts(found, ready), received: done + received, total },
                received === size,
              ),
          })
          done += pins.components[component].size
          await snapshot(found, ready)
        }
        return true
      })
      .catch((error: unknown) => error)
    if (signal.aborted) return
    if (outcome === undefined) return later(BUSY_DELAY)
    if (outcome !== true) {
      const reason = outcome instanceof WindowsToolsInstall.InstallError ? outcome.reason : "other"
      publish({ state: "failed", parts: parts(found, ready), reason })
      const delays = deps.delays ?? DELAYS
      later(delays[Math.min(failures, delays.length - 1)]!)
      failures++
      return
    }
    failures = 0
    publish({ state: "ready", parts: parts(found, ready) })
    await WindowsToolsInstall.cleanup(deps.root, Object.values(ready))
  }

  const later = (delay: number) => {
    clearTimeout(timer)
    timer = setTimeout(() => void run(), delay)
    timer.unref?.()
  }

  /** Одна попытка за раз; следующая ждёт текущую. */
  const run = () => {
    clearTimeout(timer)
    const next = (running ?? Promise.resolve()).then(() => attempt().catch(() => undefined))
    running = next
    return next
  }

  return {
    status: () => status,
    watch: (listener: Listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** При запуске службы: в фоне, ничего не ждёт. */
    start: () => {
      if (!deps.pins || running) return
      void run()
    },
    /** «Скачать заново»: и после сбоя, и после «Удалить». */
    install: async () => {
      await rm(path.join(deps.root, STATE), { force: true })
      failures = 0
      await run()
      return status
    },
    /** «Удалить»: команды сразу перестают брать наше, каталоги уходят (занятое — при следующей уборке). */
    remove: async () => {
      controller?.abort()
      await mkdir(deps.root, { recursive: true })
      await writeFile(path.join(deps.root, STATE), JSON.stringify({ removed: true }))
      await run()
      await WindowsToolsInstall.cleanup(deps.root, [])
      await rm(path.join(deps.root, "downloads"), { recursive: true, force: true }).catch(() => {})
      return status
    },
  }
}

/** `python3` для Python человека: на Windows его установщик даёт только `python`, а `python3` в PATH — заглушка магазина. */
async function pythonShims(root: string) {
  const dir = path.join(root, "shims")
  if (existsSync(path.join(dir, "python3.cmd"))) return dir
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, "python3"), '#!/bin/sh\nexec python "$@"\n')
  await writeFile(path.join(dir, "python3.cmd"), "@python %*\r\n")
  return dir
}
