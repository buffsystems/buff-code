// Buff (#1053): the spawner starts every program through the host's wrapper when one is named.
import { afterEach, describe, expect } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode/util/cross-spawn-spawner"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "../lib/effect"

const fx = testEffect(LayerNode.compile(CrossSpawnSpawner.node))
const text = (stream: Stream.Stream<Uint8Array, unknown>) =>
  Stream.mkUint8Array(stream).pipe(Effect.map((bytes) => new TextDecoder().decode(bytes).trim()))

/** A wrapper that marks its children and starts them: `WRAPPED=1 exec "$@"`. */
async function wrapper() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "spawn-wrapper-"))
  const file = path.join(dir, "wrap")
  await fs.writeFile(file, '#!/bin/sh\nWRAPPED=1 exec "$@"\n', { mode: 0o755 })
  return { dir, file }
}

const before = process.env.BUFF_SPAWN_WRAPPER
afterEach(() => {
  if (before === undefined) delete process.env.BUFF_SPAWN_WRAPPER
  else process.env.BUFF_SPAWN_WRAPPER = before
})

describe.skipIf(process.platform === "win32")("spawn wrapper (#1053)", () => {
  fx.effect("a program starts through the wrapper with its arguments and exit code intact", () =>
    Effect.gen(function* () {
      const made = yield* Effect.promise(wrapper)
      process.env.BUFF_SPAWN_WRAPPER = made.file
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make("sh", ["-c", 'echo "$WRAPPED:$1"; exit 7', "sh", "a b"], { extendEnv: true }),
      )
      expect(yield* text(handle.stdout)).toBe("1:a b")
      expect(yield* handle.exitCode).toBe(ChildProcessSpawner.ExitCode(7))
      yield* Effect.promise(() => fs.rm(made.dir, { recursive: true, force: true }))
    }),
  )

  fx.effect("a shell line runs whole inside the wrapper", () =>
    Effect.gen(function* () {
      const made = yield* Effect.promise(wrapper)
      process.env.BUFF_SPAWN_WRAPPER = made.file
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('echo "first:$WRAPPED" && echo "second:$WRAPPED"', [], { shell: true, extendEnv: true }),
      )
      expect(yield* text(handle.stdout)).toBe("first:1\nsecond:1")
      yield* Effect.promise(() => fs.rm(made.dir, { recursive: true, force: true }))
    }),
  )

  fx.effect("without a wrapper a program starts as it is", () =>
    Effect.gen(function* () {
      delete process.env.BUFF_SPAWN_WRAPPER
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make("sh", ["-c", 'echo "[$WRAPPED]"'], { extendEnv: true }))
      expect(yield* text(handle.stdout)).toBe("[]")
    }),
  )
})
