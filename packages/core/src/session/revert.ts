export * as SessionRevert from "./revert.js"

import { and, asc, eq, gt, gte, inArray } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { Database } from "../database/database.js"
import { Bus } from "../bus.js"
import { Instance } from "../instance/service.js"
import { RelativePath } from "../schema.js"
import { Snapshot } from "../snapshot.js"
import { SessionEvent } from "./event.js"
import { MessageNotFoundError } from "./error.js"
import { SessionMessage } from "./message.js"
import { SessionSchema } from "./schema.js"
import { SessionMessageTable, SessionTable } from "./sql.js"

export { MessageNotFoundError }

interface BoundaryInput {
  readonly sessionID: SessionSchema.ID
  readonly messageID: SessionMessage.ID
}

export const stage = Effect.fn("SessionRevert.stage")(function* (input: {
  session: SessionSchema.Info
  messageID: SessionMessage.ID
  files?: boolean
}) {
  const instances = yield* Instance.Service
  const database = yield* Database.Service
  const bus = yield* Bus.Service

  return yield* Effect.gen(function* () {
    const snapshot = yield* Snapshot.Service
    const original = input.session.revert?.snapshot
      ? Snapshot.ID.make(input.session.revert.snapshot)
      : yield* snapshot.capture()
    const next = yield* plan(database.db, { sessionID: input.session.id, messageID: input.messageID })
    const restore = new Map<RelativePath, Snapshot.ID>()
    if (original) {
      for (const file of input.session.revert?.files ?? []) restore.set(RelativePath.make(file.file), original)
    }
    if (input.files !== false) for (const [file, tree] of next) restore.set(file, tree)
    if (restore.size) yield* snapshot.restore({ files: restore })
    const paths = input.files === false ? [] : Array.from(next.keys())
    const files = original
      ? yield* snapshot.diff({ from: original, to: (yield* snapshot.capture()) ?? original, paths })
      : []
    const revert = {
      messageID: input.messageID,
      snapshot: original,
      files,
    } satisfies SessionSchema.Info["revert"]
    yield* bus.publish(SessionEvent.RevertEvent.Staged, {
      sessionID: input.session.id,
      revert,
    })
    return revert
  }).pipe(instances.provide(input.session))
})

export const clear = Effect.fn("SessionRevert.clear")(function* (session: SessionSchema.Info) {
  const instances = yield* Instance.Service
  const bus = yield* Bus.Service
  yield* Effect.gen(function* () {
    const snapshot = yield* Snapshot.Service
    if (!session.revert) return
    const original = session.revert.snapshot ? Snapshot.ID.make(session.revert.snapshot) : undefined
    if (original)
      yield* snapshot.restore({
        files: new Map((session.revert.files ?? []).map((file) => [RelativePath.make(file.file), original])),
      })
    yield* bus.publish(SessionEvent.RevertEvent.Cleared, {
      sessionID: session.id,
    })
  }).pipe(instances.provide(session))
})

/**
 * Buff (#1158): что стираемая часть сделала вне чата. Обработчики (память) получают вызовы
 * инструментов стираемых сообщений и чатов, начатых с первого стираемого сообщения (фоновые
 * проходы, субагенты), и отменяют свои записи — пока сообщения ещё есть: после удаления их не будет.
 */
export interface Committing {
  readonly sessionID: SessionSchema.ID
  /** Вызовы инструментов в порядке, в каком они шли. */
  readonly tools: readonly SessionMessage.AssistantTool[]
}
type Hook = (input: Committing) => Effect.Effect<void>
const hooks = new Set<Hook>()

/** Назвать обработчик отката; возвращает снятие. */
export function onCommit(hook: Hook): () => void {
  hooks.add(hook)
  return () => void hooks.delete(hook)
}

export const commit = Effect.fn("SessionRevert.commit")(function* (
  bus: Bus.Interface,
  session: SessionSchema.Info,
  db?: Database.Interface["db"],
) {
  if (!session.revert) return
  if (db && hooks.size > 0) {
    const tools = yield* reverted(db, { sessionID: session.id, messageID: session.revert.messageID })
    // Сбой обработчика не мешает откату: сообщения стираются в любом случае.
    for (const hook of [...hooks])
      yield* hook({ sessionID: session.id, tools }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("revert hook failed", { cause })),
      )
  }
  yield* bus.publish(SessionEvent.RevertEvent.Committed, {
    sessionID: session.id,
    to: session.revert.messageID,
  })
})

const plan = Effect.fn("SessionRevert.plan")(function* (db: Database.Interface["db"], input: BoundaryInput) {
  const boundary = yield* db
    .select({ seq: SessionMessageTable.seq })
    .from(SessionMessageTable)
    .where(and(eq(SessionMessageTable.session_id, input.sessionID), eq(SessionMessageTable.id, input.messageID)))
    .get()
    .pipe(Effect.orDie)
  if (!boundary) return yield* new MessageNotFoundError(input)
  const rows = yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, input.sessionID),
        eq(SessionMessageTable.type, "assistant"),
        gt(SessionMessageTable.seq, boundary.seq),
      ),
    )
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(Effect.orDie)
  const decode = Schema.decodeUnknownEffect(SessionMessage.Info)
  const files = new Map<RelativePath, Snapshot.ID>()
  for (const row of rows) {
    const message = yield* decode({ ...row.data, id: row.id, type: row.type }).pipe(Effect.orDie)
    if (message.type !== "assistant" || !message.snapshot?.start) continue
    for (const file of message.snapshot.files ?? [])
      if (!files.has(file)) files.set(file, Snapshot.ID.make(message.snapshot.start))
  }
  return files
})

const decodeMessage = Schema.decodeUnknownEffect(SessionMessage.Info)
const toolsOf = (rows: readonly (typeof SessionMessageTable.$inferSelect)[]) =>
  Effect.forEach(rows, (row) =>
    decodeMessage({ ...row.data, id: row.id, type: row.type }).pipe(
      Effect.map((message) =>
        message.type === "assistant" ? message.content.filter((part) => part.type === "tool") : [],
      ),
      Effect.orElseSucceed(() => []),
    ),
  ).pipe(Effect.map((all) => all.flat()))

// Вызовы инструментов стираемой части: её сообщения и все сообщения чатов, начатых с её начала.
const reverted = Effect.fn("SessionRevert.reverted")(function* (db: Database.Interface["db"], input: BoundaryInput) {
  const boundary = yield* db
    .select({ seq: SessionMessageTable.seq, created: SessionMessageTable.time_created })
    .from(SessionMessageTable)
    .where(and(eq(SessionMessageTable.session_id, input.sessionID), eq(SessionMessageTable.id, input.messageID)))
    .get()
    .pipe(Effect.orDie)
  if (!boundary) return []
  const own = yield* db
    .select()
    .from(SessionMessageTable)
    .where(and(eq(SessionMessageTable.session_id, input.sessionID), gte(SessionMessageTable.seq, boundary.seq)))
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(Effect.orDie)
  const children: SessionSchema.ID[] = []
  let parents: SessionSchema.ID[] = [input.sessionID]
  while (parents.length > 0) {
    const found = yield* db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(and(inArray(SessionTable.parent_id, parents), gte(SessionTable.time_created, boundary.created)))
      .all()
      .pipe(Effect.orDie)
    parents = found.map((row) => row.id)
    children.push(...parents)
  }
  const theirs =
    children.length === 0
      ? []
      : yield* db
          .select()
          .from(SessionMessageTable)
          .where(inArray(SessionMessageTable.session_id, children))
          .orderBy(asc(SessionMessageTable.time_created), asc(SessionMessageTable.seq))
          .all()
          .pipe(Effect.orDie)
  const tools = [...(yield* toolsOf(own)), ...(yield* toolsOf(theirs))]
  return tools.toSorted((a, b) => Number(a.time.created) - Number(b.time.created))
})
