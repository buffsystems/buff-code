import type { Context } from "@opencode/plugin/tui/context"
import { failureMessage } from "@opencode/schema/buff-failure"
import { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import {
  DialogHarnessOfferView,
  DialogHarnessResultView,
  HarnessProgressLine,
} from "../../component/dialog-harness-import"
import { followDirectory } from "./follow"
import { showAlone } from "./harness-alone"
import { t } from "./locale"

/**
 * Перенос настроек Claude Code и Codex в консоли (#1138): предложение машины при запуске, предложение
 * проекта, когда консоль в нём открыта, — по одному, машина первой; строка переноса чатов над полем
 * ввода; итог. Ответ, данный в окне или на телефоне, закрывает открытое здесь предложение. Вручную —
 * из /import (`find`). Работу ведёт служба (rpc `buff.harnessImport`).
 */

type Open = { scope: BuffHarnessImport.Scope; projectID?: string; close: () => void }

export function createHarnessImport(context: Context) {
  const rpc = context.client.rpc(BuffHarnessImport.Rpc)
  const at = () => ({ location: context.location })
  const say = (message: string, variant: "success" | "error" | "info") => context.ui.toast.show({ message, variant })
  const failed = (cause: unknown) => say(failureMessage(cause, t("Could not bring it over")), "error")
  const [job, setJob] = createSignal<BuffHarnessImport.Chats | null>(null)
  // Перенесённое сразу ждёт конца переноса чатов, чтобы показать итог целиком.
  const waiting = new Map<string, { scope: BuffHarnessImport.Scope; groups: readonly BuffHarnessImport.ResultGroup[] }>()
  const finished = new Set<string>()
  let open: Open | undefined
  // Свои диалоги — по одному: предложение машины, затем проекта, затем итог.
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = (step: () => Promise<unknown>) => {
    queue = queue.then(step).catch(failed)
    return queue
  }

  // Свои диалоги — только одни на экране: после другого (вход в Buff) и снова, если другой их сменил.
  const result = (scope: BuffHarnessImport.Scope, groups: readonly BuffHarnessImport.ResultGroup[]) =>
    showAlone<true>(context.ui.dialog, () => <DialogHarnessResultView scope={scope} groups={groups} />).answered

  const follow = (next: BuffHarnessImport.Chats) => {
    setJob(next)
    if (next.state === "running" || finished.has(next.id)) return
    finished.add(next.id)
    if (next.state === "failed") return say(next.error ?? t("Could not bring it over"), "error")
    const before = waiting.get(next.id)
    waiting.delete(next.id)
    void enqueue(() =>
      result(before?.scope ?? "machine", BuffHarnessImport.resultGroups(before?.groups ?? [], next)),
    )
  }

  const move = async (offer: BuffHarnessImport.Offer, directory: string | undefined, picked: string[]) => {
    const done = await rpc.apply({ scope: offer.scope, ...(directory ? { directory } : {}), picked }, at())
    if (!done.chats) return result(offer.scope, done.groups)
    waiting.set(done.chats.id, { scope: offer.scope, groups: done.groups })
    follow(done.chats)
  }

  /** Предложение — до ответа (или пока его не закрыл ответ, данный где-то ещё), затем итог. */
  const ask = async (offer: BuffHarnessImport.Offer, directory: string | undefined) => {
    const shown = showAlone<{ picked: string[] } | "declined">(context.ui.dialog, (answer) => (
      <DialogHarnessOfferView
        offer={offer}
        onMove={(picked) => answer({ picked })}
        onDecline={() => answer("declined")}
      />
    ))
    open = { scope: offer.scope, ...(offer.projectID ? { projectID: offer.projectID } : {}), close: shown.close }
    const answer = await shown.answered
    open = undefined
    if (answer === "declined")
      return rpc
        .decline({ scope: offer.scope, ...(directory ? { directory } : {}) }, at())
        .then(() => say(t("Nothing was brought over. To do it later, type /import"), "info"))
        .catch(failed)
    if (answer) return move(offer, directory, answer.picked).catch(failed)
  }

  const scan = (scope: BuffHarnessImport.Scope, directory?: string) =>
    rpc.scan({ scope, ...(directory ? { directory } : {}) }, at())

  /** Сам — только без ответа и когда есть что перенести. */
  const offer = (scope: BuffHarnessImport.Scope, directory?: string) =>
    enqueue(async () => {
      const found = await scan(scope, directory).catch(() => undefined)
      if (!found?.offer) return
      // Answered elsewhere while waiting its turn: nothing to ask.
      if ((await rpc.state({ scope, ...(directory ? { directory } : {}) }, at())).answer !== "unanswered") return
      await ask(found, directory)
    })

  /** Вручную (/import): то же предложение, каким бы ни был прежний ответ; нечего — так и сказать. */
  const find = () =>
    enqueue(async () => {
      const directory = context.location?.directory
      const machine = await scan("machine")
      if (machine.groups.length) await ask(machine, undefined)
      const project = directory ? await scan("project", directory) : undefined
      if (project?.groups.length) await ask(project, directory)
      if (!machine.groups.length && !project?.groups.length)
        say(t("Nothing to bring over from Claude Code and Codex"), "info")
    })

  /** Живёт в слоте приложения: события, первый запуск и открытие проекта. */
  function Watch() {
    // Машина — первой: её шаг в очереди раньше, чем проект, который консоль узнает позже.
    void offer("machine")
    followDirectory(
      () => context.location?.directory,
      (directory) => void offer("project", directory),
    )
    onMount(() => {
      const stop = new AbortController()
      onCleanup(() => stop.abort())
      void (async () => {
        for await (const event of rpc.events.subscribe("chats", { signal: stop.signal })) follow(event.data)
      })().catch(() => undefined)
      void (async () => {
        for await (const event of rpc.events.subscribe("answered", { signal: stop.signal }))
          if (open && BuffHarnessImport.answersOffer(event.data, open)) open.close()
      })().catch(() => undefined)
      // Перенос чатов, начатый до перезапуска консоли, — строкой до конца.
      void rpc
        .chats(undefined, at())
        .then((current) => (current?.state === "running" ? follow(current) : undefined))
        .catch(() => undefined)
    })
    return null
  }

  /** Строка над полем ввода, пока чаты переносятся. */
  function Progress() {
    return (
      <Show when={job()?.state === "running" ? job() : undefined}>
        {(running) => <HarnessProgressLine done={running().done} total={running().total} />}
      </Show>
    )
  }

  return { Watch, Progress, find }
}
