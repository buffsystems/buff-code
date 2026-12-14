// Состояния памяти (#1137): выключена, приостановлена в чате, только чтение.
import { expect, test } from "bun:test"
import { BuffMemoryState } from "../../src/buff/memory-state"

const on = { env: undefined, switchedOff: false, global: true, project: true }

test("memory is on by default, for the account and for the project", () => {
  expect(BuffMemoryState.resolve(on)).toEqual({ account: true, project: true })
})

test("the switch in settings turns it off", () => {
  expect(BuffMemoryState.resolve({ ...on, switchedOff: true })).toEqual({
    account: false,
    project: false,
    off: "settings",
  })
})

test("BUFF_MEMORY_OFF=1 turns it off whatever the settings say", () => {
  for (const env of ["1", "true", " TRUE "])
    expect(BuffMemoryState.resolve({ ...on, env })).toEqual({ account: false, project: false, off: "env" })
})

test("BUFF_MEMORY_OFF=0 turns it on over the switch in settings", () => {
  expect(BuffMemoryState.resolve({ ...on, env: "0", switchedOff: true })).toEqual({
    account: true,
    project: true,
    forcedOn: true,
  })
  expect(BuffMemoryState.resolve({ ...on, env: "false" })).toEqual({ account: true, project: true })
  // Непонятное значение — как будто переменной нет.
  expect(BuffMemoryState.resolve({ ...on, env: "yes", switchedOff: true }).off).toBe("settings")
})

test("a run without the user's and the project's settings has no memory, and nothing switches it on", () => {
  expect(BuffMemoryState.resolve({ ...on, env: "0", global: false, project: false })).toEqual({
    account: false,
    project: false,
    off: "bare",
  })
  expect(BuffMemoryState.resolve({ ...on, project: false })).toEqual({ account: true, project: false })
  expect(BuffMemoryState.resolve({ ...on, global: false })).toEqual({ account: false, project: true })
})

test("a write that fails because the directory cannot be written to means read-only, any other failure does not", () => {
  for (const code of ["EACCES", "EPERM", "EROFS"])
    expect(BuffMemoryState.readOnly(Object.assign(new Error("x"), { code }))).toBe(true)
  expect(BuffMemoryState.readOnly(Object.assign(new Error("x"), { code: "ENOSPC" }))).toBe(false)
  expect(BuffMemoryState.readOnly(new Error("x"))).toBe(false)
  expect(BuffMemoryState.readOnly(undefined)).toBe(false)
})

test("a chat is paused when it is, or when a chat that started it is — and then it cannot resume on its own", () => {
  const parents: Record<string, string> = { child: "parent", grandchild: "child", loop: "loop" }
  const parent = (id: string) => parents[id]
  const of = (id: string, ...paused: string[]) => BuffMemoryState.paused(id, (at) => paused.includes(at), parent)
  expect(of("parent")).toEqual({ paused: false, inherited: false })
  expect(of("parent", "parent")).toEqual({ paused: true, inherited: false })
  expect(of("grandchild", "parent")).toEqual({ paused: true, inherited: true })
  expect(of("child", "child")).toEqual({ paused: true, inherited: false })
  expect(of("parent", "child")).toEqual({ paused: false, inherited: false })
  expect(of("loop")).toEqual({ paused: false, inherited: false })
})
