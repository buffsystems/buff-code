// Bringing a Claude Code and Codex setup over to Buff Code (#1138) in the window: the machine's
// offer when the window starts, a project's offer when its chat opens, one dialog at a time and the
// machine first, never over another dialog; the chats line above the composer while they come over; the result once all is
// done. An answer given in the console or on the phone closes the offer here. Settings → Import
// opens the same offer by hand. The machine's service (`buff.harnessImport`) does the work.

import { HarnessOffer, HarnessResult } from "@buff/ui/react"
import { BuffHarnessImport } from "@opencode/schema/buff-harness-import"
import { createStore, type Store } from "../../core/store"
import type { Server } from "../../core/servers"
import type { DialogStack } from "../../dialog/dialogs"
import { showToast } from "../../shell/notifications/toast"
import { onboardingPending } from "../onboarding/state"
import { showAlone } from "./alone"

type T = (text: string) => string
type Open = { scope: BuffHarnessImport.Scope; projectID?: string; close: () => void }

export type Harness = ReturnType<typeof createHarness>

function createHarness(server: Server, dialog: DialogStack) {
  const rpc = server.api().rpc(BuffHarnessImport.Rpc)
  const job = harnessJob(server)
  const words: { t: T } = { t: (text) => text }
  const failed = (cause: unknown) =>
    showToast({
      title: words.t("Claude Code and Codex"),
      description:
        typeof cause === "object" && cause && "message" in cause && typeof cause.message === "string"
          ? cause.message
          : words.t("Could not bring it over"),
    })
  // What came over at once waits for the chats, to show the result whole.
  const waiting = new Map<string, { scope: BuffHarnessImport.Scope; groups: readonly BuffHarnessImport.ResultGroup[] }>()
  const finished = new Set<string>()
  const asked = new Set<string>()
  // The project of the chat opened last: Settings → Import is no project page, so by hand it is this one.
  let lastProject: string | undefined
  let open: Open | undefined
  let queue: Promise<unknown> = Promise.resolve()
  const enqueue = (step: () => Promise<unknown>) => (queue = queue.then(step).catch(failed))

  // Alone: after another dialog (the introduction, sign-in, the memory question), and out of the way
  // of one that opens over it.
  const result = (scope: BuffHarnessImport.Scope, groups: readonly BuffHarnessImport.ResultGroup[]) =>
    showAlone<true>(
      dialog,
      (closed) => <HarnessResult open scope={scope} groups={groups} onClose={() => closed(true)} />,
      onboardingPending,
    ).answered

  const follow = (next: BuffHarnessImport.Chats): void => {
    job.set(() => next)
    if (next.state === "running" || finished.has(next.id)) return
    finished.add(next.id)
    if (next.state === "failed") return void failed({ message: next.error ?? words.t("Could not bring it over") })
    const before = waiting.get(next.id)
    waiting.delete(next.id)
    void enqueue(() => result(before?.scope ?? "machine", BuffHarnessImport.resultGroups(before?.groups ?? [], next)))
  }

  const where = (scope: BuffHarnessImport.Scope, directory: string | undefined) => ({
    scope,
    ...(directory ? { directory } : {}),
  })

  /** The offer until it is answered (or an answer given elsewhere closes it), then the result. */
  const ask = async (offer: BuffHarnessImport.Offer, directory: string | undefined) => {
    const shown = showAlone<string[] | "declined">(
      dialog,
      (answer) => <HarnessOffer open offer={offer} onMove={answer} onDecline={() => answer("declined")} />,
      onboardingPending,
    )
    open = { scope: offer.scope, ...(offer.projectID ? { projectID: offer.projectID } : {}), close: shown.close }
    const answer = await shown.answered
    open = undefined
    if (answer === "declined") return rpc.decline(where(offer.scope, directory)).catch(failed)
    if (!answer) return
    const done = await rpc.apply({ ...where(offer.scope, directory), picked: answer })
    if (!done.chats) return result(offer.scope, done.groups)
    waiting.set(done.chats.id, { scope: offer.scope, groups: done.groups })
    follow(done.chats)
  }

  const scan = (scope: BuffHarnessImport.Scope, directory?: string) => rpc.scan(where(scope, directory))

  /** By itself: only once per window, unanswered and with something to bring over. */
  const offer = (scope: BuffHarnessImport.Scope, directory?: string) => {
    const key = `${scope}:${directory ?? ""}`
    if (asked.has(key)) return queue
    asked.add(key)
    return enqueue(async () => {
      const found = await scan(scope, directory).catch(() => {
        asked.delete(key)
        return undefined
      })
      if (!found?.offer) return
      // Answered elsewhere while waiting its turn: nothing to ask.
      if ((await rpc.state(where(scope, directory))).answer !== "unanswered") return
      await ask(found, directory)
    })
  }

  return {
    /** Machine first: a project's offer waits for the machine's. */
    machine: () => offer("machine"),
    project: (directory: string) => {
      lastProject = directory
      void offer("machine")
      return offer("project", directory)
    },
    /**
     * By hand (Settings → Import): the same offers whatever the answer was — the machine's, then the
     * given project's or else the one whose chat was opened last; nothing found — said so.
     */
    find: (given: string | undefined) =>
      enqueue(async () => {
        const directory = given ?? lastProject
        const machine = await scan("machine")
        if (machine.groups.length) await ask(machine, undefined)
        const project = directory ? await scan("project", directory) : undefined
        if (project?.groups.length) await ask(project, directory)
        if (!machine.groups.length && !project?.groups.length)
          showToast({
            title: words.t("Claude Code and Codex"),
            description: words.t("Nothing to bring over from Claude Code and Codex"),
          })
      }),
    /** The chats' progress and answers given elsewhere, while connected; returns the stop. */
    watch: (t: T) => {
      words.t = t
      const stop = new AbortController()
      rpc.events.on("chats", (event) => follow(event.data), { signal: stop.signal })
      rpc.events.on(
        "answered",
        (event) => {
          if (open && BuffHarnessImport.answersOffer(event.data, open)) open.close()
        },
        { signal: stop.signal },
      )
      // A transfer begun before the window (re)started: the line until it ends.
      void rpc.chats(undefined).then(
        (current) => current?.state === "running" && follow(current),
        () => undefined,
      )
      return () => stop.abort()
    },
  }
}

const harnesses = new Map<string, Harness>()

/** One per server for the window's life: its queue keeps the dialogs one at a time. */
export function harnessOf(server: Server, dialog: DialogStack): Harness {
  const known = harnesses.get(server.key)
  if (known) return known
  const made = createHarness(server, dialog)
  harnesses.set(server.key, made)
  return made
}

const jobs = new Map<string, Store<BuffHarnessImport.Chats | null>>()

/** The chats' transfer of a server: the running one or the last. */
export function harnessJob(server: Server): Store<BuffHarnessImport.Chats | null> {
  const known = jobs.get(server.key)
  if (known) return known
  const made = createStore<BuffHarnessImport.Chats | null>(null)
  jobs.set(server.key, made)
  return made
}
