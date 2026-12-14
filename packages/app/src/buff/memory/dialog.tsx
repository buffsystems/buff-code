import type { Accessor } from "solid-js"
import { Dialog, DialogBody, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { useBuffText } from "../i18n"
import { BuffMemorySection } from "./section"

/** /memory в чате (#1137, §6.12): тот же раздел, что в настройках, — для проекта этого чата. */
export function MemoryDialog(props: { directory: Accessor<string | undefined> }) {
  const { t } = useBuffText()
  return (
    <Dialog size="large">
      <DialogHeader>
        <DialogTitle>{t("Memory")}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <div class="buff-memory-dialog">
          <BuffMemorySection directory={props.directory} scopes={["project", "user"]} />
        </div>
      </DialogBody>
    </Dialog>
  )
}
