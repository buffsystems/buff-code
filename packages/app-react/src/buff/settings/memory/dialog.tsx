// /memory in a chat (#1137, spec §6.12): the same section as in settings, for the chat's project.

import { Dialog, DialogBody } from "@buff/ui/react"
import type { Server } from "../../../core/servers"
import { useI18n } from "../../../i18n/provider"
import { BuffMemorySection } from "./section"

export function MemoryDialog(props: { server: Server; directory?: string; onClose: () => void }) {
  const i18n = useI18n()
  return (
    <Dialog
      open
      size="lg"
      title={i18n.buff.t("Memory")}
      closeLabel={i18n.t("common.close")}
      onOpenChange={(open) => !open && props.onClose()}
    >
      <DialogBody>
        <BuffMemorySection server={props.server} directory={props.directory} scopes={["project", "user"]} />
      </DialogBody>
    </Dialog>
  )
}
