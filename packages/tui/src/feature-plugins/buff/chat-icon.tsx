import { Show } from "solid-js"
import { RGBA } from "@opentui/core"
import type { BuffSessionMarks as Marks } from "@opencode/schema/buff-session-marks"
import { stringWidth } from "../../util/string-width"
import { useTheme } from "../../context/theme"

/**
 * Свой значок чата в консоли (#1241): эмодзи — как есть, цветной значок Lucide — точкой его цвета
 * (рисунка в терминале нет). Без значка — ничего.
 */
export const iconText = (icon: Marks.Icon | undefined): string =>
  icon?.type === "emoji" ? `${icon.emoji} ` : icon?.type === "lucide" ? "● " : ""

/** Сколько клеток занимает значок перед названием. */
export const iconWidth = (icon: Marks.Icon | undefined): number => stringWidth(iconText(icon))

type Theme = ReturnType<typeof useTheme>

// В палитре темы розового нет.
const PINK = RGBA.fromHex("#ec4899")

const color = (theme: Theme, icon: Marks.Icon): RGBA | undefined => {
  if (icon.type !== "lucide") return undefined
  if (icon.color === "gray") return theme.text.muted
  if (icon.color === "pink") return PINK
  return theme.hue[icon.color][300]
}

/** Значок внутри строки `<text>`. */
export function ChatIconSpan(props: { icon?: Marks.Icon }) {
  const theme = useTheme()
  return (
    <Show when={props.icon}>
      {(icon) => (
        <Show when={color(theme, icon())} fallback={iconText(icon())}>
          {(fg) => <span style={{ fg: fg() }}>{iconText(icon())}</span>}
        </Show>
      )}
    </Show>
  )
}
