export * as TextAttachment from "./text-attachment.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Context, Effect, Layer } from "effect"
import { State } from "./state.js"

/**
 * Текстовый файл, приложенный человеком (#1075): с телефона, из веба или окна он приходит содержимым,
 * а движок кладёт его на диск. Небольшой модель получает целиком и путь к нему; большой — путь, размер
 * и начало, и читает его сама инструментом чтения, как делают Claude Code и ChatGPT.
 */

/** Так движок помечает приложенный текст: `Mime.detect` называет текстом любой файл в UTF-8. */
export const MIME = "text/plain"

/** Сколько байт текста модель получает в сообщении целиком, по умолчанию: столько инструмент чтения
 *  отдаёт за один раз. Больше — модель получает путь и читает файл частями. */
export const DEFAULT_INLINE_MAX_BYTES = 50 * 1024
const HEAD_LINES = 40
const HEAD_CHARS = 4_000

export interface Shown {
  readonly text: string
  readonly name?: string
  readonly description?: string
  /** Где файл сохранён; нет — сохранить не удалось, модель получает его целиком, как раньше. */
  readonly saved?: string
  readonly inlineMaxBytes: number
}

const header = (name: string | undefined) =>
  `Attached file: ${name ? JSON.stringify(name.normalize("NFC")) : "inline attachment"}`

const lines = (count: number) => `${count} line${count === 1 ? "" : "s"}`

/** Вложение текстом для модели. */
export function forModel(input: Shown): string {
  const description = input.description === undefined ? [] : [`Description: ${input.description}`]
  const whole = (intro: string) => ["", "", intro, ...description, "", input.text].join("\n")
  if (input.saved === undefined)
    return whole(`${header(input.name)} (its whole content is below; there is no copy of it on disk)`)
  if (Buffer.byteLength(input.text) <= input.inlineMaxBytes)
    return whole(`${header(input.name)}, saved at ${input.saved} (its whole content is below)`)
  const all = input.text.split("\n")
  const head = all.slice(0, HEAD_LINES).join("\n").slice(0, HEAD_CHARS)
  const kb = Math.ceil(Buffer.byteLength(input.text) / 1024)
  const tokens = Math.max(1, Math.round(input.text.length / 3_500))
  return [
    "",
    "",
    `${header(input.name)}: a text file of ${lines(all.length)}, ${kb} KB (about ${tokens}k tokens), saved at ${input.saved}.`,
    `Only its beginning is below. Before you answer anything about the file as a whole (a summary, a review, a search in it), read all of it from that path with the read tool, part after part, to its end.`,
    ...description,
    "",
    head,
    `[… the rest is in the file: ${lines(all.length)} in all]`,
  ].join("\n")
}

type Settings = { inlineMaxBytes: number }
type Editor = { configure: (settings: Partial<Settings>) => void }

export interface Interface extends State.Transformable<Editor> {
  readonly inlineMaxBytes: Effect.Effect<number>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/TextAttachment") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const state = State.create<Settings, Editor>({
      name: "text-attachment",
      initial: () => ({ inlineMaxBytes: DEFAULT_INLINE_MAX_BYTES }),
      editor: (editor) => ({
        configure: (settings) => {
          if (settings.inlineMaxBytes !== undefined) editor.inlineMaxBytes = settings.inlineMaxBytes
        },
      }),
    })
    return Service.of({
      transform: state.transform,
      reload: state.reload,
      inlineMaxBytes: Effect.sync(() => state.get().inlineMaxBytes),
    })
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [] })
