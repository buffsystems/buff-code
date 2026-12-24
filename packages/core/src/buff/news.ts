export * as BuffNewsPlugin from "./news.js"

import path from "node:path"
import { Effect } from "effect"
import type { Scope } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffFirstRun } from "@opencode/schema/buff-first-run"
import { BuffNews } from "@opencode/schema/buff-news"
import { Global } from "@opencode/util/global"
import { BuffAccountPkce } from "./account/pkce.js"
import { BuffAccount } from "./account.js"
import { BuffLocale } from "./locale.js"
import { fileStore, News } from "./news/news.js"

/**
 * Письма о возможностях Buff Code (#978): RPC для окна и консоли. Подписка одна на машину, поэтому и
 * работа с ней одна на процесс, сколько бы каталогов ни было открыто.
 */

/** Машина не своя: облачная или с моделями установки (адрес расхода даёт посредник) — там писем не предлагаем. */
export const managed = (env: Record<string, string | undefined>): boolean =>
  env.BUFF_CLOUD === "1" || !!env.BUFF_USAGE_URL?.trim()

const NO_ANSWER = "Buff does not answer. Check the internet connection and try again."
let made: News | undefined

const news = () =>
  (made ??= new News({
    store: fileStore(path.join(Global.Path.data, "buff")),
    ask: async (op, fields) => {
      const reply = await BuffAccount.link(BuffAccountPkce.host(process.env))
        .ask(op, { ...fields, lang: BuffLocale.current() })
        .catch(() => {
          throw new Error(BuffLocale.t(NO_ANSWER))
        })
      if (reply.ok === false)
        throw new Error(typeof reply.error === "string" ? reply.error : BuffLocale.t("Buff refused the request."))
      return reply
    },
  }))

const policy = () =>
  `https://${BuffAccountPkce.host(process.env)}${BuffLocale.current() === "ru" ? "" : "/en"}/legal/privacy`

export const Plugin = define<Scope.Scope>({
  id: "buff.news",
  effect: Effect.fn(function* (ctx) {
    const via = <A>(
      call: { error: (kind: "refused", message: string, data: {}) => unknown },
      body: () => Promise<A>,
    ) =>
      Effect.tryPromise({ try: body, catch: (err) => (err instanceof Error ? err.message : String(err)) }).pipe(
        Effect.catch((message) => Effect.fail(call.error("refused", message, {}) as never)),
      )
    // Вход аккаунтом подписан почтой (#1054); старый, подписанный логином, подсказать нечем.
    const suggest = ctx.integration.connection.active(BuffFirstRun.ACCOUNT as never).pipe(
      Effect.map((connection) => {
        const label = connection && "label" in connection ? connection.label : undefined
        return typeof label === "string" && label.includes("@") ? label : null
      }),
      Effect.catchCause(() => Effect.succeed(null)),
    )
    const closed = managed(process.env)
    const done = () => ({})
    const registration = yield* ctx.rpc
      .register(BuffNews.Rpc, {
        offer: (_input, call) =>
          Effect.gen(function* () {
            const show = closed ? false : yield* via(call, () => news().offered())
            return { show, suggest: show ? yield* suggest : null, policy: policy() }
          }),
        close: (_input, call) => via(call, () => news().close().then(done)),
        status: (_input, call) =>
          Effect.gen(function* () {
            const status = closed
              ? { open: false, state: "none" as const, email: null }
              : yield* via(call, () => news().status())
            return { ...status, suggest: yield* suggest, policy: policy() }
          }),
        ask: ({ email, source }, call) => via(call, async () => ({ result: await news().ask(email, source) })),
        switch: ({ on }, call) => via(call, () => news().switch(on).then(done)),
      })
      .pipe(Effect.orDie)
    const stop = news().watch(() => void Effect.runFork(registration.events.emit("changed", {}).pipe(Effect.ignore)))
    yield* Effect.addFinalizer(() => Effect.sync(stop))
  }),
})
