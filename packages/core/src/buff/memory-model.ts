export * as BuffMemoryModel from "./memory-model.js"

import { SystemPart } from "@opencode/ai"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import type { InstructionDiscovery } from "../instruction-discovery.js"
import { AbsolutePath } from "../schema.js"
import { BuffAgentMemory } from "./agent-memory.js"
import { BuffMemoryAgent } from "./memory-agent.js"
import type { BuffMemoryFiles } from "./memory-files.js"
import type { BuffMemoryIndex } from "./memory-index.js"
import type { BuffMemoryLimits } from "./memory-limits.js"
import { BuffMemoryPassRoles } from "./memory-pass-roles.js"
import type { BuffMemoryPause } from "./memory-pause.js"
import { BuffMemoryRevert } from "./memory-revert.js"
import { BuffMemoryText } from "./memory-text.js"
import type { BuffMemoryTool } from "./memory-tool.js"
import { BuffMemoryTools } from "./memory-tools.js"
import { BuffMemoryToolCall } from "./memory-tool-call.js"

/**
 * Что из памяти получает модель (#1137): оглавление — в открывающем блоке чата, правила памяти — в
 * системных инструкциях, инструменты `memory_*`. Чат на паузе вместо правил получает слова о
 * паузе и не получает оглавления; агент со своей памятью — свои правила и своё оглавление; роль
 * фонового прохода — только то, что в её шаблоне.
 */
export interface Deps {
  readonly discovery: InstructionDiscovery.Interface
  readonly index: Effect.Success<ReturnType<typeof BuffMemoryIndex.make>>
  readonly limits: () => BuffMemoryLimits.Limits
  readonly noteFiles: ReturnType<typeof BuffMemoryFiles.notes>
  readonly dirs: BuffMemoryTool.Dirs
  /** Оглавление этой памяти сейчас идёт модели. */
  readonly shown: (index: string) => boolean
  /** Файл памяти или инструкций выключен. */
  readonly excluded: (path: string) => boolean
  /** Память, которую ведёт агент, выключена целиком. */
  readonly off: () => boolean
  readonly pause: Effect.Success<ReturnType<typeof BuffMemoryPause.make>>
  readonly changed: Effect.Effect<void>
  /** Чат фонового прохода памяти. */
  readonly passChat: (sessionID: string) => boolean
  readonly agentWhere: BuffAgentMemory.Where
  readonly agentScopeOf?: (agent: string) => Effect.Effect<BuffAgentMemory.Scope | undefined>
}

export const wire = Effect.fnUntraced(function* (ctx: Context, deps: Deps) {
  const { discovery, index, limits, pause } = deps
  // Правила памяти — пока она включена; в чате, где она приостановлена, вместо них сказано об этом.
  // Своя память агента (#1137): её каталог, если у агента этого чата она есть.
  const agentMemory = yield* BuffMemoryAgent.make(ctx, {
    where: deps.agentWhere,
    off: deps.off,
    limits,
    ...(deps.agentScopeOf ? { scopeOf: deps.agentScopeOf } : {}),
  })
  const { own, ownOfChat } = agentMemory
  yield* discovery.transform((editor) => {
    for (const file of index.noted.keys()) {
      if (!deps.shown(file)) continue
      const content = BuffMemoryText.notes(index.reviewed(file), limits())
      const scope = index.scopeOf.get(file) === "account" ? "global" : "project"
      editor.add({ path: AbsolutePath.make(file), content, kind: "memory", scope })
    }
    // Чат, где память приостановлена, оглавления не получает: начатый на паузе — вовсе, а в
    // приостановленном по ходу оно уходит обычной переменой («больше не часть чата»).
    // И чат агента со своей памятью: общая память ему не идёт — у него своё оглавление.
    // Чат фонового прохода не получает ничего из файлов: ни инструкций человека, ни оглавления —
    // что ему нужно из памяти, стоит в его задании, один раз.
    editor.hide((sessionID) =>
      deps.passChat(sessionID)
        ? Effect.succeed(() => true)
        : Effect.suspend(() => Effect.all([pause.state(sessionID), ownOfChat(sessionID)])).pipe(
            Effect.map(
              ([state, own]) =>
                (file: { readonly kind?: string | undefined }) =>
                  (state.paused || own !== undefined) && file.kind === "memory",
            ),
          ),
    )
    // Оглавление памяти следует состоянию памяти; файлы инструкций — выключателям в настройках.
    editor.exclude(deps.excluded)
  })
  // Память выключена целиком — нет и её инструментов: сохранённое всё равно никто бы не получил.
  yield* ctx.permission.hook("tools", (event) =>
    Effect.sync(() => {
      event.rules.push(...BuffMemoryToolCall.hidden(deps.off()))
    }),
  )
  yield* ctx.session.hook("context", (event) =>
    Effect.gen(function* () {
      // У роли фонового прохода свои правила памяти — в её шаблоне; общие ей не идут (и ничто другое
      // из системных инструкций: см. `SessionModelRequest`).
      if (BuffMemoryPassRoles.isRole(String(event.agent))) return
      if (!BuffMemoryToolCall.ruled(deps.off(), event.tools)) return
      const paused = (yield* pause.state(String(event.sessionID))).paused
      if (paused) return void event.system.push(SystemPart.make(BuffMemoryText.paused.note))
      // Агент со своей памятью получает свои правила и своё оглавление — не правила общей памяти.
      const mine = yield* agentMemory.rules(String(event.agent))
      event.system.push(SystemPart.make(mine ?? BuffMemoryText.rules))
    }),
  )
  const changed = index.refresh.pipe(Effect.andThen(discovery.reload()), Effect.andThen(deps.changed))
  // Откат чата забирает из памяти записанное из стёртой части (#1158).
  yield* BuffMemoryRevert.wire({
    dirs: deps.dirs,
    own: (agent) => own(agent).pipe(Effect.map((mine) => mine?.dir)),
    changed,
  })
  // Записи сохраняет, меняет, убирает и читает агент — инструментами памяти.
  yield* BuffMemoryTools.register(ctx, {
    dirs: deps.dirs,
    shown: deps.shown,
    changed,
    advice: (scope) => BuffMemoryText.advice(scope, index.reviewed(deps.noteFiles[scope]), limits()),
    paused: (sessionID) => pause.state(sessionID).pipe(Effect.map((state) => state.paused)),
    own: (context) =>
      own(context.agent).pipe(
        Effect.map((mine) =>
          mine ? { dirs: { account: mine.dir }, label: BuffAgentMemory.NAME, agent: context.agent } : undefined,
        ),
      ),
  }).pipe(Effect.orDie)
})
