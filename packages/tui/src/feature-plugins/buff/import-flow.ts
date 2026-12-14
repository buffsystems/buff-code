// Импорт переписок в консоли (#973): шаги диалогов без интерфейса — что показать, по порядку —
// чтобы сценарий проверялся без терминала. Диалоги приходят снаружи; undefined — человек отменил.
import os from "node:os"
import path from "node:path"
import { BuffChatImport } from "@opencode/schema/buff-chat-import"
import type { BuffI18n } from "@opencode/schema/buff-i18n"
import type { AskOption } from "./share-flow"

export interface ImportUi {
  select<Value>(dialog: {
    readonly title: string
    readonly options: readonly AskOption<Value>[]
  }): Promise<Value | undefined>
  prompt(dialog: {
    readonly title: string
    readonly description?: string
    readonly value?: string
  }): Promise<string | undefined>
  alert(dialog: { readonly title: string; readonly message: string }): Promise<void>
  confirm(dialog: { readonly title: string; readonly message: string }): Promise<boolean>
}

export type ImportAction =
  | { type: "start"; path: string }
  | { type: "remove"; id: string }
  | { type: "memory"; text: string }
  /** Предложение перенести настройки Claude Code и Codex (#1138) — то же, что при первом запуске. */
  | { type: "harness" }

/** Путь, как его набрал человек: `~` — дом, относительный — от каталога консоли. */
export const resolvePath = (typed: string, cwd: string, home = os.homedir()) => {
  const clean = typed.trim().replace(/^["']|["']$/g, "")
  return path.resolve(cwd, clean.startsWith("~") ? path.join(home, clean.slice(1)) : clean)
}

export const titleOf = (rec: BuffChatImport.Import, t: BuffI18n.T) =>
  rec.source
    ? t("From {source}", { source: BuffChatImport.SOURCE_NAMES[rec.source] })
    : t("File “{file}”", { file: rec.file })

export const summaryOf = (rec: BuffChatImport.Import, t: BuffI18n.T) =>
  rec.state === "failed"
    ? t("failed: {error}", { error: rec.error ?? "" })
    : rec.state === "running"
      ? t("running")
      : rec.imported === 0 && rec.skipped > 0
        ? t("no new chats — already here: {n}", { n: rec.skipped })
        : t("chats {chats} · projects {projects} · notes {notes}", {
            chats: rec.imported,
            projects: rec.projects.length,
            notes: rec.memory,
          })

export async function importFlow(
  ui: ImportUi,
  input: {
    imports: readonly BuffChatImport.Import[]
    prompt: () => Promise<string>
    cwd: string
    when: (ms: number) => string
  },
  t: BuffI18n.T,
): Promise<ImportAction | undefined> {
  const choice = await ui.select<"harness" | "start" | "guide" | "list" | "memory">({
    title: t("Buff: import chats"),
    options: [
      { title: t("Claude Code and Codex"), value: "harness", description: t("Find what to bring over") },
      {
        title: t("Import an archive"),
        value: "start",
        description: t("ChatGPT, Claude, DeepSeek, Grok — the .zip or .json as the service gave it"),
      },
      { title: t("How to get the export"), value: "guide" },
      { title: t("Imports"), value: "list", description: String(input.imports.length) },
      {
        title: t("Memory from the old service"),
        value: "memory",
        description: t("what the old service remembers about you"),
      },
    ],
  })
  if (choice === "harness") return { type: "harness" }
  if (choice === "start") {
    const typed = await ui.prompt({
      title: t("The path to the archive"),
      description: t("~/Downloads/chatgpt-export.zip"),
    })
    return typed?.trim() ? { type: "start", path: resolvePath(typed, input.cwd) } : undefined
  }
  if (choice === "guide") {
    const source = await ui.select({
      title: t("How to get the export"),
      options: BuffChatImport.SOURCES.map((value) => ({ title: BuffChatImport.SOURCE_NAMES[value], value })),
    })
    if (source)
      await ui.alert({
        title: BuffChatImport.SOURCE_NAMES[source],
        message: BuffChatImport.GUIDES[source].map((line, n) => `${n + 1}. ${t(line)}`).join("\n"),
      })
    return undefined
  }
  if (choice === "list") {
    if (!input.imports.length) {
      await ui.alert({ title: t("Imports"), message: t("No imports yet") })
      return undefined
    }
    const id = await ui.select({
      title: t("Imports"),
      options: input.imports.map((rec) => ({
        title: `${titleOf(rec, t)} · ${input.when(rec.started)}`,
        value: rec.id,
        description: summaryOf(rec, t),
      })),
    })
    const rec = input.imports.find((r) => r.id === id)
    if (!rec || rec.state === "running") return undefined
    const yes = await ui.confirm({
      title: t("Remove the import?"),
      message: t("All chats of this import go, its memory notes, and the projects it made that hold no other chats."),
    })
    return yes ? { type: "remove", id: rec.id } : undefined
  }
  if (choice === "memory") {
    await ui.alert({
      title: t("Memory from the old service"),
      message: `${t("Send this text in the old service (select it with the mouse to copy), then paste its answer here.")}\n\n${await input.prompt()}`,
    })
    const text = await ui.prompt({ title: t("The old service's answer") })
    return text?.trim() ? { type: "memory", text } : undefined
  }
  return undefined
}
