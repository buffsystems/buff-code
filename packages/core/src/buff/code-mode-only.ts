export * as BuffCodeModeOnly from "./code-mode-only.js"

import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Effect } from "effect"
import { CodeModeTool } from "../codemode/tool.js"
import { Config } from "../config.js"
import { SessionSystemPrompt } from "../session/system-prompt.js"

/**
 * Переключатель «Экспериментальные → только режим кода» (#1142, `experimental.code_mode_only`).
 * Включён — чтение, поиск, команды и правки уходят из прямых инструментов и остаются внутри
 * `execute`; выключен — модели доступны оба способа, выбирает она.
 */
export const TOOLS = ["read", "glob", "grep", "shell", "edit", "write", "patch"] as const

type Draft = {
  tools: Record<string, { description: string }>
  system: Array<{ text: string }>
}

/** Убирает прямые инструменты из запроса. Без `execute` не трогает: иначе до файла не добраться. */
export function apply(event: Draft): void {
  const execute = event.tools.execute
  if (!execute) return
  for (const name of TOOLS) delete event.tools[name]
  execute.description = execute.description.replace(`${CodeModeTool.DIRECT_CALL}\n`, "")
  const system = event.system[0]
  if (system)
    system.text = system.text.replace(SessionSystemPrompt.CODE_MODE_DEFAULT, SessionSystemPrompt.CODE_MODE_ONLY)
}

export const Plugin = {
  id: "buff.code-mode-only",
  effect: Effect.fn("BuffCodeModeOnly.Plugin")(function* (ctx: Context) {
    const config = yield* Config.Service
    // Читается на каждом запросе: переключатель действует со следующего хода, без перезапуска.
    const hook = (event: SessionHooks["context"]) =>
      Effect.gen(function* () {
        if (Config.latest(yield* config.entries(), "experimental")?.code_mode_only) apply(event)
      })
    yield* ctx.session.hook("context", hook)
    yield* ctx.session.hook("compaction", hook)
    yield* ctx.session.hook("generate", hook)
  }),
}
