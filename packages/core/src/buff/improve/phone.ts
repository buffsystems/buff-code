// Buff (#1237): команды `improve.*` телефона и веба — то же, что окно и консоль делают через RPC
// `buff.improve`. Телефон — владелец машины; права не сужаются, вход проверяется.
import type { Reply } from "@buff/mobile-protocol"
import { str } from "../mobile/api-kit.js"
import { phoneRefusal } from "../mobile/refusal.js"
import type { Improve } from "./improve.js"

export async function phoneCommand(improve: Improve, op: string, args: unknown): Promise<Reply> {
  const a = typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
  switch (op) {
    case "improve.status":
      return { ok: true, ...(await improve.status()) }
    case "improve.chats":
      return { ok: true, chats: await improve.chats() }
    case "improve.answer": {
      const answer = str(a, "answer")
      if (answer !== "later" && answer !== "no" && answer !== "on")
        throw phoneRefusal("The field {key} is required", { key: "answer" })
      await improve.answer(answer)
      return { ok: true }
    }
    case "improve.send": {
      const chats = Array.isArray(a.chats) ? a.chats.filter((id): id is string => typeof id === "string") : []
      if (!chats.length) throw phoneRefusal("The field {key} is required", { key: "chats" })
      await improve.send(chats)
      return { ok: true }
    }
    case "improve.sent":
      return { ok: true, chats: await improve.sent() }
    case "improve.remove":
      await improve.remove(str(a, "id"), typeof a.machine === "string" ? a.machine : "")
      return { ok: true }
    case "improve.removeAll":
      await improve.removeAll()
      return { ok: true }
    default:
      throw phoneRefusal("Not available from the phone: {op}", { op })
  }
}
