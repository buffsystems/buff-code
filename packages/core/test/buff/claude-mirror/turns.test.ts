import { expect, test } from "bun:test"
import { ClaudeMirrorTurns } from "../../../src/buff/claude-mirror/turns"

const rows = (...types: string[]) => types.map((type) => ({ type }))

test("a turn is one answer, however many steps it took", () => {
  expect(ClaudeMirrorTurns.count(rows("user", "assistant", "assistant", "user"))).toEqual({ asked: 2, answered: 1 })
})

test("an answer counts once its turn is over, and only once", () => {
  const before = { asked: 1, answered: 1 }
  const working = ClaudeMirrorTurns.since(before, { asked: 2, answered: 2 }, true)
  expect(working).toEqual({ seen: true, answered: false, keep: { asked: 2, answered: 1 } })
  const over = ClaudeMirrorTurns.since(working.keep, { asked: 2, answered: 2 }, false)
  expect(over).toEqual({ seen: false, answered: true, keep: { asked: 2, answered: 2 } })
  expect(ClaudeMirrorTurns.since(over.keep, { asked: 2, answered: 2 }, false).answered).toBe(false)
})

test("a dialog met for the first time has nothing new, even in the middle of a turn's end", () => {
  expect(ClaudeMirrorTurns.since(undefined, { asked: 3, answered: 3 }, false)).toMatchObject({
    seen: false,
    answered: false,
  })
})
