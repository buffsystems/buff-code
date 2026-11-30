export * as BuffChatImport from "./buff-chat-import.js"

import { Schema } from "effect"
import { define } from "./rpc.js"

/**
 * Импорт переписок из других ИИ-сервисов (#973): человек отдаёт машине архив выгрузки ChatGPT,
 * Claude.ai, DeepSeek или Grok — переписки становятся обычными чатами машины с отметкой источника,
 * проекты источника — проектами, память и личные инструкции — заметками памяти. Импорт — одна
 * запись: что пришло, что нет; удаляется целиком. Окно и консоль говорят со службой машины через
 * RPC `buff.chatImport`, телефон и веб — командами `imports.*`.
 */

export const Source = Schema.Literals(["chatgpt", "claude", "deepseek", "grok"])
export type Source = typeof Source.Type
export const SOURCES: readonly Source[] = ["chatgpt", "claude", "deepseek", "grok"]

/** Имена источников — как их пишут сами сервисы. */
export const SOURCE_NAMES: Record<Source, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  deepseek: "DeepSeek",
  grok: "Grok",
}

/** Как получить выгрузку у сервиса — шаги для консоли; телефон, веб и окно рисуют свои (@buff/ui). */
export const GUIDES: Record<Source, readonly string[]> = {
  chatgpt: [
    "chatgpt.com → your name at the bottom left → Settings",
    "Data controls → Export data → Confirm export",
    "Wait for the email from OpenAI; the link works for 24 hours",
    "Download the .zip and import it here, no need to unpack it",
  ],
  claude: [
    "claude.ai in a browser → Settings → Privacy → Export data",
    "Wait for the email from Anthropic; the link works for 24 hours",
    "Download the .zip and import it here; Claude puts no pictures or files into it",
  ],
  deepseek: [
    "chat.deepseek.com → your profile at the bottom left → Settings",
    "Data → Export data",
    "Download the file and import it here",
  ],
  grok: [
    "accounts.x.ai/data (or in Grok: Settings → Data Controls)",
    "Download account data",
    "When the archive is ready, download it and import it here",
  ],
}

export const Project = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  directory: Schema.String,
  /** Проект создан этим импортом (а не был до него). */
  created: Schema.Boolean,
  /** Источник не дал имени (ChatGPT): человеку предлагают назвать. */
  unnamed: Schema.Boolean,
  chats: Schema.Number,
})
export type Project = typeof Project.Type

export const Import = Schema.Struct({
  id: Schema.String,
  /** Пока архив не разобран — неизвестен. */
  source: Schema.NullOr(Source),
  /** Имя файла архива. */
  file: Schema.String,
  state: Schema.Literals(["running", "done", "failed"]),
  /** Эпоха, мс. */
  started: Schema.Number,
  finished: Schema.optional(Schema.Number),
  /** Сколько чатов в архиве и сколько уже пройдено. */
  total: Schema.Number,
  passed: Schema.Number,
  /** Новых чатов; уже импортированных раньше — пропущено. */
  imported: Schema.Number,
  skipped: Schema.Number,
  /** Чатов вне проектов. */
  personal: Schema.Number,
  projects: Schema.Array(Project),
  /** Заметок памяти добавлено. */
  memory: Schema.Number,
  /** Чего в архиве нет: картинки и файлы, на которые переписка ссылается. */
  missing: Schema.Struct({ pictures: Schema.Number, files: Schema.Number }),
  /** Почему импорт не удался — словами для человека. */
  error: Schema.optional(Schema.String),
})
export type Import = typeof Import.Type

const portable = Schema.toStandardSchemaV1
const Nothing = portable(Schema.Undefined)
const Failures = { refused: portable(Schema.Struct({})) }
const ById = portable(Schema.Struct({ id: Schema.String }))

export const Rpc = define({
  id: "buff.chatImport",
  methods: {
    /**
     * Часть архива, когда файл не лежит на этой машине (телефон, веб, окно у чужого сервера): по
     * порядку от 0, base64; части пишутся прямо в файл.
     */
    upload: {
      input: portable(
        Schema.Struct({
          id: Schema.String,
          seq: Schema.Number,
          of: Schema.Number,
          name: Schema.optional(Schema.String),
          data: Schema.String,
        }),
      ),
      output: portable(Schema.Struct({})),
      errors: Failures,
    },
    /** Начать импорт: архив с диска машины (`path`) или загруженный частями (`upload`). */
    start: {
      input: portable(Schema.Struct({ path: Schema.optional(Schema.String), upload: Schema.optional(Schema.String) })),
      output: portable(Import),
      errors: Failures,
    },
    list: { input: Nothing, output: portable(Schema.Array(Import)), errors: Failures },
    get: { input: ById, output: portable(Import), errors: Failures },
    /** Удалить импорт целиком: его чаты, созданные им проекты без других чатов, его заметки памяти. */
    remove: { input: ById, output: portable(Schema.Struct({})), errors: Failures },
    /**
     * Память сервиса, который её не выгружает (как у Claude): промпт, который человек запускает в
     * старом сервисе, и ответ оттуда — заметками памяти аккаунта.
     */
    memoryPrompt: { input: Nothing, output: portable(Schema.Struct({ text: Schema.String })), errors: Failures },
    memoryAdd: {
      input: portable(Schema.Struct({ text: Schema.String })),
      output: portable(Schema.Struct({ added: Schema.Number })),
      errors: Failures,
    },
  },
  /** Запись импорта изменилась — она сама; удалённый — `{ id, removed: true }`. */
  events: {
    changed: {
      schema: portable(Schema.Union([Import, Schema.Struct({ id: Schema.String, removed: Schema.Literal(true) })])),
    },
  },
})
