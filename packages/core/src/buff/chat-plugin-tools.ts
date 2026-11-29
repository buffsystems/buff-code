export * as BuffChatPluginTools from "./chat-plugin-tools.js"

import path from "node:path"
import { Effect, Schema } from "effect"
import { ToolFailure } from "@opencode/ai"
import type { Context } from "@opencode/plugin/effect/plugin"
import { BuffChatPlugin } from "@opencode/schema/buff-chat-plugin"
import { BuffSetup } from "@opencode/schema/buff-setup"
import type { FSUtil } from "@opencode/util/fs-util"
import { Permission } from "../permission.js"
import { BuffChatPluginLibraries } from "./chat-plugin-libraries.js"
import type { BuffChatPluginTests } from "./chat-plugin-tests.js"
import { BuffLocale } from "./locale.js"
import authorText from "./chat-plugin/prompts/author.md" with { type: "text" }
import draftText from "./chat-plugin/prompts/tool-draft.md" with { type: "text" }
import editText from "./chat-plugin/prompts/tool-edit.md" with { type: "text" }
import guideText from "./chat-plugin/prompts/tool-guide.md" with { type: "text" }
import listText from "./chat-plugin/prompts/tool-list.md" with { type: "text" }
import removeText from "./chat-plugin/prompts/tool-remove.md" with { type: "text" }
import saveText from "./chat-plugin/prompts/tool-save.md" with { type: "text" }
import testText from "./chat-plugin/prompts/tool-test.md" with { type: "text" }

/**
 * Инструменты режима «Настройка» для плагинов чатов (#595, #984, #991): модель пишет черновик
 * (или берёт сохранённый плагин в черновик, чтобы поправить), проверяет его живой отрисовкой у
 * человека и показывает ему; сохраняет и подключает — только когда человек подтвердил. Удаление
 * своего плагина тоже подтверждает человек; где плагин лежит, решает место разговора, а не модель.
 */

/** Описания инструментов и справочник автора — из файлов-шаблонов; наружу для тестов. */
export const descriptions = {
  guide: guideText,
  list: listText,
  draft: draftText,
  edit: editText,
  save: saveText,
  test: testText,
  remove: removeText,
  author: authorText,
} as const

/** Сколько ждать, пока приложение человека нарисует примеры. */
const TEST_WAIT_MS = 25_000

const Id = Schema.String.annotate({ description: "The plugin's id" })
export const DraftInput = Schema.Struct({
  id: Id,
  name: Schema.String.annotate({ description: "The plugin's name for the user" }),
  summary: Schema.String.annotate({ description: "One line for the user: what the visual shows" }),
  description: Schema.String.annotate({ description: "When the visual is needed" }),
  blocks: Schema.Array(Schema.String).annotate({ description: "Names of the code blocks it draws" }),
  view: Schema.String.annotate({ description: "The whole page fragment that draws the block" }),
  guide: Schema.String.annotate({ description: "How a model writes the block" }),
  text: Schema.String.annotate({ description: "The console script, or empty" }),
  examples: Schema.Array(
    Schema.Struct({
      name: Schema.String.annotate({ description: "The example's name" }),
      block: Schema.String.annotate({ description: "The whole fenced code block" }),
    }),
  ).annotate({ description: "One to three example blocks" }),
  references: Schema.Array(
    Schema.Struct({
      name: Schema.String.annotate({ description: "The reference's file name, without .md" }),
      text: Schema.String.annotate({ description: "The reference, markdown" }),
    }),
  ).annotate({ description: "Reference files the guide points to; empty for a small plugin" }),
  libraries: Schema.Array(
    Schema.Struct({
      name: Schema.String.annotate({ description: "What the view imports or uses, e.g. three" }),
      url: Schema.String.annotate({ description: "Where to download it from" }),
      kind: Schema.Literals(["module", "script"]).annotate({
        description: "module: an ES module imported by name; script: a classic script set before the view",
      }),
    }),
  ).annotate({ description: "Libraries from the web the view needs; empty when it needs none" }),
})
export const TargetInput = Schema.Struct({ id: Id })
const Text = Schema.Struct({ text: Schema.String })

/** Сохранение и удаление подтверждает человек всегда; запрет остаётся запретом. */
export function confirmed(event: { readonly action: string; readonly effect: "allow" | "deny" | "ask" }) {
  const ours = event.action === BuffChatPlugin.SAVE_ACTION || event.action === BuffChatPlugin.REMOVE_ACTION
  return ours && event.effect === "allow" ? "ask" : event.effect
}

/** Список плагинов словами для модели. */
export function listed(entries: readonly BuffChatPlugin.Entry[]): string {
  if (!entries.length) return "There are no chat plugins yet."
  const where = {
    builtin: "built in",
    user: "all projects",
    local: "this project only",
    draft: "a DRAFT, not saved yet",
  } as const
  return entries
    .map((entry) => {
      const state = entry.problem ? `BROKEN — ${entry.problem}` : entry.enabled ? "on" : "switched off by the user"
      return `- ${entry.id} — «${entry.name}», blocks: ${entry.blocks.join(", ") || "none"}; ${where[entry.origin]}; ${state}. ${entry.description}`
    })
    .join("\n")
}

/** Прочитанный плагин, как его знает хранилище. */
export interface Known {
  readonly entry: BuffChatPlugin.Entry
  readonly files: Readonly<Record<string, string>>
  readonly directory?: string | undefined
}

export interface Deps {
  readonly fs: FSUtil.Interface
  /** Все плагины, черновики вместо своих сохранённых. */
  readonly all: Effect.Effect<readonly Known[]>
  /** Только сохранённые. */
  readonly saved: Effect.Effect<readonly Known[]>
  /** Каталоги областей: пользователя, личной папки проекта (её может не быть) и черновиков. */
  readonly roots: { readonly user: string; readonly local?: string | undefined; readonly drafts: string }
  /** Название проекта — для подтверждения «только в этом проекте». */
  readonly project: string
  readonly enable: (id: string) => Effect.Effect<void>
  readonly changed: Effect.Effect<void>
  readonly desk: BuffChatPluginTests.Desk
  /** Срок ожидания живой проверки; тесты ставят короткий. */
  readonly testWait?: number
}

type Call = {
  readonly sessionID: string
  readonly agent: string
  readonly messageID: string
  readonly id: string
  readonly progress: (update: Record<string, unknown>) => Effect.Effect<void>
}

const fail = (message: string) => Effect.fail(new ToolFailure({ message }))

export const register = Effect.fn("BuffChatPluginTools.register")(function* (ctx: Context, deps: Deps) {
  const permission = yield* Permission.Service
  const { fs } = deps

  yield* ctx.permission.hook("evaluate", (event) =>
    Effect.sync(() => {
      event.effect = confirmed(event)
    }),
  )

  const ask = (call: Call, action: string, resources: string[], metadata: Record<string, unknown>) =>
    permission
      .assert({
        action,
        resources,
        metadata,
        sessionID: call.sessionID as never,
        agent: call.agent as never,
        source: { type: "tool", messageID: call.messageID as never, id: call.id as never },
      })
      .pipe(Effect.mapError((error) => new ToolFailure({ message: "Permission denied", error })))
  const known = (id: string) =>
    deps.all.pipe(
      Effect.flatMap((plugins) => {
        const found = plugins.find((item) => item.entry.id === id)
        return found ? Effect.succeed(found) : fail(`No chat plugin «${id}». Call ${BuffChatPlugin.TOOLS.list}.`)
      }),
    )
  const unwritable = (cause: { readonly message: string }) =>
    new ToolFailure({ message: `Could not write the plugin's files: ${cause.message}` })

  const draftOf = (id: string) => path.join(deps.roots.drafts, id)
  const copyFolder = Effect.fnUntraced(function* (from: Readonly<Record<string, string>>, directory: string) {
    yield* fs.remove(directory, { recursive: true, force: true }).pipe(Effect.mapError(unwritable))
    for (const [name, text] of Object.entries(from))
      yield* fs.writeWithDirs(path.join(directory, name), text).pipe(Effect.mapError(unwritable))
  })
  /** Скачать недостающие библиотеки черновика; что не вышло — строки для модели. */
  const fetchLibraries = (plugin: Known) =>
    plugin.directory && plugin.entry.libraries?.length
      ? BuffChatPluginLibraries.download(fs, plugin.directory, plugin.entry.libraries, plugin.files)
      : Effect.succeed([] as string[])
  const networkNote = (failed: readonly string[]) =>
    failed.length
      ? [
          `Could not download (the view will load these from the network, so they need internet): ${failed.join("; ")}`,
        ]
      : []

  const draft = (input: typeof DraftInput.Type) =>
    Effect.gen(function* () {
      const folder = BuffChatPlugin.folderOf(input)
      if ("problem" in folder) return yield* fail(folder.problem)
      const plugins = yield* deps.saved
      if (plugins.find((item) => item.entry.id === input.id)?.entry.origin === "builtin")
        return yield* fail(`«${input.id}» is a built-in plugin's id: choose another id.`)
      const taken = BuffChatPlugin.owners(plugins.filter((item) => item.entry.id !== input.id).map((item) => item.entry))
      const clash = input.blocks.find((block) => taken[block] !== undefined)
      if (clash)
        return yield* fail(
          `The block «${clash}» is already drawn by the plugin «${taken[clash]}»: choose another block name, or change that plugin.`,
        )
      const directory = draftOf(input.id)
      yield* copyFolder(folder.files, directory)
      const written = (yield* deps.all).find((item) => item.entry.id === input.id)
      const failed = written ? yield* fetchLibraries(written) : []
      yield* deps.changed
      return [
        `Draft written: ${directory} — not saved yet, the user has not confirmed it. Edit its files there to change it.`,
        ...networkNote(failed),
        `Now run ${BuffChatPlugin.TOOLS.test}.`,
      ].join("\n")
    })

  const edit = (input: typeof TargetInput.Type) =>
    Effect.gen(function* () {
      const plugin = (yield* deps.saved).find((item) => item.entry.id === input.id)
      if (!plugin) return yield* fail(`No saved chat plugin «${input.id}». Call ${BuffChatPlugin.TOOLS.list}.`)
      if (plugin.entry.origin === "builtin")
        return yield* fail(
          `«${input.id}» is built in and cannot be changed. Make a new plugin with ${BuffChatPlugin.TOOLS.draft} under another id and blocks instead.`,
        )
      const directory = draftOf(input.id)
      yield* copyFolder(plugin.files, directory)
      yield* deps.changed
      return [
        `Draft of «${plugin.entry.name}» opened: ${directory} — the saved plugin stays as it is until the user confirms the change.`,
        `Files: ${Object.keys(plugin.files).toSorted().join(", ")}.`,
        `Edit them there, then run ${BuffChatPlugin.TOOLS.test}.`,
      ].join("\n")
    })

  const save = (input: typeof TargetInput.Type, call: Call) =>
    Effect.gen(function* () {
      const draftNow = (yield* deps.all).find((item) => item.entry.id === input.id && item.entry.origin === "draft")
      if (!draftNow)
        return yield* fail(
          `There is no draft of «${input.id}»: write one with ${BuffChatPlugin.TOOLS.draft} (or ${BuffChatPlugin.TOOLS.edit} for a saved plugin) and test it first.`,
        )
      if (draftNow.entry.problem) return yield* fail(`The draft has a problem: ${draftNow.entry.problem}`)
      const existing = (yield* deps.saved).find((item) => item.entry.id === input.id)
      // Существующий плагин остаётся где был; новый — в проекте только для него, вне проекта для всех.
      const scope: BuffChatPlugin.Scope =
        existing?.entry.origin === "user" ? "user" : existing || deps.roots.local ? "local" : "user"
      const root = scope === "local" && deps.roots.local ? deps.roots.local : deps.roots.user
      const directory = existing?.directory ?? path.join(root, BuffChatPlugin.DIR, input.id)
      yield* ask(
        call,
        BuffChatPlugin.SAVE_ACTION,
        BuffChatPlugin.saveConfirmation(
          {
            name: draftNow.entry.name,
            description: draftNow.entry.description,
            blocks: draftNow.entry.blocks,
            scope,
            project: deps.project,
            hosts: BuffChatPlugin.networkHosts(
              draftNow.files[BuffChatPlugin.FILES.view] ?? "",
              draftNow.entry.libraries ?? [],
            ),
          },
          BuffLocale.t,
        ),
        { id: input.id, scope, blocks: [...draftNow.entry.blocks] },
      )
      // Прежние примеры и текст для консоли, которых в новой версии нет, не остаются.
      yield* copyFolder(draftNow.files, directory)
      yield* fs.remove(draftOf(input.id), { recursive: true, force: true }).pipe(Effect.mapError(unwritable))
      yield* deps.enable(input.id)
      yield* deps.changed
      return [
        `Saved for ${scope === "local" ? `this project only («${deps.project}»)` : "all projects"}: ${directory}.`,
        "It is now on in every chat.",
      ].join("\n")
    })

  const test = (input: typeof TargetInput.Type, call: Call) =>
    Effect.gen(function* () {
      const plugin = yield* known(input.id)
      if (plugin.entry.problem) return `The plugin's files have a problem: ${plugin.entry.problem}`
      const examples = plugin.entry.examples.flatMap((name) => {
        const file = plugin.files[`${BuffChatPlugin.FILES.examples}/${name}.md`]
        const fenced = file === undefined ? undefined : BuffChatPlugin.exampleOf(file)
        return fenced ? [{ name, ...fenced }] : []
      })
      if (!examples.length)
        return `The plugin has no example to draw: add one with ${BuffChatPlugin.TOOLS.draft} (a fenced code block, as in a chat).`
      // Библиотеки, вписанные в описание руками, докачиваются перед проверкой.
      const failed = plugin.entry.origin === "draft" ? yield* fetchLibraries(plugin) : []
      // Скачанное меняет отпечаток плагина: клиент должен взять страницу уже с библиотеками.
      const fresh = plugin.entry.origin === "draft" && plugin.entry.libraries?.length ? yield* known(input.id) : plugin
      const task: BuffChatPlugin.Test = {
        id: fresh.entry.id,
        version: fresh.entry.version,
        name: fresh.entry.name,
        examples,
      }
      const waiting = deps.desk.wait(
        `${call.sessionID}:${call.id}`,
        examples.map((example) => example.name),
        deps.testWait ?? TEST_WAIT_MS,
        task,
      )
      // Задание — в метаданные идущего вызова: его видит клиент, который показывает этот чат.
      yield* call.progress({ [BuffChatPlugin.TEST_KEY]: task })
      const results = yield* Effect.promise(() => waiting)
      return [
        ...networkNote(failed),
        BuffChatPlugin.testText(
          examples.map((example) => example.name),
          results,
        ),
      ].join("\n")
    })

  const remove = (input: typeof TargetInput.Type, call: Call) =>
    Effect.gen(function* () {
      const plugin = yield* known(input.id)
      // Черновик человек не сохранял — его выбрасывают без вопроса; сохранённый плагин остаётся.
      if (plugin.entry.origin === "draft" && plugin.directory) {
        yield* fs
          .remove(plugin.directory, { recursive: true, force: true })
          .pipe(Effect.mapError((cause) => new ToolFailure({ message: `Could not delete the draft: ${cause.message}` })))
        yield* deps.changed
        return `The draft of «${plugin.entry.name}» is thrown away; nothing saved has changed.`
      }
      if (plugin.entry.origin === "builtin" || !plugin.directory)
        return yield* fail(
          `«${input.id}» is built in: it cannot be removed. The user can switch it off in the settings.`,
        )
      yield* ask(
        call,
        BuffChatPlugin.REMOVE_ACTION,
        [BuffLocale.t("Remove the chat plugin «{name}»", { name: plugin.entry.name })],
        { id: input.id },
      )
      yield* fs
        .remove(plugin.directory, { recursive: true, force: true })
        .pipe(Effect.mapError((cause) => new ToolFailure({ message: `Could not delete the plugin: ${cause.message}` })))
      yield* deps.changed
      return `Removed «${plugin.entry.name}»: its blocks are plain code again.`
    })

  const list = () => deps.all.pipe(Effect.map((plugins) => listed(plugins.map((item) => item.entry))))

  const add = <I extends Schema.Codec<any, any>>(
    name: string,
    description: string,
    input: I,
    run: (input: Schema.Schema.Type<I>, call: Call) => Effect.Effect<string, ToolFailure>,
  ) =>
    ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description: description.trim(),
          input,
          output: Text,
          execute: (value, context) =>
            (context.agent === BuffSetup.AGENT
              ? Effect.void
              : fail("Chat plugins are made and changed only in Self-setup mode. Offer the user to open it.")
            ).pipe(
              // Тип входа инструмента выводится из схемы иначе, чем `Schema.Type`, но это одно и то же значение.
              Effect.andThen(run(value as Schema.Schema.Type<I>, context as unknown as Call)),
              Effect.map((text) => ({ output: { text }, content: text, metadata: {} })),
            ),
        }),
      )
      .pipe(Effect.orDie)

  yield* add(BuffChatPlugin.TOOLS.guide, guideText, Schema.Struct({}), () => Effect.succeed(authorText.trim()))
  yield* add(BuffChatPlugin.TOOLS.list, listText, Schema.Struct({}), list)
  yield* add(BuffChatPlugin.TOOLS.draft, draftText, DraftInput, draft)
  yield* add(BuffChatPlugin.TOOLS.edit, editText, TargetInput, edit)
  yield* add(BuffChatPlugin.TOOLS.save, saveText, TargetInput, save)
  yield* add(BuffChatPlugin.TOOLS.test, testText, TargetInput, test)
  yield* add(BuffChatPlugin.TOOLS.remove, removeText, TargetInput, remove)

  return { draft, edit, save, test, remove, list }
})
