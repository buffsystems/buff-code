/** @jsxImportSource @opentui/solid */
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { onMount, Show } from "solid-js"
import { DataProvider, useData, type FormWithLocation } from "../../../src/context/data"
import { ClientProvider } from "../../../src/context/client"
import { ThemeProvider } from "../../../src/context/theme"
import { Keymap } from "../../../src/context/keymap"
import { ConfigProvider } from "../../../src/config"
import { ToastProvider } from "../../../src/ui/toast"
import { emptyThemeSource, tmpdir } from "../../fixture/fixture"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createApi, createEventStream, createFetch, json } from "../../fixture/tui-client"

async function mountForm(
  root: string,
  width = 80,
  fields?: FormWithLocation["fields"],
  height = 20,
  clipboardText?: string,
  response?: { reply?: 404 | 409; cancel?: 404 | 409; syncFailure?: boolean; held?: Promise<Response> },
  metadata?: FormWithLocation["metadata"],
) {
  const state = path.join(root, "state")
  await mkdir(state, { recursive: true })

  const replies: unknown[] = []
  const cancellations: unknown[] = []
  const copied: string[] = []
  let terminal = false
  let formLists = 0
  const events = createEventStream()
  const config = createTuiResolvedConfig()
  const form = {
    id: "frm_test",
    sessionID: "ses_test",
    title: "Authorization required",
    ...(metadata ? { metadata } : {}),
    fields: fields ?? [
      {
        key: "authorization",
        type: "external",
        url: "https://example.com/authorize",
        title: "Authorize access",
      },
    ],
  } satisfies FormWithLocation
  const failure = (status: 404 | 409) => {
    terminal = true
    return json(
      {
        _tag: status === 404 ? "FormNotFoundError" : "FormAlreadySettledError",
        id: form.id,
        message: status === 404 ? `Form not found: ${form.id}` : `Form already settled: ${form.id}`,
      },
      { status },
    )
  }
  const transport = createFetch((url, request) => {
    if (url.pathname === "/api/session/ses_test/form" && request.method === "GET")
      return response?.syncFailure && formLists++ > 0
        ? json({ message: "Could not refresh forms" }, { status: 500 })
        : json({ data: terminal ? [] : [form] })
    if (url.pathname === "/api/session/ses_test/form/frm_test/reply")
      return request.json().then((answer) => {
        replies.push(answer)
        if (response?.held)
          return response.held.then((held) => {
            terminal = held.ok
            return held
          })
        return response?.reply ? failure(response.reply) : new Response(null, { status: 204 })
      })
    if (url.pathname === "/api/session/ses_test/form/frm_test" && request.method === "DELETE") {
      cancellations.push(true)
      return response?.cancel ? failure(response.cancel) : new Response(null, { status: 204 })
    }
  }, events)
  const { FormPrompt } = await import("../../../src/routes/session/form")

  function CurrentForm() {
    const data = useData()
    onMount(() => void data.session.form.sync(form.sessionID))
    return (
      <Show when={data.session.form.list(form.sessionID)?.[0]} keyed fallback={<text>Composer ready</text>}>
        {(current) => <FormPrompt form={current} />}
      </Show>
    )
  }

  function Harness() {
    return (
      <TestTuiContexts
        directory={root}
        paths={{
          home: root,
          state,
          worktree: root,
        }}
        clipboard={{
          async read() {
            return clipboardText === undefined ? undefined : { data: clipboardText, mime: "text/plain" }
          },
          write(text) {
            copied.push(text)
            return Promise.resolve()
          },
        }}
      >
        <ConfigProvider config={config}>
          <Keymap.Provider>
            <ClientProvider api={createApi(transport.fetch)}>
              <DataProvider directory={process.cwd()}>
                <ThemeProvider mode="dark" source={emptyThemeSource}>
                  <ToastProvider>{response ? <CurrentForm /> : <FormPrompt form={form} />}</ToastProvider>
                </ThemeProvider>
              </DataProvider>
            </ClientProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    )
  }

  const app = await testRender(() => <Harness />, { width, height, kittyKeyboard: true })
  app.renderer.start()
  await app.waitForFrame((frame) => frame.includes("Authorization required"))
  return { app, cancellations, copied, replies }
}

// #1157: «больше не спрашивать» у вопроса о длинном чате — две строки-флажка под ответами.
const longChatFields: FormWithLocation["fields"] = [
  {
    key: "q0",
    type: "string",
    options: [
      { value: "compress", label: "Shorten and continue" },
      { value: "continue", label: "Continue as is" },
    ],
    custom: false,
  },
]

test("the long-chat question sends «don't ask again in this chat» with the picked answer", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, longChatFields, 20, undefined, undefined, {
    kind: "question",
    buffLongChat: true,
    buffLongChatRemember: true,
  })
  try {
    await prompt.app.waitForFrame((frame) => frame.includes("Больше не спрашивать в этом чате"))
    prompt.app.mockInput.pressArrow("down")
    prompt.app.mockInput.pressArrow("down")
    prompt.app.mockInput.pressArrow("down")
    prompt.app.mockInput.pressKey(" ")
    await prompt.app.waitForFrame((frame) => frame.includes("Вернуть вопрос"))
    prompt.app.mockInput.pressArrow("up")
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => !frame.includes("Вернуть вопрос"))
    prompt.app.mockInput.pressArrow("up")
    prompt.app.mockInput.pressArrow("up")
    prompt.app.mockInput.pressEnter()
    await Bun.sleep(50)
    expect(prompt.replies).toEqual([{ answer: { q0: "compress", remember: "chat" } }])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("other questions and older servers show no «don't ask again» and send the answer alone", async () => {
  await using tmp = await tmpdir()
  // A server before #1157 marks the question but would reject «remember».
  const prompt = await mountForm(tmp.path, 80, longChatFields, 20, undefined, undefined, {
    kind: "question",
    buffLongChat: true,
  })
  try {
    expect(prompt.app.captureCharFrame()).not.toContain("Больше не спрашивать")
    prompt.app.mockInput.pressEnter()
    await Bun.sleep(50)
    expect(prompt.replies).toEqual([{ answer: { q0: "compress" } }])
  } finally {
    prompt.app.renderer.destroy()
  }
})

function mountRecoveringForm(root: string, response: { reply?: 404 | 409; cancel?: 404 | 409; syncFailure?: boolean }) {
  return mountForm(
    root,
    80,
    [{ key: "target", type: "string", options: [{ value: "staging", label: "Staging" }] }],
    20,
    undefined,
    response,
  )
}

test("restores the composer when terminal-form revalidation fails", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountRecoveringForm(tmp.path, { reply: 404, syncFailure: true })
  try {
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("Composer ready"))

    expect(prompt.replies).toHaveLength(1)
  } finally {
    prompt.app.renderer.destroy()
  }
})

for (const status of [404, 409] as const) {
  test(`restores the composer after a terminal ${status} reply`, async () => {
    await using tmp = await tmpdir()
    const prompt = await mountRecoveringForm(tmp.path, { reply: status })
    try {
      prompt.app.mockInput.pressEnter()
      await prompt.app.waitForFrame((frame) => frame.includes("Composer ready"))

      expect(prompt.replies).toHaveLength(1)
      expect(prompt.app.captureCharFrame()).not.toContain("Form not found")
      expect(prompt.app.captureCharFrame()).not.toContain("Form already settled")
    } finally {
      prompt.app.renderer.destroy()
    }
  })

  test(`restores the composer after a terminal ${status} cancellation`, async () => {
    await using tmp = await tmpdir()
    const prompt = await mountRecoveringForm(tmp.path, { cancel: status })
    try {
      prompt.app.mockInput.pressEscape()
      await prompt.app.waitForFrame((frame) => frame.includes("Composer ready"))

      expect(prompt.cancellations).toHaveLength(1)
      expect(prompt.app.captureCharFrame()).not.toContain("Form not found")
      expect(prompt.app.captureCharFrame()).not.toContain("Form already settled")
    } finally {
      prompt.app.renderer.destroy()
    }
  })
}

test("requires explicit acknowledgement before submitting an external field", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path)
  try {
    prompt.app.mockInput.pressKey("right")
    await prompt.app.waitForFrame((frame) => frame.includes("(нужно подтверждение)"))
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("Подтвердите внешнее действие"))
    expect(prompt.replies).toEqual([])

    prompt.app.mockInput.pressKey("left")
    prompt.app.mockInput.pressKey("c")
    await prompt.app.waitForFrame((frame) => frame.includes("нажмите enter для подтверждения"))
    expect(prompt.copied).toEqual(["https://example.com/authorize"])
    expect(prompt.replies).toEqual([])

    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("Подтверждено"))
    expect(prompt.replies).toEqual([])

    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.replies.length === 1)
    expect(prompt.replies).toEqual([{ answer: { authorization: true } }])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("includes external acknowledgements in progress", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 32)
  try {
    expect(prompt.app.captureCharFrame()).toContain("0/1")
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("shows a compact confirmation summary", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      default: ["staging"],
    },
  ])
  try {
    prompt.app.mockInput.pressArrow("right")
    await prompt.app.waitForFrame((frame) => frame.includes("enter отправить"))

    const frame = prompt.app.captureCharFrame()
    expect(frame).not.toContain("Просмотр")
    expect(frame).not.toContain("Submit answers")

    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.replies.length === 1)
    expect(prompt.replies).toEqual([{ answer: { targets: ["staging"] } }])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("confirmation fits wrapped answers before offering scroll", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(
    tmp.path,
    48,
    [
      {
        key: "targets",
        title: "Include",
        type: "multiselect",
        options: [
          {
            value: "a very long selected deliverable that wraps",
            label: "A very long selected deliverable that wraps",
          },
        ],
        default: ["a very long selected deliverable that wraps"],
      },
      {
        key: "priority",
        title: "Priority",
        type: "multiselect",
        options: [{ value: "now", label: "Now" }],
        default: ["now"],
      },
    ],
    40,
  )
  try {
    expect(prompt.app.captureCharFrame()).toContain("Include  Priority  Отправить")
    prompt.app.mockInput.pressArrow("right")
    prompt.app.mockInput.pressArrow("right")
    await prompt.app.waitForFrame((frame) => frame.includes("Priority: Now") && frame.includes("enter отправить"))

    const frame = prompt.app.captureCharFrame()
    expect(frame).not.toContain("↑↓ прокрутка")
    const lines = frame.split("\n")
    expect(lines.findIndex((line) => line.includes("enter отправить"))).toBeLessThan(20)
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("pasting on a custom choice opens its editor without submitting", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "target",
      type: "string",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
    },
  ])
  try {
    await prompt.app.mockInput.pasteBracketedText("production\nwest")
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.plainText === "production\nwest")

    await prompt.app.waitForFrame((frame) => frame.includes("production"))
    expect(prompt.app.captureCharFrame()).not.toContain("Введите свой ответ")
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("pasting in an active custom editor inserts at the cursor", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "target",
      type: "string",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
    },
  ])
  try {
    prompt.app.mockInput.pressArrow("down")
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor !== null)
    await prompt.app.mockInput.typeText("prodwest")
    const editor = prompt.app.renderer.currentFocusedEditor
    if (editor) editor.cursorOffset = 4

    await prompt.app.mockInput.pasteBracketedText("uction ")
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.plainText === "production west")
    await prompt.app.mockInput.typeText("!")

    expect(prompt.app.renderer.currentFocusedEditor?.plainText).toBe("production !west")
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("clipboard shortcut opens a custom choice editor without submitting", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(
    tmp.path,
    80,
    [
      {
        key: "target",
        type: "string",
        options: [{ value: "staging", label: "Staging" }],
        custom: true,
      },
    ],
    20,
    "production\nwest",
  )
  try {
    prompt.app.mockInput.pressKey("v", { ctrl: true })
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.plainText === "production\nwest")

    await prompt.app.waitForFrame((frame) => frame.includes("production"))
    expect(prompt.app.captureCharFrame()).not.toContain("Введите свой ответ")
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("typing a custom multiselect answer selects it before commit", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
      minItems: 1,
    },
  ])
  try {
    prompt.app.mockInput.pressArrow("down")
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor !== null)
    await prompt.app.mockInput.typeText("production")
    await prompt.app.waitForFrame((frame) => frame.includes("[✓] production"))

    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("up leaves a custom editor only from its first visual line", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
    },
  ])
  try {
    prompt.app.mockInput.pressArrow("down")
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor !== null)
    const editor = prompt.app.renderer.currentFocusedEditor
    editor?.setText("production\nwest")
    if (editor) editor.cursorOffset = editor.plainText.length
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.visualCursor.visualRow === 1)

    prompt.app.mockInput.pressArrow("up")
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.visualCursor.visualRow === 0)
    expect(prompt.app.renderer.currentFocusedEditor).not.toBeNull()

    prompt.app.mockInput.pressArrow("up")
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor === null)
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("[✓] Staging"))
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("typing on the highlighted custom option opens it without losing burst input", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
    },
  ])
  try {
    prompt.app.mockInput.pressArrow("down")
    await prompt.app.mockInput.typeText("production target")
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.plainText === "production target")
    await prompt.app.waitForFrame((frame) => frame.includes("[✓] production target"))

    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("enter on an empty custom multiselect option clearly enters editing", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
      minItems: 1,
    },
  ])
  try {
    prompt.app.mockInput.pressArrow("down")
    await prompt.app.waitForFrame((frame) => frame.includes("enter изменить"))

    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor !== null)
    await prompt.app.waitForFrame((frame) => frame.includes("[✓] Введите свой ответ") && frame.includes("enter готово"))
    expect(prompt.app.captureCharFrame()).toContain("esc закрыть")
    expect(prompt.app.captureCharFrame()).not.toContain("↑↓ ")

    prompt.app.mockInput.pressEscape()
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor === null)
    await prompt.app.waitForFrame((frame) => frame.includes("[ ] Введите свой ответ"))

    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor !== null)
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor === null)
    await prompt.app.waitForFrame((frame) => frame.includes("[ ] Введите свой ответ"))
    expect(prompt.app.captureCharFrame()).not.toContain("Выберите не меньше")

    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("defers multiselect validation until submission", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      required: true,
      minItems: 1,
    },
    {
      key: "priority",
      type: "multiselect",
      options: [{ value: "now", label: "Now" }],
    },
  ])
  try {
    prompt.app.mockInput.pressEnter()
    prompt.app.mockInput.pressEnter()
    prompt.app.mockInput.pressArrow("right")
    await prompt.app.waitForFrame((frame) => frame.includes("[ ] Now"))
    expect(prompt.app.captureCharFrame()).not.toContain("Выберите хотя бы один вариант")

    prompt.app.mockInput.pressArrow("right")
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("Выберите хотя бы один вариант"))
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("submits an optional empty multiselect as an omitted answer", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      minItems: 1,
    },
    {
      key: "priority",
      type: "multiselect",
      options: [{ value: "now", label: "Now" }],
      default: ["now"],
    },
  ])
  try {
    prompt.app.mockInput.pressEnter()
    prompt.app.mockInput.pressEnter()
    prompt.app.mockInput.pressArrow("right")
    prompt.app.mockInput.pressArrow("right")
    prompt.app.mockInput.pressEnter()

    await prompt.app.waitFor(() => prompt.replies.length === 1)
    expect(prompt.replies).toEqual([{ answer: { priority: ["now"] } }])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("typing a custom single-select answer selects it without submitting", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "target",
      type: "string",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
    },
  ])
  try {
    prompt.app.mockInput.pressArrow("down")
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor !== null)
    await prompt.app.mockInput.typeText("production")
    await prompt.app.waitForFrame((frame) => frame.includes("production"))

    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

// Several own answers (#765, #776): a committed custom answer becomes a checked row of the list,
// and the custom field below is empty again for the next one.
test("committing a custom multiselect answer adds it as a checked row and empties the custom field", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
    },
  ])
  try {
    await prompt.app.mockInput.pasteBracketedText("production")
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.plainText === "production")
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("2. [✓] production"))

    const frame = prompt.app.captureCharFrame()
    expect(frame).toContain("3. [ ] Введите свой ответ")
    expect(frame).not.toContain("4.")
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("text fields retain default paste behavior", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [{ key: "notes", type: "string" }])
  try {
    await prompt.app.mockInput.pasteBracketedText("normal paste")

    expect(prompt.app.renderer.currentFocusedEditor?.plainText).toBe("normal paste")
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("ctrl+c clears a text field before cancelling its form", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [{ key: "notes", type: "string" }])

  try {
    await prompt.app.mockInput.typeText("draft answer")
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.plainText === "draft answer")

    prompt.app.mockInput.pressKey("c", { ctrl: true })
    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor?.plainText === "")
    expect(prompt.cancellations).toEqual([])

    prompt.app.mockInput.pressKey("c", { ctrl: true })
    await prompt.app.waitFor(() => prompt.cancellations.length === 1)
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("pasting on a choice without custom answers does not open an editor", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "target",
      type: "string",
      options: [{ value: "staging", label: "Staging" }],
    },
  ])
  try {
    await prompt.app.mockInput.pasteBracketedText("production")

    expect(prompt.app.renderer.currentFocusedEditor).toBeNull()
    expect(prompt.app.captureCharFrame()).not.toContain("production")
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("space toggles the selected multiselect option", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [
        { value: "staging", label: "Staging" },
        { value: "production", label: "Production" },
      ],
    },
  ])
  try {
    prompt.app.mockInput.pressKey(" ")
    await prompt.app.waitForFrame((frame) => frame.includes("[✓] Staging"))
    expect(prompt.replies).toEqual([])

    prompt.app.mockInput.pressKey(" ")
    await prompt.app.waitForFrame((frame) => frame.includes("[ ] Staging"))
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("keeps a visible space between a multiselect marker and wrapped label", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 58, [
    {
      key: "targets",
      type: "multiselect",
      options: [
        {
          value: "responsive verification across narrow and wide terminal layouts",
          label: "Responsive verification across narrow and wide terminal layouts",
        },
      ],
      default: ["responsive verification across narrow and wide terminal layouts"],
    },
  ])
  try {
    expect(prompt.app.captureCharFrame()).toContain("[✓] Responsive verification")
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("space activates the custom multiselect option", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "targets",
      type: "multiselect",
      options: [{ value: "staging", label: "Staging" }],
      custom: true,
    },
  ])
  try {
    prompt.app.mockInput.pressArrow("down")
    prompt.app.mockInput.pressKey(" ")

    await prompt.app.waitFor(() => prompt.app.renderer.currentFocusedEditor !== null)
    await prompt.app.waitForFrame((frame) => frame.includes("[✓] Введите свой ответ"))
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("space does not select a single-choice option", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [
    {
      key: "target",
      type: "string",
      options: [{ value: "staging", label: "Staging" }],
    },
  ])
  try {
    prompt.app.mockInput.pressKey(" ")
    expect(prompt.app.captureCharFrame()).not.toContain("Staging ✓")
    expect(prompt.replies).toEqual([])
  } finally {
    prompt.app.renderer.destroy()
  }
})

// #1240: the form covers what the agent wrote before it asked — folded, it leaves that to be read.
test("a folded form keeps its answers and takes no key as an answer or a refusal", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, twoQuestions, 20, undefined, {
    held: Promise.resolve(new Response(null, { status: 204 })),
  })
  try {
    await prompt.app.waitForFrame((frame) => frame.includes("Red") && frame.includes("свернуть"))
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("Big"))
    prompt.app.mockInput.pressKey("n", { ctrl: true })
    await prompt.app.waitForFrame((frame) => !frame.includes("Big") && frame.includes("Вопрос 2 из 2 · Size"))
    prompt.app.mockInput.pressKey("1")
    prompt.app.mockInput.pressTab()
    await Bun.sleep(50)
    prompt.app.mockInput.pressEscape()
    await prompt.app.waitForFrame((frame) => frame.includes("Big"))
    expect(prompt.cancellations).toEqual([])
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("Color: Red") && frame.includes("Size: Big"))
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame((frame) => frame.includes("Composer ready"))
    expect(prompt.replies).toEqual([{ answer: { q0: "red", q1: "big" } }])
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("text being typed is there when the folded form opens, and typing goes on", async () => {
  await using tmp = await tmpdir()
  const prompt = await mountForm(tmp.path, 80, [{ key: "name", type: "string", title: "Name" }])
  try {
    await prompt.app.waitForFrame((frame) => frame.includes("Name"))
    await prompt.app.mockInput.typeText("abc")
    await prompt.app.waitForFrame((frame) => frame.includes("abc"))
    prompt.app.mockInput.pressKey("n", { ctrl: true })
    await prompt.app.waitForFrame((frame) => !frame.includes("abc") && frame.includes("развернуть"))
    await prompt.app.mockInput.typeText("lost")
    prompt.app.mockInput.pressKey("n", { ctrl: true })
    await prompt.app.waitForFrame((frame) => frame.includes("abc"))
    await prompt.app.mockInput.typeText("d")
    await prompt.app.waitForFrame((frame) => frame.includes("abcd"))
    expect(prompt.app.captureCharFrame()).not.toContain("lost")
  } finally {
    prompt.app.renderer.destroy()
  }
})

// #1236: the last question is answered — the form says «sending» until the server takes the answer.
const twoQuestions: FormWithLocation["fields"] = [
  { key: "q0", type: "string", title: "Color", options: [{ value: "red", label: "Red" }] },
  { key: "q1", type: "string", title: "Size", options: [{ value: "big", label: "Big" }] },
]

async function answerBoth(root: string, held: Promise<Response>) {
  const prompt = await mountForm(root, 80, twoQuestions, 20, undefined, { held })
  await prompt.app.waitForFrame((frame) => frame.includes("Red"))
  prompt.app.mockInput.pressEnter()
  await prompt.app.waitForFrame((frame) => frame.includes("Big"))
  prompt.app.mockInput.pressEnter()
  await prompt.app.waitForFrame((frame) => frame.includes("Color: Red"))
  prompt.app.mockInput.pressEnter()
  await prompt.app.waitForFrame((frame) => frame.includes("Отправляем ответ"))
  return prompt
}

test("while the answer is on its way the form neither returns to the first question nor sends twice", async () => {
  await using tmp = await tmpdir()
  const held = Promise.withResolvers<Response>()
  const prompt = await answerBoth(tmp.path, held.promise)
  try {
    prompt.app.mockInput.pressTab()
    prompt.app.mockInput.pressEnter()
    prompt.app.mockInput.pressEscape()
    await Bun.sleep(50)
    await prompt.app.renderOnce()
    const frame = prompt.app.captureCharFrame()
    expect(frame).toContain("Отправляем ответ")
    expect(frame).not.toContain("Red")
    expect(prompt.replies).toEqual([{ answer: { q0: "red", q1: "big" } }])
    expect(prompt.cancellations).toEqual([])
    held.resolve(new Response(null, { status: 204 }))
    await prompt.app.waitForFrame((next) => next.includes("Composer ready"))
  } finally {
    prompt.app.renderer.destroy()
  }
})

test("an answer that did not go brings the review back with the answers as they were", async () => {
  await using tmp = await tmpdir()
  const held = Promise.withResolvers<Response>()
  const prompt = await answerBoth(tmp.path, held.promise)
  try {
    held.resolve(json({ message: "No way through" }, { status: 500 }))
    const frame = await prompt.app.waitForFrame((next) => next.includes("Color: Red"))
    expect(frame ?? prompt.app.captureCharFrame()).toContain("Size: Big")
    prompt.app.mockInput.pressEnter()
    await prompt.app.waitForFrame(() => prompt.replies.length === 2)
  } finally {
    prompt.app.renderer.destroy()
  }
})
