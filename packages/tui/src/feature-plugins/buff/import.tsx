import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import { BuffChatImport } from "@opencode/schema/buff-chat-import"
import { failureMessage } from "@opencode/schema/buff-failure"
import { createHarnessImport } from "./harness-import"
import { importFlow, titleOf, type ImportUi } from "./import-flow"
import { t } from "./locale"

/**
 * Импорт переписок в консоли (#973): /import — архив выгрузки ChatGPT, Claude, DeepSeek или Grok
 * по пути на этой машине, как получить выгрузку, импорты и их удаление, память старого сервиса.
 * Работу ведёт служба импорта (rpc `buff.chatImport`), как и для окна и телефона. Там же — перенос
 * настроек Claude Code и Codex (#1138): то же предложение, что при первом запуске.
 */

/** Как часто спрашивать об идущем импорте. */
const FOLLOW_MS = 2000

function Commands(props: { context: Context; harness: () => Promise<unknown> }) {
  const { context } = props
  const rpc = context.client.rpc(BuffChatImport.Rpc)
  const at = () => ({ location: context.location })
  const say = (message: string, variant: "success" | "error" | "info") => context.ui.toast.show({ message, variant })
  const failed = (fallback: string) => (cause: unknown) => say(t(failureMessage(cause, fallback)), "error")
  const ui: ImportUi = {
    select: (dialog) => context.ui.dialog.select(dialog).finally(() => context.ui.dialog.clear()),
    prompt: (dialog) => context.ui.dialog.prompt(dialog).finally(() => context.ui.dialog.clear()),
    alert: (dialog) => context.ui.dialog.alert(dialog).finally(() => context.ui.dialog.clear()),
    confirm: (dialog) =>
      context.ui.dialog
        .confirm(dialog)
        .then((yes) => yes === true)
        .finally(() => context.ui.dialog.clear()),
  }
  const when = (ms: number) =>
    new Date(ms).toLocaleString(undefined, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })

  /** Идущий импорт — до конца; итог тостом. */
  const follow = async (id: string) => {
    for (;;) {
      await new Promise((done) => setTimeout(done, FOLLOW_MS))
      const rec = await rpc.get({ id }, at())
      if (rec.state === "running") continue
      if (rec.state === "failed") return say(rec.error ?? t("The import failed"), "error")
      return say(
        t("Imported from {source}: chats {chats}, projects {projects}, notes {notes}", {
          source: rec.source ? BuffChatImport.SOURCE_NAMES[rec.source] : titleOf(rec, t),
          chats: rec.imported,
          projects: rec.projects.length,
          notes: rec.memory,
        }),
        "success",
      )
    }
  }

  const run = async () => {
    const action = await importFlow(
      ui,
      {
        imports: await rpc.list(undefined, at()),
        prompt: () => rpc.memoryPrompt(undefined, at()).then((got) => got.text),
        cwd: context.location?.directory ?? process.cwd(),
        when,
      },
      t,
    )
    if (!action) return
    if (action.type === "harness") return void props.harness()
    if (action.type === "start") {
      const rec = await rpc.start({ path: action.path }, at())
      say(t("The import started: {file}", { file: rec.file }), "info")
      return follow(rec.id)
    }
    if (action.type === "remove") {
      await rpc.remove({ id: action.id }, at())
      return say(t("The import is removed."), "success")
    }
    const added = await rpc.memoryAdd({ text: action.text }, at())
    say(t("Notes added: {n}", { n: added.added }), "success")
  }

  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "buff.import",
        title: t("Buff: import chats"),
        group: "Buff",
        palette: true as const,
        slash: { name: "import" },
        run: () => void run().catch(failed("The import failed")),
      },
    ],
  }))
  return null
}

export default Plugin.define({
  id: "buff.import",
  setup(context) {
    const harness = createHarnessImport(context)
    // Слой команд работает только в компоненте, отрисованном в слоте приложения.
    context.ui.slot({ append: "app", render: () => <Commands context={context} harness={harness.find} /> })
    context.ui.slot({ append: "app", render: () => <harness.Watch /> })
    context.ui.slot({ append: "session.composer.top", render: () => <harness.Progress /> })
    context.ui.slot({
      prepend: "home.footer",
      render: () => (
        <box paddingLeft={2}>
          <harness.Progress />
        </box>
      ),
    })
  },
})
