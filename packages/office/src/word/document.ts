export * as WordDocument from "./document.js"

import { OfficePackage } from "../package.js"
import { OfficeXml } from "../xml.js"
import { WordComments } from "./comments.js"
import { WordRevisions } from "./revisions.js"
import { OfficeRuns } from "../runs.js"

/**
 * Документ Word, открытый для правки: тело (`word/document.xml`) как DOM и действия, которые
 * руками в XML делать долго и легко ошибиться, — замена текста (в том числе отслеживаемой
 * правкой), комментарий к фразе, принять или отклонить правки. Остальное в файле не трогается.
 */

type Element = OfficeXml.Element

export interface Options {
  /** Автор правки: задан — замена записывается отслеживаемой правкой этого автора. */
  readonly author?: string
}

export interface Editor {
  readonly pkg: OfficePackage.Package
  readonly document: OfficeXml.Document
  readonly paragraphs: () => { index: number; style?: string; text: string }[]
  /** Элемент `w:p` абзаца с этим номером (номера — как в выводе чтения, `¶N`). */
  readonly paragraph: (index: number) => OfficeXml.Element
  readonly mergeRuns: () => number
  readonly replace: (find: string, replacement: string, options?: Options) => number
  /** Комментарий к фразе `anchor`; ответ (`parent`) встаёт к родителю, и `anchor` не нужен. */
  readonly comment: (anchor: string, text: string, options?: { author?: string; parent?: number }) => Promise<number>
  readonly acceptAll: (author?: string) => void
  readonly rejectAll: (author?: string) => void
  readonly save: (target?: string) => Promise<string>
}

const DOCUMENT = "word/document.xml"

export async function open(file: string): Promise<Editor> {
  const pkg = await OfficePackage.open(file)
  const document = OfficeXml.parse(await pkg.text(DOCUMENT))
  const body = () => OfficeXml.descendants(document, "body")[0] ?? document
  const all = () => topParagraphs(body())
  const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z")
  // Номер берётся по документу каждый раз: метки, добавленные кодом вручную, тоже учтены.
  const mark = (name: "ins" | "del", author: string) =>
    OfficeXml.wElement(document, name, { id: String(maxId(document) + 1), author, date: now() })

  const editor: Editor = {
    pkg,
    document,
    paragraphs: () =>
      all().map((paragraph, index) => {
        const style = OfficeXml.child(OfficeXml.child(paragraph, "pPr") ?? paragraph, "pStyle")
        const value = style ? OfficeXml.wAttr(style, "val") : undefined
        return { index, ...(value ? { style: value } : {}), text: visibleText(paragraph) }
      }),
    paragraph: (index) => {
      const found = all()[index]
      if (!found) throw new Error(`There is no paragraph ${index}; the document has ${all().length}.`)
      return found
    },
    mergeRuns: () => OfficeRuns.merge(body()),
    replace: (find, replacement, options = {}) => {
      if (!find) throw new Error("Nothing to find: the search text is empty.")
      OfficeRuns.merge(body())
      let count = 0
      let blocked = 0
      for (const paragraph of all()) {
        let here = 0
        for (let from = 0; ; ) {
          const { text } = OfficeRuns.segments(paragraph)
          const at = text.indexOf(find, from)
          if (at < 0) {
            // Видна в абзаце, но не в простых прогонах: фраза заходит в правку, ссылку или поле.
            if (!here && visibleText(paragraph).includes(find)) blocked++
            break
          }
          here++
          // Меняются только различающиеся слова: «в течение 30 дней» → «в течение 14 дней» правит
          // одно «30», и новое слово берёт его оформление, а не оформление начала фразы.
          const part = narrow(find, replacement)
          const start = at + part.before
          const runs = OfficeRuns.isolate(paragraph, start, start + part.find.length)
          if (!runs) {
            blocked++
            from = at + find.length
            continue
          }
          const used = substitute(document, runs, part.replacement, options.author ? mark : undefined, options.author)
          from = start + used + part.after
          count++
        }
      }
      if (!count && blocked)
        throw new Error(
          `"${find}" crosses a tracked change, field, hyperlink or picture in every place it occurs; edit that XML directly.`,
        )
      if (!count) throw new Error(`"${find}" was not found in the document body.`)
      return count
    },
    comment: async (anchor, text, options = {}) => {
      // Ответ ставит метки внутри меток родителя: искать якорь не нужно.
      if (options.parent !== undefined) return WordComments.add(pkg, document, [], text, options)
      OfficeRuns.merge(body())
      for (const paragraph of all()) {
        const at = OfficeRuns.segments(paragraph).text.indexOf(anchor)
        if (at < 0) continue
        const runs = OfficeRuns.isolate(paragraph, at, at + anchor.length)
        if (!runs) continue
        return WordComments.add(pkg, document, runs, text, options)
      }
      if (all().some((paragraph) => visibleText(paragraph).includes(anchor)))
        throw new Error(`"${anchor}" crosses a tracked change, field, hyperlink or picture; anchor the comment on text inside one run of plain text.`)
      throw new Error(`"${anchor}" was not found in the document body.`)
    },
    acceptAll: (author) => WordRevisions.accept(body(), author),
    rejectAll: (author) => WordRevisions.reject(body(), author),
    save: async (target) => {
      pkg.put(DOCUMENT, OfficeXml.serialize(document))
      return pkg.save(target)
    },
  }
  return editor
}

/** Абзацы тела в порядке документа, кроме вложенных в другие (надписи внутри рисунков). */
export function topParagraphs(root: OfficeXml.Node): Element[] {
  return OfficeXml.descendants(root, "p").filter((item) => !OfficeXml.ancestor(item, "p"))
}

/** Текст абзаца, как его видно после принятия правок: удалённое не считается; табуляция и перенос — `\t`, `\n`. */
export function visibleText(paragraph: Element): string {
  return OfficeXml.descendants(paragraph, "r")
    .filter((run) => !OfficeXml.ancestor(run, "del") && !OfficeXml.ancestor(run, "moveFrom"))
    .map((run) =>
      OfficeXml.children(run)
        .map((item) =>
          item.localName === "t" ? OfficeRuns.textOf(item) : item.localName === "tab" ? "\t" : item.localName === "br" && !OfficeXml.wAttr(item, "type") ? "\n" : "",
        )
        .join(""),
    )
    .join("")
}

/**
 * Общее начало и конец фразы и замены, по границам слов. Если различие пустое с одной из сторон
 * (замена только дописывает), фраза меняется целиком.
 */
export function narrow(find: string, replacement: string): { before: number; after: number; find: string; replacement: string } {
  const limit = Math.min(find.length, replacement.length)
  let before = 0
  while (before < limit && find[before] === replacement[before]) before++
  while (before > 0 && !/\s/.test(find[before - 1])) before--
  let after = 0
  while (after < limit - before && find[find.length - 1 - after] === replacement[replacement.length - 1 - after]) after++
  while (after > 0 && !/\s/.test(find[find.length - after])) after--
  const middle = find.slice(before, find.length - after)
  if (!middle) return { before: 0, after: 0, find, replacement }
  return { before, after, find: middle, replacement: replacement.slice(before, replacement.length - after) }
}

/**
 * Заменить вырезанные прогоны: правкой (удаление + вставка) или прямо. Пустая замена — удаление.
 * Возвращает длину, которую замена заняла в тексте абзаца (правка — по знаку на элемент).
 */
function substitute(
  document: OfficeXml.Document,
  runs: Element[],
  replacement: string,
  mark: ((name: "ins" | "del", author: string) => Element) | undefined,
  author: string | undefined,
): number {
  const first = runs[0]
  if (mark && author) {
    const deletion = mark("del", author)
    first.parentNode?.insertBefore(deletion, first)
    for (const run of runs) {
      for (const text of OfficeXml.children(run, "t")) {
        const deleted = OfficeXml.wElement(document, "delText")
        OfficeRuns.setText(deleted, OfficeRuns.textOf(text))
        run.replaceChild(deleted, text)
      }
      deletion.appendChild(run)
    }
    if (!replacement) return 1
    const insertion = mark("ins", author)
    insertion.appendChild(newRun(document, first, replacement))
    deletion.parentNode?.insertBefore(insertion, deletion.nextSibling)
    return 2
  }
  if (replacement) first.parentNode?.insertBefore(newRun(document, first, replacement), first)
  for (const run of runs) OfficeXml.remove(run)
  return replacement.length
}

/** Прогон с оформлением образца и данным текстом; `\t` и `\n` становятся табуляцией и переносом. */
function newRun(document: OfficeXml.Document, sample: Element, text: string): Element {
  const run = OfficeXml.wElement(document, "r")
  const properties = OfficeXml.child(sample, "rPr")
  if (properties) run.appendChild(properties.cloneNode(true))
  for (const piece of text.split(/(\t|\n)/)) {
    if (!piece) continue
    if (piece === "\t" || piece === "\n") {
      run.appendChild(OfficeXml.wElement(document, piece === "\t" ? "tab" : "br"))
      continue
    }
    const element = OfficeXml.wElement(document, "t")
    OfficeRuns.setText(element, piece)
    run.appendChild(element)
  }
  return run
}

/** Наибольший `w:id` правок и меток в документе — новые идут после него. */
function maxId(document: OfficeXml.Document): number {
  let max = 0
  for (const name of ["ins", "del", "moveFrom", "moveTo", "commentRangeStart", "bookmarkStart"])
    for (const element of OfficeXml.descendants(document, name)) {
      const value = Number(OfficeXml.wAttr(element, "id"))
      if (Number.isFinite(value)) max = Math.max(max, value)
    }
  return max
}
