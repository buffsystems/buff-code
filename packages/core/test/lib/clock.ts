import { Effect } from "effect"
import { TestClock } from "effect/testing"

// Defers on a real macrotask so pubsub delivery, fiber hops, and filesystem
// work can complete between TestClock advances.
const settle = Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 1)))

const REAL_WAIT_MS = 4_000

// One advance step: let pending real work finish, then fire due TestClock timers.
const tick = Effect.gen(function* () {
  yield* settle
  yield* TestClock.adjust("500 millis")
})

/**
 * Drives every pending TestClock timer to completion: stream debounces register
 * their sleeps from separate fiber hops that a single adjust can miss, so the
 * loop alternates real-macrotask settles with adjusts until the condition
 * holds. Extra adjusts are harmless when nothing is pending. The real work
 * between them is waited for by real time: on a loaded machine a hundred steps
 * pass before a file is read (#1218).
 */
export const advance = Effect.fnUntraced(function* (condition: () => boolean) {
  const until = performance.now() + REAL_WAIT_MS
  for (let attempt = 0; attempt < 100 || performance.now() < until; attempt++) {
    if (condition()) return
    yield* tick
  }
  return yield* Effect.die(new Error(`condition never became true in ${REAL_WAIT_MS} ms of advances`))
})

/**
 * Advances far enough that any pending debounced work would have completed,
 * so a no-op assertion afterwards is meaningful.
 */
export const drain = Effect.gen(function* () {
  for (let round = 0; round < 4; round++) {
    yield* tick
  }
  yield* settle
})
