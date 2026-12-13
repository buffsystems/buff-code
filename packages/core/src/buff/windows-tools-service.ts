export * as BuffWindowsToolsService from "./windows-tools-service.js"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { Flock } from "@opencode/util/flock"
import { Global } from "@opencode/util/global"
import { ShellSelect } from "../shell/select.js"
import { which } from "../util/which.js"
import { WindowsToolsPlan } from "./windows-tools/plan.js"
import { WindowsToolsRun } from "./windows-tools/run.js"

/**
 * Набор инструментов для Windows (#1135) — одна служба на процесс: каталоги плагинов отдают её
 * состояние окну и консоли и запускают её, а установка идёт одна на машину (замок в папке
 * состояния: окно и консоль могут быть разными процессами).
 */

const make = Effect.gen(function* () {
  const global = yield* Global.Service
  return WindowsToolsRun.create({
    pins: process.platform === "win32" ? WindowsToolsPlan.pins() : undefined,
    root: WindowsToolsPlan.root(global.data),
    fetch: (url, init) => fetch(url, init),
    survey: () => survey(global.bin),
    lock: (body) =>
      Flock.acquire("buff-windows-tools", { timeoutMs: 1_000 }).then(
        async (lease) => {
          await using _ = lease
          return await body()
        },
        () => undefined,
      ),
  })
})

/** Что у человека своё: Git Bash рядом с его git, настоящий Python (не заглушка магазина), jq, zip. */
function survey(bin: string): WindowsToolsPlan.Found {
  const find = (name: string) => WindowsToolsPlan.real(which(name, undefined, bin) ?? undefined)
  return {
    gitbash: ShellSelect.gitbash(undefined, bin),
    python: find("python"),
    python3: find("python3"),
    jq: find("jq"),
    zip: find("zip"),
  }
}

export type Interface = ReturnType<typeof WindowsToolsRun.create>

export class Service extends Context.Service<Service, Interface>()("@buff/WindowsToolsService") {}

export const node = makeGlobalNode({ service: Service, layer: Layer.effect(Service, make), deps: [Global.node] })
