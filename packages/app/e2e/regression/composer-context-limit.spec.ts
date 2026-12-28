// Окно контекста (#836, эпик #783): строка «Context window» в панели модели (#1074) — пресеты в
// пределах окна модели; выбор уходит на сервер, событие возвращает его в панель и строкой в ленту.
// Свой размер задают в настройках модели, не здесь.
import { expect, test } from "../utils/test"
import type { OpenCodeEvent, SessionMessageInfo } from "@opencode/client/promise"
import { base64Encode } from "@opencode/util/encode"
import { mockOpenCodeServer } from "../utils/mock-server"
import { expectModelSetting, openModelSetting } from "../utils/model-control"
import { expectAppVisible } from "../utils/waits"

const directory = "C:/OpenCode/ComposerContextLimit"
const projectID = "proj_composer_context_limit"
const sessionID = "ses_composer_context_limit"
const server = `http://${process.env.PLAYWRIGHT_SERVER_HOST ?? "127.0.0.1"}:${process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"}`

test("offers the presets within the model's window, sends the choice and shows it back from the event", async ({
  page,
}) => {
  const events: OpenCodeEvent[] = []
  const sent: unknown[] = []
  await mockOpenCodeServer(page, {
    directory,
    project: {
      id: projectID,
      worktree: directory,
      vcs: "git",
      name: "composer-context-limit",
      time: { created: 1700000000000, updated: 1700000000000 },
      sandboxes: [],
    },
    provider: {
      all: [
        {
          id: "opencode",
          name: "OpenCode",
          models: {
            "window-model": { id: "window-model", name: "Window Model", limit: { context: 400_000 }, variants: {} },
          },
        },
      ],
      connected: ["opencode"],
      default: { providerID: "opencode", modelID: "window-model" },
    },
    sessions: [
      {
        id: sessionID,
        slug: "composer-context-limit",
        projectID,
        directory,
        title: "Composer context limit",
        version: "dev",
        time: { created: 1700000000000, updated: 1700000000000 },
      },
    ],
    // One exchange of 100k tokens: a quarter of the model's window, half of a 200k cap.
    pageMessages: () => ({
      items: [
        { id: "msg_user_1", type: "user", text: "Hello", time: { created: 1700000000001 } },
        {
          id: "msg_assistant_1",
          type: "assistant",
          agent: "build",
          model: { id: "window-model", providerID: "opencode" },
          time: { created: 1700000000002, completed: 1700000000003 },
          content: [{ type: "text", text: "Hi" }],
          tokens: { input: 90_000, output: 10_000, reasoning: 0, cache: { read: 0, write: 0 } },
        },
      ] satisfies SessionMessageInfo[],
    }),
    events: () => events.splice(0),
  })
  // The server records the cap and answers with the event every client reads it from.
  await page.route("**/api/session/*/context-limit", async (route) => {
    const payload = route.request().postDataJSON() as { limit: { context: number } | null }
    sent.push(payload)
    events.push({
      id: `evt_context_${sent.length}`,
      created: 1700000000000 + sent.length,
      type: "session.context.selected",
      location: { directory },
      durable: { aggregateID: sessionID, seq: sent.length, version: 1 },
      data: { sessionID, ...(payload.limit ? { limit: payload.limit } : {}) },
    } as OpenCodeEvent)
    await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*" } })
  })

  await page.goto(`/server/${base64Encode(server)}/session/${sessionID}`)
  const composer = page.locator('[data-component="composer"]')
  await expectAppVisible(composer)

  // The model's whole window by default; the usage is read against it.
  await expectModelSetting(page, "Context window", "Model maximum · 400k")
  const usage = page.getByRole("button", { name: "View context usage" })
  await usage.hover()
  await expect(page.getByRole("tooltip")).toContainText("25%")
  await page.mouse.move(0, 0)

  const presets = await openModelSetting(page, "Context window")
  await expect(presets.getByRole("radio", { name: /^Model maximum/ })).toBeChecked()
  await expect(presets.getByRole("radio", { name: /^Compact 64k/ })).toBeVisible()
  // 500k does not fit a 400k model.
  await expect(presets.getByRole("radio", { name: /^Large/ })).toHaveCount(0)
  await presets.getByRole("radio", { name: /^Medium 200k/ }).click()

  await expect.poll(() => sent).toEqual([{ limit: { context: 200_000 } }])
  await expectModelSetting(page, "Context window", "Medium · 200k")
  const notice = page.locator('[data-slot="session-timeline-notice"][data-type="context-switched"]')
  await expect(notice).toHaveText(/Context limit: Mid-size, 200k/)
  // The usage is read against the cap now.
  await usage.hover()
  await expect(page.getByRole("tooltip")).toContainText("50%")
  await page.mouse.move(0, 0)

  // Back to the model's window: the server gets no limit.
  const again = await openModelSetting(page, "Context window")
  await again.getByRole("radio", { name: /^Model maximum/ }).click()
  await expect.poll(() => sent.length).toBe(2)
  expect(sent[1]).toEqual({ limit: null })
  await expectModelSetting(page, "Context window", "Model maximum · 400k")
  await expect(notice.last()).toHaveText(/Context limit: Model maximum/)
})
