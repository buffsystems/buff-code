import type { Locator, Page } from "@playwright/test"

/**
 * A group's own line (#1064): the design system's «Worked for 2s · 1 step · 4 actions · Reading»,
 * the same on the web, the phone and here. Its words are the shared chat logic's; specs of the
 * window's behaviour take the line itself and name only the part they are about.
 */
export function toolGroupLine(group: Locator | Page): Locator {
  return group.locator(".ui-activity__line").first()
}
