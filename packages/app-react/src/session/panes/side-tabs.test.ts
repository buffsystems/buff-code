import { describe, expect, test } from "bun:test"
import { SESSION_OPEN_FILE_TAB } from "@opencode/app/react-reuse/session-tabs"
import { deriveSideTabs, fileBrowserVisible, fileTreeToggles, type SideTabsInput } from "./side-tabs"

const pathFromTab = (tab: string) => (tab.startsWith("file://") ? tab.slice("file://".length) : undefined)
const input = (tabs: SideTabsInput["tabs"], patch: Partial<SideTabsInput> = {}): SideTabsInput => ({
  tabs,
  pathFromTab,
  normalizeTab: (tab) => tab,
  review: true,
  hasReview: true,
  fileBrowser: true,
  ...patch,
})

describe("deriveSideTabs", () => {
  test("falls back to review when nothing is open and there are changes", () => {
    expect(deriveSideTabs(input({ all: [] })).activeTab).toBe("review")
    expect(deriveSideTabs(input({ all: [] }, { hasReview: false })).activeTab).toBe("empty")
  })

  test("the first file tab wins over context and review when the active tab is gone", () => {
    const tabs = deriveSideTabs(input({ all: ["context", "file://a.ts"], active: "file://gone.ts" }))
    expect(tabs.activeTab).toBe("file://gone.ts")
    const fallback = deriveSideTabs(input({ all: ["context", "file://a.ts"], active: "browser:1" }))
    expect(fallback.activeTab).toBe("file://a.ts")
    expect(fallback.activeFileTab).toBe("file://a.ts")
  })

  test("context and open-file are listed apart from the file tabs", () => {
    const tabs = deriveSideTabs(input({ all: ["context", "open-file", "file://a.ts", "file://a.ts"], active: "open-file" }))
    expect(tabs.contextOpen).toBe(true)
    expect(tabs.openFileOpen).toBe(true)
    expect(tabs.panelTabs).toEqual(["open-file", "file://a.ts"])
    expect(tabs.openedTabs).toEqual(["file://a.ts"])
    expect(tabs.activeTab).toBe("open-file")
    expect(tabs.closableTab).toBe("open-file")
    expect(tabs.activeFileTab).toBeUndefined()
  })

  // Buff (#1124): the built-in browser is gone; its tabs left in a saved layout are not shown.
  test("tabs of the removed built-in browser are dropped from a saved layout", () => {
    expect(deriveSideTabs(input({ all: ["browser", "browser:1", "file://a.ts"], active: "browser:1" })).panelTabs).toEqual([
      "file://a.ts",
    ])
  })

  test("review is selected only where it can show", () => {
    expect(deriveSideTabs(input({ all: [], active: "review" }, { review: false })).activeTab).toBe("empty")
    expect(deriveSideTabs(input({ all: [], active: "review" })).closableTab).toBeUndefined()
  })
})

test("the file browser hides behind review, context and side conversations", () => {
  expect(fileBrowserVisible("review")).toBe(false)
  expect(fileBrowserVisible("context")).toBe(false)
  expect(fileBrowserVisible("side:ses_1")).toBe(false)
  expect(fileBrowserVisible("open-file")).toBe(true)
  expect(fileBrowserVisible("file://a.ts")).toBe(true)
})

// Seen live (#705): on Context the file-tree toggle hung there and did nothing — no tree on that tab.
test("the file-tree toggle belongs to Review and file tabs only", () => {
  expect(fileTreeToggles("review")).toBe(true)
  expect(fileTreeToggles("file://src/a.ts")).toBe(true)
  for (const tab of ["context", "empty", SESSION_OPEN_FILE_TAB]) expect(fileTreeToggles(tab)).toBe(false)
})
