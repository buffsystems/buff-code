import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { useQueryClient } from "@tanstack/react-query"
import type { Server } from "../../core/servers"
import { useI18n } from "../../i18n/provider"
import { showToast } from "../notifications/toast"

/** Changes a chat's marks; the answer is the marks as they became, shown at once. */
export function useMarkChange(server: Server) {
  const i18n = useI18n()
  const client = useQueryClient()
  return (change: BuffSessionMarks.Change) =>
    server
      .api()
      .rpc(BuffSessionMarks.Rpc)
      .change(change)
      .then(
        (next) => client.setQueryData(["session-marks", server.key], next),
        (error: unknown) =>
          showToast({
            title: i18n.buff.t("Chats"),
            description: i18n.buff.t(error instanceof Error ? error.message : "Could not save."),
          }),
      )
}
