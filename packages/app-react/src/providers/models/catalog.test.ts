import { expect, test } from "bun:test"
import type { ModelInfo, ProviderInfo } from "@opencode/client/promise"
import { catalogModels, groupModels, normalizeProviderList, paidProviders } from "./catalog"

const provider = (id: string): ProviderInfo => ({ id, name: id.toUpperCase() }) as ProviderInfo
const model = (providerID: string, id: string, released: number, cost = 1, family = "f"): ModelInfo =>
  ({
    id,
    providerID,
    modelID: id,
    name: `${id} (latest)`,
    family,
    status: "active",
    capabilities: { input: ["text"], output: ["text"], tools: true },
    cost: [{ input: cost, output: cost, cache: { read: 0, write: 0 } }],
    limit: { context: 1000, output: 100 },
    time: { released },
    variants: [],
  }) as unknown as ModelInfo

test("models of connected providers, named without (latest); the free tier is not paid", () => {
  const now = Date.parse("2026-10-01")
  const catalog = normalizeProviderList(
    [provider("opencode"), provider("anthropic")],
    [model("opencode", "free", now, 0), model("anthropic", "old", now - 400 * 864e5), model("anthropic", "new", now)],
  )
  expect(catalogModels(catalog).map((item) => [item.provider.id, item.name, item.latest])).toEqual([
    ["opencode", "free", true],
    ["anthropic", "old", true],
    ["anthropic", "new", true],
  ])
  expect(paidProviders(catalog).map((item) => item.id)).toEqual(["anthropic"])
})

// #1143: every listed model is on; the catalog carries no mark that would switch one off by itself.
test("every model of a connected provider comes through, with no mark of its own", () => {
  const now = Date.parse("2026-10-01")
  const catalog = normalizeProviderList(
    [provider("openrouter")],
    ["a", "b", "c"].map((id) => model("openrouter", id, now)),
  )
  const models = catalogModels(catalog)
  expect(models.map((item) => item.id)).toEqual(["a", "b", "c"])
  expect(models.every((item) => !("named" in item))).toBe(true)
})

test("groups put the well-known providers first and match a search across names and ids", () => {
  const now = Date.parse("2026-10-01")
  const catalog = normalizeProviderList(
    [provider("zeta"), provider("anthropic"), provider("openai")],
    [model("zeta", "z1", now), model("openai", "gpt", now), model("anthropic", "sonnet", now)],
  )
  expect(groupModels(catalogModels(catalog), "").map((group) => group.provider)).toEqual([
    "anthropic",
    "openai",
    "zeta",
  ])
  expect(groupModels(catalogModels(catalog), "son").map((group) => group.items.map((item) => item.id))).toEqual([
    ["sonnet"],
  ])
})
