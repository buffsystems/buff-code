// Кто входит сейчас (R14-01): клиент последнего запроса человека в главном чате (помощника ведёт
// агент главного), без запросов — метка рождения чата. По нему вход в подключение возвращается туда,
// откуда входят (#969), и его же наследует чат настройки, открытый из этого чата (#1105).
export * as BuffSigning from "./signing.js"

import { Effect } from "effect"
import { BuffConnection } from "@opencode/schema/buff-connection"
import type { Session } from "../session.js"

export const clientOf = (sessions: Session.Interface, sessionID: string): Effect.Effect<unknown, unknown> =>
  Effect.gen(function* () {
    let session = yield* sessions.get(sessionID as never)
    for (let hops = 0; session.parentID && hops < 16; hops++) session = yield* sessions.get(session.parentID)
    const [latest] = yield* sessions.messages({ sessionID: session.id, type: "user", order: "desc", limit: 1 })
    const metadata = latest && "metadata" in latest ? (latest.metadata as Record<string, unknown> | undefined) : undefined
    return BuffConnection.signingClient(latest ? (metadata ?? {}) : undefined, session.metadata?.["origin"])
  })
