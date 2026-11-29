// Уведомления машины на телефон (#636): какие события сообщаются и как выглядит уведомление.
import { describe, expect, test } from "bun:test"
import { machineNotice, noticeKindOf } from "../../src/buff/mobile/notify"

describe("machine notices", () => {
  test("a permission, a question, a finished or failed turn are told; the rest is not", () => {
    expect(["permission.asked", "form.created", "session.execution.succeeded", "session.execution.failed", "session.execution.started"].map(noticeKindOf)).toEqual(["permission", "question", "done", "failed", null])
  })

  test("the notice names what happened, the session and the machine, and opens the session", () => {
    expect(machineNotice("permission", { id: "ses_1", title: "Поиск", project: "p/1" }, { id: "M", name: "laptop" }, 7)).toEqual({
      title: "Агент ждёт разрешения",
      body: "Поиск · laptop",
      link: "buff://M/session/ses_1?project=p%2F1",
      at: 7,
      type: "bc_permission",
    })
    expect(machineNotice("done", { id: "s", title: "", project: "" }, { id: "M", name: "laptop" }, 7)).toMatchObject({
      body: "Чат · laptop",
      link: "buff://M/session/s",
      type: "bc_turn_complete",
    })
    expect(["question", "failed"].map((k) => machineNotice(k as "question", { id: "s", title: "", project: "" }, { id: "M", name: "l" }, 7).type)).toEqual(["bc_question", "bc_error"])
  })
})

// #1005: a phone hears when the person is needed or the work is over — not of every helper's end
// nor of every iteration of a goal.
describe("when a notice goes", () => {
  test("a helper's end is not told; its question or permission is, in the chat that called it", async () => {
    const { noticeTarget } = await import("../../src/buff/mobile/notify")
    const helper = { id: "child", parentID: "parent" }
    expect(noticeTarget("done", helper, undefined)).toBeNull()
    expect(noticeTarget("failed", helper, undefined)).toBeNull()
    expect(noticeTarget("question", helper, undefined)).toBe("parent")
    expect(noticeTarget("permission", helper, undefined)).toBe("parent")
    expect(noticeTarget("done", { id: "s" }, undefined)).toBe("s")
  })

  test("a turn of a goal still at work is not told; the goal reached or stopped is", async () => {
    const { noticeTarget, goalNoticeOf } = await import("../../src/buff/mobile/notify")
    expect(noticeTarget("done", { id: "s" }, "active")).toBeNull()
    expect(noticeTarget("done", { id: "s" }, "checking")).toBeNull()
    expect(noticeTarget("done", { id: "s" }, "complete")).toBe("s")
    expect(noticeTarget("question", { id: "s" }, "active")).toBe("s")
    expect(goalNoticeOf("active", "complete")).toBe("goal-reached")
    expect(goalNoticeOf("checking", "paused")).toBe("goal-paused")
    expect(goalNoticeOf("paused", "paused")).toBeNull()
    expect(goalNoticeOf("active", undefined)).toBeNull()
    expect(goalNoticeOf(undefined, "active")).toBeNull()
    expect(machineNotice("goal-reached", { id: "s", title: "Т", project: "" }, { id: "M", name: "l" }, 7)).toMatchObject({
      title: "Цель достигнута",
      type: "bc_turn_complete",
    })
    expect(machineNotice("goal-paused", { id: "s", title: "Т", project: "" }, { id: "M", name: "l" }, 7).title).toBe(
      "Цель на паузе",
    )
  })
})
