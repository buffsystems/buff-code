export * as ClaudeSwitch from "./switched.js"

import { Effect } from "effect"
import { KV } from "../../kv.js"
import { BuffShared } from "../shared.js"

/**
 * Выключен ли Claude Code человеком (#1203): один выбор на всю службу, общий для всех каталогов, и
 * переживает её перезапуск. Пока выключен, его моделей нет в списках и `claude` не запускается.
 */
export const KEY = "buff.claude-code.off"

/** `changed` — что сделать открывшему, когда выбор сменил кто угодно. */
export const open = Effect.fnUntraced(function* (changed: Effect.Effect<void>) {
  const kv = yield* KV.Service
  const cell = yield* BuffShared.open<boolean>({
    storage: kv,
    key: KEY,
    decode: (stored) => stored === true,
    encode: (off) => off,
    changed,
  })
  return { off: cell.get, set: (enabled: boolean) => cell.set(!enabled) }
})
