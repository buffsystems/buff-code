import { createCliRenderer, type CliRenderer, type CliRendererConfig, type ScreenMode } from "@opentui/core"

// The renderer's own default list. It is not exported, and it is dropped as soon as `remote` is set by hand.
const FORWARDED_ENV_KEYS = [
  "TMPDIR",
  "SSH_CONNECTION",
  "SSH_CLIENT",
  "SSH_TTY",
  "MOSH_CONNECTION",
  "TMUX",
  "ZELLIJ",
  "ZELLIJ_SESSION_NAME",
  "ZELLIJ_PANE_ID",
  "TERM",
  "OPENTUI_GRAPHICS",
  "OPENTUI_IMAGE_PROTOCOL",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "TERM_FEATURES",
  "ALACRITTY_SOCKET",
  "ALACRITTY_LOG",
  "COLORTERM",
  "TERMUX_VERSION",
  "VHS_RECORD",
  "OPENTUI_FORCE_WCWIDTH",
  "OPENTUI_FORCE_UNICODE",
  "OPENTUI_FORCE_NOZWJ",
  "OPENTUI_FORCE_EXPLICIT_WIDTH",
  "OPENTUI_NOTIFICATION_PROTOCOL",
  "OPENTUI_NOTIFICATIONS",
  "WT_SESSION",
  "STY",
  "WSL_DISTRO_NAME",
  "WSL_INTEROP",
]

const TRUECOLOR_TERM = /kitty|ghostty|alacritty|foot|wezterm|-direct$/i

/**
 * Buff (#1186): how the renderer must be told about the terminal so that it never sends 24-bit colour to a terminal
 * that cannot read it. Such a terminal reads `38;2;R;G;B` as five separate attributes: text goes black, underlined,
 * inverted. The renderer falls back to 24-bit colour whenever it knows nothing, and over SSH or mosh it ignores the
 * environment altogether, so it knows nothing there.
 *
 * - `remote`: the session is remote, and the renderer has to be handed the environment explicitly.
 * - `term`: the TERM to show the renderer instead of the real one, when nothing announces 24-bit colour and the real
 *   TERM does not announce 256 colours either. The 256-colour palette is read by every terminal in use.
 */
export function terminalRendererPlan(env: Record<string, string | undefined>) {
  const term = env.TERM || "xterm"
  const truecolor =
    env.COLORTERM === "truecolor" ||
    env.COLORTERM === "24bit" ||
    env.WT_SESSION !== undefined ||
    TRUECOLOR_TERM.test(term)
  return {
    remote: [env.SSH_CONNECTION, env.SSH_CLIENT, env.SSH_TTY, env.MOSH_CONNECTION].some((value) => value !== undefined),
    term: truecolor || /256color/i.test(term) ? undefined : `${term}-256color`,
  }
}

const CUBE = [0, 95, 135, 175, 215, 255]

/**
 * The palette colour closest to a 24-bit one, out of the 240 that every 256-colour terminal draws alike. The first 16
 * follow the terminal's own theme (its "bright black" may be its background), so they are never chosen.
 */
export function nearestAnsi256(r: number, g: number, b: number) {
  const step = (value: number) =>
    CUBE.reduce((best, level, index) => (Math.abs(level - value) < Math.abs(CUBE[best]! - value) ? index : best), 0)
  const cube = [step(r), step(g), step(b)] as const
  const gray = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)))
  const far = (red: number, green: number, blue: number) => (red - r) ** 2 + (green - g) ** 2 + (blue - b) ** 2
  const level = 8 + gray * 10
  return far(level, level, level) <= far(CUBE[cube[0]]!, CUBE[cube[1]]!, CUBE[cube[2]]!)
    ? 232 + gray
    : 16 + 36 * cube[0] + 6 * cube[1] + cube[2]
}

/**
 * Marks every 24-bit colour of a frame's colour plane as its palette colour. A cell is four 16-bit values: red, green,
 * blue and alpha in the low bytes; in the high bytes of the first two, the palette slot and the kind of colour
 * (0 — 24-bit, 1 — palette, 2 — the terminal's default).
 */
export function indexColors(plane: Uint16Array) {
  // Neighbouring cells mostly share a colour: the last answer is kept.
  let last = -1
  let slot = 0
  for (let cell = 0; cell < plane.length; cell += 4) {
    if (plane[cell + 1]! >>> 8 !== 0) continue
    const r = plane[cell]! & 255
    const g = plane[cell + 1]! & 255
    const b = plane[cell + 2]! & 255
    const key = (r << 16) | (g << 8) | b
    if (key !== last) slot = nearestAnsi256(r, g, b)
    last = key
    plane[cell] = r | (slot << 8)
    plane[cell + 1] = g | (1 << 8)
  }
}

/**
 * Buff (#1188): what to write once a renderer is gone, so that nothing it drew stays on screen. Leaving the alternate
 * screen is all the renderer does, and a terminal without one (mosh, tmux with it switched off) ignores that: the
 * shell prompt landed on top of the logo and the input box. Entering the alternate screen again, clearing and leaving
 * clears exactly that terminal; one that has an alternate screen clears only it and shows the restored screen as before.
 */
export function leftoversCleanup(mode: ScreenMode) {
  return mode === "alternate-screen" ? "\x1b[?1049h\x1b[H\x1b[J\x1b[?1049l" : undefined
}

export async function createTerminalRenderer(config: CliRendererConfig) {
  const created: { renderer?: CliRenderer } = {}
  const renderer = await startRenderer({
    ...config,
    // Runs after the renderer has restored the terminal, on every way out: a key, a command, a signal, an error.
    onDestroy: () => {
      config.onDestroy?.()
      const cleanup = created.renderer && leftoversCleanup(created.renderer.screenMode)
      if (cleanup) (config.stdout ?? process.stdout).write(cleanup)
    },
  })
  created.renderer = renderer
  // Every view that follows the terminal's size listens to the renderer; more than ten of them is the normal state,
  // not a leak. The runtime's warning about it went to the terminal and was drawn across the console.
  renderer.setMaxListeners(0)
  renderer.addPostProcessFn((buffer) => {
    const capabilities = renderer.capabilities
    if (!capabilities?.ansi256 || capabilities.rgb) return
    indexColors(buffer.buffers.fg)
    indexColors(buffer.buffers.bg)
  })
  return renderer
}

function startRenderer(config: CliRendererConfig) {
  const plan = terminalRendererPlan(process.env)
  const options = plan.remote ? { ...config, remote: true, forwardEnvKeys: FORWARDED_ENV_KEYS } : config
  if (!plan.term) return createCliRenderer(options)
  // The renderer copies the environment while it is constructed, before its first await, so the real TERM is back
  // before anything else can read it.
  const term = process.env.TERM
  process.env.TERM = plan.term
  const renderer = createCliRenderer(options)
  if (term === undefined) delete process.env.TERM
  else process.env.TERM = term
  return renderer
}
