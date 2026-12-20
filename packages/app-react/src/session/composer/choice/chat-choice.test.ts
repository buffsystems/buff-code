import { describe, expect, test } from "bun:test"
import type { Selection } from "../models/selection"
import { chatChoice, type ChoiceInput } from "./chat-choice"
import type { WorkChoice } from "./work-mode"

const model = (provider: string, id: string, name: string, context = 200_000, assumed = false) => ({
  id,
  name,
  provider: { id: provider, name: provider === "anthropic" ? "Anthropic" : "OpenRouter" },
  limit: { context, assumed },
})
const sonnet = model("anthropic", "sonnet", "Sonnet")
const flash = model("openrouter", "flash", "Flash", 1_000_000)

function selection(over: Record<string, unknown> = {}) {
  return {
    model: sonnet,
    variant: undefined,
    variants: ["low", "high"],
    agents: [{ name: "build" }, { name: "plan" }, { name: "setup" }, { name: "review" }],
    agent: { name: "build" },
    agentsVisible: true,
    listed: [flash, sonnet],
    paid: true,
    loading: false,
    ...over,
  } as unknown as Selection
}

function input(over: Partial<ChoiceInput> = {}) {
  const calls: unknown[][] = []
  const log =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push([name, ...args])
  return {
    calls,
    input: {
      selection: selection(),
      agentName: (name: string) => (name === "build" ? "Work" : name),
      hint: (model: { provider: { name: string } }) => model.provider.name,
      on: {
        model: log("model"),
        variant: log("variant"),
        context: log("context"),
        signIn: log("signIn"),
        choose: log("choose"),
        manage: log("manage"),
      },
      ...over,
    } satisfies ChoiceInput,
  }
}

describe("the window's chat choice (#1074)", () => {
  test("a Claude Code model (#1174): no agents, no work modes, no context cap of Buff Code", () => {
    const claude = { id: "sonnet", name: "Sonnet", provider: { id: "claude-code", name: "Claude Code" }, limit: { context: 200_000 } }
    const work = { work: "work", works: ["work", "plan"], onWork: () => undefined, mode: "ask", onMode: () => undefined, pickAgent: () => undefined }
    const choice = chatChoice(
      input({ context: 64_000, work: work as never, selection: selection({ model: claude, listed: [claude] }) }).input,
    )
    expect(choice.agents).toBeUndefined()
    expect(choice.context).toBeUndefined()
    expect(choice.works).toEqual(["work"])
    expect(choice.mode).toBe("ask")
  })

  test("the listed models from the server, the one in force by id", () => {
    const { input: i, calls } = input()
    const choice = chatChoice(i)
    expect(choice.model).toEqual({ id: "anthropic:sonnet", name: "Sonnet" })
    expect(choice.models?.map((m) => m.id).sort()).toEqual(["anthropic:sonnet", "openrouter:flash"])
    choice.onPickModel?.("openrouter:flash")
    expect(calls).toEqual([["model", { providerID: "openrouter", modelID: "flash" }]])
  })

  test("without a paid provider the chip asks to sign in; while loading it takes no press", () => {
    const { input: i, calls } = input({ selection: selection({ paid: false, loading: true }) })
    const choice = chatChoice(i)
    expect(choice.models).toEqual([])
    expect(choice.modelDisabled).toBe(true)
    choice.onModel?.()
    expect(calls).toEqual([["signIn"]])
  })

  test("the model's thinking modes; the default one picked is no variant", () => {
    const { input: i, calls } = input()
    const choice = chatChoice(i)
    expect(choice.variants).toEqual(["low", "high"])
    expect(choice.variant).toBe("default")
    choice.onPickVariant?.("default")
    choice.onPickVariant?.("high")
    expect(calls).toEqual([
      ["variant", undefined],
      ["variant", "high"],
    ])
    expect(chatChoice(input({ selection: selection({ variants: [] }) }).input).onPickVariant).toBeUndefined()
  })

  test("the context window: the cap in force and the model's window, unless nobody named it", () => {
    expect(chatChoice(input({ context: 64_000 }).input).context).toEqual({ tokens: 64_000, window: 200_000 })
    const assumed = selection({ model: model("x", "y", "Y", 128_000, true) })
    expect(chatChoice(input({ context: 0, selection: assumed }).input).context).toEqual({ tokens: 0 })
    expect(chatChoice(input().input).context).toBeUndefined()
  })

  test("the person's own agents, without the work modes' agents", () => {
    const picked: string[] = []
    const work = {
      work: "work",
      works: ["work", "plan"],
      pickAgent: (name: string) => picked.push(name),
    } as unknown as WorkChoice
    const choice = chatChoice(input({ work }).input)
    expect(choice.agents).toEqual([
      { id: "build", name: "Work" },
      { id: "review", name: "review" },
    ])
    expect(choice.agent).toBe("build")
    choice.onPickAgent?.("review")
    expect(picked).toEqual(["review"])
    expect(choice.works).toEqual(["work", "plan"])
  })

  test("in Plan no agent is marked; with no agents of one's own there is no agent row", () => {
    const plan = selection({ agent: { name: "plan" } })
    expect(chatChoice(input({ selection: plan }).input).agent).toBeUndefined()
    const hidden = selection({ agentsVisible: false })
    expect(chatChoice(input({ selection: hidden }).input).agents).toBeUndefined()
  })

  test("«Manage models» with a paid provider; the chat's details where the window has them", () => {
    const { input: i, calls } = input()
    const choice = chatChoice(i)
    choice.onManageModels?.()
    expect(calls).toEqual([["manage"]])
    expect(choice.onDetails).toBeUndefined()
    expect(chatChoice(input({ selection: selection({ paid: false }) }).input).onManageModels).toBeUndefined()
    const details = () => undefined
    const base = input().input
    expect(chatChoice({ ...base, on: { ...base.on, details } }).onDetails).toBe(details)
  })

  test("a new chat's project rides along", () => {
    const project = { name: "shop", onPress: () => undefined }
    expect(chatChoice(input({ project }).input).project).toBe(project)
  })
})
