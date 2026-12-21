import { expect, test } from "bun:test"
import { CliRenderEvents, InputRenderable } from "@opentui/core"
import { once } from "node:events"
import { DialogModelManage } from "../../src/component/dialog-model-manage"
import { model, renderLocal } from "../fixture/local"
import { json } from "../fixture/tui-client"

type Choice = { providerID: string; modelID: string; visibility: string; at?: number }

// #1203: the console chooses which models are shown, as the window does.
test("space hides one model, ctrl+a the whole provider; only what changed is sent", async () => {
  const sent: Choice[][] = []
  await using setup = await renderLocal({
    models: [model("first"), model("second")],
    fetch: async (url, request) => {
      if (url.pathname.endsWith("/buff.model-prefs/prefs"))
        return json({ output: { user: [{ providerID: "provider", modelID: "second", visibility: "hide" }] } })
      if (!url.pathname.endsWith("/buff.model-prefs/setPrefs")) return undefined
      sent.push(((await request.json()) as { input: { user: Choice[] } }).input.user)
      return json({})
    },
  })
  setup.dialog.replace(() => <DialogModelManage />)
  await setup.waitForFrame((frame) => /first.*показана/.test(frame) && /second.*скрыта/.test(frame))
  if (!(setup.renderer.currentFocusedRenderable instanceof InputRenderable))
    await once(setup.renderer, CliRenderEvents.FOCUSED_RENDERABLE)

  setup.mockInput.pressKey(" ")
  await setup.waitForFrame((frame) => /first.*скрыта/.test(frame))
  await setup.waitFor(() => sent.length === 1)
  expect(sent[0]).toEqual([
    { providerID: "provider", modelID: "first", visibility: "hide", at: expect.any(Number) as unknown as number },
  ])

  setup.mockInput.pressKey("a", { ctrl: true })
  await setup.waitForFrame((frame) => /first.*показана/.test(frame) && /second.*показана/.test(frame))
  await setup.waitFor(() => sent.length === 2)
  expect(sent[1]?.map((choice) => [choice.modelID, choice.visibility])).toEqual([
    ["first", "show"],
    ["second", "show"],
  ])
})
