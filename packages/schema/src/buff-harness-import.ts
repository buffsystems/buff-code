export * as BuffHarnessImport from "./buff-harness-import.js"

import { Schema } from "effect"
import { define } from "./rpc.js"

/**
 * Перенос настроек, памяти, проектов и чатов Claude Code и Codex (#1138). Машина находит их на
 * диске и предлагает один раз: при первом запуске (`machine`) и при первом открытии проекта
 * (`project`). Ответ — «перенести» или «не переносить» — один на машину и один на проект (по
 * проекту Buff Code, так что его рабочие деревья его делят), кто бы ни ответил: окно, консоль или
 * телефон. Вручную (Настройки → Импорт) предложение открывается всегда. Файлы Claude Code и Codex
 * только читаются; что уже есть в Buff Code под тем же именем — не перезаписывается.
 *
 * Предложение — группы с элементами, как их рисуют окно, консоль и телефон. У каждого элемента
 * ключ `key` (`<группа>/<источник>:<имя>`, у части элемента — `<ключ элемента>/<источник>:<имя>`):
 * отмеченные ключи уходят в `apply`.
 */

export const Source = Schema.Literals(["claude", "codex"])
export type Source = typeof Source.Type
export const SOURCE_NAMES: Record<Source, string> = { claude: "Claude Code", codex: "Codex" }

export const Scope = Schema.Literals(["machine", "project"])
export type Scope = typeof Scope.Type

export const GroupKind = Schema.Literals([
  "mcp",
  "commands",
  "claudeFiles",
  "claudeInstructions",
  "instructions",
  "memory",
  "claudeMemory",
  "projects",
  "chats",
  "personalMcp",
  "works",
])
export type GroupKind = typeof GroupKind.Type

/** Ответ на предложение: ещё не было, перенесли, отказались. */
export const Answer = Schema.Literals(["unanswered", "imported", "declined"])
export type Answer = typeof Answer.Type

const leafFields = {
  /** Ключ для выбора: `<родитель>/<источник>:<имя>`. */
  key: Schema.String,
  name: Schema.String,
  source: Source,
  /** Путь или число рядом с именем: «~/.claude.json», «заметок: 18». */
  detail: Schema.optional(Schema.String),
  /**
   * `exists` — в Buff Code уже есть такой, пропустим; `unreadable` — файл не прочитан; `excluded` —
   * не переносится намеренно (настройки Claude Code, ссылка за пределы проекта).
   */
  state: Schema.optional(Schema.Literals(["exists", "unreadable", "excluded"])),
  /** Почему не прочитан или не переносится. */
  reason: Schema.optional(Schema.String),
  /** Что перенесётся не целиком (транспорт, поля, которых у Buff Code нет). */
  notes: Schema.optional(Schema.Array(Schema.String)),
  /** Сколько за ним стоит, когда частей не перечислено. */
  count: Schema.optional(Schema.Number),
}

export const Leaf = Schema.Struct(leafFields)
export type Leaf = typeof Leaf.Type

/** Элемент; у проекта в группе чатов — его чаты, каждый со своей галочкой. */
export const Item = Schema.Struct({ ...leafFields, children: Schema.optional(Schema.Array(Leaf)) })
export type Item = typeof Item.Type

export const Group = Schema.Struct({ kind: GroupKind, items: Schema.Array(Item) })
export type Group = typeof Group.Type

export const Offer = Schema.Struct({
  scope: Scope,
  /** Имя проекта — у предложения проекта. */
  project: Schema.optional(Schema.String),
  projectID: Schema.optional(Schema.String),
  groups: Schema.Array(Group),
  answer: Answer,
  /** Есть что перенести: хоть один элемент можно отметить. */
  importable: Schema.Boolean,
  /** Показать предложение само: ответа ещё не было и есть что перенести. */
  offer: Schema.Boolean,
})
export type Offer = typeof Offer.Type

export const Skip = Schema.Struct({ name: Schema.String, reason: Schema.String })
export type Skip = typeof Skip.Type

export const ResultGroup = Schema.Struct({
  kind: GroupKind,
  moved: Schema.Number,
  /** Уже было в Buff Code под тем же именем. */
  already: Schema.Number,
  skipped: Schema.Array(Skip),
  /** Перенесено не целиком: что именно не перенеслось. */
  notes: Schema.optional(Schema.Array(Skip)),
})
export type ResultGroup = typeof ResultGroup.Type

/** Перенос чатов идёт в фоне: сколько пройдено и чем кончилось. */
export const Chats = Schema.Struct({
  id: Schema.String,
  state: Schema.Literals(["running", "done", "failed"]),
  total: Schema.Number,
  done: Schema.Number,
  moved: Schema.Number,
  already: Schema.Number,
  skipped: Schema.Array(Skip),
  /** Эпоха, мс. */
  started: Schema.Number,
  finished: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
})
export type Chats = typeof Chats.Type

export const Result = Schema.Struct({
  scope: Scope,
  project: Schema.optional(Schema.String),
  /** Всё, кроме чатов, — уже перенесено; чаты — в `chats`, пока идут. */
  groups: Schema.Array(ResultGroup),
  chats: Schema.optional(Chats),
})
export type Result = typeof Result.Type

/** Ключ элемента под родителем: группой (её вид) или элементом, который его держит. */
export const itemKey = (parent: string, item: { readonly source: Source; readonly name: string }): string =>
  `${parent}/${item.source}:${item.name}`

/** Что показать в итоге: перенесённое сразу и, когда перенос чатов кончился, группа чатов. */
export const resultGroups = (
  groups: readonly ResultGroup[],
  chats: Chats | null | undefined,
): readonly ResultGroup[] =>
  chats && chats.state !== "running"
    ? [...groups, { kind: "chats", moved: chats.moved, already: chats.already, skipped: chats.skipped }]
    : groups

/** Ответ, данный где-то ещё (событие `answered`), — на это открытое предложение. */
export const answersOffer = (
  answered: { readonly scope: Scope; readonly projectID?: string; readonly answer?: Answer },
  open: { readonly scope: Scope; readonly projectID?: string },
): boolean => answered.scope === open.scope && (open.scope === "machine" || answered.projectID === open.projectID)

const portable = Schema.toStandardSchemaV1
const Failures = { refused: portable(Schema.Struct({})) }
const Where = Schema.Struct({
  scope: Scope,
  /** Каталог проекта; не задан — тот, где открыт вызов. */
  directory: Schema.optional(Schema.String),
})

export const Rpc = define({
  id: "buff.harnessImport",
  methods: {
    /** Что есть у Claude Code и Codex на машине или в проекте и ответ на предложение. */
    scan: { input: portable(Where), output: portable(Offer), errors: Failures },
    /** Перенести отмеченное. Чаты идут в фоне: их ход — событие `chats` и метод `chats`. */
    apply: {
      input: portable(Schema.Struct({ ...Where.fields, picked: Schema.Array(Schema.String) })),
      output: portable(Result),
      errors: Failures,
    },
    /** «Не переносить»: больше не предлагать. */
    decline: { input: portable(Where), output: portable(Schema.Struct({})), errors: Failures },
    state: { input: portable(Where), output: portable(Schema.Struct({ answer: Answer })), errors: Failures },
    /** Перенос чатов — идущий или последний; не было — `null`. */
    chats: {
      input: portable(Schema.Undefined),
      output: portable(Schema.NullOr(Chats)),
      errors: Failures,
    },
  },
  events: {
    /** Ход переноса чатов. */
    chats: { schema: portable(Chats) },
    /** Ответ дан где-то ещё: предложение закрыть и не показывать. */
    answered: {
      schema: portable(Schema.Struct({ scope: Scope, projectID: Schema.optional(Schema.String), answer: Answer })),
    },
  },
})
