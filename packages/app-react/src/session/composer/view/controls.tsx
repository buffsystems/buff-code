// The composer's own controls (#584), ported from the Solid editor (editor.tsx): the add menu, the
// "Steer / Queue" hint and leaving shell mode. The choices and the send button are the one
// composer's (#1074).

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Kbd,
  Tooltip,
} from "@buff/ui/react"
import { Plus } from "lucide-react"
import { useI18n } from "../../../i18n/provider"

function Hint(props: { title: string; keys?: string[] }) {
  return (
    <span className="inline-flex items-center gap-2">
      {props.title}
      {props.keys && props.keys.length > 0 && <Kbd>{props.keys.join(" ")}</Kbd>}
    </span>
  )
}

export function AddMenu(props: {
  disabled?: boolean
  keys: string[]
  attachShortcut: string
  onAttach(): void
  onCommands(): void
  onContext(): void
  onShell(): void
  /** Buff (#972): «Подключения в этом чате» — absent where there is no chat yet. */
  onConnections?(): void
}) {
  const i18n = useI18n()
  const title = i18n.t("ui.promptInput.add")
  const item = (label: string, shortcut: string, onSelect: () => void) => (
    <DropdownMenuItem onSelect={onSelect} shortcut={shortcut}>
      {label}
    </DropdownMenuItem>
  )
  return (
    <DropdownMenu modal={false}>
      <Tooltip content={<Hint title={title} keys={props.keys} />}>
        <DropdownMenuTrigger asChild>
          <IconButton
            data-action="composer-attach"
            type="button"
            icon={Plus}
            size="sm"
            disabled={props.disabled}
            aria-label={title}
          />
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent side="top" align="start" sideOffset={6} style={{ minWidth: 180 }}>
        {item(i18n.t("ui.promptInput.attachments"), props.attachShortcut, props.onAttach)}
        <DropdownMenuSeparator />
        {item(i18n.t("ui.promptInput.commands"), "/", props.onCommands)}
        {item(i18n.t("ui.promptInput.context"), "@", props.onContext)}
        {item(i18n.t("ui.promptInput.shell"), "!", props.onShell)}
        {props.onConnections && (
          <>
            <DropdownMenuSeparator />
            {item(i18n.buff.t("Connections in this chat"), "", props.onConnections)}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** "Steer ⌘⏎" / "Queue ⌘⏎": sends with the delivery opposite to plain Enter's. */
export function AlternateDelivery(props: { delivery: "steer" | "queue"; keys: string[]; onSubmit(): void }) {
  const i18n = useI18n()
  const button = (
    <Button
      data-action="composer-alternate-delivery"
      type="button"
      variant="ghost"
      size="sm"
      className="composer__hint"
      onClick={props.onSubmit}
    >
      {props.delivery === "steer" ? i18n.t("ui.promptInput.steer") : i18n.t("ui.promptInput.queue")}
      <span className="hidden sm:block">
        <Kbd>{props.keys.join(" ")}</Kbd>
      </span>
    </Button>
  )
  if (props.delivery !== "steer") return button
  return <Tooltip content={i18n.t("ui.promptInput.steerHint")}>{button}</Tooltip>
}

export function ExitShell(props: { keys: string[]; onExit(): void }) {
  const i18n = useI18n()
  return (
    <Button data-action="composer-exit-shell" type="button" variant="ghost" size="sm" className="composer__hint" onClick={props.onExit}>
      {i18n.t("ui.promptInput.exitShell")}
      <span className="hidden sm:block">
        <Kbd>{props.keys.join(" ")}</Kbd>
      </span>
    </Button>
  )
}
