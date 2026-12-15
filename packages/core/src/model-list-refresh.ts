export * as ModelListRefresh from "./model-list-refresh.js"

import { Effect, Fiber, Option, Stream } from "effect"
import { HttpClientError } from "effect/unstable/http"
import { BuffLocale } from "./buff/locale.js"
import { Bus } from "./bus.js"
import { Model } from "./model.js"

/**
 * A provider's list asked for now (#1143): a request goes out on the bus, the plugin that lists that
 * provider asks it and answers — done, or why not in words a person reads.
 */

/** Why a list did not come, in plain words. */
export function reason(cause: unknown): string {
  // A plugin's own fetch says the status in its message: «Failed to fetch Copilot models: 401».
  const said = cause instanceof Error ? /\b([45]\d\d)\b/.exec(cause.message)?.[1] : undefined
  const status =
    HttpClientError.isHttpClientError(cause) && cause.response ? cause.response.status : said ? Number(said) : undefined
  if (status !== undefined) {
    if (status === 401 || status === 403) return BuffLocale.t("The provider refused the key ({status}).", { status })
    return BuffLocale.t("The provider answered with an error ({status}).", { status })
  }
  if (typeof cause === "object" && cause !== null && "_tag" in cause && cause._tag === "TimeoutError")
    return BuffLocale.t("The provider did not answer in time.")
  return BuffLocale.t("The provider could not be reached.")
}

/**
 * Answers requests for the providers `accepts` takes: runs `refresh`, which gives a reason when the
 * list did not come (or fails, and the failure is put in words), and publishes the answer.
 */
export const answer = <R>(input: {
  readonly bus: Bus.Interface
  readonly accepts: (providerID: string) => Effect.Effect<boolean>
  readonly refresh: (providerID: string) => Effect.Effect<string | undefined, unknown, R>
}) =>
  input.bus.subscribe(Model.Event.ListRequested).pipe(
    Stream.mapEffect(
      (event) =>
        Effect.gen(function* () {
          if (!(yield* input.accepts(event.data.providerID))) return
          const error = yield* input
            .refresh(event.data.providerID)
            .pipe(Effect.catch((cause) => Effect.succeed(reason(cause))))
          yield* input.bus.publish(Model.Event.ListRefreshed, {
            providerID: event.data.providerID,
            request: event.data.request,
            ...(error ? { error } : {}),
          })
        }),
      { concurrency: "unbounded" },
    ),
    Stream.runDrain,
    Effect.forkScoped({ startImmediately: true }),
  )

/** Asks for a provider's list and waits for the answer: undefined when done, else the reason. */
export const request = Effect.fn("ModelListRefresh.request")(function* (bus: Bus.Interface, providerID: string) {
  const id = `req_${crypto.randomUUID()}`
  const answered = yield* bus.subscribe(Model.Event.ListRefreshed).pipe(
    Stream.filter((event) => event.data.request === id),
    Stream.runHead,
    Effect.forkScoped({ startImmediately: true }),
  )
  yield* bus.publish(Model.Event.ListRequested, { providerID, request: id })
  const event = yield* Fiber.join(answered).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.timeout("60 seconds"),
    Effect.orElseSucceed(() => undefined),
  )
  if (!event) return BuffLocale.t("Nobody answered for this provider's list.")
  return event.data.error
})
