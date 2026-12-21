export * as BuffModelPrefsPlugin from "./model-prefs.js"

import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import type { Scope } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffModelPrefs } from "@opencode/schema/buff-model-prefs"
import { Global } from "@opencode/util/global"

/**
 * Отметки видимости моделей на службе (#743). Ставят их окно и консоль (#1203): окно присылает свой
 * список при подключении и при изменении, консоль — одну отметку; служба сводит присланное с тем,
 * что хранит в `<config>/model-prefs.json` (только владельцу), и отдаёт всем, телефону тоже.
 */

export const prefsFile = (configDir: string) => path.join(configDir, "model-prefs.json")

const EMPTY: BuffModelPrefs.Prefs = { user: [] }

const isChoice = (value: unknown): value is BuffModelPrefs.Choice => {
  const c = value as Record<string, unknown> | null
  return (
    !!c &&
    typeof c.providerID === "string" &&
    typeof c.modelID === "string" &&
    (c.visibility === "show" || c.visibility === "hide")
  )
}

/** Отметки из файла; нет файла или он испорчен — пустой список, не ошибка. */
export async function readPrefs(file: string): Promise<BuffModelPrefs.Prefs> {
  const parsed = await readFile(file, "utf8")
    .then((text) => JSON.parse(text) as { user?: unknown })
    .catch(() => null)
  const user = Array.isArray(parsed?.user) ? parsed.user.filter(isChoice) : []
  return user.length ? { user } : EMPTY
}

/** Список целиком, через временный файл: читатель никогда не видит половину. */
export async function writePrefs(file: string, prefs: BuffModelPrefs.Prefs): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp`
  await writeFile(temp, JSON.stringify({ user: prefs.user }, null, 2) + "\n", { mode: 0o600 })
  await rename(temp, file)
}

// Запись — чтение, сведение и файл целиком: по очереди, иначе две отметки разом потеряли бы одну.
let writing: Promise<unknown> = Promise.resolve()

/** Свести присланное с сохранённым; ответ — сменилось ли что-нибудь. */
export function mergePrefs(file: string, prefs: BuffModelPrefs.Prefs): Promise<boolean> {
  const done = writing.then(async () => {
    const kept = (await readPrefs(file)).user
    const user = BuffModelPrefs.merge(kept, prefs.user)
    if (user === kept) return false
    await writePrefs(file, { user })
    return true
  })
  writing = done.catch(() => undefined)
  return done
}

export const Plugin = define<Global.Service | Scope.Scope>({
  id: "buff.model-prefs",
  effect: Effect.fn(function* (ctx) {
    const file = prefsFile((yield* Global.Service).config)
    let announce: Effect.Effect<void> = Effect.void
    const registration = yield* ctx.rpc
      .register(BuffModelPrefs.Rpc, {
        prefs: () => Effect.promise(() => readPrefs(file)),
        setPrefs: (input) =>
          Effect.promise(() => mergePrefs(file, input)).pipe(
            Effect.flatMap((changed) => (changed ? announce : Effect.void)),
            Effect.as(undefined),
          ),
      })
      .pipe(Effect.orDie)
    announce = registration.events.emit("changed", {}).pipe(Effect.ignore)
  }),
})
