import { expect, test } from "../utils/test"
import { base64Encode } from "@opencode/util/encode"
import { mockOpenCodeServer } from "../utils/mock-server"
import { modelControl, openModelSetting } from "../utils/model-control"
import { expectAppVisible } from "../utils/waits"

const directory = "C:/OpenCode/PromptThinkingLevelRegression"
const projectID = "proj_prompt_thinking_level_regression"
const sessionID = "ses_prompt_thinking_level_regression"
const server = `http://${process.env.PLAYWRIGHT_SERVER_HOST ?? "127.0.0.1"}:${process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"}`

test("the thinking is picked from the model's chip, named on it unless default, and by the keyboard", async ({ page }) => {
  await mockOpenCodeServer(page, {
    directory,
    project: {
      id: projectID,
      worktree: directory,
      vcs: "git",
      name: "prompt-thinking-level-regression",
      time: { created: 1700000000000, updated: 1700000000000 },
      sandboxes: [],
    },
    provider: {
      all: [
        {
          id: "opencode",
          name: "OpenCode",
          models: {
            "thinking-model": {
              id: "thinking-model",
              name: "Thinking Model",
              limit: { context: 200_000 },
              variants: { high: {} },
            },
          },
        },
      ],
      connected: ["opencode"],
      default: { providerID: "opencode", modelID: "thinking-model" },
    },
    sessions: [
      {
        id: sessionID,
        slug: "prompt-thinking-level-regression",
        projectID,
        directory,
        title: "Prompt thinking level regression",
        version: "dev",
        time: { created: 1700000000000, updated: 1700000000000 },
      },
    ],
    pageMessages: () => ({ items: [] }),
  })
  await page.goto(`/server/${base64Encode(server)}/session/${sessionID}`)
  const composer = page.locator('[data-component="composer"]')
  const control = modelControl(composer)
  await expectAppVisible(composer)

  // The default thinking is not named on the chip; another one is.
  await expect(control).toHaveText("Thinking Model")
  const levels = await openModelSetting(page, "Thinking mode")
  await expect(levels.getByRole("radio", { name: /^Default/ })).toBeChecked()
  await levels.getByRole("radio", { name: /^High/ }).click()
  await expect(levels).toBeHidden()
  await expect(control).toHaveText("Thinking Model · High")

  // The same by the keyboard: Add, the work mode and the permissions, then the chip.
  await composer.getByRole("textbox", { name: "Prompt", exact: true }).click()
  await page.keyboard.press("Tab")
  await expect(composer.getByRole("button", { name: "Add images and files" })).toBeFocused()
  for (let i = 0; i < 4 && !(await control.evaluate((element) => element === document.activeElement)); i++)
    await page.keyboard.press("Tab")
  await expect(control).toBeFocused()
  await page.keyboard.press("Enter")
  const row = page.getByRole("button", { name: /^Thinking mode/ })
  await expect(row).toContainText("High")
  await row.focus()
  await page.keyboard.press("Enter")
  await expect(levels.getByRole("radio", { name: /^High/ })).toBeChecked()
  await page.keyboard.press("Escape")
  await expect(levels).toBeHidden()
  await expect(control).toBeFocused()

  const back = await openModelSetting(page, "Thinking mode")
  await back.getByRole("radio", { name: /^Default/ }).click()
  await expect(control).toHaveText("Thinking Model")
})
