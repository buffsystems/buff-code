import { createMemo } from "solid-js"
import { useLocal } from "../context/local"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { t } from "../feature-plugins/buff/locale"
import { useLongChatSwitch } from "../feature-plugins/buff/long-chat"

export function DialogAgent() {
  const local = useLocal()
  const dialog = useDialog()
  const guarded = useLongChatSwitch()

  const options = createMemo(() =>
    local.agent.list().map((item) => {
      return {
        value: item.id,
        title: item.id,
        // Buff (#470): описания встроенных агентов — через каталог.
        description: item.description ? t(item.description) : undefined,
      }
    }),
  )

  return (
    <DialogSelect
      title={t("Select agent")}
      current={local.agent.current()?.id}
      options={options()}
      onSelect={(option) => {
        dialog.clear()
        // #1145: in a long chat the person is warned first — the switch reads the whole chat again.
        if (option.value !== local.agent.current()?.id) void guarded(() => local.agent.set(option.value))
      }}
    />
  )
}
