export * as BuffMemoryEntry from "./buff-memory-entry.js"

/**
 * Память по одному факту в файле (#1137). Каталог памяти — у аккаунта и у проекта — держит
 * оглавление `MEMORY.md` (строка-указатель на каждую запись, без её содержимого) и по файлу на
 * запись: шапка (имя, описание в одну строку, тип, номер, когда сохранена и изменена, из какого
 * чата) и текст. Модель в начале чата получает только оглавление; запись читает, когда нужна.
 * Здесь — формат файла и оглавления и сверка одного с другим. Pure.
 */

export const INDEX = "MEMORY.md"
export const TYPES = ["user", "feedback", "project", "reference"] as const
export type Type = (typeof TYPES)[number]
export const isType = (value: unknown): value is Type => TYPES.includes(value as Type)

export interface Entry {
  /** Номер: по нему запись меняют и убирают; имя и текст могут смениться, номер — нет. */
  id: string
  /** Имя записи и её файла (`<имя>.md`); на него ссылаются `[[имя]]`. */
  name: string
  type: Type
  /** Одна строка: по ней решают, нужна ли запись, — она и стоит в оглавлении. */
  description: string
  body: string
  /** Когда сохранена, ISO. */
  saved?: string
  /** Из какого чата. */
  chat?: string
  /** Когда изменена, ISO: ставит программа при каждой записи, не модель. */
  modified?: string
}

/** Текст одной строкой: так пишется описание. */
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()
const NAME_MAX = 60

/** Имя записи из любого текста: строчные буквы и цифры через дефис. */
export function slug(text: string): string {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  let name = ""
  for (const word of words) {
    if (name && name.length + word.length + 1 > NAME_MAX) break
    name = name ? `${name}-${word}` : word.slice(0, NAME_MAX)
  }
  // Оглавление занимает имя MEMORY: на диске без различия регистра `memory.md` — тот же файл.
  return name === "memory" ? "memory-note" : name
}

const BRIEF_WORDS = 5
const BRIEF_MAX = 40

/**
 * Имя записи из её текста, когда имени не дали (человек добавил заметку, переезд прежних): первые
 * несколько слов, коротко. Сам текст остаётся описанием — имя лишь называет файл.
 */
export function brief(text: string): string {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, BRIEF_WORDS)
  let name = ""
  for (const word of words) {
    if (name && name.length + word.length + 1 > BRIEF_MAX) break
    name = name ? `${name}-${word}` : word.slice(0, BRIEF_MAX)
  }
  return name === "memory" ? "memory-note" : name
}

/** Свободное имя: занятое получает номер в конце. */
export function freeName(wanted: string, taken: ReadonlySet<string>, fallback: string): string {
  const base = slug(wanted) || slug(fallback) || "note"
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`
}

// --- файл записи ----------------------------------------------------------------------------

const quoted = (text: string) => JSON.stringify(oneLine(text))
const unquoted = (value: string) => {
  if (!/^".*"$/.test(value)) return value.replace(/^'(.*)'$/, "$1")
  try {
    return String(JSON.parse(value))
  } catch {
    return value.slice(1, -1)
  }
}

export function serialize(entry: Entry): string {
  const head = [
    `name: ${entry.name}`,
    `description: ${quoted(entry.description)}`,
    `type: ${entry.type}`,
    `id: ${entry.id}`,
    ...(entry.saved ? [`saved: ${entry.saved}`] : []),
    ...(entry.chat ? [`chat: ${entry.chat}`] : []),
    ...(entry.modified ? [`modified: ${entry.modified}`] : []),
  ]
  const body = entry.body.trim()
  return `---\n${head.join("\n")}\n---\n${body ? `\n${body}\n` : ""}`
}

// Номер записи без шапки — по имени её файла: тот же файл — тот же номер.
function handID(text: string): string {
  let hash = 5381
  for (const sign of text) hash = (Math.imul(hash, 33) ^ sign.codePointAt(0)!) >>> 0
  return `h${hash.toString(36)}`
}

/**
 * Запись из текста файла. Файл без шапки — запись, написанная руками: имя и номер — по имени
 * файла, описание — первая строка. `fallback` — тип для записи, где он не назван.
 */
export function parse(file: string, text: string, fallback: Type): Entry {
  const fileName = file.replace(/\.md$/i, "")
  const found = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text)
  const fields = new Map<string, string>()
  for (const line of (found?.[1] ?? "").split(/\r?\n/)) {
    const pair = /^\s*([\w-]+):\s*(.*?)\s*$/.exec(line)
    if (pair?.[2]) fields.set(pair[1]!, unquoted(pair[2]))
  }
  const body = (found ? found[2]! : text).trim()
  const description = oneLine(fields.get("description") ?? "") || oneLine(body.split("\n")[0] ?? "") || fileName
  const type = fields.get("type")
  const [saved, chat, modified] = [fields.get("saved"), fields.get("chat"), fields.get("modified")]
  return {
    id: fields.get("id") || handID(fileName),
    name: fileName,
    type: isType(type) ? type : fallback,
    description,
    body: found || body !== description ? body : "",
    ...(saved ? { saved } : {}),
    ...(chat ? { chat } : {}),
    ...(modified ? { modified } : {}),
  }
}

// --- оглавление -----------------------------------------------------------------------------

export const pointer = (entry: Pick<Entry, "name" | "description">) =>
  `- [${entry.name}](${entry.name}.md) — ${oneLine(entry.description)}`

const POINTER = /^\s*[-*]\s+\[[^\]]*\]\(([^)\s]+?)\.md\)\s*(?:[—–-]+\s*(.*?))?\s*$/
const BULLET = /^\s*[-*]\s+(\S.*?)\s*$/

export interface Reconciled {
  /** Имена записей в порядке оглавления; записи без строки — в конце, по времени сохранения. */
  order: string[]
  /** Пункты, дописанные в оглавление руками: каждый становится записью. */
  adopt: string[]
  /** Записи, чью строку человек убрал из оглавления (только при правке оглавления человеком). */
  remove: string[]
  /** Записи, у которых человек поправил строку оглавления: новое описание. */
  describe: { name: string; description: string }[]
  /** Строки оглавления, которые не указатели и не пункты: заголовок, пояснение. */
  head: string[]
}

/**
 * Сверка оглавления с записями. `repair` — чтение с диска: записи — правда, оглавление под них
 * подгоняется (строка без файла уходит, файл без строки получает её); пункт, дописанный руками,
 * становится записью. `edit` — человек правил оглавление в окне: убранная строка — убранная
 * запись, поправленная — новое описание.
 */
export function reconcile(entries: readonly Entry[], index: string, mode: "repair" | "edit"): Reconciled {
  const known = new Map(entries.map((entry) => [entry.name, entry]))
  const listed: string[] = []
  const result: Reconciled = { order: [], adopt: [], remove: [], describe: [], head: [] }
  for (const line of index.split(/\r?\n/)) {
    const pointed = POINTER.exec(line)
    if (pointed) {
      const entry = known.get(pointed[1]!)
      if (!entry || listed.includes(entry.name)) continue
      listed.push(entry.name)
      const hook = oneLine(pointed[2] ?? "")
      if (mode === "edit" && hook && hook !== oneLine(entry.description))
        result.describe.push({ name: entry.name, description: hook })
      continue
    }
    const bullet = BULLET.exec(line)
    if (bullet) result.adopt.push(bullet[1]!.replace(/\s*<!--.*?-->\s*$/, "").trim())
    else result.head.push(line)
  }
  while (result.head.length && !result.head.at(-1)!.trim()) result.head.pop()
  result.adopt = result.adopt.filter(Boolean)
  const unlisted = entries
    .filter((entry) => !listed.includes(entry.name))
    .sort((a, b) => (a.saved ?? "").localeCompare(b.saved ?? ""))
    .map((entry) => entry.name)
  if (mode === "edit") result.remove = unlisted
  result.order = mode === "edit" ? listed : [...listed, ...unlisted]
  return result
}

/** Текст оглавления: что было над указателями, затем указатель на каждую запись. */
export function index(head: readonly string[], entries: readonly Pick<Entry, "name" | "description">[]): string {
  const top = head.join("\n").trimEnd()
  if (!entries.length) return top ? `${top}\n` : ""
  return `${top ? `${top}\n\n` : ""}${entries.map(pointer).join("\n")}\n`
}

/**
 * Оглавление, как оно идёт в чат: без шапки файла и без комментариев — они для человека и для
 * программы, не для модели.
 */
export function loaded(index: string): string {
  const text = index.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").replace(/<!--[\s\S]*?-->/g, "")
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd())
  while (lines.length && !lines[0]!.trim()) lines.shift()
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  return lines.length ? `${lines.join("\n")}\n` : ""
}

export interface IndexLimits {
  /** Сколько строк оглавления идёт в чат. */
  readonly maxLines: number
  /** Сколько байт оглавления идёт в чат. */
  readonly maxBytes: number
  /** Сколько знаков — прежний предел машины, когда он задан. */
  readonly maxChars?: number
}

export interface Fitted {
  /** Что идёт в чат: первые строки оглавления, сколько помещается. */
  text: string
  /** Строк в оглавлении и сколько из них идёт в чат. */
  lines: number
  kept: number
  /** Размер оглавления в байтах. */
  bytes: number
  /** Какой предел сработал: строк или размера. Не обрезано — нет. */
  over?: "lines" | "size"
}

const bytesOf = (text: string) => new TextEncoder().encode(text).length

/**
 * Оглавление в пределах чата: первые строки — сколько их помещается в предел строк и в предел
 * размера, что наступит раньше. Мерится то, что идёт в чат: без шапки файла и комментариев.
 */
export function fit(index: string, limits: IndexLimits): Fitted {
  const text = loaded(index)
  const all = text ? text.slice(0, -1).split("\n") : []
  let kept = 0
  let over: Fitted["over"]
  for (let [bytes, chars] = [0, 0]; kept < all.length; kept++) {
    if (kept >= limits.maxLines) {
      over = "lines"
      break
    }
    bytes += bytesOf(all[kept]!) + 1
    chars += all[kept]!.length + 1
    if (bytes > limits.maxBytes || (limits.maxChars !== undefined && chars > limits.maxChars)) {
      over = "size"
      break
    }
  }
  return {
    text: all
      .slice(0, kept)
      .map((line) => `${line}\n`)
      .join(""),
    lines: all.length,
    kept,
    bytes: bytesOf(text),
    ...(over ? { over } : {}),
  }
}

/**
 * Близко ли оглавление к пределу: доля предела строк или размера, в процентах, с которой модели
 * напоминают его сократить.
 */
export function near(fitted: Fitted, limits: IndexLimits, percent: number): boolean {
  const chars = limits.maxChars === undefined ? false : fitted.text.length * 100 >= limits.maxChars * percent
  return (
    !fitted.over &&
    (fitted.lines * 100 >= limits.maxLines * percent || fitted.bytes * 100 >= limits.maxBytes * percent || chars)
  )
}
