import { createRequire } from "node:module"
import { isSea } from "node:sea"
import type { spawn } from "@lydell/node-pty"
import { wrapSpawn } from "@opencode/util/spawn-wrapper"
import type { Opts, Proc } from "./pty.js"

export type { Disp, Exit, Opts, Proc } from "./pty.js"

const pty = createRequire(import.meta.url)(process.env.OPENCODE_NODE_PTY_PATH ?? "@lydell/node-pty") as {
  spawn: typeof spawn
}

function spawnPty(file: string, args: string[], opts: Opts): Proc {
  // Buff (#1053): the terminal's shell starts through the host's wrapper, like every other program.
  const started = wrapSpawn(file, args)
  const proc = pty.spawn(
    started.command,
    started.args,
    process.platform === "win32" && isSea() ? { ...opts, useConptyDll: true } : opts,
  )
  return {
    pid: proc.pid,
    onData(listener) {
      return proc.onData(listener)
    },
    onExit(listener) {
      return proc.onExit(listener)
    },
    write(data) {
      proc.write(data)
    },
    resize(cols, rows) {
      proc.resize(cols, rows)
    },
    kill(signal) {
      proc.kill(signal)
    },
  }
}

export { spawnPty as spawn }
