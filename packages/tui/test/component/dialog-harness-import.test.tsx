/** @jsxImportSource @opentui/solid */
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import type { JSX } from "solid-js"
import { DialogHarnessOfferView, DialogHarnessResultView } from "../../src/component/dialog-harness-import"
import { ConfigProvider } from "../../src/config"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import { DialogProvider } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

// Buff (#1138): what will not come over whole is said in the console too — beside the item in the
// offer, and again in the result.

const NOTE = "${ACME_HTTP_KEY:-team} written as «team»"

async function frameOf(view: () => JSX.Element, wanted: string) {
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
    { width: 120, height: 30, kittyKeyboard: true },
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
