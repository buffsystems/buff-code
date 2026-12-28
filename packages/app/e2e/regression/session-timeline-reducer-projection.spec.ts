import { expect, test } from "../utils/test"
import { createTwoFilesPatch } from "diff"
import {
  assistantMessage,
  completedAssistantInfo,
  messageUpdated,
  partUpdated,
  renderedPartID,
  setupTimeline,
  shell,
  toolPart,
  status,
  textPart,
  userMessage,
} from "../performance/timeline-stability/fixture"
import { toolGroupLine } from "../utils/tool-group"

test("reducer-hardening: converges when idle arrives before final part and message completion", async ({ page }) => {
  const textID = "prt_event_order_text"
  const assistant = assistantMessage([textPart(textID, "Partial")], { completed: false })
  const timeline = await setupTimeline(page, { messages: [userMessage(), assistant] })
  await timeline.send(status("busy"))
  await timeline.send(status("idle"))
  await timeline.send(partUpdated(textPart(textID, "Final after early idle")))
  await timeline.send(messageUpdated(completedAssistantInfo(assistant)))

  await expect(page.locator('[data-timeline-row="Thinking"]')).toHaveCount(0)
  await expect(page.locator(`[data-timeline-part-id="${renderedPartID(textID)}"]`)).toContainText(
    "Final after early idle",
  )
})

test("expands a mixed collapsed tool stack without expanding its individual calls", async ({ page }) => {
  const parts = [
    shell("prt_stack_shell_1", "completed", "first"),
    toolPart("prt_stack_explore", "subagent", "completed", {
      agent: "explore",
      description: "Inspect the project",
      prompt: "Explore the project",
    }),
    toolPart("prt_stack_patch", "patch", "completed", { patchText: "Update src/value.ts" }),
    shell("prt_stack_shell_2", "completed", "second"),
  ]
  await setupTimeline(page, { messages: [userMessage(), assistantMessage(parts)] })

  // Buff (#1057): a helper's card stands on its own, so the calls around it are two groups.
  const helper = page.locator(".tool-helper")
  await expect(helper).toContainText("Inspect the project")
  const groups = page.locator('[data-component="collapsed-tool-group"]')
  await expect(groups).toHaveCount(2)
  await expect(groups.first()).toHaveAttribute("data-timeline-part-ids", "prt_stack_shell_1")
  const group = groups.last()
  await expect(group).toHaveAttribute("data-timeline-part-ids", "prt_stack_patch,prt_stack_shell_2")
  const summary = toolGroupLine(group)
  await expect(summary).toHaveAttribute("aria-expanded", "false")
  await expect(summary).toContainText("2 actions")
  await expect(summary).toContainText("Edits, Commands")
  await summary.click()
  await expect(summary).toHaveAttribute("aria-expanded", "true")
  await expect(group.locator('[data-slot="context-tool-group-item"]')).toHaveCount(2)
  await expect(group.locator('[data-timeline-part-id="prt_stack_patch"]')).toBeVisible()
  await expect(group.getByRole("listitem").getByRole("button")).toHaveAttribute("aria-expanded", "false")
  await expect(toolGroupLine(groups.first())).toHaveAttribute("aria-expanded", "false")
})

test("leaves tools expanded by settings outside the collapsed stack", async ({ page }) => {
  const parts = [
    shell("prt_expanded_shell", "completed", "expanded"),
    toolPart("prt_collapsed_patch", "patch", "completed", { patchText: "Update src/value.ts" }),
    toolPart("prt_collapsed_read", "read", "completed", { path: "src/value.ts" }),
  ]
  await setupTimeline(page, {
    messages: [userMessage(), assistantMessage(parts)],
    settings: { shellToolPartsExpanded: true },
  })

  await expect(page.locator('[data-timeline-part-id="prt_expanded_shell"]')).toBeVisible()
  const group = page.locator('[data-timeline-part-ids="prt_collapsed_patch,prt_collapsed_read"]')
  await expect(toolGroupLine(group)).toContainText("2 actions")
  await expect(toolGroupLine(group)).toContainText("Edits, Reading")
  await expect(page.locator('[data-timeline-spacing="tool"]')).toHaveCSS("padding-top", "8px")
})

test("combines follow-up patches into one three-file stack inside Used", async ({ page }) => {
  const file = (path: string, before: number, after: number) => ({
    file: path,
    status: "modified",
    additions: 1,
    deletions: 1,
    patch: createTwoFilesPatch(
      path,
      path,
      `export const value = ${before}\n`,
      `export const value = ${after}\n`,
      "",
      "",
      { context: Infinity },
    ),
  })
  const timeline = await setupTimeline(page, {
    messages: [
      userMessage(),
      assistantMessage([
        shell("patch_shell", "completed"),
        toolPart(
          "patch_first",
          "patch",
          "completed",
          {},
          {
            metadata: { files: [file("src/a.ts", 0, 1), file("src/b.ts", 0, 1)] },
          },
        ),
      ]),
    ],
  })
  const group = page.locator('[data-component="collapsed-tool-group"]')
  await toolGroupLine(group).click()
  await expect(group.locator('[data-slot="apply-patch-filename"]')).toHaveText(["a.ts", "b.ts"])
  await timeline.send(
    partUpdated(
      toolPart(
        "patch_next",
        "patch",
        "completed",
        {},
        {
          metadata: { files: [file("src/a.ts", 1, 2), file("src/c.ts", 0, 1)] },
        },
      ),
    ),
  )
  await expect(toolGroupLine(group)).toHaveAttribute(
    "aria-expanded",
    "true",
  )
  await expect(group.locator('[data-component="apply-patch-tool"]')).toHaveCount(1)
  await expect(group.locator('[data-slot="apply-patch-filename"]')).toHaveText(["a.ts", "b.ts", "c.ts"])
})

test("keeps failed search calls and their error cards inside the collapsed stack", async ({ page }) => {
  const parts = [
    toolPart(
      "prt_error_glob",
      "glob",
      "error",
      { path: "C:/Users", pattern: "*.ts" },
      {
        error: "Invalid tool input",
      },
    ),
    toolPart(
      "prt_error_grep",
      "grep",
      "error",
      { path: "C:/Users", pattern: "value" },
      {
        error: "Search timed out after 30 seconds",
      },
    ),
  ]
  await setupTimeline(page, { messages: [userMessage(), assistantMessage(parts)] })

  const group = page.locator('[data-component="collapsed-tool-group"]')
  const summary = toolGroupLine(group)
  await expect(summary).toHaveAttribute("aria-expanded", "false")
  await summary.click()
  // Buff (#1064): a failed search is the shared step row that says so; its error is one press away.
  const steps = group.getByRole("listitem")
  await expect(steps).toHaveCount(2)
  for (const [index, error] of ["Invalid tool input", "Search timed out after 30 seconds"].entries()) {
    const step = steps.nth(index)
    const head = step.getByRole("button").first()
    await expect(head).toContainText("failed")
    await expect(head).toHaveAttribute("aria-expanded", "false")
    await expect(step).not.toContainText(error)
    await head.click()
    await expect(step).toContainText(error)
  }
})
