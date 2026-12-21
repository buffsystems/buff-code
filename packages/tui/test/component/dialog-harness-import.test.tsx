/** @jsxImportSource @opentui/solid */
import { testRender } from "@opentui/solid"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { onMount, type JSX } from "solid-js"
import { DialogHarnessOfferView, DialogHarnessResultView } from "../../src/component/dialog-harness-import"
import { ConfigProvider } from "../../src/config"
import { adoptLocale, currentLocale } from "../../src/feature-plugins/buff/locale-state"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

// Buff (#1138): what will not come over whole is said in the console too — beside the item in the
// offer, and again in the result.

// The words are compared in English; the process language is one for the whole run and goes back afterwards.
const before = currentLocale()
beforeAll(() => adoptLocale("en"))
afterAll(() => adoptLocale(before))

const NOTE = "${ACME_HTTP_KEY:-team} written as «team»"

async function frameOf(view: () => JSX.Element, wanted: string, size = { width: 120, height: 30 }) {
  await using temporary = await tmpdir()
  const app = await testRender(
    () => (
      <TestTuiContexts directory={temporary.path} paths={{ state: temporary.path }}>
        <ConfigProvider config={createTuiResolvedConfig()}>
          <ThemeProvider mode="dark" source={emptyThemeSource}>
            <Keymap.Provider>
              <ToastProvider>
                <DialogProvider>{view()}</DialogProvider>
              </ToastProvider>
            </Keymap.Provider>
          </ThemeProvider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { ...size, kittyKeyboard: true },
  )
  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes(wanted))
    return app.captureCharFrame()
  } finally {
    app.renderer.destroy()
  }
}

test("the offer says under an item what will not come over whole", async () => {
  const frame = await frameOf(
    () => (
      <DialogHarnessOfferView
        offer={{
          scope: "project",
          project: "acme",
          groups: [{ kind: "mcp", items: [{ name: "acme-http", source: "claude", notes: [NOTE] }] }],
        }}
        expanded={["mcp"]}
        onMove={() => {}}
        onDecline={() => {}}
      />
    ),
    "acme-http",
  )
  expect(frame).toContain(NOTE)
})

test("the result names what came over not whole", async () => {
  const frame = await frameOf(
    () => (
      <DialogHarnessResultView
        scope="project"
        groups={[{ kind: "mcp", moved: 1, already: 0, skipped: [], notes: [{ name: "acme-http", reason: NOTE }] }]}
      />
    ),
    "acme-http",
  )
  expect(frame).toContain(`acme-http — ${NOTE}`)
})

// Seen live (#1189): on first start the offer «looked like a glitch». On a 24-row terminal its two answers were below
// the fold of a six-row list, the lines under the groups were cut with «…» on a narrow one, and «Settings → Import»
// named a place the console does not have.
const Offer = () => (
  <DialogHarnessOfferView
    offer={{
      scope: "machine",
      groups: [
        { kind: "mcp", items: [{ name: "notes", source: "claude" }] },
        {
          kind: "commands",
          items: [
            { name: "deploy", source: "claude" },
            { name: "reviewer", source: "claude" },
          ],
        },
        { kind: "works", items: [{ name: "CLAUDE.md", source: "claude" }] },
      ],
    }}
    onMove={() => {}}
    onDecline={() => {}}
  />
)

/** Opened the way the console opens it: in the dialog layer, over the screen. */
function firstRun() {
  const dialog = useDialog()
  onMount(() => dialog.replace(() => <Offer />))
  return <box />
}

for (const size of [
  { width: 48, height: 24 },
  { width: 80, height: 24 },
  { width: 120, height: 40 },
])
  test(`the first-run offer on ${size.width}×${size.height}: the question, what comes over, both answers, how to ask again`, async () => {
    const frame = await frameOf(firstRun, "MCP servers", size)
    // «esc» closes the title's first line.
    const words = frame.replace("esc", "").replace(/\s+/g, " ")
    expect(words).toContain("Bring over your Claude Code and Codex setup?")
    for (const row of [
      "[x] MCP servers",
      "[x] Commands and agents",
      "Already works",
      "Bring over ",
      "Don’t bring over",
    ])
      expect(frame).toContain(row)
    expect(words).toContain("/import")
    expect(words).not.toContain("Settings → Import")
    expect(frame).not.toContain("…")
    // Nothing is pushed off the screen: the first and the last line of the dialog are both there.
    expect(frame.split("\n").length).toBeLessThanOrEqual(size.height + 1)
    expect(frame).toContain("esc")
    expect(frame.split("\n").findIndex((line) => line.includes("Bring over your"))).toBeGreaterThanOrEqual(1)
    expect(words).toContain("space tick")
  })

test("more groups than a 48×24 terminal holds: the list scrolls, the question and the hints stay", async () => {
  const kinds = ["mcp", "commands", "claudeInstructions", "instructions", "memory", "claudeMemory", "projects"] as const
  function many() {
    const dialog = useDialog()
    onMount(() =>
      dialog.replace(() => (
        <DialogHarnessOfferView
          offer={{
            scope: "machine",
            groups: kinds.map((kind) => ({ kind, items: [{ name: "one", source: "claude" }] })),
          }}
          expanded={[...kinds]}
          onMove={() => {}}
          onDecline={() => {}}
        />
      )),
    )
    return <box />
  }
  const frame = await frameOf(many, "MCP servers", { width: 48, height: 24 })
  expect(frame.replace("esc", "").replace(/\s+/g, " ")).toContain("Bring over your Claude Code and Codex setup?")
  expect(frame).toContain("To do it later, type /import")
  expect(frame).toContain("[x] MCP servers")
  expect(frame).toContain("enter show / hide")
})
