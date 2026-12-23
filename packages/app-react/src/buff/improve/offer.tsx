// The offer to share past chats (#1237), once every so many new chats — the machine counts them. It
// shows by itself only while no chat is at work and no other dialog is open; answered in the console
// or on the phone, it closes here.

import { ImproveOffer, ImproveThanks } from "@buff/ui/react"
import { useEffect, useRef } from "react"
import type { DataState } from "../../core/data/state"
import type { Readable } from "../../core/store"
import type { Server } from "../../core/servers"
import { useDialog } from "../../dialog/dialogs"
import { useConnection, useServerData } from "../../react/core"
import { showAlone } from "../harness-import/alone"
import { onboardingPending } from "../onboarding/state"
import { improveRpc, refreshImprove, useImprove } from "./use-improve"

type Answer = "share" | "later" | "no"

/** A chat that just finished is read first: the offer waits a moment, and for the next one queued. */
const QUIET_MS = 3000

export const anyAtWork = (state: Pick<DataState, "session">): boolean =>
  Object.values(state.session.active).some((status) => status === "running")

export function ImproveOnQuiet(props: { server: Server; quietMs?: number }) {
  const server = props.server
  const dialog = useDialog()
  const improve = useImprove(server)
  const connected = useConnection(server).status === "connected"
  const busy = useServerData(server, anyAtWork)
  const open = useRef<{ close: () => void } | undefined>(undefined)
  const pending = useRef(false)

  // The state follows the machine: an answer or a sending made anywhere else.
  useEffect(() => {
    if (!connected) return
    const stop = new AbortController()
    improveRpc(server).events.on(
      "changed",
      () => void refreshImprove(server).then((status) => status && !status.offer && open.current?.close()),
      { signal: stop.signal },
    )
    void refreshImprove(server)
    return () => stop.abort()
  }, [connected, server])

  // The introduction first, and never over work: also while the offer waits for another dialog to close.
  const taken: Readable<boolean> = {
    get: () => onboardingPending.get() || anyAtWork(server.data.state.get()),
    subscribe: (listener) => {
      const stops = [onboardingPending.subscribe(listener), server.data.state.subscribe(listener)]
      return () => stops.forEach((stop) => stop())
    },
  }

  const offer = async () => {
    if (pending.current || !(await refreshImprove(server))?.offer) return
    if (pending.current) return
    pending.current = true
    try {
      const shown = showAlone<Answer>(
        dialog,
        (answer) => (
          <ImproveOffer
            open
            onShare={() => answer("share")}
            onLater={() => answer("later")}
            onDecline={() => answer("no")}
          />
        ),
        taken,
      )
      open.current = shown
      const answer = await shown.answered
      open.current = undefined
      if (!answer) return
      // «Поделиться» and then nothing picked is «later»: the offer comes back after new chats.
      if (answer === "share" && (await improve.pick())) return
      await improveRpc(server).answer({ answer: answer === "no" ? "no" : "later" })
      if (answer === "no")
        await showAlone<true>(dialog, (done) => <ImproveThanks open onClose={() => done(true)} />, onboardingPending)
          .answered
    } catch (cause) {
      improve.failed(cause)
    } finally {
      pending.current = false
    }
  }
  const latest = useRef(offer)
  latest.current = offer
  useEffect(() => {
    if (!connected || busy) return
    const timer = setTimeout(() => void latest.current(), props.quietMs ?? QUIET_MS)
    return () => clearTimeout(timer)
  }, [connected, busy, server])
  return null
}
