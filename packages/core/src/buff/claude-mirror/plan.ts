// Buff (autonomous-dev/cloud-front#1198): чат Buff Code, который идёт за диалогом Claude Code.
//
// Диалог читается целиком (разборщик `harness-import/chats/claude-code.ts`) и сравнивается со
// строками чата: что совпало с начала — остаётся как есть, со своими номерами; дальше строки
// переписываются на месте, пока вид сообщения тот же (ответ дописался, к нему пришли результаты
// инструментов), а с первого расхождения — убираются и пишутся новые. Так обычный ход диалога —
// только дописывание: клиент, сливающий сообщения по номеру, не видит ни дублей, ни пропаж.
//
// Чат, в который написал кто-то кроме этого слежения (его продолжили в окне или консоли), живёт
// своей жизнью: слежение его больше не трогает (`foreign`).
export * as ClaudeMirrorPlan from "./plan.js"

/** Строка чата в базе. */
export interface Stored {
  readonly id: string
  readonly type: string
  readonly data: unknown
}

/** Сообщение диалога, как его дал разборщик: `id` — новый, если строки для него ещё нет. */
export interface Fresh extends Stored {
  /** Эпоха, мс. */
  readonly created: number
}

export type Plan =
  | { readonly kind: "same" }
  | { readonly kind: "foreign" }
  | {
      readonly kind: "write"
      /** Строки, переписанные на месте: номер прежний. */
      readonly update: Fresh[]
      /** Новые строки, по порядку. */
      readonly insert: Fresh[]
      readonly remove: string[]
      /** Номер последней строки чата после записи и сколько их всего. */
      readonly tail: string
      readonly rows: number
    }

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted)
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, sorted(item)]),
  )
}

/** Сообщение целиком — для «изменилась ли строка». */
const whole = (row: Stored) => JSON.stringify([row.type, sorted(row.data)])

/**
 * Сообщение без отметки продолжения (`providerState`): она стоит на последнем ответе и с каждым
 * новым переходит на него — сам ответ от этого другим не становится.
 */
const said = (row: Stored) => {
  const data = row.data
  if (typeof data !== "object" || data === null) return whole(row)
  const { providerState: _, ...rest } = data as Record<string, unknown>
  return JSON.stringify([row.type, sorted(rest)])
}

/**
 * Строки чата, которые не разговор: смена модели, агента, окна контекста, папки. Их пишет Buff Code
 * (чат перенесли в проект, выбрали модель для будущей ветки) — диалогу они не принадлежат и
 * слежению не мешают: оно их не сравнивает и не трогает.
 */
const SETTINGS = new Set(["model-switched", "agent-switched", "context-switched", "location-switched"])

/** Строки разговора: то, что сравнивается с диалогом. */
export const conversation = <Row extends Stored>(rows: readonly Row[]): Row[] =>
  rows.filter((row) => !SETTINGS.has(row.type))

/** Что слежение само оставляет в хвосте чата, пока диалог идёт: последний ответ и отметку конца хода. */
const OWN_TAIL = new Set(["assistant", "idle"])

/**
 * Что записать в чат. `owned` — последняя строка чата та, что слежение записало в прошлый раз;
 * иначе чат ещё не принят слежением (перенесён раньше) и принимается, только если расходится с
 * диалогом не больше, чем последним ответом и отметкой конца хода.
 */
export function plan(stored: readonly Stored[], fresh: readonly Fresh[], input: { owned: boolean }): Plan {
  let kept = 0
  while (kept < stored.length && kept < fresh.length && said(stored[kept]!) === said(fresh[kept]!)) kept++
  const left = stored.slice(kept)
  if (!input.owned && (left.length > 2 || left.some((row) => !OWN_TAIL.has(row.type)))) return { kind: "foreign" }
  const update = fresh.slice(0, kept).flatMap((row, index) => {
    const was = stored[index]!
    return whole(was) === whole(row) ? [] : [{ ...row, id: was.id }]
  })
  const insert: Fresh[] = []
  const reused = new Set<string>()
  let inPlace = true
  fresh.slice(kept).forEach((row, index) => {
    const was = left[index]
    inPlace &&= was !== undefined && was.type === row.type
    if (!inPlace || !was) return void insert.push(row)
    reused.add(was.id)
    update.push({ ...row, id: was.id })
  })
  const remove = left.filter((row) => !reused.has(row.id)).map((row) => row.id)
  if (!update.length && !insert.length && !remove.length) return { kind: "same" }
  const rows = kept + reused.size + insert.length
  const tail = insert.at(-1)?.id ?? [...reused].at(-1) ?? stored[kept - 1]?.id ?? ""
  return { kind: "write", update, insert, remove, tail, rows }
}
