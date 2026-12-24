import { randomBytes } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import type { BuffNews } from "@opencode/schema/buff-news"

/**
 * Подписка на письма о возможностях Buff Code (#978). Кто на что подписан, знает сервер; машина помнит
 * свой ключ `ref` (по нему сервер отвечает только о её подписке), почту и закрытое предложение.
 */

export interface Saved {
  readonly ref?: string
  readonly email?: string
  /** Предложение закрыли: само оно больше не показывается. */
  readonly closed?: boolean
}

export interface Store {
  get(): Promise<Saved>
  set(saved: Saved): Promise<void>
}

export function fileStore(dir: string): Store {
  const file = path.join(dir, "news.json")
  return {
    async get() {
      const text = await readFile(file, "utf8").catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return "{}"
        throw err
      })
      return JSON.parse(text) as Saved
    },
    async set(saved) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(`${file}.tmp`, JSON.stringify(saved) + "\n", { mode: 0o600 })
      await rename(`${file}.tmp`, file)
    },
  }
}

type State = BuffNews.Status["state"]
const STATES: readonly State[] = ["none", "pending", "active", "off", "undelivered"]
/** Сколько помнить, рассылает ли сервер письма: предложение спрашивает об этом при каждом новом чате. */
const OPEN_MS = 10 * 60_000

export interface Ports {
  readonly store: Store
  /** Команда сайту аккаунта; отказ и обрыв — исключением. */
  readonly ask: (op: string, fields: Record<string, unknown>) => Promise<Record<string, unknown>>
  readonly now?: () => number
}

export class News {
  private readonly listeners = new Set<() => void>()
  private last: Promise<unknown> = Promise.resolve()
  private seen: { open: boolean; at: number } | undefined
  private readonly p: Ports

  constructor(p: Ports) {
    this.p = p
  }

  watch(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Показать ли предложение само. Кто подписался или закрыл его, того не спрашиваем — и сервер тоже. */
  async offered(): Promise<boolean> {
    const saved = await this.p.store.get()
    if (saved.closed || saved.email) return false
    const now = (this.p.now ?? Date.now)()
    if (!this.seen || now - this.seen.at > OPEN_MS)
      this.seen = { open: (await this.remote(saved.ref ?? key())).open, at: now }
    return this.seen.open
  }

  async status(): Promise<Pick<BuffNews.Status, "open" | "state" | "email">> {
    const saved = await this.p.store.get()
    const got = await this.remote(saved.ref ?? key())
    return { ...got, email: got.state === "none" ? null : (saved.email ?? null) }
  }

  close = (): Promise<void> => this.change(async (saved) => ({ ...saved, closed: true }))

  /** Попросить письмо с кнопкой. Ключ сохраняется до команды: ответ может потеряться, а письмо — уйти. */
  async ask(email: string, source: BuffNews.Source): Promise<BuffNews.Asked["result"]> {
    let result: BuffNews.Asked["result"] = "closed"
    await this.change(async (saved) => {
      const next = { ...saved, ref: saved.ref ?? key() }
      if (!saved.ref) await this.p.store.set(next)
      const reply = await this.p.ask("news_ask", { ref: next.ref, email: email.trim(), source })
      if (reply.result === "sent" || reply.result === "recent" || reply.result === "bad") result = reply.result
      return result === "sent" || result === "recent" ? { ...next, email: email.trim() } : next
    })
    return result
  }

  /** Отписаться или вернуться. Сервер подписки уже не помнит — забываем её и здесь. */
  switch = (on: boolean): Promise<void> =>
    this.change(async (saved) => {
      if (!saved.ref) return saved
      const reply = await this.p.ask("news_switch", { ref: saved.ref, on })
      return reply.result === "gone" ? { closed: true } : saved
    })

  private async remote(ref: string): Promise<{ open: boolean; state: State }> {
    const reply = await this.p.ask("news_state", { ref })
    return { open: reply.open === true, state: STATES.find((state) => state === reply.state) ?? "none" }
  }

  /** Изменения идут по одному; о каждом узнают открытые окна и консоли. */
  private change(next: (saved: Saved) => Promise<Saved>): Promise<void> {
    const run = async () => {
      await this.p.store.set(await next(await this.p.store.get()))
      for (const listener of this.listeners) listener()
    }
    const done = this.last.then(run, run)
    this.last = done
    return done
  }
}

const key = () => randomBytes(24).toString("base64url")
