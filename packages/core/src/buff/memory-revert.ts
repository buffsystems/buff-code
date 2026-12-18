export * as BuffMemoryRevert from "./memory-revert.js"

import { Effect } from "effect"
import { SessionRevert } from "../session/revert.js"
import type { SessionMessage } from "../session/message.js"
import { BuffMemoryStore } from "./memory-store.js"
import { BuffMemoryTool } from "./memory-tool.js"

/**
 * Откат чата забирает из памяти записанное из стёртой части (#1158): заметки, которые сохранила,
 * поменяла или убрала модель в стёртых ответах, фоновый проход по стёртым сообщениям или субагент,
 * начатый в них. Отмена идёт от поздних к ранним: новая заметка уходит в корзину, поменянная
 * получает прежний текст, убранная возвращается. Заметку, которую с тех пор поменял кто-то ещё,
 * откат не трогает. Отмена повторяема: второй раз она ничего не находит.
 */

export type Change = BuffMemoryTool.Saved | BuffMemoryTool.Updated | BuffMemoryTool.Removed
type Recorded = Change & { readonly agent?: string }

const WRITES = new Set<string>([BuffMemoryTool.TOOLS.save, BuffMemoryTool.TOOLS.update, BuffMemoryTool.TOOLS.forget])
const ACTIONS = new Set(["saved", "updated", "removed"])

/** Записи памяти в вызовах инструментов — в порядке вызовов. Вызов без записи («уже есть», отказ) — не в счёт. */
export function changes(tools: readonly SessionMessage.AssistantTool[]): Recorded[] {
  return tools.flatMap((tool) => {
    if (!WRITES.has(tool.name) || tool.state.status !== "completed") return []
    const memory = tool.state.metadata?.memory
    if (!memory || typeof memory !== "object" || Array.isArray(memory)) return []
    const action = (memory as { action?: unknown }).action
    return typeof action === "string" && ACTIONS.has(action) ? [memory as unknown as Recorded] : []
  })
}

/** Отменить одну запись, если заметка всё ещё такая, какой эта запись её оставила; отменена ли. */
export function undo(place: BuffMemoryStore.Place, change: Change): Promise<boolean> {
  return BuffMemoryStore.turn(place, async (store) => {
    const entry = store.entries.find((item) => item.id === change.id)
    if (change.action === "removed") return entry ? false : (await store.restore(change.id)) !== undefined
    if (!entry || entry.name !== change.name || entry.description !== change.text) return false
    if (change.action === "saved") return (await store.remove(change.id)) !== undefined
    if (entry.body !== change.body) return false
    const back = { description: change.previous, body: change.previousBody }
    return (
      (await store.edit(change.id, change.previousName ? { ...back, name: change.previousName } : back)) !== undefined
    )
  })
}

export interface Options {
  readonly dirs: BuffMemoryTool.Dirs
  /** Каталог своей памяти агента — для записей, сделанных в ней. */
  readonly own: (agent: string) => Effect.Effect<string | undefined>
  /** После отмены: перечитать оглавления и сказать о перемене. */
  readonly changed: Effect.Effect<void>
}

/** Обработчик отката, пока открыт каталог. */
export const wire = (options: Options) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      SessionRevert.onCommit((input) =>
        Effect.gen(function* () {
          let undone = 0
          for (const change of changes(input.tools).toReversed()) {
            const place = change.agent
              ? yield* options
                  .own(change.agent)
                  .pipe(Effect.map((dir) => (dir ? { dir, type: "user" as const } : undefined)))
              : BuffMemoryTool.placeOf(options.dirs, change.scope).place
            if (!place) continue
            if (yield* Effect.promise(() => undo(place, change))) undone++
          }
          if (undone > 0) yield* options.changed
        }),
      ),
    ),
    (remove) => Effect.sync(remove),
  )
