import { confirm, intro, log, outro, spinner } from "@clack/prompts"
import { Service } from "@opencode/client/effect/service"
import { Global } from "@opencode/util/global"
import { Effect, FileSystem } from "effect"
import { rmdir } from "node:fs/promises"
import path from "node:path"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"
import { ServerConnection } from "../../services/server-connection"
import { Updater } from "../../services/updater"
import { handlePromptErrors, prompt, requireInteractive } from "../../ui/prompt"
import { errorMessage } from "../../util/error"
import { cleanShellConfig, companions, emptyAfter, removeCommand, sharedBin } from "../../util/shell-path"

export default Runtime.handler(
  Commands.commands.uninstall,
  Effect.fn("cli.uninstall")(function* (input) {
    intro("Uninstall Buff Code")
    const fs = yield* FileSystem.FileSystem
    const global = yield* Global.Service
    const updater = yield* Updater.Service
    const method = yield* updater.method()
    const removal = method ? updater.removal(method) : undefined
    const directories = [
      { path: global.data, label: "Data", keep: input.keepData },
      { path: global.cache, label: "Cache", keep: false },
      { path: global.config, label: "Config", keep: input.keepConfig },
      { path: global.state, label: "State", keep: false },
    ]
    // All channels share these directories. Stop their owners before deleting state or data.
    // Read registrations directly: ServiceConfig.options() can migrate files even during a dry run.
    const services = (yield* fs.exists(global.state))
      ? (yield* fs.readDirectory(global.state)).filter((name) => /^service(?:-.*)?\.json$/.test(name))
      : []
    const shell = method === "curl" ? yield* shellConfigs(global.home) : []
    // Buff (#1179): скрипт установки кладёт рядом с программой ripgrep, git и плагины — они уходят
    // вместе с ней. Сама программа удаляет себя там, где система это позволяет (не на Windows).
    const beside =
      method === "curl"
        ? companions(yield* fs.readDirectory(installDirectory)).map((name) => path.join(installDirectory, name))
        : []
    const removesItself = method === "curl" && process.platform !== "win32"

    log.info(`Installation method: ${method ?? "unknown"}`)
    log.message("The following global files will be removed (shared by Buff Code versions and channels):")
    yield* Effect.forEach(directories, (directory) =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(directory.path))) return
        log.info(`  ${directory.label}: ${directory.path}${directory.keep ? " (keeping)" : ""}`)
      }),
    )
    services.forEach((name) =>
      log.info(`  Stop background service and persistent terminals: ${path.join(global.state, name)}`),
    )
    shell.forEach((file) => log.info(`  Shell PATH: ${file}`))
    if (removal) log.info(`  Package: ${removal.command.join(" ")}`)
    beside.forEach((file) => log.info(`  Bundled tool: ${file}`))
    if (method === "curl") log.info(`  Binary${removesItself ? "" : " (manual removal)"}: ${process.execPath}`)
    if (!method) log.warn("Could not detect the installation method. Remove the installation manually after cleanup.")

    if (input.dryRun) {
      log.warn("Dry run - no changes made")
      outro("Done")
      return
    }
    if (!input.force) {
      yield* requireInteractive("Use --force to uninstall without an interactive terminal, or --dry-run to preview.")
      const accepted = yield* prompt(() =>
        confirm({ message: "Are you sure you want to uninstall?", initialValue: false }),
      )
      if (!accepted) {
        outro("Cancelled")
        return
      }
    }

    const progress = spinner()
    if (services.length) {
      progress.start("Stopping background services...")
      yield* Effect.forEach(services, (name) =>
        Effect.gen(function* () {
          const options = { file: path.join(global.state, name) }
          yield* ServerConnection.shutdownPersistentPty(options).pipe(Effect.ignore)
          yield* Service.stop(options)
        }),
      ).pipe(
        Effect.tap(() => Effect.sync(() => progress.stop("Background services stopped"))),
        Effect.tapCause(() => Effect.sync(() => progress.stop("Failed to stop background services", 1))),
      )
    }

    const errors: string[] = []
    yield* Effect.forEach(directories, (directory) =>
      Effect.gen(function* () {
        if (directory.keep) return
        progress.start(`Removing ${directory.label}...`)
        yield* fs.remove(directory.path, { recursive: true, force: true }).pipe(
          Effect.tap(() => Effect.sync(() => progress.stop(`Removed ${directory.label}`))),
          Effect.catch((error) =>
            Effect.sync(() => {
              progress.stop(`Failed to remove ${directory.label}`, 1)
              errors.push(`${directory.label}: ${errorMessage(error)}`)
            }),
          ),
        )
      }),
    )
    yield* Effect.forEach(shell, (file) =>
      fs.readFileString(file).pipe(
        Effect.flatMap((content) => fs.writeFileString(file, cleanShellConfig(content, installDirectory))),
        Effect.catch((error) => Effect.sync(() => errors.push(`Shell config ${file}: ${errorMessage(error)}`))),
      ),
    )
    if (removal) {
      progress.start(`Running ${removal.command.join(" ")}...`)
      yield* removal.run.pipe(
        Effect.tap(() => Effect.sync(() => progress.stop("Package removed"))),
        Effect.catch((error) =>
          Effect.sync(() => {
            progress.stop("Package manager uninstall failed", 1)
            errors.push(errorMessage(error))
            log.warn(`Run manually: ${removal.command.join(" ")}`)
          }),
        ),
      )
    }
    yield* Effect.forEach(beside, (file) =>
      fs
        .remove(file, { recursive: true, force: true })
        .pipe(Effect.catch((error) => Effect.sync(() => errors.push(`${file}: ${errorMessage(error)}`)))),
    )
    if (removesItself) {
      yield* fs
        .remove(process.execPath, { force: true })
        .pipe(Effect.catch((error) => Effect.sync(() => errors.push(`${process.execPath}: ${errorMessage(error)}`))))
      // Пустые каталоги установки (~/.buff/bin и ~/.buff) убираются; с чужим содержимым остаются.
      yield* Effect.forEach(emptyAfter(installDirectory), (directory) =>
        Effect.promise(() =>
          rmdir(directory).then(
            () => true,
            () => false,
          ),
        ),
      )
    } else if (method === "curl") {
      log.message("To finish removing the binary, run:")
      log.info(`  ${removeCommand(process.execPath, process.platform)}`)
    }
    if (errors.length) yield* Effect.fail(new Error(errors.join("\n")))
    outro("Done")
  }, handlePromptErrors),
)

const installDirectory = path.dirname(process.execPath)

const shellConfigs = Effect.fnUntraced(function* (home: string) {
  const fs = yield* FileSystem.FileSystem
  // V1 and V2 curl installs share a PATH entry; retain it while another binary uses it.
  if (sharedBin(yield* fs.readDirectory(installDirectory), path.basename(process.execPath))) return []
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, ".config")
  const zsh = process.env.ZDOTDIR || home
  const candidates: Record<string, string[]> = {
    fish: [path.join(home, ".config/fish/config.fish"), path.join(xdg, "fish/config.fish")],
    zsh: [
      path.join(zsh, ".zshrc"),
      path.join(zsh, ".zshenv"),
      path.join(xdg, "zsh/.zshrc"),
      path.join(xdg, "zsh/.zshenv"),
    ],
    bash: [
      path.join(home, ".bashrc"),
      path.join(home, ".bash_profile"),
      path.join(home, ".profile"),
      path.join(xdg, "bash/.bashrc"),
      path.join(xdg, "bash/.bash_profile"),
    ],
    ash: [path.join(home, ".ashrc"), path.join(home, ".profile")],
    sh: [path.join(home, ".ashrc"), path.join(home, ".profile")],
  }
  const files = [...new Set(candidates[path.basename(process.env.SHELL || "bash")] ?? candidates.bash)]
  return yield* Effect.filter(files, (file) =>
    fs.readFileString(file).pipe(
      Effect.map((content) => cleanShellConfig(content, installDirectory) !== content),
      Effect.orElseSucceed(() => false),
    ),
  )
})
