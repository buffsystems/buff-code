export * as BuffImproveAccount from "./account.js"

import type { Account } from "./improve.js"

/**
 * Кто вошёл в аккаунт Buff на этой машине (#1237). Вход видят плагины открытых каталогов, а чаты
 * отправляет служба — одна на машину; каждый каталог называет ей, как прочитать вход.
 */
type Read = () => Promise<Account | null>
const readers = new Set<Read>()

/** Назвать чтение входа; возвращает снятие — его зовут, когда каталог закрывается. */
export function register(read: Read): () => void {
  readers.add(read)
  return () => void readers.delete(read)
}

/** Хоть один каталог открыт и знает о входе. */
export const known = (): boolean => readers.size > 0

/** Вход, каким его видит последний открытый каталог; прочитать не удалось — исключением. */
export const read = (): Promise<Account | null> => Array.from(readers).at(-1)?.() ?? Promise.resolve(null)
