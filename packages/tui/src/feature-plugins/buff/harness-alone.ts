import type { Dialog } from "@opencode/plugin/tui/context"
import type { JSX } from "solid-js"

/**
 * Один диалог на экране для предложений (#1138, #1237): наше открывается, только когда
 * других нет; если его сменил другой (вход в Buff открывается сам), оно ждёт, пока тот закроется, и
 * открывается снова. Закрытое человеком, когда на экране ничего нет, — без ответа.
 * `answered` — ответ из диалога или undefined после `close()`.
 */

/** Как часто занятая консоль проверяется, прежде чем открыть наш диалог. */
const FREE_MS = 300

type Port = Pick<Dialog, "show" | "clear" | "open">

export function showAlone<A>(
  dialog: Port,
  render: (answer: (value: A) => void) => JSX.Element,
  every = FREE_MS,
  /** Ещё не время, хотя экран свободен: проверяется только перед показом. */
  busy: () => boolean = () => false,
): { answered: Promise<A | undefined>; close: () => void } {
  const state: { settled: boolean; shown: boolean; timer?: ReturnType<typeof setTimeout> } = {
    settled: false,
    shown: false,
  }
  const resolved: { resolve?: (value: A | undefined) => void } = {}
  const answered = new Promise<A | undefined>((resolve) => (resolved.resolve = resolve))

  const finish = (value: A | undefined) => {
    if (state.settled) return
    state.settled = true
    clearTimeout(state.timer)
    if (state.shown) {
      state.shown = false
      dialog.clear()
    }
    resolved.resolve?.(value)
  }
  const later = (step: () => void, ms: number) => (state.timer = setTimeout(step, ms))
  const tryShow = (): void => {
    if (state.settled || state.shown) return
    if (dialog.open() || busy()) return void later(tryShow, every)
    state.shown = true
    dialog.show(() => render(finish), closed)
  }
  // Зовётся до смены диалога: что на экране после неё, видно чуть позже.
  const closed = () => {
    if (state.settled || !state.shown) return
    state.shown = false
    later(() => (dialog.open() ? tryShow() : finish(undefined)), 0)
  }

  tryShow()
  return { answered, close: () => finish(undefined) }
}
