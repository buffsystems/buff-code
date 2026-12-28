import { expect, type Locator, type Page } from "@playwright/test"

/**
 * Buff (#1074): the model and what it runs with are one chip in the composer's row, spoken as
 * «Model and thinking: <model> · <thinking>» (the default thinking is not named). It opens a panel:
 * the models, then a row per setting — the thinking, the context window — opening its options.
 */
export const modelControl = (scope: Page | Locator) => scope.getByRole("button", { name: /^Model and thinking: / })

/** Opens the chip's panel on the options of one setting; the row says the value in force. */
export async function openModelSetting(page: Page, name: "Thinking mode" | "Context window") {
  await modelControl(page).click()
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click()
  const options = page.getByRole("radiogroup", { name })
  await expect(options).toBeVisible()
  return options
}

/** What the panel says is in force for one setting. */
export async function expectModelSetting(page: Page, name: "Thinking mode" | "Context window", value: string) {
  await modelControl(page).click()
  await expect(page.getByRole("button", { name: new RegExp(`^${name}`) })).toContainText(value)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: new RegExp(`^${name}`) })).toBeHidden()
}
