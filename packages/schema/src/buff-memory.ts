export * as BuffMemory from "./buff-memory.js"

import { Schema } from "effect"
import { define } from "./rpc.js"
import { BuffI18n } from "./buff-i18n.js"

/**
 * Память из интерфейса (#446). Память — это файлы AGENTS.md: общий у пользователя (все проекты)
 * и файлы проекта; их текст модель получает в начале каждой сессии. Здесь — список, чтение и
 * запись, выключатель у файла и общий; слова — одни для окна и консоли. Хранит и пишет ядро
 * (`core/src/buff/memory.ts`).
 */

export const Scope = Schema.Literals(["user", "project"])
export type Scope = typeof Scope.Type

export const File = Schema.Struct({
  path: Schema.String,
  scope: Scope,
  /** Файла может ещё не быть: место для него показывается, чтобы было куда записать. */
  exists: Schema.Boolean,
  /** Когда изменён, мс. */
  modified: Schema.optional(Schema.Number),
  /** Выключенный файл остаётся на диске, но модель его не получает. */
  enabled: Schema.Boolean,
  /** Файл заметок (MEMORY.md, #969): их сохраняет агент, человек видит списком. */
  notes: Schema.optional(Schema.Boolean),
  /**
   * Файл пришёл не сам (#1137): `import` — его подключил файл `from` строкой `@путь`; `rule` — он
   * правило из каталога правил, а с `paths` — правило, которое загружается, когда агент касается
   * подходящего файла. Выключатель у такого файла тот же.
   */
  kind: Schema.optional(Schema.Literals(["import", "rule"])),
  from: Schema.optional(Schema.String),
  paths: Schema.optional(Schema.Array(Schema.String)),
})
export type File = typeof File.Type

const NotesFile = Schema.Struct({ path: Schema.String, enabled: Schema.Boolean })

/**
 * Запись памяти (#969, #1137), как её видят клиенты. `text` — описание в одну строку: его клиент
 * показывает в списке и правит; `body` — сам текст записи, когда он больше описания.
 */
export const NoteScope = Schema.Literals(["account", "project"])
export type NoteScope = typeof NoteScope.Type
export const NoteType = Schema.Literals(["user", "feedback", "project", "reference"])
export const Note = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** Когда сохранена, ISO. */
  at: Schema.optional(Schema.String),
  /** Из какого чата. */
  chat: Schema.optional(Schema.String),
  type: Schema.optional(NoteType),
  name: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
})
export type Note = typeof Note.Type
const Notes = Schema.Struct({
  notes: Schema.Array(Note),
  /** Оглавление не помещается в чат целиком: клиент говорит об этом над списком. */
  over: Schema.optional(Schema.Boolean),
})
const NoteTarget = Schema.Struct({ scope: NoteScope, id: Schema.String })
const portable = Schema.toStandardSchemaV1
const Nothing = portable(Schema.Undefined)
const Reason = portable(Schema.Struct({}))
const Failures = { invalid: Reason, unwritable: Reason }
const Target = Schema.Struct({ path: Schema.String })
/** Записи нет — ответ без `note`. */
const NoteAnswer = portable(Schema.Struct({ note: Schema.optional(Note) }))

export const Rpc = define({
  id: "buff.memory",
  methods: {
    /** `enabled` — общий выключатель: без него модель не получает ни одного файла памяти. */
    list: {
      input: Nothing,
      output: portable(
        Schema.Struct({
          enabled: Schema.Boolean,
          files: Schema.Array(File),
          /** Файлы заметок (#969) — и те, которых ещё нет: аккаунта и, в проекте, проекта. */
          notes: Schema.optional(Schema.Struct({ account: NotesFile, project: Schema.optional(NotesFile) })),
          /**
           * Предупреждения о файлах инструкций (#1137): `too-large` — файл больше предела и пропущен;
           * `startup-size` — инструкции начала чата в сумме больше предела (загружены целиком);
           * `outside-link` — файл или правило — ссылка за пределы проекта (`target`), по ней не читаем.
           */
          warnings: Schema.optional(
            Schema.Array(
              Schema.Struct({
                kind: Schema.Literals(["too-large", "startup-size", "outside-link"]),
                path: Schema.optional(Schema.String),
                target: Schema.optional(Schema.String),
                bytes: Schema.optional(Schema.Number),
                chars: Schema.optional(Schema.Number),
                limit: Schema.optional(Schema.Number),
              }),
            ),
          ),
        }),
      ),
    },
    read: { input: portable(Target), output: portable(Schema.Struct({ text: Schema.String })), errors: Failures },
    write: {
      input: portable(Schema.Struct({ ...Target.fields, text: Schema.String })),
      output: Nothing,
      errors: Failures,
    },
    /** Включить или выключить файл; без `path` — всю память. */
    enable: {
      input: portable(Schema.Struct({ path: Schema.optional(Schema.String), enabled: Schema.Boolean })),
      output: Nothing,
      errors: Failures,
    },
    /**
     * Память аккаунта в этом проекте (#969): `on` — включить или выключить заметки аккаунта для
     * чатов проекта; без `on` — только узнать. Инструкции аккаунта действуют всегда.
     */
    useAccount: {
      input: portable(Schema.Struct({ on: Schema.optional(Schema.Boolean) })),
      output: portable(Schema.Struct({ on: Schema.Boolean })),
    },
    /**
     * Память в одном чате (#1137, `/pause-memory`): `paused` — приостановить или вернуть; без него —
     * только узнать. `inherited` — чат приостановлен тем, кто его породил, и сам себя не включит.
     */
    pause: {
      input: portable(Schema.Struct({ sessionID: Schema.String, paused: Schema.optional(Schema.Boolean) })),
      output: portable(
        Schema.Struct({
          paused: Schema.Boolean,
          inherited: Schema.optional(Schema.Boolean),
          /** С `paused` в запросе — что сказать человеку: память приостановлена, вернулась или не включается здесь. */
          message: Schema.optional(Schema.String),
        }),
      ),
    },
    /**
     * Файлы вне проекта, которые подключают его файлы инструкций (#1137). Без `decision` — узнать:
     * `none` — таких нет, `pending` — ждут решения (модель их не читает), `approved` / `declined`.
     * С `decision` — решить за проект; передумать можно.
     */
    imports: {
      input: portable(Schema.Struct({ decision: Schema.optional(Schema.Literals(["approved", "declined"])) })),
      output: portable(
        Schema.Struct({
          state: Schema.Literals(["none", "pending", "approved", "declined"]),
          paths: Schema.Array(Schema.String),
        }),
      ),
    },
    /** Записи памяти аккаунта и — в проекте — проекта (#1137). Вне проекта область «проект» — аккаунт. */
    notes: {
      input: Nothing,
      output: portable(Schema.Struct({ account: Notes, project: Schema.optional(Notes) })),
    },
    noteAdd: { input: portable(Schema.Struct({ scope: NoteScope, text: Schema.String })), output: NoteAnswer },
    noteEdit: {
      input: portable(Schema.Struct({ ...NoteTarget.fields, text: Schema.String })),
      output: NoteAnswer,
    },
    noteRemove: { input: portable(NoteTarget), output: NoteAnswer },
  },
  events: {
    changed: { schema: portable(Schema.Struct({})) },
  },
})

// --- слова ----------------------------------------------------------------------------------

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const two = (value: number) => String(value).padStart(2, "0")

/** Когда файл изменён — словами, пока это недавно, иначе датой. */
export function changed(modified: number, now: number, t: BuffI18n.T = BuffI18n.english): string {
  const ago = now - modified
  if (ago < MINUTE) return t("just now")
  if (ago < HOUR) return t("{n} min ago", { n: Math.floor(ago / MINUTE) })
  if (ago < DAY) return t("{n} h ago", { n: Math.floor(ago / HOUR) })
  if (ago < 2 * DAY) return t("yesterday")
  const date = new Date(modified)
  return `${two(date.getDate())}.${two(date.getMonth() + 1)}.${date.getFullYear()}`
}

/** Что сказать о файле под его путём; `memory` — общий выключатель. */
export function note(file: File, memory: boolean, now: number, t: BuffI18n.T = BuffI18n.english): string {
  if (!file.exists || file.modified === undefined)
    return t("There is no file yet — opening it creates it.")
  if (!memory) return t("Memory is off: the model does not read it.")
  if (!file.enabled) return t("Turned off: the model does not read it.")
  return t("changed {when}", { when: changed(file.modified, now, t) })
}

const SCOPE_TITLE: Record<Scope, string> = {
  user: "Your memory — in all projects",
  project: "Project memory",
}

export function scopeTitle(scope: Scope, t: BuffI18n.T = BuffI18n.english): string {
  return t(SCOPE_TITLE[scope])
}

/** Что такое память — одной фразой над списком. */
export const ABOUT =
  "Instruction files are written by you and your team; memories are saved by the model as it works. Open a file to change it, or switch it off."
