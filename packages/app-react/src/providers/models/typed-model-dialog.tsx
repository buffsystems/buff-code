// A model typed by hand (#1143): for a provider that gives no list, the person names the model's ID
// exactly as the provider does; the answer is the ID or nothing.

import { Button, Dialog, DialogBody, DialogFooter, Field, Input } from "@buff/ui/react"
import { useState } from "react"
import type { DialogStack } from "../../dialog/dialogs"
import { useI18n } from "../../i18n/provider"

export function askModelID(dialog: DialogStack, provider: string) {
  return new Promise<string | undefined>((resolve) => {
    dialog.show((close) => (
      <TypedModelDialog
        provider={provider}
        onDone={(value) => {
          close()
          resolve(value)
        }}
      />
    ))
  })
}

function TypedModelDialog(props: { provider: string; onDone(value: string | undefined): void }) {
  const t = useI18n().buff.t
  const [text, setText] = useState("")
  const value = text.trim()
  const valid = value.length > 0 && !/\s/.test(value)
  const submit = () => {
    if (valid) props.onDone(value)
  }
  return (
    <Dialog
      open
      size="sm"
      title={t("Add a model to {provider}", { provider: props.provider })}
      description={t("This provider gives no list: name the model exactly as the provider does.")}
      onOpenChange={(open) => !open && props.onDone(undefined)}
    >
      <DialogBody>
        <Field
          label={t("Model ID")}
          error={text && !valid ? t("A model ID is one word, as the provider names it.") : undefined}
        >
          <Input
            autoFocus
            value={text}
            spellCheck={false}
            autoComplete="off"
            data-slot="typed-model-id"
            onChange={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") submit()
            }}
          />
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={() => props.onDone(undefined)}>
          {t("Cancel")}
        </Button>
        <Button variant="primary" disabled={!valid} onClick={submit}>
          {t("Add")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
