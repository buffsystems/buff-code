export * as BuffThinkingBudget from "./thinking-budget.js"

import { AIError, LLMEvent } from "@opencode/ai"
import type { ConfigThinkingBudget } from "@opencode/schema/config/thinking-budget"
import { Effect, Stream } from "effect"
import spentText from "./prompts/thinking-spent.md" with { type: "text" }

/**
 * Buff (#1301): модель может размышлять в одном шаге по кругу — на проде помощник тратил 70–130 тысяч
 * токенов и не отвечал. Ни уровень размышлений, ни правила в подсказке этого не останавливают, а
 * пределы в запросе провайдер молча пропускает. Поэтому считает движок: израсходовав бюджет уровня и не
 * начав ни ответа, ни вызова инструмента, запрос прерывается, и та же переписка уходит снова вместе с
 * уже сделанными размышлениями — на низком уровне, а если бюджет израсходован ещё раз, без размышлений.
 * Для чата это один ответ: клиенты видят размышления и следом ответ.
 */

/** Как закрывают шаг: «low» — додумать коротко, «none» — отвечать сразу. */
export type Close = "low" | "none"
const ROUNDS: readonly (Close | undefined)[] = [undefined, "low", "none"]

/** Знаков в токене размышлений: на замерах #1301 — 2,84 (английские мысли с русскими цитатами). */
export const CHARS_PER_TOKEN = 3

/** Бюджет шага для модели и её уровня; 0 — без предела. Поздняя конфигурация главнее, уровень за уровнем. */
export function tokens(
  config: readonly (Partial<ConfigThinkingBudget.Info> | undefined)[],
  model: { readonly providerID: string; readonly id: string; readonly variant?: string },
): number {
  const last = (key: "levels" | "defaults", name: string) =>
    config.map((item) => item?.[key]?.[name]).findLast((value) => value !== undefined)
  const picked = model.variant !== undefined && model.variant !== "default"
  const level = picked ? model.variant : last("defaults", `${model.providerID}/${model.id}`)
  return level === undefined ? 0 : Number(last("levels", String(level)) ?? 0)
}

/** Сообщение, с которым шаг закрывают: сделанные размышления слово в слово. В переписку не пишется. */
export const note = (thoughts: string): string => spentText.trim().replace("{{thoughts}}", () => thoughts)

/** Провайдер отверг сам запрос (не умеет выключать размышления), а не сбоит. */
const refused = (error: AIError) =>
  error.reason._tag === "InvalidRequest" || error.reason._tag === "UnsupportedOperation"

/**
 * Ответ модели с бюджетом на размышления. `open` шлёт запрос: первый — как есть, следующие — с уже
 * сделанными размышлениями и уровнем закрытия. Прерванный запрос отпускается раньше, чем уходит новый.
 */
export function limited<R>(
  budget: number,
  open: (close: Close | undefined, thoughts: string) => Stream.Stream<LLMEvent, AIError, R>,
): Stream.Stream<LLMEvent, AIError, R> {
  const round = (index: number, before: readonly string[]): Stream.Stream<LLMEvent, AIError, R> =>
    Stream.suspend(() => {
      const said: string[] = []
      let length = 0
      let block: string | undefined
      let started = false
      let answering = false
      let spent = false
      const watch = (event: LLMEvent) => {
        started = true
        if (LLMEvent.is.reasoningStart(event)) block = event.id
        else if (LLMEvent.is.reasoningEnd(event)) block = undefined
        else if (LLMEvent.is.reasoningDelta(event)) {
          said.push(event.text)
          length += event.text.length
          spent = !answering && length > budget * CHARS_PER_TOKEN
        } else if (!LLMEvent.is.stepStart(event)) answering = true
        return spent
      }
      const events = open(ROUNDS[index], before.join("\n\n"))
      if (index === ROUNDS.length - 1)
        return events.pipe(
          Stream.tap(() => Effect.sync(() => (started = true))),
          Stream.catchIf(
            (error): error is AIError => !started && refused(error),
            () => open("low", before.join("\n\n")),
          ),
        )
      return events.pipe(
        Stream.takeUntil(watch),
        Stream.concat(
          Stream.suspend(() => {
            if (!spent) return Stream.empty
            const end = block === undefined ? [] : [LLMEvent.reasoningEnd({ id: block })]
            return Stream.concat(Stream.fromIterable(end), round(index + 1, [...before, said.join("")]))
          }),
        ),
      )
    })
  return round(0, [])
}
