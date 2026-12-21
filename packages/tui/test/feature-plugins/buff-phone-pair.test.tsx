/** @jsxImportSource @opentui/solid */
import { testRender } from "@opentui/solid"
import { afterEach, beforeEach, expect, test } from "bun:test"
import type { BuffMobile } from "@opencode/schema/buff-mobile"
import { ConfigProvider } from "../../src/config"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import { adoptLocale } from "../../src/feature-plugins/buff/locale-state"
import { PairDialog } from "../../src/feature-plugins/buff/phone"
import { DialogProvider } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

// Seen live (#1187): on a phone-sized terminal the person read «Open the link on the phone», opened it in a browser
// and got a missing page. The dialog says where the link and the code go, and shows both whole at that width.

const LINK = "https://buff.systems/pair/KYC4khot12UBpPVWNvg49Q"
const offer: BuffMobile.Offer = {
  offerId: "KYC4khot12UBpPVWNvg49Q",
  kind: "code",
  state: "offered",
  link: LINK,
  code: "RG4A-5E8B",
  expiresAt: Math.floor(Date.now() / 1000) + 900,
}

beforeEach(() => adoptLocale("en"))
afterEach(() => adoptLocale("ru"))

test("pairing by link and code on a 48-column terminal: where they go, and both whole", async () => {
  await using temporary = await tmpdir()
  const rpc = {
    offer: async () => offer,
    view: async () => offer,
    cancel: async () => offer,
    confirm: async () => offer,
  } as unknown as Parameters<typeof PairDialog>[0]["rpc"]
  const app = await testRender(
    () => (
      <TestTuiContexts directory={temporary.path} paths={{ state: temporary.path }}>
        <ConfigProvider config={createTuiResolvedConfig()}>
          <ThemeProvider mode="dark" source={emptyThemeSource}>
            <Keymap.Provider>
              <ToastProvider>
                <DialogProvider>
                  <PairDialog rpc={rpc} kind="code" at={() => ({})} onPaired={() => {}} />
                </DialogProvider>
              </ToastProvider>
            </Keymap.Provider>
          </ThemeProvider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 48, height: 24, kittyKeyboard: true },
  )
  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("RG4A 5E8B"))
    const frame = app.captureCharFrame()
    const words = frame.replace(/\s+/g, " ")
    expect(words).toContain("Open Buff on the phone and enter this link and the code there.")
    expect(words).toContain("Opened on the phone, the link takes you to the app.")
    expect(frame.replace(/\s+/g, "")).toContain(LINK)
    expect(frame).toContain("Valid for 1")
  } finally {
    app.renderer.destroy()
  }
})
