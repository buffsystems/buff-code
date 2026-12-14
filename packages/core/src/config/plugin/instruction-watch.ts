export * as ConfigInstructionWatch from "./instruction-watch.js"

import { FSUtil } from "@opencode/util/fs-util"
import { Effect, Stream } from "effect"
import type { Scope } from "effect"
import path from "path"
import type { Watcher } from "../../filesystem/watcher.js"

/**
 * Buff (#1137): watching a directory of rules that may not exist yet. A directory that is there is
 * watched as a directory. One that is not is waited for through its parent: when it appears it is
 * watched from then on. Neither it nor its parent exist — nothing to hold on to; the rules are
 * found at the next start.
 */
export const directory = (
  watcher: Watcher.Interface,
  fs: FSUtil.Interface,
  target: string,
  publish: (update: Watcher.Update) => Effect.Effect<void>,
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const watch = Effect.gen(function* () {
      const updates = yield* watcher.subscribe({ path: target, type: "directory" })
      yield* updates.pipe(Stream.runForEach(publish), Effect.forkScoped({ startImmediately: true }))
    })
    if (yield* fs.isDir(target)) return yield* watch
    if (!(yield* fs.isDir(path.dirname(target)))) return
    const appeared = yield* watcher.subscribe({ path: target, type: "file" })
    yield* appeared.pipe(
      Stream.filterEffect(() => fs.isDir(target)),
      Stream.take(1),
      Stream.runForEach((update) => watch.pipe(Effect.andThen(publish(update)))),
      Effect.forkScoped({ startImmediately: true }),
    )
  })
