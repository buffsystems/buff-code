// Перенос настроек Claude Code и Codex (#1138): предложение при первом запуске на машине и при первом
// открытии проекта, строка фонового переноса чатов и итог. Только вид — данные приходят готовыми.
import { TextAttributes, type RGBA } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, For, onMount, Show } from "solid-js"
import { useTheme } from "../context/theme"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { Spinner } from "./spinner"
import { t } from "../feature-plugins/buff/locale"

export type HarnessSource = "claude" | "codex"
export type HarnessScope = "machine" | "project"
export type HarnessGroupKind =
  | "mcp"
  | "commands"
  | "claudeFiles"
  | "claudeInstructions"
  | "instructions"
  | "memory"
  | "claudeMemory"
  | "projects"
  | "chats"
  | "personalMcp"
  | "works"

export type HarnessItem = {
  name: string
  source: HarnessSource
  detail?: string
  state?: "exists" | "unreadable" | "excluded"
  reason?: string
  /** What will not come over whole: a transport, a field Buff Code has no place for. */
  notes?: readonly string[]
  /** How many it stands for when its parts are not listed (a project's chats). */
  count?: number
  /** Its parts, each picked on its own: a project's chats. */
  children?: readonly HarnessItem[]
}
export type HarnessGroup = { kind: HarnessGroupKind; items: readonly HarnessItem[] }
export type HarnessOffer = { scope: HarnessScope; project?: string; groups: readonly HarnessGroup[] }
export type HarnessResultGroup = {
  kind: HarnessGroupKind
  moved: number
  already: number
  skipped: readonly { name: string; reason: string }[]
  /** Brought over, but not whole: what was left behind. */
  notes?: readonly { name: string; reason: string }[]
}

const SOURCE: Record<HarnessSource, string> = { claude: "Claude Code", codex: "Codex" }

const title = (kind: HarnessGroupKind, scope: HarnessScope) =>
  ({
    mcp: t("MCP servers"),
    commands: t("Commands and agents"),
    claudeFiles: t("Other files from .claude"),
    claudeInstructions: t("Claude Code instructions"),
    instructions: t("Codex instructions"),
    memory: scope === "project" ? t("Project memory") : t("Codex memory"),
    claudeMemory: t("Claude Code memory"),
    projects: t("Projects"),
    chats: t("Chats"),
    personalMcp: t("Your MCP servers for this project"),
    works: t("Already works"),
  })[kind]

/** Where a group goes: a line or two under its name. */
const target = (kind: HarnessGroupKind, scope: HarnessScope): string | string[] => {
  if (scope === "project" && (kind === "mcp" || kind === "commands")) return t("Into the repository, .buffcode/")
  if (scope === "project" && kind === "memory")
    return t("Claude Code auto memory and agent memory — into the project’s Buff Code memory")
  return {
    mcp: t("Into Buff Code’s settings on this machine"),
    commands: t("Into Buff Code’s commands and agents on this machine"),
    claudeFiles: [t("Into the repository, .buffcode/, same layout;"), t("links to .claude/ lead to the copies")],
    claudeInstructions: [
      t("AGENTS.md hides them from Buff Code —"),
      t("an import in its own .buff/AGENTS.md brings them in;"),
      t("AGENTS.md and CLAUDE.md stay as they are"),
    ],
    instructions: t("Into Buff Code’s general instructions"),
    memory: t("Into Buff Code’s memory"),
    claudeMemory: t("Into the projects’ Buff Code memory, agent memory into Buff Code’s agent memory"),
    projects: t("Into Buff Code’s projects — only folders that exist on disk"),
    chats: [
      t("In full, tool steps included, in their projects and with their original dates."),
      t("They come over in the background and can be continued in Buff Code."),
    ],
    personalMcp: t("Into your own project settings, outside the repository: they may hold tokens"),
    works: t("Buff Code reads these in place — nothing to bring over"),
  }[kind]
}

const itemLine = (item: HarnessItem) =>
  [
    item.name,
    item.detail ? `  ${item.detail}` : "",
    ` · ${SOURCE[item.source]}`,
    item.state === "exists" ? ` · ${t("already here — will be skipped")}` : "",
  ].join("")

/** Why an item is not brought over: a line of its own under it, never cut off. */
const whyNot = (item: HarnessItem) =>
  item.state === "unreadable"
    ? t("not read: {reason}", { reason: item.reason ?? "" })
    : item.state === "excluded"
      ? t("not brought over: {reason}", { reason: item.reason ?? "" })
      : undefined

/** The lines under an item: why it is not brought over, then what will not come over whole. */
const below = (item: HarnessItem) => [whyNot(item), ...(item.notes ?? [])].filter((line) => line !== undefined)

type Leaf = { key: string; weight: number; selectable: boolean }
type Tick = "all" | "some" | "none"

const itemKey = (parent: string, item: HarnessItem) => `${parent}/${item.source}:${item.name}`

/** Every leaf under a node — what is picked one by one — and whether it can be picked. */
const leavesOf = (parent: string, items: readonly HarnessItem[], locked: boolean): Leaf[] =>
  items.flatMap((item) =>
    item.children
      ? leavesOf(itemKey(parent, item), item.children, locked || !!item.state)
      : [{ key: itemKey(parent, item), weight: item.count ?? 1, selectable: !locked && !item.state }],
  )

const tickOf = (leaves: Leaf[], picked: ReadonlySet<string>): Tick => {
  const open = leaves.filter((leaf) => leaf.selectable)
  const on = open.filter((leaf) => picked.has(leaf.key)).length
  if (on === 0) return "none"
  return on === open.length ? "all" : "some"
}

/** «6», or «4 of 6» while only some are picked. */
const amountOf = (leaves: Leaf[], picked: ReadonlySet<string>) => {
  const sum = (list: Leaf[]) => list.reduce((n, leaf) => n + leaf.weight, 0)
  const total = sum(leaves)
  if (tickOf(leaves, picked) !== "some") return String(total)
  return t("{picked} of {total}", { picked: sum(leaves.filter((leaf) => picked.has(leaf.key))), total })
}

const MARK: Record<Tick, string> = { all: "[x]", some: "[-]", none: "[ ]" }

/** A row of the list: a group, an item with parts (a project's chats) or one item. */
type Node = { key: string; depth: number; leaves: Leaf[]; group?: HarnessGroup; item?: HarnessItem; works: boolean }

/**
 * The offer: groups and, unfolded (enter), their items — each with its own tick (space): [x] all,
 * [-] some, [ ] none; an item already here or unreadable has no box. «Перенести» / «Не переносить»
 * answer it; Esc is «Не переносить» too — every answer is final, there is no «later».
 */
export function DialogHarnessOfferView(props: {
  offer: HarnessOffer
  /** Groups (by kind) and items with parts (by key) shown unfolded. */
  expanded?: string[]
  /** Picked when it opens (keys of leaves); everything that can be, by default. */
  picked?: string[]
  onMove: (keys: string[]) => void
  onDecline: () => void
}) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const dimensions = useTerminalDimensions()
  // The whole terminal is its room: on 24 rows a dialog that starts a quarter down has no place for its answers.
  onMount(() => {
    dialog.setSize("large")
    dialog.setCentered(true)
  })
  // Few rows: one line of explanation, so that what comes over and both answers stay in sight.
  const short = () => dimensions().height < 32
  // A line under a group is shown whole or not at all: cut with «…» it reads as a glitch.
  const fits = (lines: string[]) => lines.every((line) => line.length <= Math.min(76, dimensions().width - 12))
  const scope = props.offer.scope
  const groupLeaves = (group: HarnessGroup) => leavesOf(group.kind, group.items, group.kind === "works")
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(
    new Set(
      props.picked ??
        props.offer.groups
          .flatMap(groupLeaves)
          .filter((leaf) => leaf.selectable)
          .map((leaf) => leaf.key),
    ),
  )
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set(props.expanded ?? []))
  const [focused, setFocused] = createSignal<string>()
  const width = Math.max(...props.offer.groups.map((group) => title(group.kind, scope).length))

  const itemNodes = (parent: string, items: readonly HarnessItem[], depth: number, works: boolean): Node[] =>
    items.flatMap((item) => {
      const key = itemKey(parent, item)
      const node = { key, depth, leaves: leavesOf(parent, [item], works), item, works }
      if (!item.children || !open().has(key)) return [node]
      return [node, ...itemNodes(key, item.children, depth + 1, works)]
    })
  const nodes = (): Node[] =>
    props.offer.groups.flatMap((group) => {
      const works = group.kind === "works"
      const node = { key: group.kind, depth: 0, leaves: groupLeaves(group), group, works }
      if (!open().has(group.kind)) return [node]
      return [node, ...itemNodes(group.kind, group.items, 1, works)]
    })

  const details = (kind: HarnessGroupKind) => [target(kind, scope)].flat().map((line) => `    ${line}`)

  const gutter = (node: Node) => (color: RGBA) => {
    if (node.group && node.works) return <text fg={theme.text.feedback.success.base}>{" ✓ "}</text>
    if (node.works) return <text>{"   "}</text>
    if (!node.leaves.some((leaf) => leaf.selectable)) return <text fg={theme.text.muted}>{" · "}</text>
    return <text fg={color}>{MARK[tickOf(node.leaves, picked())]}</text>
  }

  const options = (): DialogSelectOption<string>[] => [
    ...nodes().flatMap((node): DialogSelectOption<string>[] => {
      if (node.group)
        return [
          {
            value: node.key,
            title: title(node.group.kind, scope).padEnd(width),
            footer: node.works ? String(node.leaves.length) : amountOf(node.leaves, picked()),
            footerColor: theme.text.muted,
            gutter: gutter(node),
            ...(fits(details(node.group.kind)) ? { details: details(node.group.kind) } : {}),
          },
        ]
      if (!node.item) return []
      return [
        {
          value: node.key,
          title: `${"  ".repeat(node.depth)}${itemLine(node.item)}`,
          titleWidth: 72,
          fg: node.item.state ? theme.text.muted : undefined,
          footer: node.item.children
            ? amountOf(node.leaves, picked())
            : node.item.count === undefined
              ? undefined
              : String(node.item.count),
          footerColor: theme.text.muted,
          gutter: gutter(node),
          ...(below(node.item).length
            ? { details: below(node.item).map((line) => `${"  ".repeat(node.depth)}  ${line}`) }
            : {}),
        },
      ]
    }),
    {
      value: "move",
      title: t("Bring over"),
      category: "answer",
      categoryView: <box />,
      fg: picked().size ? undefined : theme.text.muted,
    },
    { value: "decline", title: t("Don’t bring over"), category: "answer", categoryView: <box /> },
  ]

  const flipOpen = (key: string) =>
    setOpen((was) => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })

  return (
    <DialogSelect<string>
      title={scope === "machine" ? t("Bring over your Claude Code and Codex setup?") : ""}
      titleView={
        <box flexDirection="column" flexGrow={1} flexBasis={0} paddingRight={1}>
          <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="word">
            {scope === "machine"
              ? t("Bring over your Claude Code and Codex setup?")
              : t("Bring over the setup of “{project}”?", { project: props.offer.project ?? "" })}
          </text>
          <text fg={theme.text.muted} wrapMode="word">
            {short()
              ? t("Buff Code copies what you tick; the Claude Code and Codex files stay as they are.")
              : scope === "machine"
                ? t(
                    "This machine has Claude Code and Codex settings and chats. Buff Code copies what you tick into its own files — the Claude Code and Codex files stay as they are.",
                  )
                : t(
                    "This project has Claude Code and Codex settings. Buff Code copies what you tick — their files stay as they are.",
                  )}
          </text>
          <Show when={!short()}>
            <text fg={theme.text.muted} wrapMode="word">
              {t("Your answer is remembered: the window, the console and the phone won’t ask again.")}
            </text>
          </Show>
          {/* A line of its own: wrapped, the command would be split after its slash. */}
          <text fg={theme.text.muted}>{t("To do it later, type /import")}</text>
        </box>
      }
      maxHeight={dimensions().height - 2}
      options={options()}
      renderFilter={false}
      preserveSelection
      onCancel={props.onDecline}
      onMove={(option) => setFocused(option.value)}
      onSelect={(option) => {
        if (option.value === "move") return picked().size ? props.onMove([...picked()]) : undefined
        if (option.value === "decline") return props.onDecline()
        const node = nodes().find((item) => item.key === option.value)
        if (node?.group || node?.item?.children) flipOpen(option.value)
      }}
      bindings={[
        {
          bind: "space",
          title: t("Tick or clear the row"),
          group: t("Dialog"),
          run: () => {
            const node = nodes().find((item) => item.key === focused())
            if (!node || node.works) return
            const on = tickOf(node.leaves, picked()) !== "all"
            setPicked((was) => {
              const next = new Set(was)
              node.leaves
                .filter((leaf) => leaf.selectable)
                .forEach((leaf) => {
                  if (on) next.add(leaf.key)
                  if (!on) next.delete(leaf.key)
                })
              return next
            })
          },
        },
      ]}
      footerHints={[
        { title: "space", label: t("tick") },
        { title: "enter", label: t("show / hide") },
      ]}
    />
  )
}

/** Chats coming over in the background: one line, work goes on. */
export function HarnessProgressLine(props: { done: number; total: number }) {
  const theme = useTheme()
  return (
    <box flexDirection="row" gap={1}>
      <Spinner>{t("Bringing over Claude Code and Codex chats")}</Spinner>
      <text fg={theme.text.muted}>· {t("{done} of {total}", { done: props.done, total: props.total })}</text>
    </box>
  )
}

/** What came of the move, group by group: skipped and why, what came over not whole. */
export function DialogHarnessResultView(props: { scope: HarnessScope; groups: readonly HarnessResultGroup[] }) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  return (
    <box paddingLeft={4} paddingRight={4} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
          {t("Done bringing it over")}
        </text>
        <text fg={theme.text.muted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <For each={props.groups}>
        {(group) => (
          <box flexDirection="column">
            <text fg={theme.text.base}>{title(group.kind, props.scope)}</text>
            <text fg={theme.text.muted}>
              {[
                t("brought over: {n}", { n: group.moved }),
                t("already here: {n}", { n: group.already }),
                t("skipped: {n}", { n: group.skipped.length }),
              ].join(" · ")}
            </text>
            <Show when={group.skipped.length}>
              <For each={group.skipped}>
                {(skip) => (
                  <text fg={theme.text.feedback.error.base} wrapMode="word">
                    {`  ${skip.name} — ${skip.reason}`}
                  </text>
                )}
              </For>
            </Show>
            <For each={group.notes ?? []}>
              {(note) => (
                <text fg={theme.text.muted} wrapMode="word">
                  {`  ${note.name} — ${note.reason}`}
                </text>
              )}
            </For>
          </box>
        )}
      </For>
    </box>
  )
}
