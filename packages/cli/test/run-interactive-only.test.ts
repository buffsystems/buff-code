// #1137, T56: `/memory` opens a screen, so a one-off run answers that it is not available there.
import { adoptLocale, currentLocale } from "@opencode/tui/feature-plugins/buff/locale-state"
import { afterEach, expect, test } from "bun:test"
import { interactiveOnly, unavailable } from "../src/run/interactive-only"

const before = currentLocale()
afterEach(() => adoptLocale(before))

test("a message that is the /memory command is recognised; anything else is a message for the model", () => {
  expect(interactiveOnly("/memory")).toBe("memory")
  expect(interactiveOnly("  /Memory  ")).toBe("memory")
  expect(interactiveOnly("/memory add something")).toBe("memory")
  expect(interactiveOnly("/memoryleak in the parser")).toBeUndefined()
  expect(interactiveOnly("look at /memory usage")).toBeUndefined()
  expect(interactiveOnly("/tmp/memory is full")).toBeUndefined()
  expect(interactiveOnly("fix the bug")).toBeUndefined()
})

test("the answer names the command, in the person's language", () => {
  adoptLocale("en")
  expect(unavailable("memory")).toContain("/memory isn't available in a one-off run")
  adoptLocale("ru")
  expect(unavailable("memory")).toBe(
    "Команда /memory в разовом запуске недоступна: она открывает экран. Запустите Buff Code и введите /memory там.",
  )
})
