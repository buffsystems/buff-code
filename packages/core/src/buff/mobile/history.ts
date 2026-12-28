// Buff (#1296): переписка чата для телефона — прямо из базы, без байтов приложенных файлов. Через
// сервер каждое сообщение шло целиком: чат с чертежами и моделями — десятки мегабайт, которые при
// каждом чтении проверялись, перекодировались и тут же выбрасывались. На это уходили секунды, и всё
// это время служба не отвечала никому, — а пока агент пишет, последние сообщения читаются снова и снова.
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm"
import { Effect, Schema } from "effect"
import type { Database } from "../../database/database.js"
import { SessionHistory } from "../../session/history.js"
import { SessionMessage } from "../../session/message.js"
import type { SessionSchema } from "../../session/schema.js"
import { SessionMessageTable, SessionTable } from "../../session/sql.js"
import { shownType } from "./picture-type.js"
import { CLIP } from "./clip.js"
import { base64Bytes } from "./message-files.js"

type Db = Database.Interface["db"]
type Row = typeof SessionMessageTable.$inferSelect

export interface PageQuery {
  limit: number
  order?: "asc" | "desc"
  cursor?: string
}

export interface History {
  /** Страница сообщений, как её отдаёт сервер, но у файлов только имя, тип и размер, а длинный вывод
   *  инструментов — началом (`clip` телефона режет его короче и сам помечает обрезанным). */
  page(session: string, query: PageQuery): Promise<{ data: unknown[]; cursor: { previous?: string; next?: string } }>
  /** Весь чат по порядку — для публичной ссылки: файлы без байтов, вывод инструментов целиком. */
  whole(session: string): Promise<unknown[]>
  /** Сообщение целиком, с файлами. */
  message(session: string, id: string): Promise<unknown>
}

/** Знаков в строке базы, после которых сообщение тяжёлое: читается по одному и разбирается один раз. */
const HEAVY = 64 * 1024
/** Лёгких сообщений за один запрос к базе. */
const AT_ONCE = 500
/** Сколько разобранных тяжёлых сообщений держать под рукой: они уже без байтов и весят немного. */
const KEPT = 200
/** Сообщение, изменённое только что, ещё пишется: две записи в одну миллисекунду не различить. */
const SETTLED_MS = 1_000

const encode = Schema.encodeUnknownEffect(SessionMessage.Info)

interface FileData {
  data?: unknown
  mime?: unknown
}

const filesOf = (data: unknown): FileData[] => {
  const files = (data as { files?: unknown }).files
  return Array.isArray(files) ? files : []
}

/** Строка базы, у файлов которой байты отложены в сторону: проверять и перекодировать их незачем. */
function apart(row: Row): { row: Row; bytes: string[] } {
  const files = filesOf(row.data)
  if (!files.length) return { row, bytes: [] }
  const bytes = files.map((file) => (typeof file.data === "string" ? file.data : ""))
  return { row: { ...row, data: { ...row.data, files: files.map((file) => ({ ...file, data: "" })) } as unknown as Row["data"] }, bytes }
}

/** Вывод инструментов — началом: чуть длиннее того, что покажет телефон, чтобы обрез был виден. */
const short = (value: unknown): unknown => {
  if (typeof value === "string") return value.length > CLIP + 1 ? value.slice(0, CLIP + 1) : value
  if (Array.isArray(value)) return value.map(short)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, short(v)]))
  return value
}

/** Сообщение, как его отдаёт сервер. */
const shown = (row: Row): Promise<Record<string, unknown>> =>
  Effect.runPromise(SessionHistory.decodeMessageRow(row).pipe(Effect.flatMap(encode))).then(
    (message) => JSON.parse(JSON.stringify(message)) as Record<string, unknown>,
  )

async function withoutBytes(row: Row, clipped: boolean): Promise<unknown> {
  const { row: bare, bytes } = apart(row)
  const message = await shown(bare)
  const content = clipped && Array.isArray(message.content)
    ? { content: message.content.map((part) => ((part as { type?: unknown })?.type === "tool" ? short(part) : part)) }
    : {}
  if (!bytes.length) return { ...message, ...content }
  const files = filesOf(message).map(({ data: _data, mime, ...file }, i) => ({ ...file, ...(typeof mime === "string" ? { mime: shownType(mime) } : {}), size: base64Bytes(bytes[i]!), withheld: true }))
  return { ...message, ...content, files }
}

const cursorOf = (message: unknown, order: string, direction: "previous" | "next") =>
  Buffer.from(JSON.stringify({ id: (message as { id: string }).id, order, direction })).toString("base64url")

const readCursor = (cursor: string) =>
  JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { id: string; order: "asc" | "desc"; direction: "previous" | "next" }

/** Строка списка: имя сообщения, по чему видно, что оно изменилось, и сколько весит. */
const LISTED = {
  id: SessionMessageTable.id,
  changed: SessionMessageTable.time_updated,
  length: sql<number>`length(${SessionMessageTable.data})`,
}
interface Listed {
  id: SessionMessage.ID
  changed: number
  length: number
}

export function historyOf(db: Db): History {
  /** Тяжёлые сообщения без байтов: по одному на имя, изменённое в базе читается заново. */
  const kept = new Map<string, { version: string; message: Promise<unknown> }>()

  const rowOf = async (id: SessionMessage.ID) =>
    Effect.runPromise(db.select().from(SessionMessageTable).where(eq(SessionMessageTable.id, id)).get().pipe(Effect.orDie))

  const heavy = ({ id, changed, length }: Listed, clipped: boolean): Promise<unknown> => {
    const version = `${changed} ${length}`
    const name = clipped ? id : `${id} whole`
    const known = kept.get(name)
    kept.delete(name)
    if (known?.version === version) {
      kept.set(name, known)
      return known.message
    }
    const message = rowOf(id).then((row) => (row ? withoutBytes(row, clipped) : undefined))
    if (Date.now() - changed < SETTLED_MS) return message
    kept.set(name, { version, message })
    message.catch(() => kept.get(name)?.message === message && kept.delete(name))
    for (const old of kept.keys()) {
      if (kept.size <= KEPT) break
      kept.delete(old)
    }
    return message
  }

  /** Сообщения названных строк, в том же порядке: лёгкие — вместе, тяжёлые — по одному. */
  const read = async (listed: Listed[], clipped: boolean): Promise<unknown[]> => {
    const light = listed.filter((row) => row.length <= HEAVY).map((row) => row.id)
    const small = new Map<string, Row>()
    for (let at = 0; at < light.length; at += AT_ONCE) {
      const some = light.slice(at, at + AT_ONCE)
      const rows = await Effect.runPromise(
        db.select().from(SessionMessageTable).where(inArray(SessionMessageTable.id, some)).all().pipe(Effect.orDie),
      )
      for (const row of rows) small.set(row.id, row)
    }
    const found: unknown[] = []
    for (const row of listed) {
      const here = small.get(row.id)
      const message = here ? await withoutBytes(here, clipped) : await heavy(row, clipped)
      if (message) found.push(message)
    }
    return found
  }

  const known = async (session: string) => {
    const found = await Effect.runPromise(
      db.select({ id: SessionTable.id }).from(SessionTable).where(eq(SessionTable.id, session as SessionSchema.ID)).get().pipe(Effect.orDie),
    )
    if (!found) throw new Error(`Session not found: ${session}`)
  }

  return {
    async page(session, query) {
      const sessionID = session as SessionSchema.ID
      const at = query.cursor ? readCursor(query.cursor) : undefined
      const asked = at?.order ?? query.order ?? "desc"
      const back = at?.direction === "previous"
      const order = back ? (asked === "asc" ? "desc" : "asc") : asked
      await known(session)
      const anchor = at
        ? await Effect.runPromise(
            db
              .select({ seq: SessionMessageTable.seq })
              .from(SessionMessageTable)
              .where(and(eq(SessionMessageTable.session_id, sessionID), eq(SessionMessageTable.id, at.id as SessionMessage.ID)))
              .get()
              .pipe(Effect.orDie),
          )
        : undefined
      if (at && !anchor) return { data: [], cursor: {} }
      const listed = await Effect.runPromise(
        db
          .select(LISTED)
          .from(SessionMessageTable)
          .where(
            and(
              eq(SessionMessageTable.session_id, sessionID),
              anchor ? (order === "asc" ? gt(SessionMessageTable.seq, anchor.seq) : lt(SessionMessageTable.seq, anchor.seq)) : undefined,
            ),
          )
          .orderBy(order === "asc" ? asc(SessionMessageTable.seq) : desc(SessionMessageTable.seq))
          .limit(query.limit)
          .all()
          .pipe(Effect.orDie),
      )
      const found = await read(back ? listed.toReversed() : listed, true)
      return {
        data: found,
        cursor: found.length
          ? { previous: cursorOf(found[0], asked, "previous"), next: cursorOf(found.at(-1), asked, "next") }
          : {},
      }
    },
    async whole(session) {
      await known(session)
      const listed = await Effect.runPromise(
        db
          .select(LISTED)
          .from(SessionMessageTable)
          .where(eq(SessionMessageTable.session_id, session as SessionSchema.ID))
          .orderBy(asc(SessionMessageTable.seq))
          .all()
          .pipe(Effect.orDie),
      )
      return read(listed, false)
    },
    async message(session, id) {
      const row = await rowOf(id as SessionMessage.ID)
      if (!row || row.session_id !== session) throw new Error(`Message not found: ${id}`)
      const { row: bare, bytes } = apart(row)
      const message = await shown(bare)
      return bytes.length ? { ...message, files: filesOf(message).map((file, i) => ({ ...file, data: bytes[i] })) } : message
    },
  }
}
