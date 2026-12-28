// Buff (#816, эпик #769): публичные ссылки машины — логика без ввода-вывода. Запись живёт здесь
// (store.ts), на шлюзе лишь индекс «id → машина»: ссылка объявляется там при создании и отзывается
// при удалении — своём или источника. Зритель шлюза спрашивает содержимое командами `share.*`, и
// каждая проходит правила ссылки: включена ли, не истёк ли срок, верен ли пароль. Всё, что
// отвечает, строится из сообщений сессии в момент запроса — у нас ничего не оседает.
import {
  isShareId,
  newShareId,
  parseShareFileArgs,
  parseShareViewArgs,
  ProtocolError,
  RefusalError,
  sharePluginFile,
  type ShareDocument,
  SHARE_FILE,
  SHARE_VIEW,
  type Parcels,
  type PeerLog,
  type Reply,
  type ShareRefusal,
} from "@buff/mobile-protocol"
import { phoneRefusal } from "../mobile/refusal.js"
import { BuffChatPlugin } from "@opencode/schema/buff-chat-plugin"
import {
  allItems,
  buildDocument,
  attachedFile,
  pluginsOf,
  sentFile,
  type PluginEntry,
  type StoredMessage,
} from "./document.js"
import { SharedFiles, type WholeFile } from "./files.js"
import { hashPassword, verifyPassword, type ShareRecord, type ShareStore } from "./store.js"

export interface LinkPorts {
  store: ShareStore
  /** Шлюз: buff.systems или стенд — хост ссылок. */
  gatewayHost: string
  /** Команда шлюзу в имени машины (связь поднимается, если её нет): объявить / отозвать ссылку. */
  publish(id: string, expiresAt: number | null): Promise<boolean>
  revoke(id: string): Promise<boolean>
  /** Сессия, как её знает сервер; null — её больше нет. */
  /** `parent` — сессия, чей субагент её вёл (#893). */
  session(id: string): Promise<{ title: string; active?: boolean; parent?: string } | null>
  /** Все сообщения сессии по порядку. */
  messages(session: string): Promise<StoredMessage[]>
  /** Сообщение с байтами его файлов (#1296): `messages` их не несёт; null — его нет в сессии. */
  message?(session: string, id: string): Promise<StoredMessage | null>
  /** Копия тяжёлой картинки размером с экран (#1296); undefined — файл и сам лёгок или копии не сделать. */
  screen?(key: string, whole: WholeFile): Promise<{ mime: string; bytes: Uint8Array } | undefined>
  /** Файловый шлюз: части файлов мимо канала телефонов. */
  parcels?: Parcels
  /** Байты файла из каталога сессии (#892: файл, переданный агентом); null — его нет или он вне каталога. */
  read?(session: string, file: string): Promise<Uint8Array | null>
  /**
   * Плагины чатов в каталоге сессии (#992): какие есть и страница отрисовщика по id. Без них
   * страница показывает блоки кодом.
   */
  plugins?: {
    list(session: string): Promise<PluginEntry[]>
    view(session: string, id: string): Promise<string | null>
  }
  /** Эпоха, мс. */
  now(): number
  newId?: () => string
  log?: PeerLog
}

/** Ссылка, как её показывают окно, консоль и телефон. */
export interface ShareView {
  id: string
  link: string
  session: string
  kind: "session" | "messages"
  messages: number
  title: string
  hasPass: boolean
  expiresAt: number | null
  tools: boolean
  live: boolean
  enabled: boolean
  created: number
  /** Шлюз знает о ссылке; false — объявление ещё не дошло (нет связи), страница пока её не найдёт. */
  published: boolean
  /** Название сессии-источника сейчас; null — её уже нет. */
  sessionTitle: string | null
}

export interface CreateInput {
  session: string
  messages?: readonly string[]
  title: string
  pass?: string
  expiresAt?: number | null
  tools?: boolean
  live?: boolean
}

export interface UpdateInput {
  title?: string
  /** Новый пароль; пустая строка или null — снять. */
  pass?: string | null
  expiresAt?: number | null
  tools?: boolean
  live?: boolean
  enabled?: boolean
}

const TITLE_MAX = 200
const refused = (why: ShareRefusal): Reply => ({ ok: true, refused: why })
const silent: PeerLog = { info() {}, warn() {}, error() {} }

export class ShareLinks {
  readonly p: LinkPorts
  private readonly log: PeerLog
  private readonly files: SharedFiles

  constructor(ports: LinkPorts) {
    this.p = ports
    this.files = new SharedFiles(ports.parcels)
    this.log = ports.log ?? silent
  }

  link(id: string): string {
    return `https://${this.p.gatewayHost}/share/${id}`
  }

  /** Действующие ссылки (снятые и ждущие отзыва — нет), с названием сессии-источника. */
  async list(): Promise<ShareView[]> {
    const records = (await this.p.store.list()).filter((r) => !r.gone)
    const titles = new Map<string, string | null>()
    for (const id of new Set(records.map((r) => r.session))) titles.set(id, (await this.p.session(id))?.title ?? null)
    return records.map((r) => this.view(r, titles.get(r.session) ?? null))
  }

  /** Есть ли что объявлять или отзывать — тогда связь со шлюзом нужна и без телефонов. */
  async pending(): Promise<boolean> {
    return (await this.p.store.list()).some((r) => r.gone || !r.published)
  }

  async hasActive(): Promise<boolean> {
    return (await this.p.store.list()).some((r) => !r.gone)
  }

  async create(input: CreateInput): Promise<ShareView> {
    const title = (input.title ?? "").trim().slice(0, TITLE_MAX)
    if (!title) throw phoneRefusal("The title is required")
    if (!(await this.p.session(input.session))) throw phoneRefusal("The chat is not found")
    const messages = [...new Set((input.messages ?? []).filter((m) => typeof m === "string" && m))]
    const record: ShareRecord = {
      id: (this.p.newId ?? newShareId)(),
      session: input.session,
      messages,
      title,
      pass: input.pass ? hashPassword(input.pass) : null,
      expiresAt: expiry(input.expiresAt),
      tools: input.tools === true,
      live: input.live === true,
      enabled: true,
      created: this.p.now(),
      published: false,
    }
    // Без шлюза ссылка никому не откроется — лучше сказать это сразу, чем выдать мёртвый адрес.
    if (!(await this.p.publish(record.id, record.expiresAt))) throw this.noGateway()
    record.published = true
    await this.p.store.save(record)
    return this.view(record, (await this.p.session(record.session))?.title ?? null)
  }

  async update(id: string, patch: UpdateInput): Promise<ShareView> {
    const record = await this.live(id)
    const next: ShareRecord = { ...record }
    if (patch.title !== undefined) {
      const title = patch.title.trim().slice(0, TITLE_MAX)
      if (!title) throw phoneRefusal("The title is required")
      next.title = title
    }
    if (patch.pass !== undefined) next.pass = patch.pass ? hashPassword(patch.pass) : null
    if (patch.tools !== undefined) next.tools = patch.tools
    if (patch.live !== undefined) next.live = patch.live
    if (patch.enabled !== undefined) next.enabled = patch.enabled
    if (patch.expiresAt !== undefined) {
      next.expiresAt = expiry(patch.expiresAt)
      // Новый срок — шлюзу тоже: он чистит индекс по нему. Не дошло — объявим при следующей связи.
      next.published = await this.p.publish(next.id, next.expiresAt)
    }
    await this.p.store.save(next)
    return this.view(next, (await this.p.session(next.session))?.title ?? null)
  }

  /** Ссылка снята человеком: отозвать на шлюзе; не вышло — запись ждёт отзыва и исчезнет потом. */
  async remove(id: string): Promise<void> {
    const record = await this.live(id)
    await this.end(record)
  }

  /** Источник удалён (сессия): все его ссылки кончаются — страница скажет «удалён владельцем». */
  async sourceDeleted(session: string): Promise<number> {
    const records = (await this.p.store.list()).filter((r) => r.session === session && !r.gone)
    for (const r of records) await this.end(r)
    return records.length
  }

  /** Объявить, что не объявлено, отозвать, что снято — при каждой связи со шлюзом. */
  async sync(): Promise<void> {
    for (const r of await this.p.store.list()) {
      if (r.gone) {
        if (await this.p.revoke(r.id)) await this.p.store.remove(r.id)
      } else if (!r.published && (await this.p.publish(r.id, r.expiresAt))) {
        await this.p.store.save({ ...r, published: true })
      }
    }
  }

  /** Команда зрителя шлюза: только `share.view` и `share.file`, каждая — через правила ссылки. */
  async serve(op: string, args: unknown): Promise<Reply> {
    if (op === SHARE_VIEW) {
      const a = parsed(parseShareViewArgs, args)
      const opened = await this.open(a.id, a.pass)
      if ("refused" in opened) return refused(opened.refused)
      if (a.sub) return this.subagent(opened.record, a.sub, { after: a.after, limit: a.limit, tail: a.tail })
      const messages = await this.p.messages(opened.record.session)
      const document = buildDocument(
        opened.record,
        messages,
        { after: a.after, limit: a.limit, tail: a.tail },
        opened.title,
        opened.active,
      )
      return { ok: true, document: await this.withPlugins(opened.record.session, document) }
    }
    if (op === SHARE_FILE) {
      const a = parsed(parseShareFileArgs, args)
      const opened = await this.open(a.id, a.pass)
      if ("refused" in opened) return refused(opened.refused)
      const key = `${a.id}\n${a.file}${a.screen ? "\nscreen" : ""}`
      const chunk = await this.files.chunk(key, a, () => this.fileOf(opened.record, a.file, a.screen === true))
      if (!chunk) throw phoneRefusal("No such file")
      return { ok: true, chunk }
    }
    throw phoneRefusal("Not available to the link viewer: {op}", { op })
  }

  /** Файл ссылки с байтами: вид плагина, вложение сообщения или файл, переданный агентом. */
  private async fileOf(record: ShareRecord, file: string, screen: boolean): Promise<WholeFile | null> {
    const messages = await this.p.messages(record.session)
    if (file.startsWith(sharePluginFile(""))) return this.pluginView(record, messages, file.slice(sharePluginFile("").length))
    const whole = (await this.attached(record, messages, file)) ?? (await this.sent(record, messages, file))
    if (!whole || !screen) return whole
    // #1296: странице — копия размером с экран; сам файл — когда его открывают или скачивают.
    const copy = await this.p.screen?.(`${record.session}\n${file}`, whole)
    return copy ? { file: { ...whole.file, mime: copy.mime, size: copy.bytes.length }, bytes: copy.bytes } : whole
  }

  /** Вложение сообщения: байты — у него самого, список их не несёт (#1296). */
  private async attached(record: ShareRecord, messages: StoredMessage[], file: string): Promise<WholeFile | null> {
    const id = file.slice(0, Math.max(0, file.lastIndexOf(":")))
    if (!messages.some((m) => m.id === id && m.files?.length)) return null
    const itself = await this.p.message?.(record.session, id)
    return attachedFile(record, itself ? [itself] : messages, file)
  }

  /** Файл, который агент передал человеку (#892): с диска, из каталога сессии. */
  private async sent(record: ShareRecord, messages: StoredMessage[], file: string): Promise<WholeFile | null> {
    const sent = sentFile(record, messages, file)
    const bytes = sent && this.p.read ? await this.p.read(record.session, sent.path) : null
    return sent && bytes ? { file: { id: file, name: sent.name, mime: sent.mime, size: bytes.length }, bytes } : null
  }

  /** Плагины, что рисуют блоки страницы (#992): владелец их знает, странице — их имена и версии. */
  private async withPlugins(session: string, document: ShareDocument): Promise<ShareDocument> {
    const entries = (await this.pluginList(session)).filter((entry) => entry.enabled && !entry.problem)
    const plugins = pluginsOf(document.items, owners(entries), entries)
    return plugins.length ? { ...document, plugins } : document
  }

  private async pluginList(session: string): Promise<PluginEntry[]> {
    if (!this.p.plugins) return []
    return this.p.plugins.list(session).catch((err: unknown) => {
      this.log.warn("share: plugins not read", { err: String(err) })
      return []
    })
  }

  /**
   * Страница отрисовщика как файл ссылки (#992) — только плагина, чьи блоки есть в том, что
   * ссылка показывает: остальные плагины владельца зрителю не видны.
   */
  private async pluginView(record: ShareRecord, messages: StoredMessage[], id: string): Promise<WholeFile | null> {
    const entries = (await this.pluginList(record.session)).filter((entry) => entry.enabled && !entry.problem)
    const needed = pluginsOf(allItems(record, messages), owners(entries), entries).find((plugin) => plugin.id === id)
    const html = needed && this.p.plugins ? await this.p.plugins.view(record.session, id) : null
    if (!needed || html === null) return null
    const bytes = Buffer.from(html, "utf8")
    return { file: { id: sharePluginFile(id), name: `${id}.html`, mime: "text/html", size: bytes.length }, bytes }
  }

  /**
   * Сессия субагента по ссылке на его родителя (#893): читается только у ссылки на всю сессию,
   * показывающей инструменты, и только потомок этой сессии — иначе такой страницы нет.
   */
  private async subagent(
    record: ShareRecord,
    sub: string,
    page: { after?: string; limit: number; tail?: boolean },
  ): Promise<Reply> {
    if (record.messages.length || !record.tools) return refused("missing")
    const child = await this.p.session(sub)
    if (!child || !(await this.descends(child.parent, record.session))) return refused("missing")
    const whole = { ...record, messages: [], title: "" }
    const document = buildDocument(whole, await this.p.messages(sub), page, child.title, child.active ?? false)
    // The answer names whose session it is: behind an old gateway the viewer would get the parent's.
    return { ok: true, document: { ...document, sub } }
  }

  /** Ведёт ли цепочка родителей к сессии ссылки; глубина ограничена — цикла в данных не ждём, но и не верим. */
  private async descends(parent: string | undefined, root: string): Promise<boolean> {
    for (let id = parent, depth = 0; id && depth < 8; depth++) {
      if (id === root) return true
      id = (await this.p.session(id))?.parent
    }
    return false
  }

  /** Правила ссылки по порядку: есть ли, снята ли, включена ли, не истекла ли, пароль, жив ли источник. */
  private async open(
    id: string,
    pass?: string,
  ): Promise<{ record: ShareRecord; title: string; active: boolean } | { refused: ShareRefusal }> {
    const record = isShareId(id) ? await this.p.store.get(id) : null
    if (!record) return { refused: "missing" }
    if (record.gone) return { refused: "deleted" }
    if (!record.enabled) return { refused: "disabled" }
    if (record.expiresAt !== null && record.expiresAt <= this.p.now()) return { refused: "expired" }
    if (record.pass && (!pass || !verifyPassword(record.pass, pass))) return { refused: "password" }
    const session = await this.p.session(record.session)
    if (!session) {
      // Источник исчез, а событие удаления нас не застало: кончаем ссылку сейчас.
      await this.end(record)
      return { refused: "deleted" }
    }
    return { record, title: session.title, active: session.active === true }
  }

  private async end(record: ShareRecord): Promise<void> {
    if (await this.p.revoke(record.id)) return this.p.store.remove(record.id)
    this.log.warn("share: the gateway did not take the revocation, kept for later", { id: record.id })
    await this.p.store.save({ ...record, gone: true })
  }

  private async live(id: string): Promise<ShareRecord> {
    const record = await this.p.store.get(id)
    if (!record || record.gone) throw phoneRefusal("The link is not found")
    return record
  }

  private noGateway(): RefusalError {
    return phoneRefusal(
      "No link to the gateway {gateway}: the link cannot be published — check the internet and try again.",
      { gateway: this.p.gatewayHost },
    )
  }

  private view(r: ShareRecord, sessionTitle: string | null): ShareView {
    return {
      id: r.id,
      link: this.link(r.id),
      session: r.session,
      kind: r.messages.length ? "messages" : "session",
      messages: r.messages.length,
      title: r.title,
      hasPass: r.pass !== null,
      expiresAt: r.expiresAt,
      tools: r.tools,
      live: r.live,
      enabled: r.enabled,
      created: r.created,
      published: r.published,
      sessionTitle,
    }
  }
}

function expiry(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null
  if (!Number.isSafeInteger(value) || value <= 0)
    throw phoneRefusal("The expiry is not a moment in time")
  return value
}

function parsed<T>(parse: (v: unknown) => T, value: unknown): T {
  try {
    return parse(value)
  } catch (err) {
    if (err instanceof ProtocolError) throw phoneRefusal("A wrong request to the link: {code}", { code: err.code })
    throw err
  }
}

/** Кто рисует блок — как решает приложение владельца: выбор плагина не расходится со страницей. */
function owners(entries: readonly PluginEntry[]): Record<string, string> {
  return BuffChatPlugin.owners(
    entries.map((entry) => ({
      ...entry,
      blocks: [...entry.blocks],
      description: "",
      text: false,
      examples: [],
    })),
  )
}
