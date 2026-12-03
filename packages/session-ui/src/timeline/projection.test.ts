import { describe, expect, test } from "bun:test"
import type {
  ModelRef,
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageInfo,
} from "@opencode/client/promise"
import { createStore } from "solid-js/store"
import { createTimelineProjection, reuseTimelineRows, Timeline, TimelineRow, type PartGroup } from "./projection"
import { timelinePresets } from "./detail"

const context = (key: string, partIDs: string[], identity: { userMessageID?: string; messageID?: string } = {}) =>
  new TimelineRow.AssistantPart({
    userMessageID: identity.userMessageID ?? "user-1",
    group: {
      key,
      type: "context",
      refs: partIDs.map((partID) => ({ messageID: identity.messageID ?? "assistant-1", partID })),
    } satisfies PartGroup,
    previousAssistantPart: false,
  })

const patch = (key: string, partIDs: string[], userMessageID = "user-1") =>
  new TimelineRow.AssistantPart({
    userMessageID,
    group: {
      key,
      type: "file",
      refs: partIDs.map((partID) => ({ messageID: "assistant-1", partID })),
    } satisfies PartGroup,
    previousAssistantPart: false,
  })

const part = (key: string, partID: string) =>
  new TimelineRow.AssistantPart({
    userMessageID: "user-1",
    group: {
      key,
      type: "part",
      ref: { messageID: "assistant-1", partID },
    } satisfies PartGroup,
    previousAssistantPart: false,
  })

const user = (userMessageID = "user-1") => new TimelineRow.UserMessage({ userMessageID })
const keys = (rows: TimelineRow.TimelineRow[]) => rows.map(TimelineRow.key)

describe("Timeline.resolveContent", () => {
  const assistant = (content: SessionMessageAssistant["content"]): SessionMessageAssistant => ({
    id: "assistant",
    type: "assistant",
    agent: "build",
    model: { id: "model", providerID: "provider" },
    content,
    time: { created: 0 },
  })
  const tool = (id: string): SessionMessageAssistantTool => ({
    id,
    type: "tool",
    name: "read",
    state: { status: "running", input: {}, metadata: {} },
    time: { created: 0 },
  })

  test("resolves interleaved ordinals and current store references", () => {
    const [store, setStore] = createStore({
      message: assistant([
        { type: "text", text: "" },
        { type: "reasoning", text: "", time: { created: 0 } },
        tool("read"),
        { type: "text", text: "answer" },
        { type: "reasoning", text: "thought", time: { created: 0 } },
      ]),
    })
    expect(Timeline.resolveContent(store.message, "assistant:text:0")).toBe(store.message.content[0])
    expect(Timeline.resolveContent(store.message, "assistant:reasoning:0")).toBe(store.message.content[1])
    expect(Timeline.resolveContent(store.message, "read")).toBe(store.message.content[2])
    expect(Timeline.resolveContent(store.message, "assistant:text:1")).toBe(store.message.content[3])
    expect(Timeline.resolveContent(store.message, "assistant:reasoning:1")).toBe(store.message.content[4])
    const original = store.message.content[3]
    setStore("message", "content", 3, { type: "text", text: "updated" })
    expect(Timeline.resolveContent(store.message, "assistant:text:1")).toBe(original)
    expect(Timeline.resolveContent(store.message, "assistant:text:1")).toMatchObject({ text: "updated" })

    setStore("message", "content", () => [{ type: "text" as const, text: "replacement" }, tool("replacement-tool")])
    expect(Timeline.resolveContent(store.message, "assistant:text:0")).toBe(store.message.content[0])
    expect(Timeline.resolveContent(store.message, "replacement-tool")).toBe(store.message.content[1])
    expect(Timeline.resolveContent(store.message, "read")).toBeUndefined()
    expect(Timeline.resolveContent(store.message, "assistant:text:1")).toBeUndefined()
  })

  test("stops reading as soon as the part is found", () => {
    const message = assistant([tool("first")])
    message.content.push({
      get type(): "text" {
        throw new Error("read past the matching part")
      },
      text: "later",
    })
    expect(Timeline.resolveContent(message, "first")).toBe(message.content[0])
  })
})

describe("reuseTimelineRows", () => {
  test.each([
    {
      name: "reuses an unchanged context group",
      previous: [context("context:a", ["a", "b"])],
      rows: [context("context:a", ["a", "b"])],
      expected: ["assistant-part:context:context:a"],
      reused: [[0, 0]],
    },
    {
      name: "preserves the group key when a member is appended",
      previous: [context("context:a", ["a"])],
      rows: [context("context:a", ["a", "b"])],
      expected: ["assistant-part:context:context:a"],
      reused: [],
    },
    {
      name: "preserves a patch group key when a member is appended",
      previous: [patch("patch:a", ["a"])],
      rows: [patch("patch:a", ["a", "b"])],
      expected: ["assistant-part:file:patch:a"],
      reused: [],
    },
    {
      name: "preserves the group key when the first member is removed",
      previous: [context("context:a", ["a", "b"])],
      rows: [context("context:b", ["b"])],
      expected: ["assistant-part:context:context:a"],
      reused: [],
    },
    {
      name: "lets only the natural owner retain an old key after a split",
      previous: [context("context:a", ["a", "b"])],
      rows: [context("context:a", ["a"]), context("context:b", ["b"])],
      expected: ["assistant-part:context:context:a", "assistant-part:context:context:b"],
      reused: [],
    },
    {
      name: "preserves the file group identity when its first member becomes standalone",
      previous: [patch("part:a", ["a", "b"])],
      rows: [part("part:a", "a"), patch("part:b", ["b"])],
      expected: ["assistant-part:part:part:a", "assistant-part:file:part:a"],
      reused: [],
    },
    {
      name: "preserves the file group identity before a later standalone member",
      previous: [patch("part:a", ["a", "b"])],
      rows: [patch("part:b", ["b"]), part("part:a", "a")],
      expected: ["assistant-part:file:part:a", "assistant-part:part:part:a"],
      reused: [],
    },
    {
      name: "chooses the earliest prior key when groups merge",
      previous: [context("context:a", ["a"]), context("context:b", ["b"])],
      rows: [context("context:b", ["b", "a"])],
      expected: ["assistant-part:context:context:a"],
      reused: [],
    },
    {
      name: "reserves an old key for its natural owner when two new groups compete",
      previous: [context("context:a", ["a", "b"])],
      rows: [context("context:b", ["b"]), context("context:a", ["a"])],
      expected: ["assistant-part:context:context:b", "assistant-part:context:context:a"],
      reused: [],
    },
    {
      // A history prepend can regroup a page-boundary turn under its real user
      // message; the same parts must keep their identity across that move.
      name: "reuses context identity when the same parts move to another user message",
      previous: [context("context:a", ["a", "b"], { userMessageID: "user-1" })],
      rows: [context("context:b", ["b"], { userMessageID: "user-2" })],
      expected: ["assistant-part:context:context:a"],
      reused: [],
    },
    {
      name: "does not reuse context identity across assistant messages",
      previous: [context("context:assistant-1:a", ["a"], { messageID: "assistant-1" })],
      rows: [context("context:assistant-2:a", ["a"], { messageID: "assistant-2" })],
      expected: ["assistant-part:context:context:assistant-2:a"],
      reused: [],
    },
    {
      name: "reuses an unaffected ordinary row",
      previous: [user()],
      rows: [user()],
      expected: ["user-message:user-1"],
      reused: [[0, 0]],
    },
    {
      name: "does not create accidental key collisions",
      previous: [context("context:a", ["a", "b", "c"])],
      rows: [context("context:b", ["b"]), context("context:a", ["a"]), context("context:c", ["c"])],
      expected: [
        "assistant-part:context:context:b",
        "assistant-part:context:context:a",
        "assistant-part:context:context:c",
      ],
      reused: [],
    },
  ])("$name", ({ previous, rows, expected, reused }) => {
    const result = reuseTimelineRows([...previous], [...rows])

    expect(keys(result)).toEqual([...expected])
    expect(new Set(keys(result)).size).toBe(result.length)
    reused.forEach(([resultIndex, previousIndex]) => expect(result[resultIndex]).toBe(previous[previousIndex]))
  })
})

describe("createTimelineProjection", () => {
  test("builds current message, parent, context, and row indexes", () => {
    const selectedModel = { id: "selected", providerID: "provider" } satisfies ModelRef
    const assistantModel = { id: "assistant", providerID: "provider", variant: "fast" } satisfies ModelRef
    const messages = [
      { id: "agent", type: "agent-switched", agent: "explore", time: { created: 1 } },
      { id: "model", type: "model-switched", model: selectedModel, time: { created: 2 } },
      { id: "user-1", type: "user", text: "first", time: { created: 3 } },
      {
        id: "assistant-1",
        type: "assistant",
        agent: "build",
        model: assistantModel,
        content: [{ type: "text", text: "answer" }],
        time: { created: 4, completed: 5 },
      },
      {
        id: "user-2",
        type: "user",
        text: "second",
        metadata: {
          agent: "review",
          model: { modelID: "override", providerID: "custom", variant: "precise" },
        },
        time: { created: 6 },
      },
    ] satisfies SessionMessageInfo[]

    const result = createTimelineProjection({
      sessionMessages: messages,
      status: { type: "busy" },
      reasoningMode: "full",
    })

    expect(result.activeMessageID).toBe("user-2")
    expect(result.messageByID).toBe(result.sessionMessageByID)
    expect(result.sessionMessageByID.get("assistant-1")).toBe(messages[3])
    expect(result.assistantMessagesByParent.get("user-1")?.map((message) => message.id)).toEqual(["assistant-1"])
    expect(result.assistantMessagesByParent.has("user-2")).toBe(false)
    expect(result.userContextByID.get("user-1")).toEqual({ agent: "build", model: assistantModel })
    expect(result.userContextByID.get("user-2")).toEqual({
      agent: "review",
      model: { id: "override", providerID: "custom", variant: "precise" },
    })
    expect(result.messageRowIndex.get("user-1")).toBe(0)
    expect(result.messageLastRowIndex.get("user-1")).toBe(3)
    expect(result.lastAssistantGroupKey.get("user-1")).toBe("part:assistant-1:assistant-1:text:0")
    expect(result.rowByKey.get("user-message:user-1")).toBe(result.rows[2])
  })

  test("reuses a stable projected row array", () => {
    const messages = [
      { id: "user-1", type: "user", text: "first", time: { created: 1 } },
      {
        id: "assistant-1",
        type: "assistant",
        agent: "build",
        model: { id: "model", providerID: "provider" },
        content: [{ type: "text", text: "answer" }],
        time: { created: 2, completed: 3 },
      },
    ] satisfies SessionMessageInfo[]
    const first = createTimelineProjection({
      sessionMessages: messages,
      status: { type: "idle" },
      reasoningMode: "full",
    })
    const second = createTimelineProjection({
      sessionMessages: messages,
      status: { type: "idle" },
      reasoningMode: "full",
      previousRows: first.rows,
    })

    expect(second.rows).toBe(first.rows)
    expect(second.rows[0]).toBe(first.rows[0])
    expect(second.rows[1]).toBe(first.rows[1])
  })

  test("indexes a leading partial assistant turn under its projected turn ID", () => {
    const messages = [
      {
        id: "assistant-1",
        type: "assistant",
        agent: "build",
        model: { id: "model", providerID: "provider" },
        content: [{ type: "text", text: "partial answer" }],
        time: { created: 2, completed: 3 },
      },
      {
        id: "assistant-2",
        type: "assistant",
        agent: "build",
        model: { id: "model", providerID: "provider" },
        content: [{ type: "text", text: "final answer" }],
        time: { created: 4, completed: 5 },
      },
    ] satisfies SessionMessageInfo[]

    const result = createTimelineProjection({
      sessionMessages: messages,
      status: { type: "idle" },
      reasoningMode: "full",
    })

    expect(result.assistantMessagesByParent.get("assistant-1")?.map((message) => message.id)).toEqual([
      "assistant-1",
      "assistant-2",
    ])
  })
})

// Buff (#463): план на утверждение и список дел — свои карточки, не в группе «Used N».
describe("Buff cards", () => {
  test("plan_exit and todo_update are rows of their own when other tools are grouped", () => {
    const detailed = timelinePresets.find((preset) => preset.id === "detailed")!.value
    const tool = (id: string, name: string): SessionMessageAssistantTool => ({
      type: "tool",
      id,
      name,
      state: { status: "completed", input: {}, content: [{ type: "text", text: "ok" }] },
      time: { created: 1 },
    })
    const messages = [
      { id: "user-1", type: "user", text: "plan", time: { created: 1 } },
      {
        id: "assistant-1",
        type: "assistant",
        agent: "plan",
        model: { id: "m", providerID: "p" },
        content: [tool("t1", "read"), tool("t2", "read"), tool("t3", "plan_exit"), tool("t4", "todo_update")],
        time: { created: 2, completed: 3 },
      },
    ] satisfies SessionMessageInfo[]
    const result = createTimelineProjection({
      sessionMessages: messages,
      status: { type: "idle" },
      reasoningMode: "full",
      timelineDetail: detailed,
    })
    const keys = result.rows.map((row) => TimelineRow.key(row))
    expect(keys.some((key) => key.includes("t3") && !key.includes("context"))).toBe(true)
    expect(keys.some((key) => key.includes("t4") && !key.includes("context"))).toBe(true)
  })

  // #808: the card of a file the agent handed over was folded into «Used 1 send_file» — not seen.
  test("send_file is a row of its own, in both detail modes", () => {
    const tool = (id: string, name: string): SessionMessageAssistantTool => ({
      type: "tool",
      id,
      name,
      state: { status: "completed", input: {}, content: [{ type: "text", text: "ok" }] },
      time: { created: 1 },
    })
    const messages = [
      { id: "user-1", type: "user", text: "send", time: { created: 1 } },
      {
        id: "assistant-1",
        type: "assistant",
        agent: "build",
        model: { id: "m", providerID: "p" },
        content: [tool("t1", "read"), tool("t2", "send_file")],
        time: { created: 2, completed: 3 },
      },
    ] satisfies SessionMessageInfo[]
    for (const timelineDetail of [timelinePresets.find((preset) => preset.id === "detailed")!.value, undefined]) {
      const result = createTimelineProjection({
        sessionMessages: messages,
        status: { type: "idle" },
        reasoningMode: "full",
        ...(timelineDetail ? { timelineDetail } : {}),
      })
      const keys = result.rows.map((row) => TimelineRow.key(row))
      expect(keys.some((key) => key.includes("t2") && !key.includes("context"))).toBe(true)
    }
  })

  // #950: draw_image hands its picture over the same way (metadata.sent) — a card, not «Used N».
  test("any call that handed a file over is a row of its own", () => {
    const drawn: SessionMessageAssistantTool = {
      type: "tool",
      id: "t2",
      name: "draw_image",
      state: {
        status: "completed",
        input: {},
        content: [{ type: "text", text: "ok" }],
        metadata: { sent: { file: "cat.png", name: "cat.png", mime: "image/png", bytes: 10 } },
      },
      time: { created: 1 },
    }
    const read: SessionMessageAssistantTool = {
      ...drawn,
      id: "t1",
      name: "read",
      state: { status: "completed", input: {}, content: [{ type: "text", text: "ok" }] },
    }
    const messages = [
      { id: "user-1", type: "user", text: "draw", time: { created: 1 } },
      {
        id: "assistant-1",
        type: "assistant",
        agent: "build",
        model: { id: "m", providerID: "p" },
        content: [read, drawn],
        time: { created: 2, completed: 3 },
      },
    ] satisfies SessionMessageInfo[]
    for (const timelineDetail of [timelinePresets.find((preset) => preset.id === "detailed")!.value, undefined]) {
      const result = createTimelineProjection({
        sessionMessages: messages,
        status: { type: "idle" },
        reasoningMode: "full",
        ...(timelineDetail ? { timelineDetail } : {}),
      })
      const keys = result.rows.map((row) => TimelineRow.key(row))
      expect(keys.some((key) => key.includes("t2") && !key.includes("context"))).toBe(true)
    }
  })

  // Окно контекста (#836): смена потолка — отдельная строка-разделитель, как смена модели, а не
  // часть группы «Used N».
  test("a context limit change is a row of its own where notices are grouped, like a model switch", () => {
    const messages = [
      { id: "user-1", type: "user", text: "go", time: { created: 1 } },
      {
        id: "assistant-1",
        type: "assistant",
        agent: "build",
        model: { id: "m", providerID: "p" },
        content: [{ type: "text", text: "ok" }],
        time: { created: 2, completed: 3 },
      },
      { id: "ctx", type: "context-switched", limit: { context: 200_000 }, time: { created: 4 } },
    ] satisfies SessionMessageInfo[]
    for (const id of ["detailed", "compact"]) {
      const result = createTimelineProjection({
        sessionMessages: messages,
        status: { type: "idle" },
        reasoningMode: "full",
        timelineDetail: timelinePresets.find((preset) => preset.id === id)!.value,
      })
      expect(result.rows.some((row) => row._tag === "Notice" && row.messageID === "ctx")).toBe(true)
    }
  })
})

// #1021, #1056: in a preset that groups helpers, the helper stays a card of its own after the
// «Used N» group — while it works and once it is done: it is not folded among the steps.
describe("a running helper where helpers are grouped", () => {
  const messages = (status: "running" | "completed") =>
    [
      { id: "user-1", type: "user", text: "go", time: { created: 1 } },
      {
        id: "assistant-1",
        type: "assistant",
        agent: "build",
        model: { id: "m", providerID: "p" },
        content: [
          {
            id: "read-1",
            type: "tool",
            name: "read",
            state: { status: "completed", input: {}, content: [], structured: {}, metadata: {} },
            time: { created: 2 },
          },
          {
            id: "helper-1",
            type: "tool",
            name: "subagent",
            state:
              status === "running"
                ? { status: "running", input: { description: "review" }, metadata: {} }
                : { status: "completed", input: { description: "review" }, content: [], structured: {}, metadata: {} },
            time: { created: 3 },
          },
        ],
        time: status === "running" ? { created: 2 } : { created: 2, completed: 4 },
      },
    ] as unknown as SessionMessageInfo[]
  const rows = (status: "running" | "completed") =>
    createTimelineProjection({
      sessionMessages: messages(status),
      status: status === "running" ? { type: "busy" } : { type: "idle" },
      reasoningMode: "full",
      timelineDetail: timelinePresets.find((preset) => preset.id === "compact")!.value,
    }).rows.flatMap((row) => (row._tag === "AssistantPart" ? [row.group] : []))

  test("is a card of its own while it works", () => {
    const groups = rows("running")
    expect(groups.map((group) => group.type)).toEqual(["context", "part"])
    expect(groups[1]).toMatchObject({ ref: { partID: "helper-1" } })
  })

  test("stays a card of its own when it is done (#1056)", () => {
    const groups = rows("completed")
    expect(groups.map((group) => group.type)).toEqual(["context", "part"])
    expect(groups[1]).toMatchObject({ ref: { partID: "helper-1" } })
  })
})
