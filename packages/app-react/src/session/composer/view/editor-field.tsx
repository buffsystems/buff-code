// The window's own editor inside the one composer's box (#584, #1074): the contenteditable prompt
// the controller drives — mentions, shell mode, the suggestions it names — over a scroller whose
// thumb shows while hovered. React renders the frame; typing never re-renders it.

import { useState, type RefObject, type ReactNode } from "react"
import { useStore } from "../../../react/use-store"
import { useI18n } from "../../../i18n/provider"
import { ScrollThumb } from "../../../react/scroll-thumb"
import type { ComposerController } from "../editor/controller"
import { suggestionId } from "./suggestions"

export function EditorField(props: {
  controller: ComposerController
  editor: RefObject<HTMLDivElement | null>
  viewport: RefObject<HTMLDivElement | null>
  listId: string
  placeholder: string
  empty: boolean
}) {
  const i18n = useI18n()
  const interaction = props.controller.interaction
  const shell = useStore(interaction, (state) => state.mode) === "shell"
  // #972 (R2-26): the box is a combobox over the suggestions — a screen reader hears the list
  // open and which suggestion is active, while focus stays in the box.
  const popover = useStore(interaction, (state) => state.popover)
  const suggesting = popover.type === "command-inline" || popover.type === "context"
  const bidi = { unicodeBidi: shell ? undefined : ("plaintext" as const) }
  return (
    <ComposerScroll viewport={props.viewport}>
      <div
        ref={props.editor}
        data-component="composer-editor"
        role="textbox"
        aria-multiline="true"
        aria-haspopup="listbox"
        aria-autocomplete="list"
        aria-expanded={suggesting}
        aria-controls={suggesting ? props.listId : undefined}
        aria-activedescendant={
          suggesting && popover.activeID ? suggestionId(props.listId, popover.activeID) : undefined
        }
        aria-label={i18n.t("ui.promptInput.label")}
        dir={shell ? "ltr" : "auto"}
        contentEditable
        suppressContentEditableWarning
        autoCapitalize={shell ? "off" : "sentences"}
        autoCorrect={shell ? "off" : "on"}
        spellCheck={!shell}
        className="composer__editor"
        style={bidi}
      />
      {props.empty && (
        <div dir={shell ? "ltr" : "auto"} className="composer__placeholder" style={bidi}>
          {props.placeholder}
        </div>
      )}
    </ComposerScroll>
  )
}

// The field's scroller: the native bar hidden, an overlay thumb while hovered. Its own component,
// so hovering never re-renders the composer.
function ComposerScroll(props: { viewport: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const [hovered, setHovered] = useState(false)
  return (
    <div
      data-component="composer-scroll"
      className="composer__scroll"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div ref={props.viewport} data-scrollable className="scroll-view__viewport composer__viewport" tabIndex={-1}>
        {props.children}
      </div>
      <ScrollThumb viewport={props.viewport} hovered={hovered} padding={8} />
    </div>
  )
}
