import { createMemo, createResource, createSignal } from "solid-js"
import { findIconChoices, type UsedIcon } from "@buff/ui/sidebar"
import { BuffSessionMarks } from "@opencode/schema/buff-session-marks"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { ChatIconSpan } from "../feature-plugins/buff/chat-icon"
import { useSessionMarks } from "../feature-plugins/buff/session-marks"
import { n, t } from "../feature-plugins/buff/locale"
import { currentLocale } from "../feature-plugins/buff/locale-state"
import { errorMessage } from "../util/error"

/** Drawn at once; the rest joins as the selection nears the end. */
const PAGE = 100

const plain = (text: string) => text.toLowerCase().replaceAll("ё", "е")

/** `recent` tells the row among the recent from the same emoji in its group: the list goes by the value. */
type Pick = { icon?: BuffSessionMarks.Icon; recent?: true }

/** The choice of a chat's icon in the console (#1241): an emoji, none at all, or the usual one back. */
export function DialogChatIcon(props: { sessionID: string; title: string; onDone: () => void }) {
  const marks = useSessionMarks()
  const toast = useToast()
  const [query, setQuery] = createSignal("")
  const [shown, setShown] = createSignal(PAGE)
  // Every emoji with its words in both languages: loaded with the dialog, not with the console.
  const [kit] = createResource(() => import("@buff/ui/chat-icon-choices"))
  const groups = createMemo(() => kit()?.chatIconChoices(currentLocale()).emoji ?? [])

  const options = createMemo((): DialogSelectOption<Pick>[] => {
    const words = query().trim()
    const lead: DialogSelectOption<Pick>[] = words
      ? []
      : [
          ...(marks.icon(props.sessionID) ? [{ title: t("Usual icon"), value: {} }] : []),
          { title: t("No icon"), value: { icon: { type: "none" } } },
        ]
    // #1263: the emoji picked lately, before the groups; a coloured icon is not the console's to pick.
    const named = new Map(groups().flatMap((group) => group.items.map((item) => [item.id, item.name ?? ""])))
    const lately = named.size
      ? marks
          .recentIcons()
          .flatMap((icon) =>
            icon.type === "emoji"
              ? [
                  {
                    title: `${icon.emoji}  ${named.get(icon.emoji) ?? ""}`,
                    value: { icon, recent: true as const },
                    category: t("Recent"),
                  },
                ]
              : [],
          )
      : []
    const found = groups().flatMap((group) =>
      findIconChoices(group.items, words).map((item) => ({
        title: `${item.id}  ${item.name ?? ""}`,
        value: { icon: { type: "emoji" as const, emoji: item.id } },
        category: group.title,
      })),
    )
    const own = { type: "emoji" as const, emoji: words }
    // An emoji typed or pasted that the list does not know yet.
    if (
      words &&
      !found.length &&
      !BuffSessionMarks.problem({ type: "icon", sessionID: "", icon: own }, BuffSessionMarks.EMPTY)
    )
      return [{ title: words, value: { icon: own } }]
    if (!words) return [...lead, ...lately, ...found.slice(0, shown())]
    // Enter takes the first one: the emoji called by the asked word goes before those that only show it.
    const first = plain(words).split(/\s+/)[0] ?? ""
    const called = (option: (typeof found)[number]) => plain(option.title.split("  ")[1] ?? "").startsWith(first)
    return [...found.filter(called), ...found.filter((option) => !called(option))]
      .slice(0, shown())
      .map((option) => ({ ...option, category: undefined }))
  })

  return (
    <DialogSelect<Pick>
      title={t("Icon of the chat «{title}»", { title: props.title })}
      placeholder={t("Find an emoji")}
      options={options()}
      skipFilter={true}
      onFilter={(next) => {
        setQuery(next)
        setShown(PAGE)
      }}
      onMove={(option) => {
        if (options().indexOf(option) >= options().length - 20) setShown((count) => count + PAGE)
      }}
      onSelect={(option) =>
        void marks
          .change({
            type: "icon",
            sessionID: props.sessionID,
            ...(option.value.icon ? { icon: option.value.icon } : {}),
          })
          .then(props.onDone, (error: unknown) =>
            toast.show({ message: errorMessage(error), variant: "error", duration: 5000 }),
          )
      }
      onCancel={props.onDone}
    />
  )
}

/** The quick search by icon (#1241): the icons in use, each with how many chats carry it. */
export function DialogChatIconFilter(props: {
  used: readonly UsedIcon[]
  current?: string
  onDone: (key?: string) => void
}) {
  return (
    <DialogSelect<string>
      title={t("Find by icon")}
      current={props.current}
      options={[
        ...(props.current ? [{ title: t("Show all chats"), value: "" }] : []),
        ...props.used.map(({ key, icon, count }) => {
          const name = icon.type === "lucide" ? icon.name : ""
          return {
            title: `${icon.type === "emoji" ? icon.emoji : name} ${count}`,
            titleView: (
              <>
                <ChatIconSpan icon={icon} />
                {name}
              </>
            ),
            value: key,
            footer: n(count, "{n} chat|{n} chats"),
          }
        }),
      ]}
      onSelect={(option) => props.onDone(option.value || undefined)}
      onCancel={() => props.onDone(props.current)}
    />
  )
}
