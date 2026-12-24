import { expect, test } from "bun:test"
import { timelinePresets } from "@opencode/session-ui/timeline/detail"
import { event, model, session } from "../../core/data/fixtures"
import { reduceEvent } from "../../core/data/reduce"
import { emptyData, type DataState } from "../../core/data/state"
import { createProjectionSelector } from "./projection"
import { showWorking } from "./working"

const compact = timelinePresets.find((preset) => preset.id === "compact")!.value
const ids = { sessionID: "ses_1", assistantMessageID: "msg_b" }
const fold = (state: DataState, ...events: Parameters<typeof reduceEvent>[1][]) => events.reduce(reduceEvent, state)

function running() {
  const state = emptyData("/repo")
  const loaded: DataState = {
    ...state,
    session: {
      ...state.session,
      info: { ses_1: session("ses_1") },
      message: { ses_1: [{ id: "msg_a", type: "user", text: "hi", time: { created: 1 } }] },
    },
  }
  return fold(
    loaded,
    event("session.execution.started", { sessionID: "ses_1" }),
    event("session.step.started", { ...ids, agent: "build", model, started: 2 }),
  )
}

const thought = (state: DataState) =>
  fold(
    state,
    event("session.reasoning.started", { ...ids, ordinal: 0 }),
    event("session.reasoning.ended", { ...ids, ordinal: 0, text: "Look around" }),
  )

function shown(state: DataState) {
  const projection = createProjectionSelector("ses_1", compact)(state)
  return {
    groups: projection.rows.flatMap((row) => (row._tag === "AssistantPart" ? [row.group.type] : [])),
    working: showWorking(state, "ses_1", projection, []),
  }
}

test("a turn with nothing to show yet says Working", () => {
  expect(shown(running())).toEqual({ groups: [], working: true })
})

test("the group at the turn's end says Working itself, so the line does not repeat it", () => {
  expect(shown(thought(running()))).toEqual({ groups: ["context"], working: false })
})

test("Working comes back once an answer's text follows the group", () => {
  const state = fold(
    thought(running()),
    event("session.text.started", { ...ids, ordinal: 1 }),
    event("session.text.ended", { ...ids, ordinal: 1, text: "Now the edit" }),
    event("session.step.ended", {
      ...ids,
      finish: "tool-calls",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }),
  )
  expect(shown(state)).toEqual({ groups: ["context", "part"], working: true })
})
