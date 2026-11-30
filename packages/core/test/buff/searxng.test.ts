import { afterEach, beforeEach, describe, expect } from "bun:test"
import { Effect } from "effect"
import { Integration } from "@opencode/core/integration"
import { WebSearch } from "@opencode/core/websearch"
import { BuffSearxng } from "../../src/buff/searxng"
import { host, integrationHost, webSearchHost } from "../plugin/host"
import { requests, resetWebSearchFixture, webSearchIntegrationTest } from "../plugin/websearch-fixture"

// #1006: облачная машина ищет через SearXNG установки — адрес маршрута посредника приходит в
// BUFF_SEARXNG_URL. Ответ SearXNG — JSON `results` со ссылкой, заголовком, текстом и датой.
const BASE = "http://10.0.0.2:4000/run-key/search"
const it = webSearchIntegrationTest
const ID = WebSearch.ID.make("searxng")

const answer = (results: unknown[]) => JSON.stringify({ query: "q", results })

beforeEach(() => {
  process.env.BUFF_SEARXNG_URL = BASE
  resetWebSearchFixture(
    answer([
      { url: "https://effect.website/", title: "Effect", content: "Effect is a TypeScript library", publishedDate: "2026-07-25T00:00:00" },
      { url: "https://github.com/Effect-TS/effect", title: "Effect-TS/effect", content: "", publishedDate: null },
    ]),
  )
})
afterEach(() => {
  delete process.env.BUFF_SEARXNG_URL
})

const start = Effect.gen(function* () {
  const integrations = yield* Integration.Service
  const websearch = yield* WebSearch.Service
  yield* BuffSearxng.Plugin.effect(host({ integration: integrationHost(integrations), websearch: webSearchHost(websearch) }))
  return websearch
})

describe("поиск через SearXNG установки", () => {
  it.effect("спрашивает GET …/search в JSON и отдаёт ссылки с заголовком, текстом и датой", () =>
    Effect.gen(function* () {
      const websearch = yield* start
      expect(yield* websearch.providers()).toContainEqual({ id: ID, name: "SearXNG" })
      const response = yield* websearch.query({ query: "effect typescript", providerID: ID })
      expect(response.results).toEqual([
        { url: "https://effect.website/", title: "Effect", content: "Effect is a TypeScript library", time: { published: Date.parse("2026-07-25T00:00:00") } },
        { url: "https://github.com/Effect-TS/effect", title: "Effect-TS/effect", time: {} },
      ])
      expect(requests.map((r) => r.url)).toEqual([`${BASE}/search?q=effect+typescript&format=json`])
    }),
  )

  it.effect("больше восьми результатов модели не отдаёт", () =>
    Effect.gen(function* () {
      resetWebSearchFixture(answer(Array.from({ length: 20 }, (_, i) => ({ url: `https://e.com/${i}`, title: `t${i}`, content: "c" }))))
      const websearch = yield* start
      expect((yield* websearch.query({ query: "many", providerID: ID })).results).toHaveLength(8)
    }),
  )

  it.effect("предел посредника (429) — ошибка запроса поиска, а не пустой ответ", () =>
    Effect.gen(function* () {
      resetWebSearchFixture("", 429)
      const websearch = yield* start
      expect(yield* websearch.query({ query: "x", providerID: ID }).pipe(Effect.flip)).toBeInstanceOf(WebSearch.RequestError)
    }),
  )

  it.effect("без адреса поисковика провайдера нет", () =>
    Effect.gen(function* () {
      delete process.env.BUFF_SEARXNG_URL
      const websearch = yield* start
      expect(yield* websearch.providers()).not.toContainEqual({ id: ID, name: "SearXNG" })
    }),
  )
})
