import { define } from "@opencode/plugin/effect/plugin"
import { Effect, Schedule } from "effect"
import { ClaudeCli } from "../../buff/claude/cli.js"
import { ClaudeHistory } from "../../buff/claude/history.js"
import { ClaudeOneshot } from "../../buff/claude/oneshot.js"
import { ClaudeProtocol } from "../../buff/claude/protocol.js"
import { ClaudeStatus } from "../../buff/claude/status.js"
import { BuffProviderFetch } from "../../buff/provider-fetch.js"
import { Model } from "../../model.js"
import type { PluginInternal } from "../internal.js"
import { keptList } from "./kept-list.js"

/**
 * Buff (autonomous-dev/cloud-front#1174): модели установленного у человека Claude Code.
 *
 * Список моделей и уровни размышления называет сам `claude` — здесь нет ни одной модели в коде.
 * Пока Claude Code не найден, провайдера в списке моделей нет; найден — модели видны и без входа:
 * о входе человеку скажет первый же ход. Последний список хранится, чтобы сервис стартовал на нём.
 */
/** Как давно спрошенное состояние ещё годится фоновому обновлению списка моделей, мс. */
const REFRESH_AGE = 4 * 60_000

export const ClaudeCodePlugin = define({
  id: "opencode.provider.claude-code",
  effect: Effect.fn(function* (ctx) {
    const kept = keptList(ctx.storage, ClaudeProtocol.ListedModel)
    const stored = yield* kept.read
    const loaded = {
      installed: ClaudeCli.binary() !== undefined,
      models: [...(stored ?? [])],
      hash: JSON.stringify(stored ?? []),
    }

    yield* ctx.provider.transform((providers) => {
      for (const model of providers.get(ClaudeHistory.PROVIDER)?.models.values() ?? [])
        providers.models.remove(ClaudeHistory.PROVIDER, model.id)
      if (!loaded.installed || loaded.models.length === 0) return
      providers.update(ClaudeHistory.PROVIDER, (provider) => {
        provider.name = "Claude Code"
        provider.activation = "enabled"
        // Запросы к этим моделям по сети не уходят: ход ведёт `claude` (см. buff/claude/engine.ts).
        provider.package = "@opencode/ai/providers/anthropic"
        provider.settings = { baseURL: "http://claude-code.invalid", apiKey: "" }
        provider.integrationID = undefined
      })
      for (const item of loaded.models)
        providers.models.update(ClaudeHistory.PROVIDER, item.value, (model) => {
          model.modelID = Model.ID.make(item.value)
          // «Default (recommended)» сам не говорит, какая это модель: она названа в начале описания.
          const resolved = item.value === "default" ? item.description?.split(" · ")[0] : undefined
          model.name = resolved ? `${item.displayName} · ${resolved}` : item.displayName
          // Короткие служебные запросы (название чата) идут младшей модели семейства.
          if ((item.resolvedModel ?? item.value).includes("haiku")) model.family = Model.Family.make("claude-haiku")
          model.capabilities = { tools: true, input: ["text", "image", "pdf"], output: ["text"] }
          model.variants = (item.supportedEffortLevels ?? []).map((level) => ({ id: Model.VariantID.make(level) }))
          model.cost = []
        })
    })

    // Разовый запрос к этим моделям (название чата, текст коммита) по сети не уходит: отвечает `claude`.
    yield* Effect.acquireRelease(
      Effect.sync(() => BuffProviderFetch.register(ClaudeHistory.PROVIDER, ClaudeOneshot.fetch)),
      (remove) => Effect.sync(remove),
    )

    const refresh = Effect.fn("ClaudeCodePlugin.refresh")(function* () {
      const installed = ClaudeCli.binary() !== undefined
      const inquiry = (yield* ClaudeStatus.ask(REFRESH_AGE)).inquiry
      const models = inquiry.initialized?.models ?? loaded.models
      const hash = JSON.stringify(models)
      if (installed === loaded.installed && hash === loaded.hash) return
      loaded.installed = installed
      loaded.models = [...models]
      loaded.hash = hash
      if (inquiry.initialized) yield* kept.write(models)
      yield* ctx.provider.reload()
    })

    // Claude Code могли поставить, обновить или удалить, пока сервис работает.
    yield* refresh().pipe(Effect.ignore, Effect.repeat(Schedule.spaced("5 minutes")), Effect.forkScoped)
  }),
} satisfies PluginInternal.InternalPlugin)
