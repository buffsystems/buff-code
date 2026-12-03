// Grouped calls (#584): the "Used N …" stack of quiet calls, thoughts and notices, and the
// stack of one turn's file changes — the Solid CurrentContextToolGroup and CurrentFileToolGroup.

import { chatWords, partSteps, plural, span } from "@buff/ui/chat-logic"
import { ActivitySummary, ChatHostProvider, StepRow, Thought } from "@buff/ui/react"
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import {
  currentToolError,
  currentToolHasLoadedFiles,
  currentToolInput,
  currentToolMetadata,
  currentToolOutput,
} from "@opencode/session-ui/current-tool-state"
import { noticeGroupTitle } from "@opencode/session-ui/timeline/buff-notice"
import { createTwoFilesPatch, diffLines } from "diff"
import { ListChecks } from "lucide-react"
import { useMemo, useRef } from "react"
import { useI18n } from "../../../i18n/provider"
import { toolRec } from "../../simple/chat"
import { Shimmer } from "../parts/basic-tool"
import { ToolDisplay } from "./display"
import { PatchTool } from "./file-tools"
import { isFileChangeTool, readImagePath, samePatchFile, skillToolName, toolTitle } from "./info"
import type { ContextGroupPart, ContextToolGroupProps, FileToolGroupProps } from "./types"

type Item = SessionMessageAssistantTool[] | Exclude<ContextGroupPart, SessionMessageAssistantTool>

const pending = (tool: SessionMessageAssistantTool) =>
  tool.state.status === "streaming" || tool.state.status === "running"

function namedSkill(tool: SessionMessageAssistantTool | undefined) {
  return (
    !!tool &&
    tool.name === "skill" &&
    tool.state.status !== "error" &&
    !!skillToolName(currentToolInput(tool), currentToolMetadata(tool))
  )
}

// Adjacent file changes and adjacent skills fold into one item.
function groupItems(parts: ContextGroupPart[]) {
  return parts.reduce<Item[]>((groups, part) => {
    if (part.type !== "tool") return [...groups, part]
    const previous = groups.at(-1)
    const first = Array.isArray(previous) ? previous[0] : undefined
    if (Array.isArray(previous) && first && isFileChangeTool(part) && isFileChangeTool(first))
      return [...groups.slice(0, -1), [...previous, part]]
    if (Array.isArray(previous) && namedSkill(part) && namedSkill(first))
      return [...groups.slice(0, -1), [...previous, part]]
    return [...groups, [part]]
  }, [])
}

function useLabel(parts: ContextGroupPart[]) {
  const i18n = useI18n()
  const names = [
    ...new Set(
      parts.flatMap((part) => {
        if (part.type === "shell") return [i18n.t("ui.tool.shell")]
        if (part.type !== "tool") return []
        if (part.name === "skill") return [i18n.t("ui.tool.skill")]
        if (part.name === "subagent") return [i18n.t("ui.tool.agent.default")]
        return [toolTitle(part.name, i18n, part.name === "websearch" ? currentToolMetadata(part) : undefined)]
      }),
    ),
  ].join(", ")
  const thoughts = parts.filter((part) => part.type === "reasoning").length
  if (!names && !thoughts) {
    const text =
      noticeGroupTitle(parts.map((part) => (part.type === "notice" ? part.title : undefined))) ??
      i18n.t("ui.messagePart.context.updates")
    return { text, title: "", before: text, count: "", between: "", after: "" }
  }
  const title = names || i18n.plural("ui.messagePart.context.thought", thoughts)
  const count = parts.filter((part) => part.type === "tool" || part.type === "shell").length || thoughts
  const text = i18n.plural("ui.messagePart.tools.used", count, { tools: title })
  const index = text.indexOf(title)
  const before = text.slice(0, index).trim()
  const countText = String(count)
  const countIndex = before.indexOf(countText)
  const after = text.slice(index + title.length).trim()
  if (countIndex === -1) return { text, title, before, count: "", between: "", after }
  return {
    text,
    title,
    before: before.slice(0, countIndex).trim(),
    count: countText,
    between: before.slice(countIndex + countText.length).trim(),
    after,
  }
}

export function ContextToolGroup(props: ContextToolGroupProps) {
  const i18n = useI18n()
  const tools = props.parts.filter((part): part is SessionMessageAssistantTool => part.type === "tool")
  const busy = props.busy || tools.some(pending)
  const label = useLabel(props.parts)
  const items = props.open ? groupItems(props.parts) : []
  const patchKeys = new Map<SessionMessageAssistantTool, string>(
    items.flatMap((item) => {
      if (!Array.isArray(item) || !item[0] || !isFileChangeTool(item[0])) return []
      const key = props.patchGroupKey?.(item) ?? item[0].id
      return item.map((tool) => [tool, key] as const)
    }),
  )
  const change = (open: boolean) => {
    props.onOpenChange(open)
    props.onSizeChange?.()
  }
  // The shared chat logic words the line: one wording in the window, on the web and the phone.
  const locale = i18n.locale === "ru" ? ("ru" as const) : ("en" as const)
  const host = useMemo(() => ({ t: chatWords(locale), locale }), [locale])
  const took = busy ? undefined : groupTook(props.parts)
  const line = busy
    ? i18n.t("session.timeline.working")
    : took !== undefined && label.title
      ? host.t("act.worked", { time: span(took, host.t) })
      : label.title
        ? host.t("act.list")
        : label.text
  const counted =
    props.work && label.count && label.title
      ? [
          plural("act.rounds", props.work.steps, host.t, locale),
          plural("act.actions", props.work.calls, host.t, locale),
        ]
      : undefined
  return (
    <div data-component="collapsed-tool-group" data-timeline-part-ids={props.parts.map((part) => part.id).join(",")}>
      {/* #1064: a group of work is the design system's own line — the mark of work or the
          check-list, its time, the model's rounds and its actions as pills, the kinds of the
          actions — the same line the web and the phone draw. */}
      <ChatHostProvider host={host}>
        <ActivitySummary
          state={busy ? "running" : "done"}
          icon={ListChecks}
          label={line}
          {...(counted ? { badges: counted } : {})}
          {...(label.title ? { kinds: groupKinds(props.parts, host.t as (key: string) => string, label.title) } : {})}
          open={props.open}
          onOpenChange={change}
        >
        <div data-component="context-tool-group-list" className="tool-group-list ui-steps">
          {items.map((item, index) => {
            if (!Array.isArray(item)) {
              if (item.type === "reasoning")
                return (
                  <div key={item.id} data-slot="context-tool-group-item">
                    <Thought
                      thought={{
                        kind: "thought",
                        id: item.id,
                        message: "",
                        text: item.text,
                        ...(item.time?.completed !== undefined
                          ? { ms: Math.max(0, item.time.completed - item.time.created) }
                          : {}),
                        ...(item.streaming ? { streaming: true } : {}),
                      }}
                      density={props.reasoningDefaultOpen ? "thinking" : "normal"}
                    />
                  </div>
                )
              return (
                <div key={item.id} data-slot="context-tool-group-item">
                  {item.render()}
                </div>
              )
            }
            const tool = item[0]!
            const key = `${tool.id}:${index}`
            // Calls the shared chat logic words are drawn by its row (#1064): the same step on the
            // web, the phone and here — its kind's icon, what was done, how long, how it ended.
            if (
              STEP_TOOLS.has(tool.name) &&
              !(tool.name === "read" && readImagePath(currentToolInput(tool))) &&
              !currentToolHasLoadedFiles(tool)
            ) {
              const steps = partSteps("", toolRec(tool))
              if (steps.length > 0)
                return (
                  <ol key={key} data-slot="context-tool-group-item" className="ui-steps__list">
                    {steps.map((step) => (
                      <StepRow key={step.id} step={step} density="normal" />
                    ))}
                  </ol>
                )
            }
            const skills = item.flatMap((entry) => {
              const name = skillToolName(currentToolInput(entry), currentToolMetadata(entry))
              return name ? [name] : []
            })
            if (tool.name === "skill" && item.length > 1 && skills.length === item.length) {
              const marker = "__OPENCODE_LOADED_SKILL__"
              const loaded = i18n.plural("ui.tool.loadedSkills", skills.length, { name: marker }).split(marker)
              return (
                <div key={key} data-slot="context-tool-group-item">
                  <div
                    data-component="tool-loaded-item"
                    data-timeline-part-ids={item.map((entry) => entry.id).join(",")}
                    aria-label={i18n.plural("ui.tool.loadedSkills", skills.length, { name: skills.join(", ") })}
                    className="tool-loaded"
                  >
                    <span data-slot="tool-loaded-label" aria-hidden="true">
                      {loaded[0]?.trim()}
                    </span>
                    <span data-slot="tool-loaded-value" aria-hidden="true" className="tool-loaded__value">
                      {skills.map((name, position) => (
                        <span key={position}>
                          {position > 0 && ", "}
                          <Shimmer text={name} active={pending(item[position]!)} />
                        </span>
                      ))}
                    </span>
                    {loaded[1]?.trim() && (
                      <span data-slot="tool-loaded-kind" aria-hidden="true">
                        {loaded[1].trim()}
                      </span>
                    )}
                  </div>
                </div>
              )
            }
            if (isFileChangeTool(tool)) {
              const groupKey = patchKeys.get(tool)
              const fileOpen = props.fileOpen
              const onFileOpenChange = props.onFileOpenChange
              return (
                <div key={key} data-slot="context-tool-group-item">
                  <FileToolGroup
                    tools={item}
                    fileOpen={fileOpen && ((path) => fileOpen(`${groupKey}:${path}`))}
                    onFileOpenChange={onFileOpenChange && ((path, open) => onFileOpenChange(`${groupKey}:${path}`, open))}
                    onSizeChange={props.onSizeChange}
                  />
                </div>
              )
            }
            return (
              <div key={key} data-slot="context-tool-group-item">
                <ToolDisplay
                  id={tool.id}
                  tool={tool.name}
                  input={currentToolInput(tool)}
                  metadata={currentToolMetadata(tool)}
                  output={currentToolOutput(tool)}
                  error={currentToolError(tool)}
                  status={tool.state.status}
                  defaultOpen={props.toolDefaultOpen?.(tool) ?? false}
                  open={props.toolOpen?.(tool.id) ?? props.toolDefaultOpen?.(tool)}
                  onOpenChange={(open) => props.onToolOpenChange?.(tool.id, open)}
                  deferContent
                  virtualizeDiff={false}
                  onContentRendered={props.onSizeChange}
                />
              </div>
            )
          })}
        </div>
        </ActivitySummary>
      </ChatHostProvider>
    </div>
  )
}

/** The calls drawn by the shared step row; the rest keep the window's own, richer views. */
const STEP_TOOLS = new Set(["read", "glob", "grep", "list", "shell", "bash", "webfetch", "websearch", "codesearch"])

/** The kinds of the group's actions, named once each as every client names them. */
function groupKinds(parts: ContextGroupPart[], t: (key: string) => string, fallback: string): string {
  const kinds = parts.flatMap((part) => {
    if (part.type === "shell") return [t("kind.shell")]
    if (part.type !== "tool") return []
    return partSteps("", toolRec(part)).map((step) => t(`kind.${step.family}`))
  })
  return [...new Set(kinds)].join(", ") || fallback
}

/** How long the group took: from its first part's start to its last one's end, where timed. */
function groupTook(parts: ContextGroupPart[]): number | undefined {
  const times = parts.flatMap((part) =>
    (part.type === "tool" || part.type === "reasoning") && part.time ? [part.time] : [],
  )
  const ends = times.flatMap((time) => (time.completed !== undefined ? [time.completed] : []))
  if (times.length === 0 || ends.length === 0) return undefined
  return Math.max(0, Math.max(...ends) - Math.min(...times.map((time) => time.created)))
}

type FileEntry = { key: string; toolID: string; value: unknown }

// The files a set of edit/write/patch calls changed; an entry keeps its identity while unchanged.
function fileEntries(tools: SessionMessageAssistantTool[]): FileEntry[] {
  return tools.flatMap((tool) => {
    const files = currentToolMetadata(tool).files
    if (Array.isArray(files) && files.length > 0)
      return files.map((value, index) => ({ key: `${tool.id}:${index}`, toolID: tool.id, value }))
    const input = currentToolInput(tool)
    if (typeof input.path !== "string") return []
    if (tool.name === "edit" && typeof input.oldString === "string" && typeof input.newString === "string") {
      const changes = diffLines(input.oldString, input.newString)
      const additions = changes.filter((item) => item.added).reduce((total, item) => total + (item.count ?? 0), 0)
      const deletions = changes.filter((item) => item.removed).reduce((total, item) => total + (item.count ?? 0), 0)
      if (additions === 0 && deletions === 0) return []
      return [
        {
          key: `${tool.id}:0`,
          toolID: tool.id,
          value: {
            file: input.path,
            patch: createTwoFilesPatch(input.path, input.path, input.oldString, input.newString),
            additions,
            deletions,
            status: "modified",
          },
        },
      ]
    }
    if (tool.name !== "write" || typeof input.content !== "string" || !input.content) return []
    return [
      {
        key: `${tool.id}:0`,
        toolID: tool.id,
        value: {
          file: input.path,
          patch: createTwoFilesPatch(input.path, input.path, "", input.content),
          additions: input.content.split("\n").length - Number(input.content.endsWith("\n")),
          deletions: 0,
          status: "modified",
        },
      },
    ]
  })
}

function mergeEntries(previous: FileEntry[], next: FileEntry[], tools: SessionMessageAssistantTool[]) {
  const updates = new Map(next.map((entry) => [entry.key, entry.value]))
  const existing = new Set(previous.map((entry) => entry.key))
  const owners = new Set(tools.map((tool) => tool.id))
  const result = [
    ...previous
      .filter((entry) => owners.has(entry.toolID))
      .map((entry) => {
        if (!updates.has(entry.key)) return entry
        const value = updates.get(entry.key)
        return samePatchFile(value, entry.value) ? entry : { ...entry, value }
      }),
    ...next.filter((entry) => !existing.has(entry.key)),
  ]
  return result.length === previous.length && result.every((entry, index) => entry === previous[index])
    ? previous
    : result
}

export function FileToolGroup(props: FileToolGroupProps) {
  const entries = useRef<FileEntry[]>([])
  const files = useRef<{ entries: FileEntry[]; metadata: Record<string, unknown> }>({ entries: [], metadata: { files: [] } })
  entries.current = mergeEntries(entries.current, fileEntries(props.tools), props.tools)
  if (files.current.entries !== entries.current)
    files.current = { entries: entries.current, metadata: { files: entries.current.map((entry) => entry.value) } }
  const name = props.tools[0]?.name
  return (
    <div
      data-component="tool-part-wrapper"
      data-timeline-part-id={props.tools.length === 1 ? props.tools[0]?.id : undefined}
      data-timeline-part-ids={props.tools.length > 1 ? props.tools.map((tool) => tool.id).join(",") : undefined}
    >
      <PatchTool
        tool={name === "edit" || name === "write" ? name : "patch"}
        input={{}}
        metadata={files.current.metadata}
        status={props.tools.some(pending) ? "running" : "completed"}
        fileOpen={props.fileOpen}
        onFileOpenChange={props.onFileOpenChange}
        deferContent
        virtualizeDiff={false}
        onContentRendered={props.onSizeChange}
      />
    </div>
  )
}
