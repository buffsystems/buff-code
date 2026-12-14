export * as BuffMemoryFlow from "./buff-memory-flow.js"

import { BuffI18n } from "./buff-i18n.js"
import { tr, type Ui } from "./buff-mcp-flow.js"
import { BuffMemory } from "./buff-memory.js"
import { BuffMemoryView } from "./buff-memory-view.js"

/**
 * `/memory` в консоли (#446, #1137, §6.12): общий выключатель, папка памяти, решение о файлах вне
 * проекта, предупреждения о размере и файлы памяти — выбранный открывается в редакторе (нет его —
 * создаётся), у существующего есть выключатель, у файла инструкций — и заметка в конец, как раньше.
 * Диалоги приходят снаружи; `undefined` — человек вышел из вопроса.
 */

export type Decision = "approved" | "declined"
export type Imports = { readonly state: "none" | "pending" | Decision; readonly paths: readonly string[] }

export type Action =
  | { readonly type: "enable"; readonly path?: string; readonly enabled: boolean }
  /** Открыть файл в редакторе; `exists: false` — его сначала создать. */
  | { readonly type: "open"; readonly file: BuffMemory.File }
  | { readonly type: "folder"; readonly path: string }
  | { readonly type: "imports"; readonly decision: Decision }
  | { readonly type: "note"; readonly path: string; readonly text: string }

type State = {
  readonly enabled: boolean
  readonly files: readonly BuffMemory.File[]
  readonly warnings?: readonly BuffMemoryView.Warning[]
  /** Папка памяти, которую открывает «Открыть папку памяти». */
  readonly folder?: string
  readonly imports?: Imports
}

const [ALL, FOLDER, IMPORTS, WARNINGS] = ["all", "folder", "imports", "warnings"]
const IMPORTS_TITLE = {
  pending: "Files outside the project: waiting for your decision ({count})",
  approved: "Files outside the project: allowed ({count})",
  declined: "Files outside the project: not allowed ({count})",
} as const
const OWNER: Record<BuffMemory.Scope, string> = { user: "my memory", project: "project" }

export function menu(state: State, now: number, t: BuffI18n.T = BuffI18n.english) {
  const warnings = BuffMemoryView.sizeWarnings(state.warnings)
  return [
    {
      title: t(state.enabled ? "All memory: turn off" : "All memory: turn on"),
      value: ALL,
      description: t(state.enabled ? "on now" : "off now — the model does not read it"),
    },
    ...(state.folder ? [{ title: t("Open the memory folder"), value: FOLDER, description: state.folder }] : []),
    ...(state.imports && state.imports.state !== "none"
      ? [
          {
            title: t(IMPORTS_TITLE[state.imports.state], { count: String(state.imports.paths.length) }),
            value: IMPORTS,
            description: BuffMemoryView.importsNote(state.imports.state, t),
          },
        ]
      : []),
    ...(warnings.length
      ? [
          {
            title: t("Warnings ({count})", { count: String(warnings.length) }),
            value: WARNINGS,
            description: warnings.map((item) => BuffMemoryView.warning(item, t)).join("; "),
          },
        ]
      : []),
    ...state.files.map((file) => ({
      title: file.path,
      value: file.path,
      description: [t(OWNER[file.scope]), BuffMemoryView.fileKind(file, t), BuffMemory.note(file, state.enabled, now, t)]
        .filter(Boolean)
        .join(" · "),
    })),
  ]
}

export function actions(file: BuffMemory.File, t: BuffI18n.T = BuffI18n.english) {
  return [
    { title: t("Open in the editor"), value: "open" as const },
    // Оглавление памяти ведёт хранилище заметок: дописывать в него руками нечего.
    ...(file.notes ? [] : [{ title: t("Add a note"), value: "note" as const }]),
    { title: t(file.enabled ? "Turn the file off" : "Turn the file on"), value: "toggle" as const },
  ]
}

/** Файлы вне проекта и вопрос о них (§6.4): разрешить или нет. */
export async function approve(ui: Ui, imports: Imports): Promise<Decision | undefined> {
  const t = tr(ui)
  return ui.select<Decision>({
    title: `${t("The project's instructions import files from outside it:")}\n${imports.paths.join("\n")}`,
    options: [
      { title: t("Allow these files for this project"), value: "approved" },
      { title: t("Do not allow"), value: "declined" },
    ],
  })
}

export async function run(ui: Ui, state: State, now: number): Promise<Action | undefined> {
  const t = tr(ui)
  const picked = await ui.select<string>({ title: t("Memory"), options: menu(state, now, t) })
  if (picked === undefined || picked === WARNINGS) return
  if (picked === ALL) return { type: "enable", enabled: !state.enabled }
  if (picked === FOLDER) return state.folder ? { type: "folder", path: state.folder } : undefined
  if (picked === IMPORTS) {
    const decision = state.imports ? await approve(ui, state.imports) : undefined
    return decision ? { type: "imports", decision } : undefined
  }
  const file = state.files.find((item) => item.path === picked)
  if (!file) return
  // Файла ещё нет — выбрать его значит создать и открыть.
  if (!file.exists) return { type: "open", file }
  const action = await ui.select<"open" | "note" | "toggle">({ title: file.path, options: actions(file, t) })
  if (action === undefined) return
  if (action === "toggle") return { type: "enable", path: file.path, enabled: !file.enabled }
  if (action === "open") return { type: "open", file }
  const text = await ui.prompt({
    title: t("A note to memory"),
    description: t("One line: a rule or an agreement. It is appended to the end of the file."),
    placeholder: t("Run tests with make test"),
  })
  return text?.trim() ? { type: "note", path: file.path, text: text.trim() } : undefined
}

/** Текст файла с заметкой в конце — пунктом списка. */
export function withNote(text: string, note: string): string {
  const before = text.trimEnd()
  const gap = !before ? "" : /(^|\n)- [^\n]*$/.test(before) ? "\n" : "\n\n"
  return `${before}${gap}- ${note}\n`
}
