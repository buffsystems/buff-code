// Команда выполняется один раз (cloud-front#1230). Ответ шифруется под соединение, по которому пришла
// команда: связь переустановилась — клиент его уже не прочтёт и повторит команду под тем же номером
// (`once`). Повтор получает ответ первого раза, даже если тот ещё в работе; второго удаления, чата
// или сообщения не будет. Номер свой у каждого устройства.
import type { DeviceRecord, Reply } from "@buff/mobile-protocol"

/** Сколько ответ ждёт повтора: дольше, чем клиент повторяет команду. */
const KEPT_SEC = 600

type Exec = (record: DeviceRecord, op: string, args: unknown) => Promise<Reply>

export function onceOnly(exec: Exec, now: () => number): Exec {
  const kept = new Map<string, { reply: Promise<Reply>; settled?: number }>()
  return (record, op, args) => {
    if (typeof args !== "object" || args === null) return exec(record, op, args)
    const { once, ...given } = args as Record<string, unknown>
    if (typeof once !== "string" || !once) return exec(record, op, args)
    for (const [key, one] of kept) if (one.settled !== undefined && now() - one.settled > KEPT_SEC) kept.delete(key)
    const key = JSON.stringify([record.device, op, once])
    const known = kept.get(key)
    if (known) return known.reply
    const made: { reply: Promise<Reply>; settled?: number } = { reply: exec(record, op, given) }
    kept.set(key, made)
    const settle = () => void (made.settled = now())
    made.reply.then(settle, settle)
    return made.reply
  }
}
