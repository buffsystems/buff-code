// «Help improve the model» in a chat's menu (#1237), beside «Export…»: there while the machine can
// hand chats over, whatever the person answered to the offer.

import { DropdownMenuItem } from "@buff/ui/react"
import type { ReactNode } from "react"
import type { Server } from "../../core/servers"
import { useImprove } from "./use-improve"

export function ImproveMenuItem(props: {
  server: Server
  sessionID: string
  title: string
  children?: (label: string) => ReactNode
}) {
  const improve = useImprove(props.server)
  if (!improve.status?.available) return null
  return (
    <DropdownMenuItem
      data-action="improve-model"
      onSelect={() => improve.one({ id: props.sessionID, title: props.title })}
    >
      {props.children ? props.children(improve.label) : improve.label}
    </DropdownMenuItem>
  )
}
