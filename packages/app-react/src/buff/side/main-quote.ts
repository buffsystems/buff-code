// A quote into the main session's prompt (#459, #464, #1146): the mark «[Цитата N: M строк]» at the
// caret of the routed session's composer draft, with its chip above the box — what «Add to message»
// on a selected answer and «To the main conversation» in a side conversation put there.

import { chipPart } from "@opencode/app/react-reuse/attachment-prompt"
import { useCallback, useMemo } from "react"
import { useI18n } from "../../i18n/provider"
import { useCore, useServerData } from "../../react/core"
import { useSession } from "../../session/context"
import { draftRegistry } from "../../session/composer/draft/registry"

export function useMainQuote(): ((text: string) => void) | undefined {
  const core = useCore()
  const i18n = useI18n()
  const { server, sessionID } = useSession()
  const directory = useServerData(server, (state) => state.session.info[sessionID]?.location.directory)
  const host = useMemo(() => ({ storage: core.platform.storage, draftStore: core.platform.draftStore }), [core.platform])
  const quote = useCallback(
    (text: string) => {
      if (directory === undefined) return
      const draft = draftRegistry(host).get({ type: "session", scope: core.scope(server.key), directory, sessionID })
      draft.attach(chipPart("quote", text, crypto.randomUUID()), i18n.locale === "ru" ? "ru" : "en")
    },
    [core, host, server.key, directory, sessionID, i18n.locale],
  )
  return directory === undefined ? undefined : quote
}
