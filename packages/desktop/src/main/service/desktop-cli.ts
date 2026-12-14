export * as DesktopCli from "./desktop-cli"

import { execFile, spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { promisify } from "node:util"
import { app } from "electron"
import { Context, Effect, FileSystem, Layer, Option, Path } from "effect"
import installer from "../../../../../buff/install?raw"
import { DesktopPaths } from "../paths"
import { BUNDLED_CLI_VERSION_KEY } from "../storage/keys"
import { getStore } from "../storage/store"
import { parseCliVersion } from "./cli-version"
import { BuffRipgrepStage } from "../buff/ripgrep"
import { BuffGitStage } from "../buff/git"
import { BuffPluginsStage } from "../buff/plugins"

const execFileAsync = promisify(execFile)

export interface Resolved {
  readonly version: string
  readonly command: readonly string[]
  readonly binary?: string
  readonly wslBuild?: { readonly script: string; readonly output: string }
}

export interface Interface {
  readonly resolve: Effect.Effect<Resolved>
  readonly install: Effect.Effect<string, Error>
}

export class Service extends Context.Service<Service, Interface>()("opencode/desktop/DesktopCli") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const path = yield* Path.Path
    const resolve = yield* Effect.cached(
      make().pipe(Effect.provide(yield* Effect.context<FileSystem.FileSystem | Path.Path>()), Effect.orDie),
    )
    const install = Effect.gen(function* () {
      if (process.platform !== "darwin") return yield* Effect.fail(new Error("CLI installation requires macOS"))
      const cli = yield* resolve
      if (!cli.binary) return yield* Effect.fail(new Error("Bundled CLI executable is unavailable"))
      const home = app.getPath("home")
      yield* runInstaller(cli.binary, home)
      return path.join(home, ".buff", "bin", "buff")
    })
    return Service.of({ resolve, install })
  }),
)

const make = Effect.fn("DesktopCli.resolve")(function* () {
  const development = !app.isPackaged && process.env.OPENCODE_DESKTOP_CLI_DEV
  const version = process.env.OPENCODE_VERSION ?? "local"
  const cli = development
    ? {
        version,
        command: [
          "bun",
          "run",
          "--cwd",
          development,
          `--define=OPENCODE_VERSION=${JSON.stringify(version)}`,
          "src/index.ts",
        ],
        binary: undefined,
      }
    : yield* resolveBundledCli(!app.isPackaged && process.env.OPENCODE_DESKTOP_ISOLATED_SERVER === "1")
  return {
    ...cli,
    wslBuild:
      app.isPackaged || !process.env.OPENCODE_DESKTOP_WSL_CLI_BUILD || !process.env.OPENCODE_DESKTOP_WSL_CLI_OUTPUT
        ? undefined
        : {
            script: process.env.OPENCODE_DESKTOP_WSL_CLI_BUILD,
            output: process.env.OPENCODE_DESKTOP_WSL_CLI_OUTPUT,
          },
  } satisfies Resolved
})

const resolveBundledCli = Effect.fn("DesktopCli.resolveBundled")(function* (isolated: boolean) {
  const path = yield* Path.Path
  const paths = yield* DesktopPaths.resolve
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, executableName())
    : path.join(paths.developmentResourcesRoot, isolated ? developmentExecutableName() : executableName())
  yield* Effect.logInfo("v2 CLI executable resolved", { bundled, packaged: app.isPackaged })
  const version = yield* bundledVersion(bundled)
  const binary = app.isPackaged || isolated ? yield* installCli(bundled, version) : bundled
  return { version, binary, command: [binary] }
})

// Spawning the bundled executable for `--version` costs ~400 ms of startup on a 200 MB binary (and
// several seconds on the first launch after an update, while the antivirus scans it). The build
// writes the version next to the executable, so a packaged app never spawns; the per-identity cache
// covers executables that arrived without that file.
const bundledVersion = Effect.fn("DesktopCli.bundledVersion")(function* (bundled: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // Synchronous on purpose: this sits on the path to the first window's IPC port, and a queued
  // async read waits behind everything else the main thread is doing at that moment.
  const shipped = yield* Effect.sync(() => {
    try {
      return readFileSync(path.join(path.dirname(bundled), "buff.version"), "utf8").trim()
    } catch {
      return ""
    }
  })
  if (shipped) {
    yield* Effect.logInfo("v2 CLI version bundled", { version: shipped })
    return shipped
  }
  const stat = yield* fs.stat(bundled).pipe(Effect.orElseSucceed(() => undefined))
  const identity = stat ? `${stat.size}:${Option.getOrUndefined(stat.mtime)?.getTime() ?? ""}` : undefined
  const store = getStore()
  const cached = store.get(BUNDLED_CLI_VERSION_KEY)
  if (identity && isVersionCache(cached) && cached.path === bundled && cached.identity === identity) {
    yield* Effect.logInfo("v2 CLI version reused", { version: cached.version })
    return cached.version
  }
  const version = parseCliVersion(yield* run(bundled, ["--version"]))
  if (identity) store.set(BUNDLED_CLI_VERSION_KEY, { path: bundled, identity, version } satisfies VersionCache)
  return version
})

type VersionCache = { path: string; identity: string; version: string }

function isVersionCache(value: unknown): value is VersionCache {
  if (!value || typeof value !== "object") return false
  const cache = value as Record<string, unknown>
  return typeof cache.path === "string" && typeof cache.identity === "string" && typeof cache.version === "string"
}

export const cleanStages = Effect.fn("DesktopCli.cleanStages")(function* (binary: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const current = path.dirname(binary)
  const root = path.dirname(current)
  const entries = yield* fs.readDirectory(root)
  yield* Effect.forEach(
    entries,
    Effect.fnUntraced(function* (entry) {
      const target = path.join(root, entry)
      if (target === current) return
      const stat = yield* fs.stat(target).pipe(Effect.orElseSucceed(() => undefined))
      if (stat?.type !== "Directory") return
      yield* fs
        .remove(target, { recursive: true, force: true })
        .pipe(Effect.catch((error) => Effect.logError("failed to clean staged v2 CLI", { path: target, error })))
    }),
    { concurrency: "unbounded" },
  )
})

const installCli = Effect.fn("DesktopCli.install")(function* (source: string, version: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(app.getPath("userData"), "cli", version.replace(/[^a-zA-Z0-9._-]/g, "-"))
  const destination = path.join(directory, executableName())
  // Buff (#443): ripgrep сборки — рядом с копией консоли, иначе поиск по файлам пойдёт в сеть.
  // Не разложился — служба всё равно стартует: ядро в крайнем случае скачает ripgrep само.
  const ripgrep = Effect.tryPromise(() => BuffRipgrepStage.stage(source, directory, process.platform)).pipe(
    Effect.catch((error) => Effect.logWarning("bundled ripgrep not staged", { error: String(error) })),
  )
  // Buff (#495): встроенный git — снимкам сессии нужен git от 2.35. Не разложился — служба стартует,
  // снимки пойдут системным git, а без подходящего ядро предупредит.
  const git = Effect.tryPromise(() => BuffGitStage.stage(source, directory)).pipe(
    Effect.catch((error) => Effect.logWarning("bundled git not staged", { error: String(error) })),
  )
  // Buff (#1142): плагины сборки — ядро ищет плагин обрезки контекста рядом с консолью. Не
  // разложились — служба стартует, чат обойдётся штатным сжатием.
  const plugins = Effect.tryPromise(() => BuffPluginsStage.stage(source, directory)).pipe(
    Effect.catch((error) => Effect.logWarning("bundled plugins not staged", { error: String(error) })),
  )
  if (existsSync(destination)) {
    yield* ripgrep
    yield* git
    yield* plugins
    yield* Effect.logInfo("v2 CLI staged executable reused", { path: destination, version })
    return destination
  }

  const temp = destination + `.${process.pid}.tmp`
  yield* fs.makeDirectory(directory, { recursive: true })
  yield* fs.copyFile(source, temp)
  if (process.platform !== "win32") yield* fs.chmod(temp, 0o755)
  yield* fs
    .rename(temp, destination)
    .pipe(Effect.catch((error) => fs.remove(temp, { force: true }).pipe(Effect.andThen(Effect.fail(error)))))
  yield* ripgrep
  yield* git
  yield* plugins
  yield* Effect.logInfo("v2 CLI executable staged", { source, path: destination, version })
  return destination
})

const run = Effect.fn("DesktopCli.run")(function* (binary: string, args: string[]) {
  yield* Effect.logInfo("v2 CLI command started", { binary, args })
  const result = yield* Effect.tryPromise(() => execFileAsync(binary, args, { windowsHide: true })).pipe(
    Effect.tapError((error) => {
      const output = error as { stdout?: string; stderr?: string }
      return Effect.logError("v2 CLI command failed", {
        args,
        error: error instanceof Error ? error.message : String(error),
        stdout: output.stdout?.trim() ?? "",
        stderr: output.stderr?.trim() ?? "",
      })
    }),
  )
  const stdout = result.stdout.trim()
  const stderr = result.stderr.trim()
  yield* Effect.logInfo("v2 CLI command completed", { args, stdout, stderr })
  return stdout
})

const runInstaller = Effect.fn("DesktopCli.installForUser")(function* (binary: string, home: string) {
  yield* Effect.tryPromise({
    try: () =>
      new Promise<void>((resolve, reject) => {
        const child = spawn("/bin/bash", ["-s", "--", "--binary", binary], {
          env: { ...process.env, HOME: home },
          stdio: ["pipe", "ignore", "pipe"],
        })
        let stderr = ""
        child.stderr.on("data", (chunk) => (stderr += chunk))
        child.on("error", reject)
        child.on("close", (code) => {
          if (code === 0) return resolve()
          reject(new Error(stderr.trim() || `CLI installer exited with code ${code}`))
        })
        child.stdin.end(installer)
      }),
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })
})

function executableName() {
  return process.platform === "win32" ? "buff.exe" : "buff"
}

function developmentExecutableName() {
  return process.platform === "win32" ? "buff-dev.exe" : "buff-dev"
}
