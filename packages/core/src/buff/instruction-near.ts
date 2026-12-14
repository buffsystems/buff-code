export * as BuffInstructionNear from "./instruction-near.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import type { Scope } from "effect"
import { InstructionTouched } from "../instructions/touched.js"
import { Location } from "../location.js"
import { SessionInstructions } from "../session/instructions.js"

/**
 * Файлы инструкций подкаталога подгружаются, когда агент касается файла в нём (#1137): не только
 * читает инструментом — это делает сам инструмент чтения, — но и пишет, правит, применяет патч
 * или читает командой оболочки. Вызов уже завершён; сбой подгрузки его не портит.
 */
export const Plugin = define<SessionInstructions.Service | Location.Service | Scope.Scope>({
  id: "buff.instruction-near",
  effect: Effect.fn(function* (ctx) {
    const instructions = yield* SessionInstructions.Service
    const location = yield* Location.Service
    yield* ctx.tool.hook("execute.after", (event) => {
      if (event.status !== "completed") return Effect.void
      return Effect.forEach(
        InstructionTouched.files(event.tool, event.input, location.directory),
        (path) => instructions.near({ sessionID: event.sessionID as never, path }),
        { discard: true },
      ).pipe(Effect.catchCause(() => Effect.void))
    })
  }),
})
