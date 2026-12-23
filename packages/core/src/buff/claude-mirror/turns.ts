export * as ClaudeMirrorTurns from "./turns.js"

/** Сколько запросов человека в диалоге и на сколько из них уже начат ответ. Тип, не интерфейс: уходит в KV как JSON. */
export type Turns = {
  readonly asked: number
  readonly answered: number
}

export const count = (rows: readonly { readonly type: string }[]): Turns => {
  let asked = 0
  let answered = 0
  let open = false
  for (const row of rows) {
    if (row.type === "user") {
      asked += 1
      open = true
    } else if (row.type === "assistant" && open) {
      answered += 1
      open = false
    }
  }
  return { asked, answered }
}

/**
 * Что случилось с диалогом с прошлой сверки (#1233). `seen` — человек написал дальше: прежние ответы
 * он прочитал в Claude Code. `answered` — пришёл ответ, и ход кончился. `keep` — что помнить: ответ
 * идущего хода ещё не считается. Прошлой сверки не было — всё, что в диалоге, уже просмотрено.
 */
export const since = (was: Turns | undefined, now: Turns, busy: boolean) => ({
  seen: was !== undefined && now.asked > was.asked,
  answered: was !== undefined && !busy && now.answered > was.answered,
  keep: { asked: now.asked, answered: busy ? Math.min(was?.answered ?? now.answered, now.answered) : now.answered },
})
