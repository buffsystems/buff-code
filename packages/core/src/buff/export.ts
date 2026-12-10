export * as BuffExportPlugin from "./export.js"

import { Effect, Schema } from "effect"
import type { Scope } from "effect"
import path from "node:path"
import { define } from "@opencode/plugin/effect/plugin"
import { BuffExport } from "@opencode/schema/buff-export"
import { BuffI18n } from "@opencode/schema/buff-i18n"
import { Session as SessionSchema } from "@opencode/schema/session"
import { Session } from "../session.js"
import { SessionMessage } from "../session/message.js"
import { BuffLocale } from "./locale.js"
import type { BuffExportPdfDoc } from "./export/pdf-doc.js"
import { BuffExportPictures } from "./export/pictures.js"

/**
 * Выгрузка чата файлом (#1122): RPC `buff.export` для окна, консоли и мобильного API. Переписка —
 * вся, из хранилища машины; Markdown и JSON — текстом, PDF — движком (`export/pdf.ts`) со
 * встроенными картинками: приложенными — из сообщения, отданными агентом — с диска машины.
 */

const encode = Schema.encodeSync(SessionMessage.Info)

const translator = (lang: "ru" | "en" | undefined): BuffI18n.T =>
  lang ? (text, params) => BuffI18n.t(lang, text, params) : BuffLocale.t

/** Байты картинки куска: приложенная — из сообщения, отданная — файлом в папке чата или по пути. */
async function bytesOf(picture: BuffExport.Picture, directory: string): Promise<Uint8Array | undefined> {
  if ("data" in picture) return new Uint8Array(Buffer.from(picture.data, "base64"))
  const file = path.isAbsolute(picture.path) ? picture.path : path.join(directory, picture.path)
  const found = Bun.file(file)
  return (await found.exists()) ? new Uint8Array(await found.arrayBuffer()) : undefined
}

/** Картинки, которые движок встроит: PNG и JPEG с читаемым размером; остальные останутся именем. */
async function embeddable(pieces: readonly BuffExport.Piece[], directory: string) {
  const ready = new Map<BuffExport.Picture, BuffExportPdfDoc.Embedded>()
  for (const piece of pieces) {
    if (piece.kind !== "file" || !piece.picture || !BuffExportPictures.EMBEDDED.has(piece.picture.mime)) continue
    const bytes = await bytesOf(piece.picture, directory).catch(() => undefined)
    const size = bytes && BuffExportPictures.sizeOf(bytes)
    if (bytes && size)
      ready.set(piece.picture, {
        uri: `data:${piece.picture.mime};base64,${Buffer.from(bytes).toString("base64")}`,
        size,
      })
  }
  return ready
}

async function pdf(transfer: BuffExport.Transfer, input: { work?: boolean; t: BuffI18n.T; directory: string }) {
  const pieces = BuffExport.pieces(transfer, { work: input.work })
  const pictures = await embeddable(pieces, input.directory)
  const [{ BuffExportPdf }, { BuffExportPdfDoc }] = await Promise.all([
    import("./export/pdf.js"),
    import("./export/pdf-doc.js"),
  ])
  return BuffExportPdf.render((fonts, font) =>
    BuffExportPdfDoc.document(
      {
        title: BuffExport.titleOf(transfer) || input.t("Chat"),
        pieces,
        t: input.t,
        fonts,
        picture: (picture) => pictures.get(picture),
      },
      font,
    ),
  )
}

/** Файл выгрузки чата: имя, тип и байты в base64; `directory` — папка чата, от неё пути отданных файлов. */
export async function fileOf(
  transfer: BuffExport.Transfer,
  input: { format: BuffExport.Format; work?: boolean; t: BuffI18n.T; directory: string },
): Promise<{ name: string; mime: string; data: string }> {
  const name = BuffExport.fileName(BuffExport.titleOf(transfer), input.format)
  const mime = BuffExport.MIME[input.format]
  if (input.format === "pdf") return { name, mime, data: Buffer.from(await pdf(transfer, input)).toString("base64") }
  const text =
    input.format === "md"
      ? BuffExport.markdown(transfer, input.t, { work: input.work })
      : JSON.stringify(BuffExport.json(transfer), null, 2)
  return { name, mime, data: Buffer.from(text).toString("base64") }
}

export const Plugin = define<Session.Service | Scope.Scope>({
  id: "buff.export",
  effect: Effect.fn(function* (ctx) {
    const sessions = yield* Session.Service
    yield* ctx.rpc
      .register(BuffExport.Rpc, {
        file: (input, call) => {
          const t = translator(input.lang)
          const missing = () =>
            Effect.fail(call.error("missing", t("Chat not found: {id}", { id: input.session }), {}) as never)
          if (!input.session.startsWith("ses")) return missing()
          const id = SessionSchema.ID.make(input.session)
          return Effect.gen(function* () {
            const info = yield* sessions.get(id)
            const messages = yield* sessions.messages({ sessionID: id, order: "asc" })
            const transfer: BuffExport.Transfer = {
              info: { title: info.title },
              messages: messages.map((m) => encode(m)),
            }
            return yield* Effect.promise(() =>
              fileOf(transfer, { format: input.format, work: input.work, t, directory: info.location.directory }),
            )
          }).pipe(
            // Чата нет — отказ с понятными словами; любая другая беда — сбой службы.
            Effect.catch((err) => (err._tag === "Session.NotFoundError" ? missing() : Effect.die(err))),
          )
        },
      })
      .pipe(Effect.orDie)
  }),
})
