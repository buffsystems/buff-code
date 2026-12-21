// Видимость моделей (#743, #1143): каждая модель из списка провайдера включена; выключена только та,
// которую человек выключил сам, и эта отметка остаётся.
import { describe, expect, test } from "bun:test"
import { BuffModelPrefs } from "../src/buff-model-prefs.js"

const model = (providerID: string, modelID: string) => ({ providerID, modelID })
const ids = (models: readonly { modelID: string }[]) => models.map((item) => item.modelID)

describe("merge (#1203)", () => {
  const at = (modelID: string, visibility: "show" | "hide", at?: number) => ({
    providerID: "a",
    modelID,
    visibility,
    ...(at === undefined ? {} : { at }),
  })

  test("the later choice stands, whichever side made it", () => {
    expect(BuffModelPrefs.merge([at("m", "hide", 2)], [at("m", "show", 1)])).toEqual([at("m", "hide", 2)])
    expect(BuffModelPrefs.merge([at("m", "hide", 1)], [at("m", "show", 2)])).toEqual([at("m", "show", 2)])
    // Made before choices had a time: older than any with one.
    expect(BuffModelPrefs.merge([at("m", "hide", 1)], [at("m", "show")])).toEqual([at("m", "hide", 1)])
    expect(BuffModelPrefs.merge([at("m", "hide")], [at("m", "show")])).toEqual([at("m", "show")])
  })

  test("the choices of both sides are kept; nothing new gives the same list back", () => {
    const kept = [at("a", "hide", 1)]
    expect(BuffModelPrefs.merge(kept, [at("b", "hide", 2)])).toEqual([at("a", "hide", 1), at("b", "hide", 2)])
    expect(BuffModelPrefs.merge(kept, [at("a", "hide", 1)])).toBe(kept)
    expect(BuffModelPrefs.merge(kept, [])).toBe(kept)
  })
})

describe("filter (#1143)", () => {
  test("every model of a provider's list is on, however long the list", () => {
    const openrouter = ["a", "b", "c", "d", "e"].map((id) => model("openrouter", id))
    expect(ids(BuffModelPrefs.filter(openrouter, []))).toEqual(["a", "b", "c", "d", "e"])
  })

  test("a model is off only when the person switched it off; switching it on again brings it back", () => {
    const models = [model("a", "kept"), model("a", "off"), model("a", "back")]
    const shown = BuffModelPrefs.filter(models, [
      { providerID: "a", modelID: "off", visibility: "hide" },
      { providerID: "a", modelID: "back", visibility: "show" },
    ])
    expect(ids(shown)).toEqual(["kept", "back"])
  })

  test("the model in force stays listed even when switched off", () => {
    const models = ["a", "b", "c"].map((id) => model("openrouter", id))
    const off = ["a", "b", "c"].map((modelID) => ({ providerID: "openrouter", modelID, visibility: "hide" as const }))
    expect(ids(BuffModelPrefs.filter(models, off, { providerID: "openrouter", modelID: "b" }))).toEqual(["b"])
  })

  test("visible: on unless switched off", () => {
    expect(BuffModelPrefs.visible(undefined)).toBe(true)
    expect(BuffModelPrefs.visible("show")).toBe(true)
    expect(BuffModelPrefs.visible("hide")).toBe(false)
  })
})
