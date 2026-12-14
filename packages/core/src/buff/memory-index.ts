export * as BuffMemoryIndex from "./memory-index.js"

import { readFile } from "node:fs/promises"
import { Effect } from "effect"
import type { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryEntry } from "@opencode/schema/buff-memory-entry"
import { BuffMemoryLimits } from "./memory-limits.js"
import { BuffMemoryMigrate } from "./memory-migrate.js"
import { BuffMemoryStore } from "./memory-store.js"
import { BuffMemoryTool } from "./memory-tool.js"

/**
 * Оглавления памяти, как их получит модель (#1137): по одному на память аккаунта и проекта,
 * перечитываются после каждой записи. При загрузке прежние заметки (#969) переезжают в каталоги
 * памяти; прежние файлы остаются как были.
 */
export const make = Effect.fnUntraced(function* (input: {
  readonly dirs: BuffMemoryTool.Dirs
  readonly scopes: readonly BuffMemory.NoteScope[]
  /** Прежние файлы заметок — откуда переезжать. */
  readonly legacy: { readonly [scope in BuffMemory.NoteScope]?: string }
  readonly limits: () => BuffMemoryLimits.Limits
}) {
  const place = (scope: BuffMemory.NoteScope) => BuffMemoryTool.placeOf(input.dirs, scope).place
  yield* Effect.promise(async () => {
    for (const scope of input.scopes) {
      const source = input.legacy[scope]
      if (source) await BuffMemoryMigrate.migrate(place(scope), source).catch(() => 0)
    }
  })
  /** Файл оглавления → его текст; пустого оглавления здесь нет. */
  const noted = new Map<string, string>()
  /** Файл оглавления → чья это память: подпись в начале чата различает память аккаунта и проекта. */
  const scopeOf = new Map<string, BuffMemory.NoteScope>()
  const refresh = Effect.promise(async () => {
    for (const scope of input.scopes) {
      const file = BuffMemoryStore.indexFile(place(scope).dir)
      scopeOf.set(file, scope)
      // Чтение записей заодно чинит оглавление на диске.
      await BuffMemoryStore.entries(place(scope)).catch(() => [])
      const text = await readFile(file, "utf8").catch(() => "")
      if (BuffMemoryEntry.loaded(text)) noted.set(file, text)
      else noted.delete(file)
    }
  })
  yield* refresh
  return {
    noted,
    scopeOf,
    refresh,
    /** Оглавление в пределах чата: что идёт модели, что нет и близко ли к пределу. */
    reviewed: (file: string | undefined) => BuffMemoryLimits.review((file && noted.get(file)) || "", input.limits()),
  }
})
