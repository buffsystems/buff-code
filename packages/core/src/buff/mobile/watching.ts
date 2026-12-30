// Buff: какие телефоны смотрят какие чаты и что каждому из них уже ушло. Чат, который пишется,
// меняется часто, и телефон получал на каждое изменение его сообщения целиком: ответ в 3 КБ стоил
// 200 КБ (#1296). Телефон, который это умеет (`patch` в session.watch), получает только разницу с
// прошлым отправленным; прежний — изменившиеся сообщения целиком (#908).
//
// Медленная связь: пока телефон не подтвердил отправленное, новое не ставится в очередь за старым —
// оно ждёт и уходит одной разницей, сразу до последнего состояния.
import { delta } from "@buff/mobile-protocol"
import { sentMessages } from "./delta.js"

interface State {
  messages: unknown[]
}

export interface WatchingPorts<S extends State> {
  state(session: string): Promise<S>
  push(device: string, record: unknown): void
  /** Байты в пути к телефону, ещё не подтверждённые; null — сказать нельзя (прежний телефон). */
  behind(device: string): number | null
  /** Есть ли с телефоном живая сессия. */
  reached(device: string): boolean
  onError(session: string, err: unknown): void
  /** Чаще этого состояние чата не отправляется. */
  settleMs: number
}

/** Столько неподтверждённого в пути — связь занята, новое подождёт. */
const BUSY_BYTES = 24 * 1024
/** Первое изменение после тишины уходит почти сразу: рядом с ним обычно ещё одно-два. */
const FIRST_MS = 40

/** Последнее, что ушло телефону, и его номер: разница считается от него. */
interface Base {
  rev: number
  state: unknown
}

/** Сколько ждать отклика телефона на изменение чата и как часто смотреть, пришёл ли он. */
const ANSWER = { waitMs: 10_000, everyMs: 250 }

/**
 * Кто из смотрящих чат на самом деле перед экраном (#1311): телефон, у которого чат открыт, тут же
 * подтверждает изменение. Пропавший со связи с открытым чатом молчит — уведомление ему нужно.
 * `heard` — когда телефон слышали в последний раз, `since` — когда чат изменился, в секундах.
 */
export async function answering(
  devices: readonly string[],
  heard: (device: string) => number | null,
  since: number,
  pace: { waitMs: number; everyMs: number } = ANSWER,
): Promise<string[]> {
  const answered = () => devices.filter((device) => (heard(device) ?? -Infinity) >= since)
  const until = Date.now() + pace.waitMs
  while (answered().length < devices.length && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, pace.everyMs))
  return answered()
}

export function watching<S extends State>(ports: WatchingPorts<S>) {
  const by = new Map<string, Set<string>>()
  const sent = sentMessages()
  /** Телефоны, которым уходит разница; null — смотрит, но первый ответ ему ещё собирается. */
  const bases = new Map<string, Base | null>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Чаты, состояние которых сейчас собирается, и менялись ли они за это время. */
  const building = new Map<string, boolean>()
  const toldAt = new Map<string, number>()
  // Номера растут и через перезапуск службы: телефон отличает новое состояние от запоздавшего.
  let rev = Date.now()
  const key = (device: string, session: string) => `${device}|${session}`

  const unwatch = (device: string, session: string): void => {
    sent.forget(device, session)
    bases.delete(key(device, session))
    by.get(session)?.delete(device)
    if (by.get(session)?.size) return
    by.delete(session)
    toldAt.delete(session)
  }

  const tell = (device: string, session: string, record: S): void => {
    const k = key(device, session)
    const base = bases.get(k)
    if (base === undefined)
      return ports.push(device, { ...record, messages: sent.fresh(device, session, record.messages) })
    // Ответ на watch ещё не ушёл: он сам принесёт состояние, новое придёт следом.
    if (base === null) return later(session)
    const patch = delta(base.state, record)
    if (!patch) return
    bases.set(k, { rev: ++rev, state: record })
    ports.push(device, { session, base: base.rev, rev, patch })
  }

  const flush = async (session: string): Promise<void> => {
    const ready: string[] = []
    let waits = false
    for (const device of by.get(session) ?? []) {
      // Телефон пропал: вернётся — откроет чат заново.
      if (!ports.reached(device)) unwatch(device, session)
      else if ((ports.behind(device) ?? 0) > BUSY_BYTES) waits = true
      else ready.push(device)
    }
    toldAt.set(session, Date.now())
    if (waits) later(session)
    if (!ready.length) return
    const record = await ports.state(session)
    for (const device of ready) if (by.get(session)?.has(device)) tell(device, session, record)
  }

  const later = (session: string): void => {
    if (!by.has(session) || timers.has(session)) return
    // Два сбора сразу могли бы кончиться не в том порядке, и последним ушло бы прежнее состояние.
    if (building.has(session)) return void building.set(session, true)
    const since = Date.now() - (toldAt.get(session) ?? 0)
    const wait = Math.max(FIRST_MS, ports.settleMs - since)
    timers.set(
      session,
      setTimeout(() => {
        timers.delete(session)
        building.set(session, false)
        void flush(session)
          .catch((err: unknown) => ports.onError(session, err))
          .finally(() => {
            const again = building.get(session)
            building.delete(session)
            if (again) later(session)
          })
      }, wait),
    )
  }

  return {
    /** Чат открыт: ответ на watch несёт его целиком, дальше — только изменения. */
    watch(device: string, session: string, patch = false): void {
      sent.forget(device, session)
      if (patch) bases.set(key(device, session), null)
      else bases.delete(key(device, session))
      by.set(session, (by.get(session) ?? new Set()).add(device))
    },
    /** Состояние, которое уходит ответом на watch: от него считается разница. */
    answered(device: string, session: string, state: S): { rev: number } | undefined {
      const k = key(device, session)
      if (!bases.has(k)) return undefined
      bases.set(k, { rev: ++rev, state })
      return { rev }
    },
    unwatch,
    of: (session: string): string[] => [...(by.get(session) ?? [])],
    /** Смотрит ли кто-нибудь хоть что-то: только тогда стоит искать, чей это помощник. */
    any: (): boolean => by.size > 0,
    /** Чат изменился. */
    changed: later,
  }
}
