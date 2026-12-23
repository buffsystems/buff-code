/** @jsxImportSource @opentui/solid */
import { testRender } from "@opentui/solid"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { onMount, type JSX } from "solid-js"
import { DialogImproveOffer, DialogImprovePick } from "../../src/component/dialog-improve"
import { ConfigProvider } from "../../src/config"
import { sentLine, tryOf } from "../../src/feature-plugins/buff/improve-view"
import { adoptLocale, currentLocale } from "../../src/feature-plugins/buff/locale-state"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { ToastProvider } from "../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

// Buff (#1237): the console's dialogs about handing chats over — answered from the keyboard, whole
// on a small terminal.

const before = currentLocale()
beforeAll(() => adoptLocale("ru"))
afterAll(() => adoptLocale(before))

async function screen(view: () => JSX.Element, wanted: string, size = { width: 100, height: 34 }) {
  const temporary = await tmpdir()
  function Opened() {
    const dialog = useDialog()
    onMount(() => dialog.replace(view))
    return <box />
  }
  const app = await testRender(
    () => (
      <TestTuiContexts directory={temporary.path} paths={{ state: temporary.path }}>
        <ConfigProvider config={createTuiResolvedConfig()}>
          <ThemeProvider mode="dark" source={emptyThemeSource}>
            <Keymap.Provider>
              <ToastProvider>
                <DialogProvider>
                  <Opened />
                </DialogProvider>
              </ToastProvider>
            </Keymap.Provider>
          </ThemeProvider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { ...size, kittyKeyboard: true },
  )
  app.renderer.start()
  await app.waitForFrame((frame) => frame.includes(wanted))
  return {
    app,
    frame: () => app.captureCharFrame(),
    async [Symbol.asyncDispose]() {
      app.renderer.destroy()
      await temporary[Symbol.asyncDispose]()
    },
  }
}

for (const size of [
  { width: 48, height: 30 },
  { width: 80, height: 24 },
  { width: 120, height: 40 },
])
  test(`the offer on ${size.width}×${size.height} is whole: the question, what happens to chats, all three answers`, async () => {
    await using shown = await screen(() => <DialogImproveOffer onAnswer={() => {}} />, "Поможете", size)
    const words = shown.frame().replace("esc", "").replace(/\s+/g, " ")
    for (const text of [
      "Поможете улучшить нашу модель?",
      "Какие чаты отправить, решаете вы.",
      "люди их не читают.",
      "ключи скрываются автоматически.",
      "Не буду делиться",
      "Спросить позже",
      "Поделиться",
    ])
      expect(words).toContain(text)
  })

test("arrows choose the answer, enter gives it", async () => {
  const answers: string[] = []
  await using shown = await screen(() => <DialogImproveOffer onAnswer={(answer) => answers.push(answer)} />, "Поможете")
  shown.app.mockInput.pressEnter()
  await shown.app.waitForFrame(() => answers.length === 1)
  shown.app.mockInput.pressArrow("left")
  shown.app.mockInput.pressEnter()
  await shown.app.waitForFrame(() => answers.length === 2)
  shown.app.mockInput.pressArrow("left")
  shown.app.mockInput.pressEnter()
  await shown.app.waitForFrame(() => answers.length === 3)
  expect(answers).toEqual(["share", "later", "no"])
})

const chat = (id: string, project: string | null, changed = false) => ({
  id,
  title: `Чат ${id}`,
  project,
  updated: new Date(2026, 11, 20, 12).getTime(),
  changed,
})

test("every past chat is ticked; space clears a project whole; the last row counts what goes", async () => {
  const sent: string[][] = []
  await using shown = await screen(
    () => (
      <DialogImprovePick
        chats={[chat("а", "shop"), chat("б", "shop", true), chat("в", "notes"), chat("г", null)]}
        onSend={(ids) => sent.push(ids)}
        onCancel={() => {}}
      />
    ),
    "Какие чаты отправить",
  )
  const first = shown.frame()
  for (const text of ["[x] Все чаты", "[x] shop", "Чат а", "Изменился после отправки · 20 декабря", "[x] notes", "[x] Вне проектов", "Отправить 4 чата"])
    expect(first).toContain(text)
  // A folded project keeps its chats to itself.
  expect(first).not.toContain("Чат в")
  shown.app.mockInput.pressArrow("down")
  shown.app.mockInput.pressKey(" ")
  await shown.app.waitForFrame((frame) => frame.includes("Отправить 2 чата"))
  expect(shown.frame()).toContain("[-] Все чаты")
  expect(shown.frame()).toContain("[ ] shop")
})

test("the state of a chat that was handed over", () => {
  const now = new Date(2026, 11, 22, 20).getTime()
  const at = (day: number) => new Date(2026, 11, day, 14, 20).getTime()
  const one = { id: "a", machine: "m", title: "T" }
  expect(sentLine({ ...one, state: "sent", at: at(21) }, now)).toBe("Отправлен 21 декабря")
  expect(sentLine({ ...one, state: "waiting", at: at(23) }, now)).toBe("Не отправлен, повторим завтра в 14:20")
  expect(sentLine({ ...one, state: "sending", at: null }, now)).toBe("Отправляется…")
  expect(tryOf(at(24), now)).toBe("24 декабря в 14:20")
})
