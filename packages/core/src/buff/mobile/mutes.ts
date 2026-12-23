// Уведомления, выключенные на телефоне (#1243): для чата, проекта или всего компьютера, на срок или
// пока не включат. Хранит машина, у каждого телефона своё: пуш не уходит вовсе — скрыть уже
// пришедший iPhone не даёт. Старший решает: выключен компьютер — молчат все его чаты.
import path from "node:path"
import type { DeviceRecord } from "@buff/mobile-protocol"
import { phoneRefusal } from "./refusal.js"
import { readJson, writeJson } from "./store.js"

export type MuteTarget = { scope: "machine" } | { scope: "project" | "chat"; id: string }
/** `until` — секунды эпохи; null — пока не включат. */
export type Mute = MuteTarget & { until: number | null }
/** Новый срок или «включить». */
export type MuteTerm = number | null | "on"

export interface Mutes {
  /** Что выключено на этом телефоне сейчас; вышедшие сроки не перечисляются. */
  list(device: string): Promise<Mute[]>
  set(device: string, target: MuteTarget, term: MuteTerm): Promise<Mute[]>
  /** Телефоны, которым об этом чате не сообщать. */
  silent(chat: { chat: string; project: string }): Promise<ReadonlySet<string>>
  /** Телефон отключён от машины. */
  forget(device: string): Promise<void>
}

const alive = (now: number) => (mute: Mute) => mute.until === null || mute.until > now
const idOf = (target: MuteTarget) => (target.scope === "machine" ? undefined : target.id)
const same = (a: MuteTarget, b: MuteTarget) => a.scope === b.scope && idOf(a) === idOf(b)

export function isMuted(mutes: readonly Mute[], at: { chat: string; project: string }, now: number): boolean {
  return mutes
    .filter(alive(now))
    .some((m) => m.scope === "machine" || (m.scope === "project" ? m.id === at.project : m.id === at.chat))
}

/** Что выключить и на какой срок — из команды телефона. */
export function muteOf(args: Record<string, unknown>): { target: MuteTarget; term: MuteTerm } {
  const { scope, id, until } = args
  const term = until === null || until === "on" || (typeof until === "number" && Number.isFinite(until)) ? until : undefined
  if (term !== undefined && scope === "machine") return { target: { scope }, term }
  if (term !== undefined && (scope === "project" || scope === "chat") && typeof id === "string" && id)
    return { target: { scope, id }, term }
  throw phoneRefusal("Not said which notifications to turn off, or for how long")
}

/** Хранилище в том же каталоге, что и сопряжённые телефоны. */
export function fileMutes(dir: string, now: () => number): Mutes {
  const file = path.join(dir, "mutes.json")
  const all = async () => (await readJson<Record<string, Mute[]>>(file)) ?? {}
  // Изменения — по очереди: два сразу прочли бы одно и то же, и второе стёрло бы первое.
  let last: Promise<unknown> = Promise.resolve()
  const change = (device: string, next: (was: Mute[]) => Mute[]) => {
    const done = last.then(async () => {
      const { [device]: was = [], ...others } = await all()
      const mutes = next(was.filter(alive(now())))
      await writeJson(file, mutes.length ? { ...others, [device]: mutes } : others)
      return mutes
    })
    last = done.catch(() => undefined)
    return done
  }
  return {
    list: async (device) => ((await all())[device] ?? []).filter(alive(now())),
    set: (device, target, term) =>
      change(device, (was) => [
        ...was.filter((m) => !same(m, target)),
        ...(term === "on" ? [] : [{ ...target, until: term }].filter(alive(now()))),
      ]),
    silent: async (chat) =>
      new Set(Object.entries(await all()).flatMap(([device, mutes]) => (isMuted(mutes, chat, now()) ? [device] : []))),
    forget: async (device) => void (await change(device, () => [])),
  }
}

/** Команды телефона: свой список и перемена в нём; ответ на перемену — весь список. */
export const muteOps = (
  mutes: Mutes | undefined,
): Record<string, (args: Record<string, unknown>, record: DeviceRecord) => Promise<{ mutes: Mute[] }>> =>
  mutes
    ? {
        "notices.muted": async (_args, record) => ({ mutes: await mutes.list(record.device) }),
        "notices.mute": async (args, record) => {
          const { target, term } = muteOf(args)
          return { mutes: await mutes.set(record.device, target, term) }
        },
      }
    : {}
