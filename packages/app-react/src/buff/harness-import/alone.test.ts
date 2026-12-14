import { expect, test } from "bun:test"
import { createStore } from "../../core/store"
import { createDialogStack } from "../../dialog/dialogs"
import { showAlone } from "./alone"

// #1138: the offer to bring Claude Code and Codex over and the sign-in that the context chip opens
// by itself were shown one over the other. Ours is shown only alone.

const setup = () => {
  const dialog = createDialogStack()
  const busy = createStore(false)
  const ours = () => dialog.entries.get().filter((entry) => entry.render(() => undefined) === "ours").length
  const other = () => dialog.show(() => "other")
  const open = () => {
    const answer: { give?: (value: string) => void } = {}
    const shown = showAlone<string>(
      dialog,
      function ours(give) {
        answer.give = give
        return "ours"
      },
      busy,
    )
    return { ...shown, answer: (value: string) => answer.give?.(value) }
  }
  return { dialog, busy, ours, other, open }
}

test("waits while another dialog is open, then opens", () => {
  const rig = setup()
  const closeOther = rig.other()
  rig.open()
  expect(rig.ours()).toBe(0)
  closeOther()
  expect(rig.ours()).toBe(1)
  expect(rig.dialog.entries.get()).toHaveLength(1)
})

test("waits while the window is busy (the introduction to come)", () => {
  const rig = setup()
  rig.busy.set(() => true)
  rig.open()
  expect(rig.ours()).toBe(0)
  rig.busy.set(() => false)
  expect(rig.ours()).toBe(1)
})

test("steps aside when another dialog opens over it and comes back after it closes", async () => {
  const rig = setup()
  const shown = rig.open()
  expect(rig.ours()).toBe(1)
  const closeSignIn = rig.other()
  expect(rig.ours()).toBe(0)
  expect(rig.dialog.entries.get()).toHaveLength(1)
  closeSignIn()
  expect(rig.ours()).toBe(1)
  shown.answer("move")
  expect(await shown.answered).toBe("move")
  expect(rig.dialog.entries.get()).toHaveLength(0)
})

test("close ends it whether shown or waiting, and it does not come back", async () => {
  const rig = setup()
  const closeOther = rig.other()
  const waiting = rig.open()
  waiting.close()
  expect(await waiting.answered).toBeUndefined()
  closeOther()
  expect(rig.ours()).toBe(0)
  const shown = rig.open()
  shown.close()
  expect(await shown.answered).toBeUndefined()
  expect(rig.dialog.entries.get()).toHaveLength(0)
})
