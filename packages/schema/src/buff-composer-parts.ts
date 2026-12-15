export * as BuffComposerParts from "./buff-composer-parts.js"

import { BuffI18n } from "./buff-i18n.js"

/**
 * Чипы поля ввода (#459): большой вставленный текст и цитата из ответа уходят модели целиком,
 * а в поле видны чипом с размером. Здесь — порог большой вставки (один для окна и консоли),
 * подписи и как это ложится в текст запроса; и что сказать о вложении, которое уходит не так,
 * как человек мог ожидать. Ограничений на число вложений нет — только объяснения.
 */

/** Большая вставка: от трёх строк или больше 150 символов — порог консоли. */
export function isLargePaste(text: string): boolean {
  return lines(text) >= 3 || text.length > 150
}

function lines(text: string): number {
  return lineCount(text)
}

/** Строк в тексте: длина блока «[Текст 3: 120 строк]». */
export function lineCount(text: string): number {
  return (text.match(/\n/g)?.length ?? 0) + 1
}

/** Подпись чипа: «Pasted text · 3 lines» / «Вставленный текст · 3 строки». */
export const pasteLabel = (text: string, t: BuffI18n.T = BuffI18n.english, n: BuffI18n.N = BuffI18n.englishPlural) =>
  t("Pasted text · {lines}", { lines: n(lines(text), "{n} line|{n} lines") })
export const quoteLabel = (text: string, t: BuffI18n.T = BuffI18n.english, n: BuffI18n.N = BuffI18n.englishPlural) =>
  t("From the answer · {lines}", { lines: n(lines(text), "{n} line|{n} lines") })

/** Цитата — каждая строка с «> ». */
export function quoteBlock(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")
}

export interface Chip {
  readonly kind: "paste" | "quote"
  readonly text: string
}

/** Текст запроса: набранное, затем каждая вставка целиком и каждая цитата. */
export function appendTo(text: string, chips: readonly Chip[]): string {
  const blocks = chips.map((chip) => (chip.kind === "quote" ? quoteBlock(chip.text) : chip.text))
  return [text, ...blocks].filter((block) => block.length > 0).join("\n\n")
}

// --- метки вложений (#1146) ------------------------------------------------------------------
// Картинка, файл, свёрнутый блок текста или цитата стоит в тексте там, куда её положили, —
// «[Картинка 1]», «[Файл 2: report.pdf]», «[Текст 3: 120 строк]», «[Цитата 4: 3 строки]»; номер —
// свой в каждом сообщении, один счёт на все виды. Та же метка — на плашке вложения, в отправленном
// сообщении и в том, что читает модель. Метка узнаётся на любом из языков: чат переживает смену языка.
// Правила и слова — те же, что в @buff/ui (`shared/chat/attachment-marks.ts`).

export type MarkKind = "image" | "file" | "text" | "quote"

export type MarkFacts =
  | { readonly kind: "image"; readonly n: number }
  | { readonly kind: "file"; readonly n: number; readonly name: string }
  | { readonly kind: "text" | "quote"; readonly n: number; readonly lines: number }

// Слово метки — английский исходник, русское — из каталога переводов.
const wordsIn = (locale: BuffI18n.Locale): Record<MarkKind, string> => ({
  image: BuffI18n.t(locale, "Image"),
  file: BuffI18n.t(locale, "File"),
  text: BuffI18n.t(locale, "Text"),
  quote: BuffI18n.t(locale, "Quote"),
})
const KIND_WORD: Record<BuffI18n.Locale, Record<MarkKind, string>> = { ru: wordsIn("ru"), en: wordsIn("en") }

/** Имя внутри метки: одна строка и без «]», который закрыл бы метку раньше времени. */
const inMark = (name: string) => name.replace(/\]/g, ")").replace(/\s+/g, " ").trim()

/** Метка, как она стоит в тексте. */
export function markLabel(facts: MarkFacts, locale: BuffI18n.Locale): string {
  const head = `${KIND_WORD[locale][facts.kind]} ${facts.n}`
  if (facts.kind === "file") return `[${head}: ${inMark(facts.name)}]`
  if (facts.kind === "text" || facts.kind === "quote")
    return `[${head}: ${BuffI18n.n(locale, facts.lines, "{n} line|{n} lines")}]`
  return `[${head}]`
}

const KIND_OF: Record<string, MarkKind> = Object.fromEntries(
  Object.values(KIND_WORD).flatMap((words) => (Object.keys(words) as MarkKind[]).map((kind) => [words[kind], kind])),
)

// «[Слово N]» или «[Слово N: подробность]», но не «[…](» — это ссылка Markdown.
const MARK = new RegExp(String.raw`\[(${Object.keys(KIND_OF).join("|")}) (\d{1,3})(?:: ([^\]\n]{1,200}))?\](?!\()`, "g")

export interface MarkSpan {
  readonly start: number
  readonly end: number
  readonly n: number
  readonly kind: MarkKind
  readonly label: string
  /** Что после номера: имя файла, длина блока. */
  readonly detail?: string
}

/** Метки текста по порядку, с их местами. */
export function findMarks(text: string): MarkSpan[] {
  return [...text.matchAll(MARK)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    n: Number(m[2]),
    kind: KIND_OF[m[1] ?? ""] ?? "file",
    label: m[0],
    ...(m[3] ? { detail: m[3] } : {}),
  }))
}

/** Наименьший номер, которого нет ни у одного вложения сообщения. */
export function nextMarkNumber(held: readonly number[]): number {
  let n = 1
  while (held.includes(n)) n++
  return n
}

/** Метка у каретки, с пробелом между ней и словами, которых она коснулась бы; каретка — после неё. */
export function insertMark(text: string, caret: number, label: string): { text: string; caret: number } {
  const before = text.slice(0, caret)
  const after = text.slice(caret)
  const lead = before && !/\s$/.test(before) ? " " : ""
  const tail = /^\s/.test(after) ? "" : " "
  const put = `${lead}${label}${tail}`
  return { text: before + put + after, caret: caret + put.length }
}

/** Текст без метки вложения `n` и без одного пробела рядом с ней. */
export function dropMark(text: string, n: number): string {
  const mark = findMarks(text).find((m) => m.n === n)
  if (!mark) return text
  let { start, end } = mark
  if (text[end] === " ") end++
  else if (text[start - 1] === " ") start--
  return text.slice(0, start) + text.slice(end)
}

// --- вложения --------------------------------------------------------------------------------

export const INLINE_LIMIT_MB = 20

export interface AttachmentRoute {
  /** inline — байты едут в запросе и модель видит их сама; file — модель открывает файл инструментами. */
  readonly route: "inline" | "file"
  readonly mime: string
  readonly size: number
  /** Почему файлом: модель не читает этот тип или он слишком большой для запроса. */
  readonly reason?: "type" | "size"
}

/** Что сказать о вложении у его плашки; модель читает его сама — ничего. Строка английская — переводит экран. */
export function attachmentNote(input: AttachmentRoute): string | undefined {
  if (input.route === "inline") return undefined
  if (input.reason === "size") return `Larger than ${INLINE_LIMIT_MB} MB — goes as a file; the model opens it with its tools.`
  if (input.mime.startsWith("image/")) return "The model does not read images itself — it opens the file with its tools."
  if (input.mime === "application/pdf") return "The model does not read PDF itself — it opens the file with its tools."
  return "The model reads this file with its tools."
}
