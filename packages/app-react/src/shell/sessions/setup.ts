// Setup mode in the sessions column (#775/#860), as in the Solid window: the Setup section's «+»
// asks the core for a new setup session and shows it as a tab; a setup session the model opened
// from the chat the person asked it in is shown too — in the window they asked it in (#1261) — and
// every opening refreshes the list.

import type { OpenCodeClient, SessionInfo } from "@opencode/client/promise"
import { BuffSetup } from "@opencode/schema/buff-setup"

type Show = (session: SessionInfo) => void

/** A new setup session: the core creates it, the window opens it (it may not know it yet). */
export async function openSetupSession(api: OpenCodeClient, show: Show): Promise<void> {
  const result = await api.rpc(BuffSetup.Rpc).open({})
  show(await api.session.get({ sessionID: result.session }))
}

/** Follow `opened` until `signal` aborts: refresh on each, show the ones asked for in this window. */
export async function followSetupOpened(
  api: OpenCodeClient,
  input: { signal: AbortSignal; askedHere: (sessionID: string) => boolean; refresh: () => void; show: Show },
): Promise<void> {
  for await (const event of api.rpc(BuffSetup.Rpc).events.subscribe("opened", { signal: input.signal })) {
    input.refresh()
    const from = event.data.from
    if (from && input.askedHere(from))
      await api.session.get({ sessionID: event.data.session }).then(input.show, () => undefined)
  }
}
