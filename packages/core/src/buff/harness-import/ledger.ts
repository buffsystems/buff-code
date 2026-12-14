// Buff (#1138): журнал перенесённого на этой машине — `<данные>/harness-import/ledger.json`. Что
// откуда и куда пришло; по нему повтор не дублирует чаты (у чата Buff Code свой новый номер, по
// имени его не узнать). Запись — целиком или никак.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"

export interface Ledger {
  /** `<источник>:<номер чата>` → номер чата Buff Code. */
  chats: Record<string, string>
  /** Откуда (файл или каталог источника, имя) → куда в Buff Code. */
  items: Record<string, { target: string; at: number }>
}

export const file = (data: string) => path.join(data, "harness-import", "ledger.json")

export async function read(data: string): Promise<Ledger> {
  try {
    const parsed = JSON.parse(await readFile(file(data), "utf8")) as Partial<Ledger>
    return { chats: parsed.chats ?? {}, items: parsed.items ?? {} }
  } catch {
    return { chats: {}, items: {} }
  }
}

let queue: Promise<unknown> = Promise.resolve()

/** Дописать в журнал; записи идут по очереди, чтобы фоновые чаты и настройки не теряли друг друга. */
export function write(data: string, change: (ledger: Ledger) => void): Promise<void> {
  const next = queue.then(async () => {
    const ledger = await read(data)
    change(ledger)
    const target = file(data)
    await mkdir(path.dirname(target), { recursive: true })
    const draft = `${target}.${process.pid}.tmp`
    await writeFile(draft, `${JSON.stringify(ledger, null, 2)}\n`)
    await rename(draft, target)
  })
  queue = next.catch(() => undefined)
  return next
}

export const chatKey = (ref: { source: string; id: string }) => `${ref.source}:${ref.id}`
