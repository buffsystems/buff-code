import { BuffLinks } from "@opencode/schema/buff-links"
import { app, autoUpdater } from "electron"
import pkg from "electron-updater"
import { execFile } from "node:child_process"
import { rm } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { Effect } from "effect"
import { CHANNEL } from "../constants"
import { openExternalURL } from "../files"
import { setAppQuitting } from "../windows"
import type { Platform } from "./index"
import { legacyUpdaterCache } from "./legacy-cache"
import { MacInstall } from "./mac-install"
import { requiresStableMacInstaller, stableMacDownload } from "./migration"

const updateClient = pkg.autoUpdater
const restartTimeout = 10_000
// Buff: бета-канала с переходом на стабильный установщик у нас нет; адрес — наш канал обновлений.
const stableArtifact = `${BuffLinks.site}/update/api/latest/desktop/buff-code/stable.json`

export const make = Effect.gen(function* () {
  const external = requiresStableMacInstaller(process.platform, CHANNEL)
  const runFork = Effect.runForkWith(yield* Effect.context())
  updateClient.logger = {
    info: (...args) => runFork(Effect.logInfo(...args)),
    warn: (...args) => runFork(Effect.logWarning(...args)),
    error: (...args) => runFork(Effect.logError(...args)),
    debug: (...args) => runFork(Effect.logDebug(...args)),
  }
  updateClient.channel = "latest"
  updateClient.allowPrerelease = false
  // Buff: «откат» разрешён ради перехода со старой нумерации (2.0.11-buff.N → 0.24+, #848) — без него
  // такие окна застрянут. Настоящее понижение (канал отстал от установленной сборки, #1030) отсекает
  // сам Updater: обновлением считается только более поздний выпуск (`isNewer`).
  updateClient.allowDowngrade = true
  updateClient.autoDownload = false
  // macOS installs through MacInstall, never Squirrel's ShipIt (#1114): with this off electron-updater only downloads.
  updateClient.autoInstallOnAppQuit = false
  yield* Effect.logInfo("auto updater configured", {
    channel: updateClient.channel,
    allowPrerelease: updateClient.allowPrerelease,
    allowDowngrade: updateClient.allowDowngrade,
    currentVersion: app.getVersion(),
  })
  // Buff (#1176): прежняя папка загрузок обновлений больше не нужна; не удалилась — не беда.
  const legacy = legacyUpdaterCache(process.platform, process.env, homedir())
  if (legacy)
    yield* Effect.promise(() => rm(legacy, { recursive: true, force: true }).catch(() => undefined)).pipe(
      Effect.forkDetach,
    )
  const beforeQuit = () => setAppQuitting()
  autoUpdater.on("before-quit-for-update", beforeQuit)
  const mac = process.platform === "darwin" ? yield* macInstaller : undefined

  return {
    checkForUpdate: Effect.tryPromise({
      try: async () => {
        if (external) {
          const response = await fetch(stableArtifact)
          if (!response.ok) throw new Error(`Stable Buff Code update check failed: ${response.status}`)
          const download = stableMacDownload(await response.json(), process.arch)
          if (!download) throw new Error("Stable Buff Code download is unavailable")
          return { mode: "external", ...download } as const
        }
        const result = await updateClient.checkForUpdates()
        if (!result?.isUpdateAvailable) return undefined
        return { mode: "restart", version: result.updateInfo.version } as const
      },
      catch: (error) => error,
    }),
    stageUpdate: mac?.stage ?? stageUpdate,
    installAndRestart: mac?.installAndRestart ?? installAndRestart,
    externalInstall: external ? (url) => openExternalURL(url) : undefined,
    dispose: () => {
      autoUpdater.off("before-quit-for-update", beforeQuit)
      mac?.dispose()
    },
  } satisfies Platform
})

function stageUpdate(options: { readonly differential: boolean }) {
  return Effect.tryPromise({
    try: () => {
      // Only the NSIS cache goes stale: AppImage reads the blockmap embedded in the running file.
      updateClient.disableDifferentialDownload = process.platform === "win32" && !options.differential
      return updateClient.downloadUpdate()
    },
    catch: (error) => error,
  }).pipe(Effect.asVoid)
}

const run: MacInstall.Run = (command, args) => promisify(execFile)(command, args, { maxBuffer: 1 << 20 })

/**
 * The macOS update (#1114): the download is unpacked beside the app and checked, then swapped in on quit or on
 * «Restart». What an earlier launch left — the replaced app, an unfinished update, ShipIt's pending install — goes away.
 */
const macInstaller = Effect.gen(function* () {
  const runFork = Effect.runForkWith(yield* Effect.context())
  const bundle = MacInstall.bundleOf(process.execPath)
  let staged: string | undefined
  // Staging waits for this, so the cleanup never removes an update being unpacked.
  const leftovers = (async () => {
    if (!bundle) return
    await MacInstall.cleanup(bundle, run)
    const plist = path.join(bundle, "Contents", "Info.plist")
    const { stdout } = await run("plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plist])
    await MacInstall.forgetShipIt(homedir(), stdout.trim(), run)
  })().catch((error) => runFork(Effect.logWarning("update leftovers were not removed", { error })))
  const swap = () => {
    if (!bundle || !staged) return false
    const next = staged
    staged = undefined
    MacInstall.swap(bundle, next)
    runFork(Effect.logInfo("update installed", { bundle }))
    return true
  }
  const installOnQuit = () => {
    try {
      swap()
    } catch (error) {
      runFork(Effect.logError("update install on quit failed, the app is kept", { error }))
    }
  }
  app.on("will-quit", installOnQuit)
  return {
    stage: (_options: { readonly differential: boolean }) =>
      Effect.tryPromise({
        try: async () => {
          if (!bundle) throw new Error(`Not running from an app bundle: ${process.execPath}`)
          staged = undefined
          await leftovers
          const downloaded = new Promise<pkg.UpdateDownloadedEvent>((resolve) =>
            updateClient.once("update-downloaded", resolve),
          )
          await updateClient.downloadUpdate()
          const { downloadedFile, version } = await downloaded
          staged = await MacInstall.stage({ zip: downloadedFile, bundle, version, run })
        },
        catch: (error) => error,
      }),
    installAndRestart: Effect.try({
      try: () => {
        if (!swap()) throw new Error("No update is staged")
        app.relaunch()
        app.quit()
      },
      catch: (error) => error,
    }).pipe(Effect.andThen(Effect.never)),
    dispose: () => app.off("will-quit", installOnQuit),
  }
})

const installAndRestart = Effect.callback<void, Error>((resume) => {
  const cleanup = () => {
    autoUpdater.removeListener("before-quit-for-update", started)
    updateClient.removeListener("error", fail)
  }
  const started = () => {
    cleanup()
    resume(Effect.void)
  }
  const fail = (error: Error) => {
    cleanup()
    resume(Effect.fail(error))
  }

  autoUpdater.once("before-quit-for-update", started)
  updateClient.once("error", fail)
  try {
    updateClient.quitAndInstall()
  } catch (error) {
    fail(error instanceof Error ? error : new Error(String(error)))
  }
  return Effect.sync(cleanup)
}).pipe(
  Effect.timeoutOrElse({
    duration: restartTimeout,
    orElse: () =>
      Effect.logError("update restart did not start").pipe(
        Effect.andThen(Effect.fail(new Error("Update restart did not start"))),
      ),
  }),
  Effect.tapError(() => Effect.sync(() => setAppQuitting(false))),
  Effect.andThen(Effect.never),
)
