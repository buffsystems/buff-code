// The strip above the composer after a rewind (#449): what came back, and «Bring it back» — the
// design system's bar, the same in every client (#1159).

import { RevertedBar } from "@buff/ui/react"
import { useServerData } from "../../../react/core"
import type { BuffScope } from "./scope"

export function RevertedStrip(props: { scope: BuffScope; onBringBack(): void }) {
  const revert = useServerData(props.scope.server, (state) =>
    props.scope.sessionID ? state.session.info[props.scope.sessionID]?.revert : undefined,
  )
  if (!revert) return null
  return (
    <div data-component="buff-turn-reverted">
      <RevertedBar files={revert.files?.length ?? 0} onBringBack={props.onBringBack} />
    </div>
  )
}
