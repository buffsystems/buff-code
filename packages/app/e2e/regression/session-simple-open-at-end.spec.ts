// Buff (#1306): in the simple layout a chat opens at its latest message however long its last
// answer is. The «a long answer is read from its start» rule is for an answer that comes while
// the person is there; it used to leave a chat being opened at the top of its history.
import type { Page } from "@playwright/test"
import type { SessionMessageInfo } from "@opencode/client/promise"
import { expect, test } from "../utils/test"
import { mockOpenCodeServer } from "../utils/mock-server"
import { fixture } from "../performance/timeline/session-timeline-stress.fixture"
import { installStressSessionTabs, stressSessionHref } from "../performance/timeline/timeline-test-helpers"

test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" })

const turns = 12
const paragraphs = (count: number, name: string) =>
  Array.from({ length: count }, (_, index) => `${name} ${index}. ${"Words that fill a line. ".repeat(8)}`).join("\n\n")

function history(sessionID: string, last: string): SessionMessageInfo[] {
  return Array.from({ length: turns }, (_, index): SessionMessageInfo[] => {
    const id = `msg_${sessionID}_${String(index).padStart(4, "0")}`
    const created = 1700000000000 + index * 10_000
    return [
      { id: `${id}_a`, type: "user", text: `Question ${index} of ${sessionID}`, time: { created } },
      {
        id: `${id}_b`,
        type: "assistant",
        agent: "build",
        model: { id: "claude-opus-4-6", providerID: "opencode" },
        time: { created: created + 1_000, completed: created + 5_000 },
        finish: "stop",
        content: [{ type: "text", text: index === turns - 1 ? last : paragraphs(3, `Answer ${index}`) }],
      },
    ]
  }).flat()
}

async function openWindow(
  page: Page,
  last: string,
  beforeMessagesResponse?: (input: { sessionID: string }) => Promise<void>,
) {
  await page.addInitScript(() => {
    const stored = JSON.parse(localStorage.getItem("settings.v3") ?? "{}")
    localStorage.setItem(
      "settings.v3",
      JSON.stringify({ ...stored, appearance: { ...stored.appearance, layout: "simple" } }),
    )
  })
  await mockOpenCodeServer(page, {
    ...fixture,
    ...(beforeMessagesResponse ? { beforeMessagesResponse } : {}),
    pageMessages: (sessionID) => ({ items: history(sessionID, `${last}\n\nThe end of ${sessionID}.`) }),
  })
  await installStressSessionTabs(page)
  await page.goto(stressSessionHref(fixture.sourceID))
}

const openTab = (page: Page, sessionID: string) =>
  page.locator(`[data-titlebar-tab-link][href="${stressSessionHref(sessionID)}"]`).click()

async function expectAtEnd(page: Page, sessionID: string) {
  await expect(page.getByText(`The end of ${sessionID}.`, { exact: true })).toBeInViewport()
  // The very end, not only its last line in sight: from there the next answer is followed.
  await expect
    .poll(() =>
      page
        .locator(".ui-chat__scroll")
        .evaluate((element) => Math.round(element.scrollHeight - element.clientHeight - element.scrollTop)),
    )
    .toBeLessThanOrEqual(1)
}

for (const [name, last] of [
  ["short", "Done."],
  ["long", paragraphs(25, "Last answer")],
] as const)
  test(`opens chats with a ${name} last answer at the latest message`, async ({ page }) => {
    await openWindow(page, last)
    await expectAtEnd(page, fixture.sourceID)
    await openTab(page, fixture.targetID)
    await expectAtEnd(page, fixture.targetID)
    await openTab(page, fixture.sourceID)
    await expectAtEnd(page, fixture.sourceID)
  })

test("a chat left before its history came opens at the latest message on coming back", async ({ page }) => {
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await openWindow(page, paragraphs(25, "Last answer"), async ({ sessionID }) => {
    if (sessionID !== fixture.targetID) return
    requested.resolve()
    await release.promise
  })
  await expectAtEnd(page, fixture.sourceID)
  await openTab(page, fixture.targetID)
  await requested.promise
  await openTab(page, fixture.sourceID)
  await expectAtEnd(page, fixture.sourceID)
  await openTab(page, fixture.targetID)
  await expect(page.getByText(`Question 11 of ${fixture.sourceID}`, { exact: true })).toHaveCount(0)
  release.resolve()
  await expectAtEnd(page, fixture.targetID)
})
