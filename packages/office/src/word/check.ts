export * as WordCheck from "./check.js"

import { OfficeCheck } from "../check.js"
import { OfficePackage } from "../package.js"
import { OfficeXml } from "../xml.js"
import { WordDocument } from "./document.js"
import { WordRevisions } from "./revisions.js"

/**
 * Проверка документа Word: целостность пакета, устройство правок и комментариев и — если дан
 * исходный файл и автор — что каждое изменение текста записано правкой этого автора (иначе в
 * режиме «принять всё» изменение не видно как изменение).
 */

export interface Report {
  readonly status: "ok" | "problems_found"
  readonly problems: string[]
  readonly paragraphs: number
  readonly tracked_changes: { insertions: number; deletions: number; authors: string[] }
  readonly comments: number
  readonly untracked_changes?: Change[]
}

export async function check(file: string, original?: string, author?: string): Promise<Report> {
  const pkg = await OfficePackage.open(file)
  const problems = await OfficeCheck.problems(pkg)
  const document = OfficeXml.parse(await pkg.text("word/document.xml"))
  problems.push(...revisionProblems(document))
  const commentIds = pkg.has("word/comments.xml")
    ? OfficeXml.descendants(OfficeXml.parse(await pkg.text("word/comments.xml")), "comment").map(
        (item) => OfficeXml.wAttr(item, "id") ?? "",
      )
    : []
  problems.push(...commentProblems(document, commentIds))
  const insertions = OfficeXml.descendants(document, "ins")
  const deletions = OfficeXml.descendants(document, "del")
  const authors = [...new Set([...insertions, ...deletions].map((item) => OfficeXml.wAttr(item, "author") ?? "?"))]
  const untracked = original ? await untrackedChanges(document, original, author) : undefined
  return {
    status: problems.length || untracked?.length ? "problems_found" : "ok",
    problems,
    paragraphs: WordDocument.topParagraphs(document).length,
    tracked_changes: { insertions: insertions.length, deletions: deletions.length, authors },
    comments: commentIds.length,
    ...(untracked ? { untracked_changes: untracked } : {}),
  }
}

function revisionProblems(document: OfficeXml.Document): string[] {
  const found: string[] = []
  const ids = new Map<string, number>()
  for (const name of ["ins", "del", "moveFrom", "moveTo"])
    for (const element of OfficeXml.descendants(document, name)) {
      const id = OfficeXml.wAttr(element, "id")
      if (!id) found.push(`a w:${name} has no w:id`)
      else ids.set(id, (ids.get(id) ?? 0) + 1)
      if (!OfficeXml.wAttr(element, "author")) found.push(`w:${name} ${id ?? ""} has no w:author`)
    }
  for (const [id, count] of ids) if (count > 1) found.push(`tracked-change id ${id} is used ${count} times`)
  for (const text of OfficeXml.descendants(document, "t"))
    if (OfficeXml.ancestor(text, "del")) found.push(`deleted text "${text.textContent}" is in w:t; inside w:del it must be w:delText`)
  for (const text of OfficeXml.descendants(document, "delText"))
    if (!OfficeXml.ancestor(text, "del") && !OfficeXml.ancestor(text, "moveFrom"))
      found.push(`w:delText "${text.textContent}" is outside any w:del`)
  return found
}

function commentProblems(document: OfficeXml.Document, ids: string[]): string[] {
  const found: string[] = []
  const known = new Set(ids)
  const marked = (name: string) => new Set(OfficeXml.descendants(document, name).map((item) => OfficeXml.wAttr(item, "id") ?? ""))
  const starts = marked("commentRangeStart")
  const ends = marked("commentRangeEnd")
  const references = marked("commentReference")
  for (const id of new Set([...starts, ...ends, ...references]))
    if (!known.has(id)) found.push(`comment marker ${id} has no comment in word/comments.xml`)
  for (const id of starts) if (!ends.has(id)) found.push(`comment ${id} has a range start but no range end`)
  for (const id of known) if (!references.has(id)) found.push(`comment ${id} is not anchored in the document (no w:commentReference), so it is invisible`)
  return found
}

/**
 * Изменения текста, не записанные правками автора. В обоих файлах отклоняются правки автора (без
 * автора — все правки): то, что останется разным, изменено напрямую. Абзацы сопоставляются по
 * наибольшей общей подпоследовательности — вставленный абзац не сдвигает остальные.
 */
async function untrackedChanges(document: OfficeXml.Document, original: string, author: string | undefined) {
  const before = OfficeXml.parse(await (await OfficePackage.open(original)).text("word/document.xml"))
  const now = document.cloneNode(true) as OfficeXml.Document
  // Номер абзаца — в проверяемом файле: метка ставится до отказа от правок (абзацы при нём сливаются).
  WordDocument.topParagraphs(now).forEach((paragraph, index) => paragraph.setAttribute(NUMBER, String(index)))
  WordRevisions.reject(before, author)
  WordRevisions.reject(now, author)
  const texts = (root: OfficeXml.Document) => WordDocument.topParagraphs(root).map(WordDocument.visibleText)
  const numbers = WordDocument.topParagraphs(now).map((paragraph) => Number(paragraph.getAttribute(NUMBER)))
  return differences(texts(before), texts(now)).map((change) =>
    change.paragraph === null ? change : { ...change, paragraph: numbers[change.paragraph] ?? change.paragraph },
  )
}

const NUMBER = "buff-paragraph"

export interface Change {
  /** Номер абзаца в проверяемом файле; у удалённого абзаца — `null`. */
  readonly paragraph: number | null
  readonly original: string | null
  readonly now: string | null
}

export function differences(a: string[], b: string[]): Change[] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
  const changes: Change[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++
      j++
      continue
    }
    const removed = i < a.length && (j >= b.length || table[i + 1][j] >= table[i][j + 1])
    const added = !removed
    // Удаление, сразу за которым вставка, — это изменённый абзац.
    if (removed && j < b.length && table[i + 1][j] === table[i + 1][j + 1] && a[i] !== b[j] && table[i][j] === table[i + 1][j + 1]) {
      changes.push({ paragraph: j, original: a[i], now: b[j] })
      i++
      j++
      continue
    }
    if (removed) changes.push({ paragraph: null, original: a[i++], now: null })
    if (added) changes.push({ paragraph: j, original: null, now: b[j++] })
  }
  return changes
}
