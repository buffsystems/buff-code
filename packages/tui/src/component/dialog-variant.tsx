import { createMemo } from "solid-js"
import { BuffVariant } from "@opencode/schema/buff-variant"
import { useLocal } from "../context/local"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { t } from "../feature-plugins/buff/locale"

export function DialogVariant() {
  const local = useLocal()
  const dialog = useDialog()

  const options = createMemo(() => [
    {
      value: "default",
      title: BuffVariant.label("default", t),
      description: BuffVariant.hint("default", t),
      onSelect: () => {
        dialog.clear()
        local.model.variant.set(undefined)
      },
    },
    ...local.model.variant
      .list()
      .filter((variant) => variant !== "default")
      .map((variant) => ({
        value: variant,
        title: BuffVariant.label(variant, t),
        description: BuffVariant.hint(variant, t),
        onSelect: () => {
          dialog.clear()
          local.model.variant.set(variant)
        },
      })),
  ])

  return (
    <DialogSelect<string>
      options={options()}
      title={t(BuffVariant.TITLE)}
      current={local.model.variant.current() ?? "default"}
      flat={true}
    />
  )
}
