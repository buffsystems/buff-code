// #1138: в консоли без входа в Buff предложение перенести Claude Code и Codex и вход в Buff, открытый
// сам, сменяли друг друга: предложение пропадало до следующего запуска. Наше — только одно на экране.
import { expect, test } from "bun:test"
import type { JSX } from "solid-js"
import { showAlone } from "../../src/feature-plugins/buff/harness-alone"

/** Диалог консоли: один на экране, новый заменяет прежний; onClose зовётся до смены, как в ui/dialog. */
const fakeDialog = () => {
  const state: { stack: { element: unknown; onClose?: () => void }[] } = { stack: [] }
  return {
    open: () => state.stack.length > 0,
    show(render: () => JSX.Element, onClose?: () => void) {
      state.stack.forEach((item) => item.onClose?.())
      state.stack = [{ element: render(), onClose }]
    },
    clear() {
      state.stack.forEach((item) => item.onClose?.())
      state.stack = []
    },
    top: () => state.stack[0]?.element,
  }
}
const tick = (ms = 30) => new Promise((done) => setTimeout(done, ms))
const open = (dialog: ReturnType<typeof fakeDialog>) => {
  const answer: { give?: (value: string) => void } = {}
  const shown = showAlone<string>(
    dialog,
    (give) => {
      answer.give = give
      return "ours" as unknown as JSX.Element
    },
    5,
  )
  return { ...shown, answer: (value: string) => answer.give?.(value) }
}
const other = (dialog: ReturnType<typeof fakeDialog>) => dialog.show(() => "sign-in" as unknown as JSX.Element)

test("waits while another dialog is open, then opens", async () => {
  const dialog = fakeDialog()
  other(dialog)
  open(dialog)
  await tick()
  expect(dialog.top()).toBe("sign-in")
  dialog.clear()
  await tick()
  expect(dialog.top()).toBe("ours")
})

test("replaced by another dialog, it comes back after that one closes", async () => {
  const dialog = fakeDialog()
  const shown = open(dialog)
  expect(dialog.top()).toBe("ours")
  other(dialog)
  await tick()
  expect(dialog.top()).toBe("sign-in")
  dialog.clear()
  await tick()
  expect(dialog.top()).toBe("ours")
  shown.answer("move")
  expect(await shown.answered).toBe("move")
  expect(dialog.open()).toBe(false)
})

test("closed by hand with nothing over it — no answer, it does not come back", async () => {
  const dialog = fakeDialog()
  const shown = open(dialog)
  dialog.clear()
  expect(await shown.answered).toBeUndefined()
  await tick()
  expect(dialog.open()).toBe(false)
})

test("close ends it whether shown or waiting", async () => {
  const dialog = fakeDialog()
  other(dialog)
  const waiting = open(dialog)
  waiting.close()
  expect(await waiting.answered).toBeUndefined()
  dialog.clear()
  await tick()
  expect(dialog.open()).toBe(false)
  const shown = open(dialog)
  shown.close()
  expect(await shown.answered).toBeUndefined()
  expect(dialog.open()).toBe(false)
})
