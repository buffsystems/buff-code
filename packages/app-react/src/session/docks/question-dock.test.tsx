// «Больше не спрашивать» (#1157): у вопроса о длинном чате под ответами — два флажка; выбранный
// уходит вместе с ответом, у других вопросов их нет.
import { afterEach, expect, test } from "bun:test"
import { act } from "react"
import type { FormInfo } from "@opencode/client/promise"
import { BuffLongChat } from "@opencode/schema/buff-long-chat"
import { settle } from "../../test/render"
import { renderSessionSlot } from "../test"
import { QuestionDock } from "./question-dock"

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((run) => run()))

const form = (metadata: Record<string, unknown>) =>
  ({
    id: "frm_1",
    sessionID: "ses_test",
    title: "Long chat",
    metadata,
    fields: BuffLongChat.fields(),
  }) as unknown as FormInfo

function mount(request: FormInfo) {
  const view = renderSessionSlot(<QuestionDock request={request} onSubmit={() => undefined} />, {
    routes: { "session.form.reply": () => undefined },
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
