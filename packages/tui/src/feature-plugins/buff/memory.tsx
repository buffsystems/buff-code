import { onMount } from "solid-js"
import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { failureMessage } from "@opencode/schema/buff-failure"
import type { BuffMcpFlow } from "@opencode/schema/buff-mcp-flow"
import { BuffMemory } from "@opencode/schema/buff-memory"
import { BuffMemoryFlow } from "@opencode/schema/buff-memory-flow"
import { BuffMemoryView } from "@opencode/schema/buff-memory-view"
import open from "open"
import { openEditor } from "../../editor"
import { t } from "./locale"

/**
 * Память из консоли (#446, #1137): /memory (и из палитры) — файлы памяти и инструкций (выбранный
 * открывается в $EDITOR, нет его — создаётся), общий выключатель и выключатель файла, папка памяти,
 * предупреждения о размере, файлы вне проекта (§6.12); /pause-memory — память в открытом чате на
 * паузу и обратно (§5.1.1); о файлах вне проекта спрашивается при открытии проекта (§6.4). Шаги —
 * общие (`BuffMemoryFlow`), хранит ядро (rpc `buff.memory`).
 */
function Commands(props: { context: Context }) {
  const { context } = props
  const rpc = context.client.rpc(BuffMemory.Rpc)
  const at = () => ({ location: context.location })
  const ui: BuffMcpFlow.Ui = {
    select: (dialog) => context.ui.dialog.select(dialog),
    prompt: (dialog) => context.ui.dialog.prompt(dialog),
    confirm: (dialog) => context.ui.dialog.confirm(dialog),
    t,
  }
  const say = (message: string, variant: "success" | "error") => context.ui.toast.show({ message, variant })
  const failed = (cause: unknown) => say(failureMessage(cause, t("Could not save.")), "error")

  const decide = async (decision: BuffMemoryFlow.Decision) => {
    const now = await rpc.imports({ decision }, at())
    say(
      t(now.state === "approved" ? "Files outside the project are allowed" : "Files outside the project stay unread"),
      "success",
    )
  }

  /** Файл в редакторе; файла ещё нет — он сначала создаётся (оглавление памяти создаёт хранилище). */
  const edit = async (file: BuffMemory.File) => {
    if (!file.exists && !file.notes) await rpc.write({ path: file.path, text: "" }, at())
    const stored = await rpc.read({ path: file.path }, at())
    if (!process.env.VISUAL && !process.env.EDITOR)
      return say(t("Set $EDITOR to edit files here. The file: {file}", { file: file.path }), "error")
    const text = await openEditor({ value: stored.text, renderer: context.renderer })
    if (text === undefined || text === stored.text) return
    await rpc.write({ path: file.path, text }, at())
    say(t("Written to {file}", { file: file.path }), "success")
  }

  const run = async () => {
    const imports = await rpc.imports({}, at()).catch(() => undefined)
    const listed = await rpc.list(undefined, at())
    const folder = BuffMemoryView.memoryFolder(listed.notes)
    const state = {
      enabled: listed.enabled,
      files: listed.files,
      ...(listed.warnings ? { warnings: listed.warnings } : {}),
      ...(folder ? { folder } : {}),
      ...(imports ? { imports } : {}),
    }
    const action = await BuffMemoryFlow.run(ui, state, Date.now())
    context.ui.dialog.clear()
    if (!action) return
    if (action.type === "open") return edit(action.file)
    if (action.type === "imports") return decide(action.decision)
    if (action.type === "folder") {
      // Без рабочего стола открыть нечем: путь остаётся на экране.
      await open(action.path).catch(() => undefined)
      return say(t("The memory folder: {path}", { path: action.path }), "success")
    }
    if (action.type === "note") {
      const stored = await rpc.read({ path: action.path }, at())
      await rpc.write({ path: action.path, text: BuffMemoryFlow.withNote(stored.text, action.text) }, at())
      return say(t("Written to {file}", { file: action.path }), "success")
    }
    await rpc.enable({ ...(action.path ? { path: action.path } : {}), enabled: action.enabled }, at())
    say(
      t(action.enabled ? "{name}: turned on" : "{name}: turned off", { name: action.path ?? t("All memory") }),
      "success",
    )
  }

  /** Память в открытом чате — на паузу или обратно; в модель команда не уходит. */
  const pause = async () => {
    const route = context.ui.router.current()
    if (route.type !== "session") return say(t("Open a chat to pause memory in it"), "error")
    const now = await rpc.pause({ sessionID: route.sessionID }, at())
    const next = await rpc.pause({ sessionID: route.sessionID, paused: !now.paused }, at())
    say(next.message ?? t("Memory"), "success")
  }

  // Проект открыт: файлы вне его, ждущие решения, — вопросом, один раз.
  onMount(() => {
    void (async () => {
      const imports = await rpc.imports({}, at())
      if (imports.state !== "pending") return
      const decision = await BuffMemoryFlow.approve(ui, imports)
      context.ui.dialog.clear()
      if (decision) await decide(decision)
    })().catch(() => undefined)
  })

  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "buff.memory",
        title: t("Memory: files and the switch"),
        group: "Buff",
        palette: true as const,
        slash: { name: "memory" },
        run: () => void run().catch(failed),
      },
      {
        id: "buff.pause-memory",
        title: t("Pause or resume memory in this chat"),
        group: "Buff",
        palette: true as const,
        slash: { name: "pause-memory" },
        run: () => void pause().catch(failed),
      },
    ],
  }))
  return null
}

export default Plugin.define({
  id: "buff.memory",
  setup(context) {
    // Слой команд работает только в компоненте, отрисованном в слоте приложения.
    context.ui.slot({ append: "app", render: () => <Commands context={context} /> })
  },
})
