import { expect, test } from "bun:test"
import { defectError } from "./ipc-defect"

test("a handler's defect reaches the caller in the handler's own words (#1294)", () => {
  const busy = new Error("EBUSY: resource busy or locked, open 'C:\\\\part.prt'")
  expect(defectError(busy).message).toBe(busy.message)
  expect(defectError(busy).cause).toBe(busy)
  expect(defectError({ name: "Error", message: "refused" }).message).toBe("refused")
  expect(defectError("refused").message).toBe("refused")
})

test("a defect without words still says something", () => {
  for (const defect of [undefined, null, {}, new Error("")])
    expect(defectError(defect).message).toBe("Desktop IPC handler failed")
})
