import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { indexColors, leftoversCleanup, nearestAnsi256, terminalRendererPlan } from "../../src/util/terminal-renderer"

const ssh = { SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22", SSH_TTY: "/dev/pts/0" }

test("a remote session hands its terminal environment to the renderer", () => {
  expect(terminalRendererPlan({ ...ssh, TERM: "xterm-256color" })).toEqual({ remote: true, term: undefined })
  expect(terminalRendererPlan({ SSH_CLIENT: "10.0.0.2 50000 22", TERM: "xterm-256color" }).remote).toBe(true)
  expect(terminalRendererPlan({ MOSH_CONNECTION: "10.0.0.2 60001 10.0.0.1", TERM: "xterm-256color" }).remote).toBe(true)
  expect(terminalRendererPlan({ TERM: "xterm-256color" })).toEqual({ remote: false, term: undefined })
})

test("a terminal that does not announce 24-bit colour is drawn with the 256-colour palette", () => {
  expect(terminalRendererPlan({ ...ssh, TERM: "xterm" }).term).toBe("xterm-256color")
  expect(terminalRendererPlan({ TERM: "screen" }).term).toBe("screen-256color")
  expect(terminalRendererPlan({ TERM: "tmux" }).term).toBe("tmux-256color")
  expect(terminalRendererPlan({}).term).toBe("xterm-256color")
  expect(terminalRendererPlan({ TERM: "" }).term).toBe("xterm-256color")
})

test("a terminal known for 24-bit colour keeps it", () => {
  expect(terminalRendererPlan({ ...ssh, TERM: "xterm", COLORTERM: "truecolor" }).term).toBeUndefined()
  expect(terminalRendererPlan({ TERM: "xterm", COLORTERM: "24bit" }).term).toBeUndefined()
  expect(terminalRendererPlan({ TERM: "xterm", WT_SESSION: "1" }).term).toBeUndefined()
  for (const TERM of ["xterm-kitty", "xterm-ghostty", "alacritty", "foot", "foot-extra", "wezterm", "xterm-direct"])
    expect(terminalRendererPlan({ ...ssh, TERM }).term).toBeUndefined()
})

test("24-bit colours go to the part of the 256-colour palette that looks the same in every terminal", () => {
  expect(nearestAnsi256(128, 128, 128)).toBe(244)
  expect(nearestAnsi256(255, 255, 255)).toBe(231)
  expect(nearestAnsi256(0, 0, 0)).toBe(16)
  expect(nearestAnsi256(10, 10, 10)).toBe(232)
  expect(nearestAnsi256(30, 30, 30)).toBe(234)
  expect(nearestAnsi256(92, 156, 245)).toBe(75)
  expect(nearestAnsi256(255, 0, 0)).toBe(196)
  // The first 16 follow the terminal's own theme and are never chosen.
  for (const [r, g, b] of [
    [128, 0, 0],
    [192, 192, 192],
    [0, 0, 128],
    [255, 255, 0],
  ] as const)
    expect(nearestAnsi256(r, g, b)).toBeGreaterThanOrEqual(16)
})

test("cells of a frame are rewritten to palette colours, keeping what is already not 24-bit", () => {
  const cells = [
    RGBA.fromInts(128, 128, 128),
    RGBA.fromInts(4, 4, 4, 150),
    RGBA.fromIndex(3),
    RGBA.defaultForeground(),
    RGBA.fromInts(128, 128, 128),
  ]
  const plane = new Uint16Array(cells.flatMap((cell) => [...cell.buffer]))
  indexColors(plane)
  const after = cells.map((_, index) => RGBA.fromArray(plane.subarray(index * 4, index * 4 + 4)))
  expect(after.map((cell) => cell.intent)).toEqual(["indexed", "indexed", "indexed", "default", "indexed"])
  expect(after.map((cell) => cell.slot).filter((_, index) => index !== 3)).toEqual([244, 232, 3, 244])
  // The colour itself and its alpha stay: the renderer still blends and compares with them.
  expect(after[1]!.toInts()).toEqual([4, 4, 4, 150])
})

test("a full-screen console wipes what it drew when it ends, in a way that spares a restored screen", () => {
  // Entering the alternate screen again, clearing it and leaving: a terminal that keeps one loses nothing, a terminal
  // without one (the rest is ignored there) gets the console's leftovers cleared.
  expect(leftoversCleanup("alternate-screen")).toBe("\x1b[?1049h\x1b[H\x1b[J\x1b[?1049l")
  // A console that lives in the scrollback leaves its output where it is.
  expect(leftoversCleanup("split-footer")).toBeUndefined()
  expect(leftoversCleanup("main-screen")).toBeUndefined()
})
