import { describe, expect, test } from "bun:test"
import { BuffWorkflowTools } from "../../src/buff/workflow-tools"
import { WorkflowLazy } from "../../src/buff/workflow/lazy"

const all = Object.values(BuffWorkflowTools.tools).map((tool) => tool.name)
const ACTOR = ["workflow_result", "workflow_question"]

describe("ленивые инструменты сценариев (#1126)", () => {
  test("чат без сценариев видит только вход", () => {
    const hidden = WorkflowLazy.hidden({ actor: false, opened: false })
    expect(all.filter((name) => !hidden.includes(name))).toEqual(["workflow_guide"])
  })

  test("открытый чат видит всё, кроме инструментов актёра", () => {
    expect([...WorkflowLazy.hidden({ actor: false, opened: true })].sort()).toEqual([...ACTOR].sort())
  })

  test("у актёра ничего не прячется: его набор задают права сессии", () => {
    expect(WorkflowLazy.hidden({ actor: true, opened: false })).toEqual([])
  })

  test("руководство открывает чат", async () => {
    const lazy = WorkflowLazy.make(async () => [])
    expect(await lazy.hidden("s1")).toContain("workflow_create")
    lazy.guided.add("s1")
    expect(await lazy.hidden("s1")).toEqual(ACTOR)
    expect(await lazy.hidden("s2")).toContain("workflow_create")
  })

  test("чат, из которого шёл прогон, открыт и после перезапуска", async () => {
    let reads = 0
    const lazy = WorkflowLazy.make(async () => {
      reads++
      return [{ session: "old" }, {}]
    })
    expect(await lazy.hidden("old")).toEqual(ACTOR)
    expect(await lazy.hidden("other")).toContain("workflow_runs")
    expect(reads).toBe(1)
  })

  test("новый прогон открывает свой чат, актёр остаётся актёром", async () => {
    const lazy = WorkflowLazy.make(async () => [])
    lazy.root("root")
    lazy.actor("worker")
    expect(await lazy.hidden("root")).toEqual(ACTOR)
    expect(await lazy.hidden("worker")).toEqual([])
  })
})
