// The plate of a working session in the simple layout (#1024): the window draws the turn with
// @buff/ui's own components from the engine's messages, so its line is the model's latest
// sentence with the clock beside it — and the call it makes goes under the line.
import { expect, test } from "bun:test"
import { ChatHostProvider, TranscriptRows } from "@buff/ui/react"
import { chatWords, foldChat } from "@buff/ui/chat-logic"
import type { SessionMessageAssistantTool, SessionMessageInfo } from "@opencode/client/promise"
import { renderToStaticMarkup } from "react-dom/server"
import { toChat } from "./chat"

const call = (id: string, status: "completed" | "running"): SessionMessageAssistantTool => ({
  type: "tool",
  id,
  name: "bash",
  state:
    status === "completed"
      ? { status, input: { command: `python3 read.py ${id}` }, content: [{ type: "text", text: "ok" }] }
      : { status, input: { command: `python3 read.py ${id}` }, metadata: {} },
  time: { created: 2, ran: 3, ...(status === "completed" ? { completed: 4 } : {}) },
})

const messages = (content: Extract<SessionMessageInfo, { type: "assistant" }>["content"]): SessionMessageInfo[] => [
  { type: "user", id: "u1", text: "разбери почту", time: { created: 1 } },
  {
    type: "assistant",
    id: "a1",
    agent: "build",
    model: { id: "sonnet", providerID: "rig" },
    time: { created: 2 },
    content,
  },
]

function draw(content: Parameters<typeof messages>[0], locale: "ru" | "en" = "ru") {
  const rows = foldChat(toChat(messages(content), true), { running: true, waiting: false })
  const page = document.createElement("div")
  page.innerHTML = renderToStaticMarkup(
    <ChatHostProvider host={{ t: chatWords(locale), locale }}>
      <TranscriptRows rows={rows} density="normal" now={42_002} busy actions={{}} links={null} summaryOf={null} />
    </ChatHostProvider>,
  )
  return page
}

// #1064: what the model said on its way is read as text; the line at work is the call in words.
test("a working session is drawn in its order: its words as text, the call at work as the line, the turn's clock", () => {
  const page = draw([
    { type: "text", text: "Список получен. Читаю партиями." },
    call("t1", "completed"),
    { type: "text", text: "**Партия 4** готова. Читаю 17–18 ноября." },
    call("t2", "running"),
  ])
  // Two texts of the model stand in the transcript as messages (their Markdown is drawn later).
  expect(page.querySelectorAll(".ui-msg--assistant").length).toBe(2)
  // The part that is over: its time and its pills; the part at work: the breathing brain.
  const lines = [...page.querySelectorAll(".ui-activity__line")]
  expect(lines.length).toBe(2)
  expect([...lines[0]!.querySelectorAll(".ui-badge")].map((badge) => badge.textContent)).toEqual([
    "1 шаг",
    "1 действие",
  ])
  const line = page.querySelector(".ui-activity--running .ui-activity__line")!
  expect(line).toBe(lines[1]!)
  expect(line.querySelector(".ui-working-mark")).toBeTruthy()
  expect(line.querySelector(".ui-activity__label")!.textContent).toBe("Выполняет python3 read.py t2")
  expect(line.querySelector(".ui-activity__meta")!.textContent).toBe("0:42")
  expect(page.textContent).not.toMatch(/думает/i)
})

test("without a sentence the plate is the call in words — under way, then done; never a bare «Думает»", () => {
  const label = (status: "completed" | "running", locale: "ru" | "en" = "ru") =>
    draw([call("t1", status)], locale).querySelector(".ui-activity--running .ui-activity__label")!.textContent
  expect(label("running")).toBe("Выполняет python3 read.py t1")
  expect(label("completed")).toBe("Выполнил команду python3 read.py t1")
  expect(label("completed", "en")).toBe("Ran command python3 read.py t1")
})
