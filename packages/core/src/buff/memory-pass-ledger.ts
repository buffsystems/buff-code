export * as BuffMemoryPassLedger from "./memory-pass-ledger.js"

import { appendFile, mkdir, readFile, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { diffLines } from "diff"

/**
 * Учёт фоновых проходов памяти (#1137; когда им идти — memory-passes.ts): замок на каталог памяти,
 * чтобы два движка не вели уборку разом, и журнал — строка на проход с полным набором метрик
 * (токены, файлы, строки, расследования, время). Журнал лежит в каталоге памяти и только
 * дописывается: по нему клиентам показан расход проходов.
 */

// --- замок: один движок на каталог -----------------------------------------------------------

export const LOCK = ".passes.lock"
/** Замок старше этого считается брошенным: проход столько не длится. */
export const LOCK_STALE_MS = 30 * 60_000

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return (cause as { code?: string }).code === "EPERM"
  }
}

/** Взять замок каталога; занят живым владельцем — ничего. Отпускает тот, кто взял. */
export async function lock(dir: string, at: { readonly now: number; readonly pid: number }) {
  const file = path.join(dir, LOCK)
  await mkdir(dir, { recursive: true })
  for (const attempt of [0, 1]) {
    try {
      await writeFile(file, JSON.stringify({ pid: at.pid, at: at.now }), { flag: "wx" })
      return { release: () => unlink(file).catch(() => undefined) }
    } catch {
      if (attempt === 1) return undefined
      const held = await readFile(file, "utf8")
        .then((text) => JSON.parse(text) as { pid?: number; at?: number })
        .catch(() => ({}) as { pid?: number; at?: number })
      const stale =
        typeof held.pid !== "number" ||
        typeof held.at !== "number" ||
        !alive(held.pid) ||
        at.now - held.at > LOCK_STALE_MS
      if (!stale) return undefined
      await unlink(file).catch(() => undefined)
    }
  }
  return undefined
}

// --- учёт: что сделал каждый проход ----------------------------------------------------------

export const LEDGER = ".passes.jsonl"

export interface Tokens {
  readonly input: number
  readonly output: number
  readonly cache: number
  readonly total: number
}
export interface Pass {
  readonly kind: "extraction" | "consolidation"
  readonly chat?: string
  readonly started: number
  readonly finished: number
  /**
   * `done` — прошёл; `no-write` — на вопрос «есть ли что сохранять» ответ «нет», прохода не было;
   * `failed` — упал; `cancelled` — остановлен человеком; `interrupted` — прерван остановкой движка.
   */
  readonly outcome: "done" | "no-write" | "failed" | "cancelled" | "interrupted"
  readonly tokens: Tokens
  readonly files: { readonly added: number; readonly deleted: number; readonly modified: number }
  readonly lines: { readonly added: number; readonly deleted: number }
  /** Расследования: проход их не ведёт, но набор метрик полный — нули записаны. */
  readonly investigations: { readonly done: number; readonly active: number }
  /**
   * Отметка, а не проход: уборку, которая затронула и этот каталог, вёл и записал каталог `by`.
   * Здесь она только заводит заново срок следующей уборки; расход и счёт проходов — в журнале `by`.
   */
  readonly by?: string
}

const NOTHING = { files: { added: 0, deleted: 0, modified: 0 }, lines: { added: 0, deleted: 0 } }
/** Отметить в каталоге, что его убрал проход, записанный в каталоге `by`. */
export const covered = (dir: string, by: string, at: { readonly started: number; readonly finished: number }) =>
  record(dir, {
    kind: "consolidation",
    ...at,
    outcome: "done",
    tokens: { input: 0, output: 0, cache: 0, total: 0 },
    ...NOTHING,
    investigations: { done: 0, active: 0 },
    by,
  })

/** Дописать проход в журнал каталога: строка на проход, ничего не переписывается. */
export async function record(dir: string, pass: Pass): Promise<void> {
  await mkdir(dir, { recursive: true })
  await appendFile(path.join(dir, LEDGER), `${JSON.stringify({ ...pass, elapsedMs: pass.finished - pass.started })}\n`)
}

const counted = (pass: Pass) => (pass.outcome === "no-write" || pass.by ? 0 : 1)
const ZERO: Tokens = { input: 0, output: 0, cache: 0, total: 0 }
type Sum = { readonly passes: number; readonly tokens: Tokens }
// Вопрос без прохода (`no-write`) стоит токенов, но проходом не считается.
const add = (sum: Sum | undefined, tokens: Tokens, count = 1): Sum => {
  const base = sum ?? { passes: 0, tokens: ZERO }
  return {
    passes: base.passes + count,
    tokens: {
      input: base.tokens.input + tokens.input,
      output: base.tokens.output + tokens.output,
      cache: base.tokens.cache + tokens.cache,
      total: base.tokens.total + tokens.total,
    },
  }
}

/** Сколько проходов было и сколько токенов они стоили: всего по видам и по чатам. */
export async function summary(dir: string) {
  const text = await readFile(path.join(dir, LEDGER), "utf8").catch(() => "")
  const passes = text.split("\n").flatMap((line): Pass[] => {
    try {
      return line.trim() ? [JSON.parse(line) as Pass] : []
    } catch {
      return []
    }
  })
  const of = (kind: Pass["kind"]) =>
    passes
      .filter((pass) => pass.kind === kind)
      .reduce<Sum>((sum, pass) => add(sum, pass.tokens, counted(pass)), { passes: 0, tokens: ZERO })
  const chats: Record<string, Sum> = {}
  for (const pass of passes) if (pass.chat) chats[pass.chat] = add(chats[pass.chat], pass.tokens, counted(pass))
  const last = passes.findLast((pass) => pass.kind === "consolidation" && pass.outcome === "done")
  return {
    extraction: of("extraction"),
    consolidation: of("consolidation"),
    chats,
    ...(last ? { lastConsolidation: last.finished } : {}),
  }
}

/** Что проход изменил в каталоге: файлы и строки — по снимкам до и после. */
export function changed(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>) {
  const result = { files: { added: 0, deleted: 0, modified: 0 }, lines: { added: 0, deleted: 0 } }
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, is] = [before[name], after[name]]
    if (was === is) continue
    if (was === undefined) result.files.added++
    else if (is === undefined) result.files.deleted++
    else result.files.modified++
    for (const part of diffLines(was ?? "", is ?? "")) {
      if (part.added) result.lines.added += part.count ?? 0
      if (part.removed) result.lines.deleted += part.count ?? 0
    }
  }
  return result
}
