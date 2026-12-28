import { expect, test } from "../utils/test"
import { assistantMessage, setupTimeline, toolPart, userMessage } from "../performance/timeline-stability/fixture"
import { toolGroupLine } from "../utils/tool-group"

// Buff (#469) offers English and Russian only; the Russian dictionary (#472) covers every tool name,
// so the projection is checked fully localized.
for (const locale of ["ru"] as const) {
  test(`projects localized tool names in ${locale}`, async ({ page }) => {
    const ids = [`prt_locale_${locale}_01_read`, `prt_locale_${locale}_02_glob`]
    await setupTimeline(page, {
      messages: [
        userMessage(),
        assistantMessage([
          toolPart(ids[0]!, "read", "completed", { path: "src/a.ts" }),
          toolPart(ids[1]!, "glob", "completed", { path: ".", pattern: "**/*.ts" }),
        ]),
      ],
      locale,
    })

    const group = page.locator(`[data-timeline-part-ids="${ids.join(",")}"]`)
    const names = "Чтение, Поиск в файлах"
    await expect(toolGroupLine(group)).toHaveAccessibleName(new RegExp(`1 шаг · 2 действия · ${names}$`))
    await expect(page.locator("html")).toHaveAttribute("lang", locale)
  })
}
