// One dialog at a time for the Claude Code and Codex offer (#1138): ours opens only while no other
// dialog is open and nothing else is about to (`busy` — the introduction); when another opens over
// it — the sign-in the context chip opens by itself — ours steps aside and comes back once the
// window is free again.

import type { ReactNode } from "react"
import type { Readable } from "../../core/store"
import type { DialogStack } from "../../dialog/dialogs"

type Render<A> = (answer: (value: A) => void) => ReactNode

/** `answered` resolves with the answer given in the dialog, or undefined after `close()`. */
export function showAlone<A>(
  dialog: DialogStack,
  render: Render<A>,
  busy: Readable<boolean>,
): { answered: Promise<A | undefined>; close: () => void } {
  const state: { settled: boolean; hide?: () => void } = { settled: false }
  const resolved: { resolve?: (value: A | undefined) => void } = {}
  const answered = new Promise<A | undefined>((resolve) => (resolved.resolve = resolve))
  const own = (close: () => void) => render((value) => (close(), finish(value)))

  const hide = () => {
    const shown = state.hide
    state.hide = undefined
    shown?.()
  }
  const check = () => {
    if (state.settled) return
    const entries = dialog.entries.get()
    if (state.hide) {
      const at = entries.findIndex((entry) => entry.render === own)
      if (at === -1 || at < entries.length - 1) hide()
      return
    }
    if (entries.length === 0 && !busy.get()) state.hide = dialog.show(own)
  }
  const stops = [dialog.entries.subscribe(check), busy.subscribe(check)]
  const finish = (value: A | undefined) => {
    if (state.settled) return
    state.settled = true
    stops.forEach((stop) => stop())
    hide()
    resolved.resolve?.(value)
  }
  check()
  return { answered, close: () => finish(undefined) }
}
