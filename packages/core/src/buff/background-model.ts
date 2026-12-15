export * as BuffBackgroundModel from "./background-model.js"

import { BuffSubscription } from "@opencode/schema/buff-subscription"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"

/**
 * Фоновая работа на подписке Buff (#1147). Провайдер подписки — аккаунт Buff на компьютере, уровни
 * облачной машины — называет здесь, на какой модели вести фоновые проходы и сколько выбрано из окна
 * подписки. У провайдера, которого здесь нет (свои ключи человека, чужие подписки), фоновых проходов
 * нет: они тратили бы чужие деньги.
 */
export interface Source {
  /** Модель фоновой работы: «Сбалансированный» уровень с низким мышлением; не известна — нет. */
  readonly model: () => Model.Ref | undefined
  /** Наибольший расход окон подписки, в процентах; узнать не удалось — нет. */
  readonly usedPct: () => Promise<number | undefined>
}

// На провайдера может быть несколько источников — по одному на открытый каталог; годится любой живой.
const registry = new Map<string, Set<Source>>()

/** Назвать источник провайдера; возвращает снятие — его зовут, когда каталог закрывается. */
export function register(providerID: string, source: Source): () => void {
  const set = registry.get(providerID) ?? new Set<Source>()
  registry.set(providerID, set.add(source))
  return () => {
    set.delete(source)
    if (set.size === 0 && registry.get(providerID) === set) registry.delete(providerID)
  }
}

/** Источник провайдера, если он есть: последний названный. */
export function get(providerID: string): Source | undefined {
  return Array.from(registry.get(providerID) ?? []).at(-1)
}

/** Наибольший процент из окон подписки; окон нет — расход не известен. */
export const highest = (windows: readonly { readonly usedPct: number }[]): number | undefined =>
  windows.length === 0 ? undefined : Math.max(...windows.map((window) => window.usedPct))

/**
 * Подписка облачной машины (#1147): оператор называет окружением модель фоновой работы
 * (BUFF_BACKGROUND_MODEL, `провайдер/модель`) и адрес расхода подписки у посредника (BUFF_USAGE_URL).
 * Нет обоих — машина подписку не называет.
 */
export function fromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetcher: (url: string) => Promise<Response> = (url) => fetch(url),
): { readonly providerID: string; readonly source: Source } | undefined {
  const named = env.BUFF_BACKGROUND_MODEL?.trim() ?? ""
  const url = env.BUFF_USAGE_URL?.trim()
  const slash = named.indexOf("/")
  if (!url || slash <= 0 || slash === named.length - 1) return undefined
  const model = { providerID: Provider.ID.make(named.slice(0, slash)), id: Model.ID.make(named.slice(slash + 1)) }
  return {
    providerID: model.providerID,
    source: {
      model: () => model,
      usedPct: () =>
        fetcher(url)
          .then((response) => (response.ok ? response.json() : undefined))
          .then((reply) => (reply === undefined ? undefined : highest(BuffSubscription.usage(reply, null).windows)))
          .catch(() => undefined),
    },
  }
}
