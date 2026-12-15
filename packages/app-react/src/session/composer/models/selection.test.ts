import { describe, expect, test } from "bun:test"
import type { ModelInfo, ProviderInfo } from "@opencode/client/promise"
import { normalizeProviderList } from "../../../providers/models/catalog"
import { chooseAgent, chooseModel, followServerAgent, resolveSelection, type SelectionInput } from "./selection"

const provider = (id: string) => ({ id, name: id }) as ProviderInfo
const model = (providerID: string, id: string, variants: string[] = [], cost = 1) =>
  ({
    id,
    providerID,
    modelID: id,
    name: id,
    status: "active",
    cost: [{ input: cost, output: cost, cache: { read: 0, write: 0 } }],
    capabilities: { input: ["text"], output: ["text"], tools: true },
    limit: { context: 1000, output: 100 },
    time: { released: Date.now() },
    variants: variants.map((variant) => ({ id: variant })),
  }) as unknown as ModelInfo

const providers = [provider("opencode"), provider("opencode-go")]
const models = [model("opencode", "free", [], 0), model("opencode-go", "go", ["high"])]
const prefs = (recent: { providerID: string; modelID: string }[] = []) => ({
  visibility: () => undefined,
  recent: () => recent,
  variant: () => undefined,
  isReady: () => true,
})
const input = (extra: Partial<SelectionInput> = {}): SelectionInput => ({
  agents: [],
  agentsLoaded: true,
  catalog: normalizeProviderList(providers, models),
  catalogLoaded: true,
  config: [],
  prefs: prefs(),
  showCustomAgents: false,
  ...extra,
})

describe("model selection", () => {
  test("falls back to the recent model, then the first connected one", () => {
    expect(resolveSelection(input()).model?.id).toBe("free")
    expect(resolveSelection(input({ prefs: prefs([{ providerID: "opencode-go", modelID: "go" }]) })).model?.id).toBe("go")
  })

  // #562: without a recent pick, Buff comes first among the connected providers; a recent own one wins.
  test("without a recent pick Buff is the default, a recent own model wins over it", () => {
    const catalog = normalizeProviderList(
      [provider("anthropic"), provider("buff")],
      [model("anthropic", "claude"), model("buff", "tier-1")],
    )
    expect(resolveSelection(input({ catalog })).model?.id).toBe("tier-1")
    const recent = prefs([{ providerID: "anthropic", modelID: "claude" }])
    expect(resolveSelection(input({ catalog, prefs: recent })).model?.id).toBe("claude")
  })

  // #562: no recent pick in this window — the model of the last session (the console's too) wins over
  // the first model of a provider; a recent pick still wins over it.
  test("without a recent pick the last session's model is the default", () => {
    const lastSession = { providerID: "opencode-go", modelID: "go" }
    expect(resolveSelection(input({ lastSession })).model?.id).toBe("go")
    const recent = prefs([{ providerID: "opencode", modelID: "free" }])
    expect(resolveSelection(input({ lastSession, prefs: recent })).model?.id).toBe("free")
    expect(resolveSelection(input({ lastSession: { providerID: "gone", modelID: "x" } })).model?.id).toBe("free")
  })

  test("the session's own model wins over the recent one, a local pick over both", () => {
    const session = { model: { id: "go", providerID: "opencode-go" } }
    expect(resolveSelection(input({ session })).model?.id).toBe("go")
    const scope = { model: { providerID: "opencode", modelID: "free" } }
    expect(resolveSelection(input({ session, scope })).model?.id).toBe("free")
  })

  test("waits for the config before choosing", () => {
    expect(resolveSelection(input({ config: undefined })).model).toBeUndefined()
    expect(resolveSelection(input({ config: undefined })).loading).toBe(true)
  })

  test("a paid provider is any but the free OpenCode tier", () => {
    expect(resolveSelection(input()).paid).toBe(true)
    const free = input({ catalog: normalizeProviderList([provider("opencode")], [model("opencode", "free", [], 0)]) })
    expect(resolveSelection(free).paid).toBe(false)
  })

  test("variants resolve from the pick, and choosing another model drops the variant", () => {
    const scope = { model: { providerID: "opencode-go", modelID: "go" }, variant: "high" }
    const selection = resolveSelection(input({ scope }))
    expect(selection.variants).toEqual(["high"])
    expect(selection.variant).toBe("high")
    expect(chooseModel(selection, scope, { providerID: "opencode", modelID: "free" }).variant).toBeUndefined()
  })

  test("switching agents remembers each agent's model", () => {
    const agent = (name: string) => ({ name, mode: "primary" as const, permission: [], options: {} })
    const selection = resolveSelection(input({ agents: [agent("build"), agent("plan")], showCustomAgents: true }))
    const next = chooseAgent(selection, undefined, "plan")
    expect(next?.agent).toBe("plan")
    expect(next?.choices?.build?.model).toEqual({ providerID: "opencode", modelID: "free" })
  })

  test("an agent the service switched to on its own (an approved plan) replaces the kept one", () => {
    const agent = (name: string) => ({ name, mode: "primary" as const, permission: [], options: {} })
    const kept = { agent: "plan", choices: { build: { model: { providerID: "opencode", modelID: "free" }, variant: null } } }
    const followed = followServerAgent(kept, "build", undefined)
    expect(followed).toEqual({ choices: kept.choices })
    const selection = resolveSelection(
      input({ agents: [agent("build"), agent("plan")], showCustomAgents: true, scope: followed, session: { agent: "build" } }),
    )
    expect(selection.agent?.name).toBe("build")
  })

  test("the composer's own pick stays: the same agent, or a send still waiting for its confirmation", () => {
    const kept = { agent: "plan" }
    expect(followServerAgent(kept, "plan", undefined)).toBe(kept)
    expect(followServerAgent(kept, "build", { agent: "build" })).toBe(kept)
    expect(followServerAgent(undefined, "build", undefined)).toBeUndefined()
    expect(followServerAgent(kept, undefined, undefined)).toBe(kept)
  })
})

// Режимы ИИ (#836): ключ `thinking` в конфиге — предвыбор режима размышлений новой сессии,
// когда ни сессия, ни предпочтение, ни агент его не называют.
// #1143: nothing is switched on by itself — the composer neither lists nor picks a model nobody switched on.
describe("what is switched on (#1143)", () => {
  const many = normalizeProviderList([provider("openrouter")], ["a", "b", "c"].map((id) => model("openrouter", id)))
  const off = (...ids: string[]) => ({
    ...prefs(),
    visibility: (key: { modelID: string }) => (ids.includes(key.modelID) ? ("hide" as const) : undefined),
  })

  test("every listed model is on, and one of them is picked", () => {
    const selection = resolveSelection(input({ catalog: many }))
    expect(selection.listed.map((item) => item.id)).toEqual(["a", "b", "c"])
    expect(selection.model).toBeDefined()
  })

  test("a model switched off is not listed and does not become the default", () => {
    const selection = resolveSelection(input({ catalog: many, prefs: off("a", "b") }))
    expect(selection.listed.map((item) => item.id)).toEqual(["c"])
    expect(selection.model?.id).toBe("c")
  })

  test("a recent model switched off is not a new chat's default", () => {
    const recent = { ...off("a"), recent: () => [{ providerID: "openrouter", modelID: "a" }] }
    expect(resolveSelection(input({ catalog: many, prefs: recent })).model?.id).not.toBe("a")
    const all = { ...off("a", "b", "c"), recent: () => [{ providerID: "openrouter", modelID: "a" }] }
    expect(resolveSelection(input({ catalog: many, prefs: all })).model).toBeUndefined()
  })

  test("the last chat's model, switched off since, is not a new chat's default either", () => {
    const last = { providerID: "openrouter", modelID: "a" }
    expect(resolveSelection(input({ catalog: many, prefs: off("a"), lastSession: last })).model?.id).not.toBe("a")
    expect(resolveSelection(input({ catalog: many, prefs: off("a", "b", "c"), lastSession: last })).model).toBeUndefined()
  })

  test("all switched off: nothing listed, nothing picked, the whole list still known", () => {
    const selection = resolveSelection(input({ catalog: many, prefs: off("a", "b", "c") }))
    expect(selection.listed).toEqual([])
    expect(selection.model).toBeUndefined()
    expect(selection.all).toHaveLength(3)
  })

  test("the model in force stays listed, switched off or not", () => {
    const selection = resolveSelection(
      input({ catalog: many, prefs: off("a", "b", "c"), session: { model: { id: "b", providerID: "openrouter" } } }),
    )
    expect(selection.model?.id).toBe("b")
    expect(selection.listed.map((item) => item.id)).toEqual(["b"])
  })
})

describe("thinking default from config", () => {
  const go = { providerID: "opencode-go", modelID: "go" }
  const config = (thinking: string) => [{ type: "document" as const, info: { thinking } }]
  test("the configured level applies when the model has it and nothing else names one", () => {
    const selection = resolveSelection(input({ config: config("high"), prefs: prefs([go]) }))
    expect(selection.model?.id).toBe("go")
    expect(selection.variant).toBe("high")
  })
  test("a level the model lacks, or an explicit pick, leaves the configured one aside", () => {
    expect(resolveSelection(input({ config: config("xhigh"), prefs: prefs([go]) })).variant).toBeUndefined()
    const picked = resolveSelection(input({ config: config("high"), prefs: prefs([go]), scope: { model: go, variant: null } }))
    expect(picked.variant).toBeUndefined()
  })
})
