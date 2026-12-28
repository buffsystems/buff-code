// Buff (#897, #1296): байты файлов публичной ссылки. Файл держим между его частями — иначе каждая
// заново читала бы сессию. Зритель шлюза, который берёт посылки, получает части через файловый шлюз:
// через канал телефонов они шли по 96 КБ за обращение, и картинка на 3 МБ не доезжала и за минуту.
// Следующие части отправляются, пока забирают эту; одна посылка годится всем, кто смотрит файл сейчас.
import { type ParcelRef, type Parcels, SHARE_FILE_CHUNK, type ShareFile, type ShareFileChunk } from "@buff/mobile-protocol"

/** Сколько файл и его посылки ждут следующего обращения. */
const HELD_MS = 60_000
/** Файлы под рукой — не больше этого вместе (последний — любой). */
const HELD_BYTES = 64 * 1024 * 1024
/** Часть файла в посылке — кратна части по каналу: сорвалась посылка — её место занимают они. */
const PART_BYTES = 4 * SHARE_FILE_CHUNK
/** Сколько следующих частей отправить заранее. */
const AHEAD = 3
/** Сколько ждать посылку, прежде чем ответить «ещё в пути»: зритель и сайт ждут ответа не дольше 15 с. */
const WAIT_MS = 8_000

export interface WholeFile {
  file: ShareFile
  bytes: Uint8Array
}

interface Held {
  whole: Promise<WholeFile | null>
  size: number
  parts: Map<number, Promise<ParcelRef | null>>
  timer?: ReturnType<typeof setTimeout>
}

export class SharedFiles {
  private readonly held = new Map<string, Held>()

  constructor(
    private readonly parcels: Parcels | undefined,
    private readonly wait: { heldMs?: number; waitMs?: number } = {},
  ) {}

  /** Часть файла `key` с байта `from`; `load` читает файл, если его нет под рукой. */
  async chunk(
    key: string,
    args: { from: number; parcels?: true },
    load: () => Promise<WholeFile | null>,
  ): Promise<ShareFileChunk | null> {
    const held = this.held.get(key) ?? this.open(key, load)
    this.keep(key, held)
    const whole = await held.whole.catch((err: unknown) => {
      this.release(key, held)
      throw err
    })
    // Файл в одну часть этим ответом и кончается.
    if (!whole || whole.bytes.length <= SHARE_FILE_CHUNK) this.release(key, held)
    if (!whole) return null
    return (args.parcels && (await this.byParcel(held, whole, args.from))) || byChannel(whole, args.from)
  }

  private open(key: string, load: () => Promise<WholeFile | null>): Held {
    const held: Held = { whole: load(), size: 0, parts: new Map() }
    void held.whole.then(
      (whole) => {
        held.size = whole?.bytes.length ?? 0
        this.fit(key)
      },
      () => undefined,
    )
    return held
  }

  /** К файлу обратились: он снова последний, и срок его начат заново. */
  private keep(key: string, held: Held): void {
    this.held.delete(key)
    this.held.set(key, held)
    clearTimeout(held.timer)
    held.timer = setTimeout(() => this.release(key, held), this.wait.heldMs ?? HELD_MS)
    held.timer.unref?.()
  }

  private fit(last: string): void {
    let total = [...this.held.values()].reduce((sum, held) => sum + held.size, 0)
    for (const [key, held] of this.held) {
      if (total <= HELD_BYTES) return
      if (key === last) continue
      total -= held.size
      this.held.delete(key)
    }
  }

  /** Файл больше не нужен: посылки со шлюза — тоже. */
  private release(key: string, held: Held): void {
    clearTimeout(held.timer)
    if (this.held.get(key) === held) this.held.delete(key)
    for (const part of held.parts.values()) void part.then((ref) => ref && this.parcels?.drop(ref))
    held.parts.clear()
  }

  private async byParcel(held: Held, { file, bytes }: WholeFile, from: number): Promise<ShareFileChunk | null> {
    if (!this.parcels?.ready() || bytes.length <= SHARE_FILE_CHUNK || from % PART_BYTES || from >= bytes.length) return null
    const part = this.offered(held, bytes, from)
    for (let n = 1; n <= AHEAD; n++) if (from + n * PART_BYTES < bytes.length) void this.offered(held, bytes, from + n * PART_BYTES)
    const parcel = await within(part, this.wait.waitMs ?? WAIT_MS)
    if (parcel === undefined) return { file, data: "", from, next: from, wait: true }
    if (parcel) return { file, data: "", from, next: after(bytes, from + PART_BYTES), parcel }
    // Шлюз её не взял: эта часть едет каналом, а понадобится снова — отправим заново.
    held.parts.delete(from)
    return null
  }

  private offered(held: Held, bytes: Uint8Array, from: number): Promise<ParcelRef | null> {
    const known = held.parts.get(from)
    if (known) return known
    const part = this.parcels!.offer(bytes.subarray(from, from + PART_BYTES))
      .then(async (offer) => {
        if (!offer || !(await offer.given)) return null
        const { wait: _, ...ref } = offer.ref
        return ref
      })
      .catch(() => null)
    held.parts.set(from, part)
    return part
  }
}

const after = (bytes: Uint8Array, at: number): number | null => (at < bytes.length ? at : null)

function byChannel({ file, bytes }: WholeFile, from: number): ShareFileChunk {
  const part = bytes.subarray(from, from + SHARE_FILE_CHUNK)
  return { file, data: Buffer.from(part).toString("base64"), from, next: after(bytes, from + part.length) }
}

/** Что вышло за `ms`; undefined — ещё ничего. */
function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms)
    work.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}
