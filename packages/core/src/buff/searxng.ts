export * as BuffSearxng from "./searxng.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Duration, Effect, Schema, Scope } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"

/**
 * Поиск облачной машины (#1006). Exa и Parallel отвечают 403 (Cloudflare) на адреса
 * дата-центров, где живут машины, — там ищет SearXNG установки. Адрес — маршрут посредника
 * машины в `BUFF_SEARXNG_URL` (секретов в нём нет, предел запросов держит посредник). Нет
 * адреса — нет и провайдера. Провайдера выбирает управляемый конфиг машины, поэтому
 * согласия на сторонний поиск не спрашивают.
 */
export const id = "searxng"
const MAX_RESULTS = 8

const SearchResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      url: Schema.String,
      title: Schema.optional(Schema.NullOr(Schema.String)),
      content: Schema.optional(Schema.NullOr(Schema.String)),
      publishedDate: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
})

export const Plugin = define<HttpClient.HttpClient | Scope.Scope>({
  id: "buff.websearch.searxng",
  effect: Effect.fn("BuffSearxng.Plugin")(function* (ctx) {
    const base = process.env.BUFF_SEARXNG_URL?.trim().replace(/\/+$/, "")
    if (!base) return
    const http = yield* HttpClient.HttpClient
    yield* ctx.websearch.transform((editor) => {
      editor.add({
        id,
        name: "SearXNG",
        execute: (input) =>
          Effect.gen(function* () {
            const query = new URLSearchParams({ q: input.query, format: "json" })
            const request = HttpClientRequest.get(`${base}/search?${query}`).pipe(HttpClientRequest.acceptJson)
            const response = yield* HttpClient.withScope(HttpClient.filterStatusOk(http))
              .execute(request)
              .pipe(
                Effect.flatMap(HttpClientResponse.schemaBodyJson(SearchResponse)),
                Effect.scoped,
                Effect.timeoutOrElse({
                  duration: Duration.seconds(25),
                  orElse: () => Effect.fail(new Error("SearXNG web search request timed out")),
                }),
              )
            return response.results.slice(0, MAX_RESULTS).map((item) => {
              const published = item.publishedDate ? Date.parse(item.publishedDate) : undefined
              return {
                url: item.url,
                ...(item.title ? { title: item.title } : {}),
                ...(item.content ? { content: item.content } : {}),
                time: { ...(published !== undefined && Number.isFinite(published) ? { published } : {}) },
              }
            })
          }),
      })
    })
  }),
})
