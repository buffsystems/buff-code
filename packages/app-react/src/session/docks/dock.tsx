// The frame of a request dock above the composer (#584): session-ui's DockPrompt — a header,
// the body and a tray of actions — with the data attributes the e2e specs locate.

import type { KeyboardEvent, ReactNode, Ref } from "react"
import { Skeleton, Spinner } from "@buff/ui/react"
import { useI18n } from "../../i18n/provider"
import "./docks.css"

export function DockPrompt(props: {
  kind: "question" | "permission"
  header: ReactNode
  /** The tray of actions; none while there is nothing to press. */
  footer?: ReactNode
  children: ReactNode
  ref?: Ref<HTMLDivElement>
  onKeyDown?(event: KeyboardEvent<HTMLDivElement>): void
}) {
  const slot = (name: string) => `${props.kind}-${name}`
  return (
    <div ref={props.ref} data-component="dock-prompt" data-kind={props.kind} className="dock-prompt" onKeyDown={props.onKeyDown}>
      <div data-slot={slot("body")} className="dock-prompt__body">
        <div data-slot={slot("header")} className="dock-prompt__header">
          {props.header}
        </div>
        <div data-slot={slot("content")} className="dock-prompt__content">
          {props.children}
        </div>
      </div>
      {props.footer && (
        <div data-slot={slot("footer")} className="dock-prompt__footer">
          {props.footer}
        </div>
      )}
    </div>
  )
}

/** The person's answer is on its way (#1236): stands in the question's place until the server takes it. */
export function AnswerSending() {
  const label = useI18n().buff.t("Sending the answer…")
  return (
    <div data-slot="answer-sending" className="answer-sending">
      <Skeleton style={{ width: "90%", height: "1rem" }} />
      <Skeleton style={{ width: "60%", height: "1rem" }} />
      <p className="answer-sending__label">
        <Spinner size={16} label={label} />
        <span aria-hidden>{label}</span>
      </p>
    </div>
  )
}
