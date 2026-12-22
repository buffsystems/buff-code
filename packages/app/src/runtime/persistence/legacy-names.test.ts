import { beforeEach, describe, expect, test } from "bun:test"
import { adoptLegacyEntries, currentName } from "./legacy-names"

const entries = () =>
  Object.fromEntries(
    Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
      .sort()
      .map((key) => [key, localStorage.getItem(key)]),
  )

beforeEach(() => localStorage.clear())

describe("names stored by earlier versions", () => {
  test("only upstream's own prefix is renamed", () => {
    expect(currentName("opencode.global.dat:tabs")).toBe("buff.global.dat:tabs")
    expect(currentName("opencode-color-scheme")).toBe("buff-color-scheme")
    expect(currentName("opencode:notification-sound")).toBe("buff:notification-sound")
    expect(currentName("opencodex.theme")).toBe("opencodex.theme")
    expect(currentName("draft:opencode.global.dat")).toBe("draft:opencode.global.dat")
  })

  test("tabs, workspaces, drafts and the theme move over; other keys stay", () => {
    localStorage.setItem("opencode.window.browser.dat:tabs", "[1]")
    localStorage.setItem("opencode.workspace.L3Jvb3Q.1abc.dat:session:s:prompt", "{}")
    localStorage.setItem("opencode-color-scheme", "dark")
    localStorage.setItem("settings.v3", "{}")
    localStorage.setItem("buff.text-size", "14")

    adoptLegacyEntries(localStorage)

    expect(entries()).toEqual({
      "buff-color-scheme": "dark",
      "buff.text-size": "14",
      "buff.window.browser.dat:tabs": "[1]",
      "buff.workspace.L3Jvb3Q.1abc.dat:session:s:prompt": "{}",
      "settings.v3": "{}",
    })
  })

  test("an entry already under the new name wins, and a second run changes nothing", () => {
    localStorage.setItem("opencode.global.dat:model", "old")
    localStorage.setItem("buff.global.dat:model", "new")

    adoptLegacyEntries(localStorage)
    adoptLegacyEntries(localStorage)

    expect(entries()).toEqual({ "buff.global.dat:model": "new" })
  })

  test("a value that cannot be stored under the new name stays under the old one", () => {
    const data = new Map([["opencode.global.dat:model", "m"]])
    const full = {
      get length() {
        return data.size
      },
      key: (index: number) => [...data.keys()][index] ?? null,
      getItem: (key: string) => data.get(key) ?? null,
      removeItem: (key: string) => void data.delete(key),
      setItem: (key: string, value: string) => {
        if (key.startsWith("buff")) throw new DOMException("full", "QuotaExceededError")
        data.set(key, value)
      },
      clear: () => data.clear(),
    }

    expect(() => adoptLegacyEntries(full)).toThrow("full")
    expect([...data]).toEqual([["opencode.global.dat:model", "m"]])
  })
})
