import type { Platform } from "../../platform/platform"

/**
 * Where a chat plugin's frame opens (#1284). In a browser the window comes from `buff serve`, whose
 * policy forbids inline scripts, and a page written into the window would inherit it: the frame opens
 * the server's empty page instead. The desktop window writes the page into itself.
 */
export const frameUrl = (platform: Platform): { frameUrl?: string } =>
  platform.platform === "web" ? { frameUrl: "/plugin-frame.html" } : {}
