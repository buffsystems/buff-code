// Buff (#1237): чаты, которые человек передаёт, чтобы улучшить модель, — вся работа машины:
// когда предложить, что можно передать, очередь отправки и удаление. Чат считается переданным,
// только когда склад принял его целиком; не принят — следующая попытка через сутки (срок называет
// сервер), и так до успеха. Без участия человека не уходит ничего.
import type { BuffImprove } from "@opencode/schema/buff-improve"
import type { Handed, Transfer } from "./document.js"
import { pack, sha256 } from "./document.js"
import type { Queued, State, Store } from "./store.js"
import { NotAccepted, upload, type UploadPorts } from "./upload.js"

/** Чат машины — корневой: помощники уходят вместе с ним. */
export interface LocalChat {
  readonly id: string
  readonly title: string
  readonly project: string | null
  readonly created: number
  readonly updated: number
  /** Идёт в счёт новых чатов: запуски автоматизаций и перенесённые чаты — нет. */
  readonly counted: boolean
}

export interface Ports {
  readonly store: Store
  /** Какой-нибудь чат сейчас работает: предлагать посреди работы нельзя. */
  busy(): Promise<boolean>
  /** Все корневые чаты машины. */
  chats(): Promise<LocalChat[]>
  /** Чат с перепиской; его уже нет — null. */
  transfer(id: string): Promise<{ chat: Transfer; helpers: Transfer[] } | null>
  read(handed: Handed, chat: Transfer): Promise<Uint8Array | undefined>
  /** Команда `improve` серверу; `account` — от имени вошедшего. Отказ и обрыв — исключением. */
  ask(body: Record<string, unknown>, account: Account | null): Promise<Record<string, unknown>>
  /** Кто вошёл в аккаунт Buff; null — никто. Узнать не удалось — исключением. */
  account(): Promise<Account | null>
  readonly files: Omit<UploadPorts, "ask">
  /** Имя машины на шлюзе — под ним сервер хранит её чаты. */
  machine(): string | null
  changed(): void
  /** Работа кончилась: связь со шлюзом, поднятую ради неё, можно отпустить. */
  idle(): Promise<void>
  readonly version: string
  now(): number
  gzip(text: string): Uint8Array
  warn(message: string, fields?: Record<string, unknown>): void
}

export interface Account {
  readonly login: string
  readonly token: string
}

interface Server {
  readonly at: number
  readonly login: string | null
  readonly open: boolean
  readonly every: number
  readonly retryMs: number
  readonly piece: number
  readonly person: { readonly off: boolean; readonly since: number } | null
}

const HOUR_MS = 3_600_000
/** Как долго верить прошлому ответу сервера; без входа спрашивать чаще раза в сутки не о чем. */
const FRESH_MS = HOUR_MS
const FRESH_ANONYMOUS_MS = 24 * HOUR_MS
/** Пока сервер своих чисел не назвал — его умолчания. */
const RETRY_MS = 24 * HOUR_MS
const PIECE = 4 * 1024 * 1024
const EVERY = 50

/** Передать чаты отсюда нельзя: службы нет. */
export const CLOSED: BuffImprove.Status = { available: false, offer: false, off: false, signedIn: false, every: EVERY }

const num = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback

/** Ответ сервера на `state`. */
export function serverOf(reply: Record<string, unknown>, login: string | null, at: number): Server {
  const person = reply.person as { off?: unknown; since?: unknown } | null | undefined
  return {
    at,
    login,
    open: reply.open === true,
    every: num(reply.every, EVERY),
    retryMs: num(reply.retry_hours, 24) * HOUR_MS,
    piece: num(reply.piece_bytes, PIECE),
    person: person ? { off: person.off === true, since: Number(person.since) || 0 } : null,
  }
}

/** Досчитать чаты, начатые с прошлого счёта: удалённый потом чат из счёта не выпадает. */
export function counted(state: State, chats: readonly LocalChat[]): State {
  const fresh = chats.filter((chat) => chat.counted && chat.created > state.countedTo)
  if (fresh.length === 0) return state
  return {
    ...state,
    total: state.total + fresh.length,
    countedTo: Math.max(...fresh.map((chat) => chat.created)),
  }
}

export class Improve {
  private server: Server | null = null
  private asking: Promise<Server | null> | null = null
  private working: Promise<void> | null = null
  /** Чат, который едет прямо сейчас. */
  private sending: string | null = null
  /** Отпечатки изменившихся чатов на их последнее изменение: считать их дорого. */
  private readonly prints = new Map<string, { updated: number; until: number; same: boolean }>()
  readonly p: Ports

  constructor(ports: Ports) {
    this.p = ports
  }

  async status(): Promise<BuffImprove.Status> {
    const chats = await this.p.chats()
    const state = await this.count(chats)
    const account = await this.p.account().catch(() => undefined)
    const server = await this.known(account, state)
    const off = state.off || server?.person?.off === true
    const since = server?.person ? server.person.since : state.total - state.base
    return {
      available: server?.open === true,
      // Передавать нечего — и предлагать нечего.
      offer:
        server?.open === true &&
        !off &&
        since >= server.every &&
        !(await this.p.busy()) &&
        (await this.offered(chats, state)).length > 0,
      off,
      signedIn: Boolean(account) || Boolean(server?.person),
      every: server?.every ?? EVERY,
    }
  }

  /** Чаты, которые можно передать: новые и изменившиеся; те, что уже в очереди, — нет. */
  async chats(): Promise<BuffImprove.Chat[]> {
    const chats = await this.p.chats()
    return this.offered(chats, await this.p.store.get())
  }

  async answer(answer: BuffImprove.Answer): Promise<void> {
    const off = answer === "no"
    await this.settle(off)
    this.p.changed()
  }

  /** Согласие на эти чаты, как они есть сейчас; отправка — в фоне. */
  async send(ids: readonly string[]): Promise<void> {
    const wanted = new Set(ids)
    const chosen = (await this.chats()).filter((chat) => wanted.has(chat.id))
    const account = await this.p.account()
    const consentAt = this.p.now()
    await this.p.store.change((state) => ({
      ...state,
      queue: [
        ...state.queue,
        ...chosen.map((chat) => ({
          chat: chat.id,
          title: chat.title,
          consentAt,
          login: account?.login ?? null,
          nextAt: 0,
        })),
      ],
    }))
    // Передал — значит, ответил: снова предложим через столько же новых чатов. Отказ при этом
    // остаётся отказом: чат можно передать и из меню, а само предложение человек выключил.
    await this.settle((await this.p.store.get()).off || this.server?.person?.off === true)
    this.p.changed()
    void this.work()
  }

  async sent(): Promise<BuffImprove.Sent[]> {
    const [state, account] = await Promise.all([this.p.store.get(), this.p.account()])
    const machine = this.p.machine() ?? ""
    const queue = state.queue.map((item) => ({
      id: item.chat,
      machine,
      title: item.title,
      state: item.chat === this.sending || item.nextAt <= this.p.now() ? ("sending" as const) : ("waiting" as const),
      at: item.nextAt > this.p.now() ? item.nextAt : null,
    }))
    const waiting = new Set(queue.map((item) => item.id))
    // Ничего с этой машины не передавали и никто не вошёл — серверу нечего рассказать.
    if (!account && Object.keys(state.accepted).length === 0) return queue
    const asked = state.accepted
    const reply = await this.p.ask({ act: "list" }, account)
    const chats = (Array.isArray(reply.chats) ? reply.chats : []) as {
      peer: string
      chat: string
      title: string
      sent_at: string
    }[]
    const mine = this.p.machine() ?? ""
    await this.forgotten(asked, new Set(chats.filter((chat) => chat.peer === mine).map((chat) => chat.chat)))
    return [
      ...queue,
      ...chats
        .filter((chat) => !(chat.peer === mine && waiting.has(chat.chat)))
        .map((chat) => ({
          id: chat.chat,
          machine: chat.peer,
          title: chat.title,
          state: "sent" as const,
          at: Date.parse(chat.sent_at) || null,
        })),
    ]
  }

  async remove(id: string, machine: string): Promise<void> {
    const state = await this.p.store.get()
    const mine = !machine || machine === this.p.machine()
    if (mine) await this.drop(id)
    // Чат, который сервер ещё не видел, удалять там не нужно.
    if (!mine || state.accepted[id] || this.sending === id)
      await this.p.ask({ act: "remove", chat: id, of: machine || this.p.machine() }, await this.p.account())
    if (mine) await this.unaccept((chat) => chat === id)
    this.p.changed()
  }

  async removeAll(): Promise<void> {
    await this.p.store.change((state) => ({ ...state, queue: [] }))
    await this.p.ask({ act: "remove", all: true }, await this.p.account())
    await this.unaccept(() => true)
    this.p.changed()
  }

  /** Чат удалён на машине: в очереди ему больше нечего отправить. */
  async deleted(id: string): Promise<void> {
    const state = await this.p.store.get()
    if (!state.queue.some((item) => item.chat === id)) return
    await this.drop(id)
    this.p.changed()
  }

  /** Отправить всё, чей срок подошёл; одна отправка за раз. */
  work(): Promise<void> {
    this.working ??= this.run().finally(() => (this.working = null))
    return this.working
  }

  // --- внутри --------------------------------------------------------------------------------

  private async run(): Promise<void> {
    let did = false
    const tried = new Set<string>()
    for (;;) {
      const now = this.p.now()
      const item = (await this.p.store.get()).queue.find((one) => one.nextAt <= now && !tried.has(one.chat))
      if (!item) break
      did = true
      tried.add(item.chat)
      this.sending = item.chat
      this.p.changed()
      try {
        await this.deliver(item)
      } catch (err) {
        this.p.warn("improve: a chat was not accepted", { chat: item.chat, err: String(err) })
        const nextAt = this.p.now() + (this.server?.retryMs ?? RETRY_MS)
        await this.replace(item, (one) => ({ ...one, nextAt }))
      } finally {
        this.sending = null
        this.p.changed()
      }
    }
    if (did) await this.p.idle()
  }

  private async deliver(item: Queued): Promise<void> {
    const account = await this.accountOf(item)
    const server = await this.ask(account, await this.p.store.get())
    if (!server.open) throw new NotAccepted("the server takes no chats now")
    const found = await this.p.transfer(item.chat)
    if (!found) return void (await this.drop(item.chat))
    const packed = await pack({ ...found, consentAt: item.consentAt, version: this.p.version, read: this.p.read })
    const before = (await this.p.store.get()).accepted[item.chat]
    if (before?.fingerprint === packed.fingerprint) return this.accept(item, packed.fingerprint)
    const doc = this.p.gzip(JSON.stringify(packed.document))
    const files = new Map([...packed.blobs, [sha256(doc), doc] as const])
    const ask = (body: Record<string, unknown>) => this.p.ask(body, account)
    const reply = await ask({ act: "missing", blobs: Array.from(files.keys()) })
    for (const sha of Array.isArray(reply.missing) ? (reply.missing as string[]) : []) {
      if (!(await this.held(item))) return
      const bytes = files.get(sha)
      if (bytes) await upload({ ...this.p.files, ask }, sha, bytes, server.piece)
    }
    // Человек отменил, пока файлы ехали: чат не записывается, а файлы склад уберёт сам.
    if (!(await this.held(item))) return
    const stored = await ask({
      act: "store",
      chat: item.chat,
      doc: sha256(doc),
      blobs: Array.from(packed.blobs.keys()),
      fingerprint: packed.fingerprint,
      title: item.title,
      consent_at: Math.floor(item.consentAt / 1000),
      info: { ...packed.info, version: this.p.version },
    })
    if (stored.stored !== true) throw new NotAccepted("the warehouse misses files of the chat")
    if (!(await this.held(item))) return void (await ask({ act: "remove", chat: item.chat, of: this.p.machine() }))
    await this.accept(item, packed.fingerprint)
  }

  /** Согласие дано от аккаунта — чат уходит от него же; вошёл другой или никто — ждёт. */
  private async accountOf(item: Queued): Promise<Account | null> {
    if (item.login === null) return null
    const account = await this.p.account()
    if (account?.login !== item.login) throw new NotAccepted("the account that agreed is not signed in")
    return account
  }

  private accept(item: Queued, fingerprint: string): Promise<void> {
    this.prints.delete(item.chat)
    return this.p.store
      .change((state) => ({
        ...state,
        queue: state.queue.filter((one) => one.chat !== item.chat),
        accepted: { ...state.accepted, [item.chat]: { fingerprint, until: item.consentAt } },
      }))
      .then(() => undefined)
  }

  private async held(item: Queued): Promise<boolean> {
    return (await this.p.store.get()).queue.some((one) => one.chat === item.chat && one.consentAt === item.consentAt)
  }

  private replace(item: Queued, next: (one: Queued) => Queued): Promise<State> {
    return this.p.store.change((state) => ({
      ...state,
      queue: state.queue.map((one) => (one.chat === item.chat && one.consentAt === item.consentAt ? next(one) : one)),
    }))
  }

  private drop(id: string): Promise<State> {
    return this.p.store.change((state) => ({ ...state, queue: state.queue.filter((one) => one.chat !== id) }))
  }

  private unaccept(gone: (chat: string) => boolean): Promise<State> {
    return this.p.store.change((state) => ({
      ...state,
      accepted: Object.fromEntries(Object.entries(state.accepted).filter(([chat]) => !gone(chat))),
    }))
  }

  /**
   * Удалённое с другой машины аккаунта: здесь такой чат снова можно передать. Судим только о том,
   * что было принято до вопроса: чат, принятый, пока сервер отвечал, в ответе не назван.
   */
  private async forgotten(asked: State["accepted"], kept: ReadonlySet<string>): Promise<void> {
    const gone = new Set(Object.keys(asked).filter((chat) => !kept.has(chat)))
    if (gone.size) await this.unaccept((chat) => gone.has(chat))
  }

  private async count(chats: readonly LocalChat[]): Promise<State> {
    const state = await this.p.store.get()
    return counted(state, chats) === state ? state : this.p.store.change((now) => counted(now, chats))
  }

  /** Ответ человека: счёт новых чатов начинается заново — здесь и у его аккаунта. */
  private async settle(off: boolean): Promise<void> {
    const state = await this.p.store.change((now) => ({ ...now, off, base: now.total }))
    this.server = this.server && { ...this.server, person: this.server.person && { off, since: 0 } }
    const account = await this.p.account().catch(() => null)
    if (!account && !this.server?.person) return
    await this.p.ask({ act: "answer", off, total: state.total }, account).catch((err: unknown) => {
      // Ответ дойдёт до аккаунта со следующим; на этой машине он уже действует.
      this.p.warn("improve: the answer did not reach the server", { err: String(err) })
    })
  }

  private async offered(chats: readonly LocalChat[], state: State): Promise<BuffImprove.Chat[]> {
    const queued = new Set(state.queue.map((item) => item.chat))
    const rows = chats.filter((chat) => !queued.has(chat.id)).toSorted((a, b) => b.updated - a.updated)
    const out: BuffImprove.Chat[] = []
    for (const chat of rows) {
      const before = state.accepted[chat.id]
      if (before && (await this.same(chat, before))) continue
      out.push({ id: chat.id, title: chat.title, project: chat.project, updated: chat.updated, changed: !!before })
    }
    return out
  }

  /** Изменился ли переданный чат: переименование и просмотр сдвигают время, но не содержимое. */
  private async same(chat: LocalChat, before: { fingerprint: string; until: number }): Promise<boolean> {
    if (chat.updated <= before.until) return true
    const known = this.prints.get(chat.id)
    if (known?.updated === chat.updated && known.until === before.until) return known.same
    const found = await this.p.transfer(chat.id)
    if (!found) return true
    const packed = await pack({ ...found, consentAt: this.p.now(), version: this.p.version, read: async () => undefined })
    const same = packed.fingerprint === before.fingerprint
    this.prints.set(chat.id, { updated: chat.updated, until: before.until, same })
    return same
  }

  /** Что сервер отвечал недавно; пора спросить снова — спрашиваем, не ответил — прежнее. */
  private async known(account: Account | null | undefined, state: State): Promise<Server | null> {
    const login = account === undefined ? (this.server?.login ?? null) : (account?.login ?? null)
    const server = this.server?.login === login ? this.server : null
    const fresh = server?.person ? FRESH_MS : FRESH_ANONYMOUS_MS
    if (server && this.p.now() - server.at < fresh) return server
    if (account === undefined) return server
    this.asking ??= this.ask(account, state)
      .then(async (got) => {
        if (state.queue.length === 0) await this.p.idle()
        return got
      })
      .catch((err: unknown) => {
        this.p.warn("improve: the server does not answer", { err: String(err) })
        return null
      })
      .finally(() => (this.asking = null))
    return (await this.asking) ?? server
  }

  private async ask(account: Account | null, state: State): Promise<Server> {
    const reply = await this.p.ask({ act: "state", total: state.total }, account)
    this.server = serverOf(reply, account?.login ?? null, this.p.now())
    return this.server
  }
}
