// «Больше не спрашивать» (#1157): у вопроса о длинном чате под ответами — два флажка; выбранный
// уходит вместе с ответом, у других вопросов их нет.
import { afterEach, expect, test } from "bun:test"
import { act } from "react"
import type { FormInfo } from "@opencode/client/promise"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { settle } from "../../test/render"
import { dismissToast, toasts } from "../../shell/notifications/toast"
import { renderSessionSlot } from "../test"
import { QuestionDock } from "./question-dock"

const cleanup: (() => void)[] = []
afterEach(() => {
  cleanup.splice(0).forEach((run) => run())
  // The refused answer is said in a toast; the store is one for all the test files.
  toasts.get().forEach((toast) => dismissToast(toast.id))
})

const form = (metadata: Record<string, unknown>) =>
  ({
    id: "frm_1",
    sessionID: "ses_test",
    title: "Long chat",
    metadata,
    fields: BuffLongChat.fields(),
  }) as unknown as FormInfo

function mount(request: FormInfo, reply: () => unknown = () => undefined) {
  const view = renderSessionSlot(<QuestionDock request={request} onSubmit={() => undefined} />, {
    routes: { "session.form.reply": reply },
  })
  cleanup.push(view.unmount)
  const click = (element: Element | null | undefined) => act(() => (element as HTMLElement).click())
  const checks = () => [...view.element.querySelectorAll('[data-slot="question-remember"] [role="checkbox"]')]
  const submit = () =>
    [...view.element.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Submit")
  return { view, click, checks, submit }
}

test("the long-chat question sends «don't ask again in this chat» with the answer", async () => {
  const dock = mount(form({ kind: "question", buffLongChat: true, buffLongChatRemember: true }))
  await settle()
  expect(dock.checks().map((check) => check.textContent)).toEqual(["Don’t ask again in this chat", "Don’t ask again"])
  dock.click(dock.view.element.querySelector('[data-slot="question-option"]'))
  dock.click(dock.checks()[0])
  dock.click(dock.checks()[1])
  // The two are one choice: picking «everywhere» unpicks «this chat» and shows where to undo it.
  expect(dock.checks().map((check) => check.getAttribute("aria-checked"))).toEqual(["false", "true"])
  expect(dock.view.element.textContent).toContain("Settings → Experimental")
  dock.click(dock.checks()[0])
  dock.click(dock.submit())
  await settle()
  expect(dock.view.called("session.form.reply").map((call) => (call.input as { answer: unknown }).answer)).toEqual([
    { [BuffLongChat.FIELD]: BuffLongChat.COMPRESS, [BuffLongChat.REMEMBER]: "chat" },
  ])
})

test("other questions and older servers have no «don't ask again»; an unticked one sends the answer alone", async () => {
  expect(mount(form({ kind: "question" })).checks()).toEqual([])
  // A server before #1157 marks the question but would reject «remember».
  expect(mount(form({ kind: "question", buffLongChat: true })).checks()).toEqual([])
  const dock = mount(form({ kind: "question", buffLongChat: true, buffLongChatRemember: true }))
  await settle()
  dock.click(dock.view.element.querySelectorAll('[data-slot="question-option"]')[1])
  dock.click(dock.submit())
  await settle()
  expect(dock.view.called("session.form.reply").map((call) => (call.input as { answer: unknown }).answer)).toEqual([
    { [BuffLongChat.FIELD]: BuffLongChat.CONTINUE },
  ])
})

// #1236: the last question is answered — the dock says «sending», never a question again.
const two = () =>
  ({
    ...form({ kind: "question" }),
    fields: ["Color", "Size"].map((title, index) => ({
      key: `q${index}`,
      type: "string",
      title,
      options: [{ value: title.toLowerCase(), label: `${title} one` }],
    })),
  }) as unknown as FormInfo

function answerBoth(reply: () => unknown) {
  const dock = mount(two(), reply)
  const option = () => dock.view.element.querySelector('[data-slot="question-option"]')
  dock.click(option())
  dock.click([...dock.view.element.querySelectorAll("button")].find((button) => button.textContent === "Next"))
  dock.click(option())
  dock.click(dock.submit())
  return dock
}

test("the last answer turns the dock into «sending»: no question and nothing to press", async () => {
  const held = Promise.withResolvers<void>()
  const dock = answerBoth(() => held.promise)
  expect(dock.view.element.querySelector('[data-slot="answer-sending"]')?.textContent).toBe("Sending the answer…")
  expect(dock.view.element.querySelectorAll("button").length).toBe(0)
  held.resolve()
  await settle()
  expect(dock.view.called("session.form.reply").map((call) => (call.input as { answer: unknown }).answer)).toEqual([
    { q0: "color", q1: "size" },
  ])
})

test("an answer that did not go brings the last question back with its pick", async () => {
  const dock = answerBoth(() => Promise.reject(new Error("offline")))
  await settle()
  expect(dock.view.element.querySelector('[data-slot="answer-sending"]')).toBeNull()
  expect(dock.view.element.querySelector('[data-slot="question-text"]')?.textContent).toBe("Size")
  expect(dock.view.element.querySelector('[data-slot="question-option"]')?.getAttribute("aria-checked")).toBe("true")
})
