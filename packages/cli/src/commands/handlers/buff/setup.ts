import { isCancel, log, select, spinner } from "@clack/prompts"
import { Effect } from "effect"
import type { OpenCodeClient } from "@opencode/client"
import { BuffFirstRun } from "@opencode/schema/buff-first-run"
import { BuffLocale } from "@opencode/schema/buff-locale"
import { BuffRunner } from "@opencode/schema/buff-runner"
import { connectIntegration } from "../auth/login"
import { location } from "../auth/shared"
import { followLocale, t } from "../../../buff/locale"

/**
 * Настройка при запуске (#401, #1238): разовой команде нужна модель. Нет ни одной — спросить на месте,
 * как подключиться: аккаунтом Buff или своим провайдером. Без терминала спросить некого: тогда
 * короткая ошибка. Модель названа явно или есть, на чём работать, — не спрашивается ничего.
 */

const NOT_SET_UP =
  "Buff Code is not set up: sign in to Buff with buff auth login buff-account, or connect your own provider with buff auth login"

const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)
const refuse = (text: string) => Effect.fail(new Error(t(text)))

export const setupBuff = Effect.fn("cli.buff.setup")(function* (
  client: OpenCodeClient,
  own: { readonly model?: string } = {},
) {
  // Раннер пайплайна (#439): модели прогона пришли окружением, входа и выбора нет.
  if (BuffRunner.parse(process.env)) return
  // rpc ждёт загрузки плагинов, а с ней — и моделей аккаунта (#399): отсюда индикатор.
  const progress = process.stderr.isTTY ? spinner({ output: process.stderr }) : undefined
  progress?.start(t("Loading Buff…"))
  yield* Effect.promise(() => followLocale(() => client.rpc(BuffLocale.Rpc).get(undefined, { location })))
  const state = own.model ? undefined : yield* Effect.promise(() => readiness(client))
  progress?.stop("Buff Code")
  const missing = state && BuffFirstRun.missing(state)
  if (!missing) return
  if (!interactive()) return yield* refuse(missing === "connect" ? BuffFirstRun.NO_SUBSCRIPTION : NOT_SET_UP)
  if (missing === "connect") {
    log.warn(t(BuffFirstRun.NO_SUBSCRIPTION))
    return yield* connectIntegration(client, undefined)
  }
  const way = yield* Effect.promise(() =>
    select({
      message: t(BuffFirstRun.NO_MODEL),
      options: [
        { value: "account", label: t("Sign in to Buff"), hint: t("Your code.buff.systems subscription") },
        { value: "other", label: t("Connect your own provider"), hint: t("Your own key or your own server") },
      ],
    }),
  )
  if (isCancel(way)) return yield* refuse("Cancelled")
  yield* connectIntegration(client, way === "account" ? BuffFirstRun.ACCOUNT : undefined)
})

/** Чем можно работать. Сервер, который не знает входа в Buff, — чужой: настраивать на нём нечего. */
async function readiness(client: OpenCodeClient): Promise<BuffFirstRun.Readiness | undefined> {
  const [models, integrations] = await Promise.all([
    client.model.list({ location }).then(rows, () => []),
    client.integration.list({ location }).then(rows, () => []),
  ])
  const account = integrations.find((item) => item.id === BuffFirstRun.ACCOUNT)
  if (!account) return undefined
  return {
    own: models.some(BuffFirstRun.ownModel),
    account: account.connections.some((connection) => connection.type === "credential"),
  }
}

/** Чужой сервер может ответить чем угодно: не список — значит, пусто. */
const rows = <Row>(response: { readonly data: readonly Row[] }): readonly Row[] =>
  Array.isArray(response.data) ? response.data : []
