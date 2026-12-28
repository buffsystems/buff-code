// Файлы, которые телефон прислал частями и ещё не сослался на них сообщением.
// Неотправленный держится полчаса после последней своей части, а не до перезапуска службы: на медленной
// связи файл идёт дольше самого срока (#1296).
export interface Upload {
  name: string
  mime: string
  parts: string[]
  of: number
}

const KEPT_MS = 30 * 60_000

export class Uploads {
  // Одни и те же байты, порезанные по-разному, — разные наборы частей.
  private readonly all = new Map<string, { sets: Map<number, Upload>; timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly keptMs = KEPT_MS) {}

  /** Место под файл; каждая его часть продлевает срок. */
  of(id: string, first: Upload): Upload {
    const had = this.all.get(id)
    if (had) clearTimeout(had.timer)
    const sets = had?.sets ?? new Map<number, Upload>()
    const timer = setTimeout(() => this.all.delete(id), this.keptMs)
    timer.unref()
    this.all.set(id, { sets, timer })
    const known = sets.get(first.of) ?? first
    sets.set(first.of, known)
    return known
  }

  /** Целиком загруженный файл, один раз; `undefined` — такого нет или догрузился не весь. */
  take(id: string): Upload | undefined {
    const whole = [...(this.all.get(id)?.sets.values() ?? [])].find(
      (one) => one.parts.filter((x) => x !== undefined).length === one.of,
    )
    if (whole) this.drop(id)
    return whole
  }

  drop(id: string): void {
    clearTimeout(this.all.get(id)?.timer)
    this.all.delete(id)
  }
}
